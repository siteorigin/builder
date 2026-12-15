/**
 * Required properties across a whole project (see shared/required.ts): every definition's defaults, every placement's
 * own values and every binding into a placed component. The value normalizers refuse an edit that empties a required
 * value as it is made; this reads what is already stored, for load validation and for the edits that carry values
 * over without normalizing each one (a swap, a theme change, a package import).
 */
import type { ComponentDefinition, GraphNode, InstanceNode, NodeTree, OwnerRef, ProjectState, PropSchema } from '@shared/types';
import { isBinding, isBindingRef, isEntryBinding } from '@shared/types';
import { entryFieldSchema } from '@shared/entry-fields';
import { entryListField, listBindingMap, mappedListProp } from '@shared/entry-list-binding';
import { fieldsOf, hasRequired, isEmptyPropValue, requiredGap, requiredHint, requiredMessage } from '@shared/required';
import { conditionKey, conditionWords, propRuleState, UNKNOWN, type PropRuleState } from '@shared/prop-rules';
import { allTrees } from './tree';
import { boundSchema } from './schema';
import { unusedProps } from './unused-props';

export interface RequiredProblem {
  /** Stable across two reads of the same project, so a batch can tell a problem it made from one that was there. */
  key: string;
  message: string;
  owner: OwnerRef;
  nodeId?: string;
  /** A binding that could pass an empty value, which binding validation (`bindingProblem`) reports too. */
  bound?: true;
  /**
   * Required by a rule whose condition cannot be known in the editor (a variant axis or property bound to the design's
   * own property or UI state, or an entry's field): the value is empty where the rule may hold, a warning only (#4531).
   */
  maybe?: true;
}

/** Each place a value of `schema` is empty though required: a message with `label` as its path, and a key telling it apart within the value. */
export function requiredValueProblems(schema: PropSchema, v: unknown, label: string): Array<{ key: string; message: string }> {
  // A computed list's items are a collection's entries, whatever is stored.
  if (schema.type === 'list' && schema.feed) return [];
  const out: Array<{ key: string; message: string }> = [];
  if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v)) {
    // A field the object leaves out shows the object's default, or the field's own.
    const defaults = schema.default && typeof schema.default === 'object' ? (schema.default as Record<string, unknown>) : {};
    const o = v as Record<string, unknown>;
    const shown = Object.fromEntries(
      fieldsOf(schema).map(([k, f]) => [k, Object.hasOwn(o, k) ? o[k] : Object.hasOwn(defaults, k) ? defaults[k] : f.default])
    );
    if (schema.required && isEmptyPropValue(schema, shown)) out.push({ key: '', message: requiredMessage(schema, label) });
    for (const [k, f] of fieldsOf(schema))
      if (f.required && isEmptyPropValue(f, shown[k])) out.push({ key: k, message: requiredMessage(f, `${label} → ${f.label}`) });
    return out;
  }
  if (schema.required && isEmptyPropValue(schema, v)) out.push({ key: '', message: requiredMessage(schema, label) });
  if (schema.type === 'list' && Array.isArray(v)) {
    const required = fieldsOf(schema).filter(([, f]) => f.required);
    if (!required.length) return out;
    for (const [i, item] of v.entries()) {
      const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      const id = typeof row.id === 'string' ? row.id : String(i);
      // A field an item leaves out shows the field's default.
      for (const [k, f] of required)
        if (isEmptyPropValue(f, Object.hasOwn(row, k) ? row[k] : f.default))
          out.push({ key: `${id}|${k}`, message: requiredMessage(f, `${label} → ${schema.itemLabel} ${i + 1} → ${f.label}`) });
    }
  }
  return out;
}

/**
 * The schema of what a binding in a placement's property reads: an enclosing component's property or item field, or an
 * entry's field. A list field's rows read into a list `to` are the list it is handed, each item field named as `to`
 * names it (see shared/entry-list-binding.ts).
 */
export function bindingSource(state: ProjectState, owner: OwnerRef, node: GraphNode, v: unknown, to?: PropSchema): PropSchema | undefined {
  if (!isBindingRef(v)) return undefined;
  if (isEntryBinding(v)) {
    const collection =
      owner.kind === 'template' && Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
    const rows = collection ? entryListField(collection, v.$entry) : undefined;
    if (rows && to) return mappedListProp(rows, to, listBindingMap(rows, to, v));
    return collection ? entryFieldSchema(collection, v.$entry) : undefined;
  }
  const parent = owner.kind === 'component' && Object.hasOwn(state.components, owner.id) ? state.components[owner.id] : undefined;
  return parent ? boundSchema(parent, node.id, v) : undefined;
}

/**
 * Every required value the project leaves empty, or could leave empty through a binding: a definition's default, and
 * each placement's own value or the default it shows without one. `bindings: false` leaves bindings out, for a caller
 * that checks them with the other binding problems (`bindingProblem`).
 */
export function requiredProblems(state: ProjectState, { bindings = true } = {}): RequiredProblem[] {
  const { problems, definitions } = requiredDefaults(state);
  const out = [...problems];
  if (definitions.size) for (const t of allTrees(state)) out.push(...requiredPlacementProblems(state, t, definitions, bindings));
  return out;
}

/** The definitions with a required property, and what their defaults leave empty: what requiredProblems reports first. */
export function requiredDefaults(state: ProjectState): { problems: RequiredProblem[]; definitions: ReadonlySet<string> } {
  const defs = Object.values(state.components).filter((d): d is ComponentDefinition => !!d && typeof d === 'object' && hasRequiredProps(d));
  return { problems: defs.flatMap(defaultProblems), definitions: new Set(defs.map((d) => d.id)) };
}

/** What one tree's placements of `definitions` leave empty, as requiredProblems reports them for each tree in turn. */
export function requiredPlacementProblems(
  state: ProjectState,
  { owner, tree, label }: { owner: OwnerRef; tree: NodeTree; label: string },
  definitions: ReadonlySet<string>,
  bindings: boolean
): RequiredProblem[] {
  const out: RequiredProblem[] = [];
  for (const n of Object.values(tree.nodes ?? {}))
    if (n?.kind === 'instance' && definitions.has(n.definitionId)) out.push(...placementProblems(state, owner, n, label, bindings));
  return out;
}

const hasRequiredProps = (def: ComponentDefinition) =>
  !!def.properties &&
  typeof def.properties === 'object' &&
  Object.values(def.properties).some((s) => !!s && typeof s === 'object' && (hasRequired(s) || requiredRules(s)));

/** Whether a property has a rule that can make it required (PropBase.rules, #4531). */
const requiredRules = (s: PropSchema) => Array.isArray(s.rules) && s.rules.some((r) => !!r && r.effect === 'required');

/** A property's required rules, leaving out any that is not one (a damaged file: validation says so). */
const requiredRulesOf = (s: PropSchema) =>
  Array.isArray(s.rules) ? s.rules.filter((r) => !!r && r.effect === 'required' && !!r.when) : [];

/**
 * Whether a placement's rules make a property required now: true, false, or UNKNOWN where a condition reads a binding.
 * With the rule that does, in words, for the message.
 */
function ruleRequirement(def: ComponentDefinition, rules: PropRuleState, name: string): { at: true | typeof UNKNOWN; when: string } | null {
  const s = def.properties[name];
  if (s.required || !requiredRules(s)) return null;
  const at = rules.requiredByRule(name);
  if (at === false) return null;
  const required = requiredRulesOf(s);
  const rule = required.find((r) => rules.holds(r.when) === true) ?? required[0];
  return rule ? { at, when: conditionWords(def, rule.when) } : null;
}

/**
 * The defaults a placement may show for a property whose default the site decides as it runs (#4531): each conditional
 * one that may hold, up to the first that surely does, else its own default too.
 */
function possibleDefaults(s: PropSchema, rules: PropRuleState): unknown[] {
  const out: unknown[] = [];
  // A condition an earlier default already tests never gives its own value: the earlier one wins whenever it holds.
  const tested = new Set<string>();
  for (const d of Array.isArray(s.conditionalDefaults) ? s.conditionalDefaults : []) {
    if (!d) continue;
    const holds = rules.holds(d.when);
    if (holds === false) continue;
    const key = `${conditionKey(d.when)}=${JSON.stringify(d.when.equals)}`;
    if (tested.has(key)) continue;
    tested.add(key);
    out.push(d.value);
    if (holds === true) return out;
  }
  out.push(s.default);
  return out;
}

/** A definition's defaults that leave a required value empty: each property's, and each required field's own. */
function defaultProblems(def: ComponentDefinition): RequiredProblem[] {
  const out: RequiredProblem[] = [];
  const owner: OwnerRef = { kind: 'component', id: def.id };
  for (const [k, s] of Object.entries(def.properties ?? {})) {
    if (!s || typeof s !== 'object' || !hasRequired(s)) continue;
    for (const p of requiredValueProblems(s, s.default, `${def.name} → ${s.label} (default)`))
      out.push({ key: `default|${def.id}|${k}|${p.key}`, message: p.message, owner });
    // So is each default it starts on by a placement's choices (#4531).
    if (Array.isArray(s.conditionalDefaults))
      s.conditionalDefaults.forEach((d, i) => {
        if (d && isEmptyPropValue(s, d.value))
          out.push({
            key: `default|${def.id}|${k}|when|${i}`,
            message: requiredMessage(s, `${def.name} → ${s.label} (conditional default ${i + 1})`),
            owner
          });
      });
    // Each field's own default starts every new item, whatever the property's default holds (an import can empty one).
    if (!(s.type === 'list' && s.feed))
      for (const [f, fs] of fieldsOf(s))
        if (fs.required && isEmptyPropValue(fs, fs.default))
          out.push({
            key: `default|${def.id}|${k}|field|${f}`,
            message: requiredMessage(fs, `${def.name} → ${s.label} → ${fs.label} (default)`),
            owner
          });
  }
  return out;
}

/**
 * Where in a placement a required problem is, read back from its key (`site`): the property, and one field of an
 * object or of a list item. Null for a key that is not a placement's value (a default, or a binding).
 */
export function requiredSite(key: string, owner: OwnerRef, nodeId: string): { prop: string; itemId?: string; field?: string } | null {
  const head = `${owner.kind}|${owner.id}|${nodeId}|`;
  if (!key.startsWith(head)) return null;
  const parts = key.slice(head.length).split('|');
  // A binding's problem names only the property; a value's names the place within it after it, empty for the whole.
  if (parts.length < 2 || !parts[0]) return null;
  const [prop, ...rest] = parts;
  if (rest.length === 1) return rest[0] ? { prop, field: rest[0] } : { prop };
  // A field's name has no "|"; an item's ID, sent whole by hand or the AI, might.
  const field = rest[rest.length - 1];
  const itemId = rest.slice(0, -1).join('|');
  return itemId && field ? { prop, itemId, field } : null;
}

/**
 * Whether a problem a change (`operations`, from `before` to `after`) brings in is a value that was already empty, so it
 * is reported rather than a reason to refuse the change: a placement the change made a property or field required on
 * (its component's schema changed, the value's type did not, and it held the value empty before), or a placement the
 * change made, which can only hold an empty required value as a copy of one (a section moved or duplicated: new
 * content is checked as it is written). Any change that empties a required value, in the same batch or not, is refused.
 */
export function madeRequiredBy(
  before: ProjectState,
  after: ProjectState,
  operations: ReadonlyArray<{ type: string; definitionId?: unknown }>,
  d: { code: string; owner?: { kind: string; id: string }; nodeId?: string; site?: string }
): boolean {
  if (d.code !== 'PROP_REQUIRED_EMPTY' || !d.owner || !d.nodeId || !d.site) return false;
  const changed = new Set(
    operations.flatMap((o) =>
      (o.type === 'component.setPropSchema' || o.type === 'component.upsert') && typeof o.definitionId === 'string' ? [o.definitionId] : []
    )
  );
  const at = requiredSite(d.site, d.owner as OwnerRef, d.nodeId);
  if (!at) return false;
  const placement = (state: ProjectState) => {
    const found = allTrees(state).find((t) => t.owner.kind === d.owner!.kind && t.owner.id === d.owner!.id);
    const n = found?.tree.nodes && Object.hasOwn(found.tree.nodes, d.nodeId!) ? found.tree.nodes[d.nodeId!] : undefined;
    return n?.kind === 'instance' ? n : undefined;
  };
  const now = placement(after);
  const was = placement(before);
  if (!now) return false;
  if (!was) return true;
  if (revealedByRule(before, after, was, now, at)) return true;
  const schema = Object.hasOwn(after.components, now.definitionId) ? after.components[now.definitionId].properties[at.prop] : undefined;
  const prevDef = Object.hasOwn(before.components, was.definitionId) ? before.components[was.definitionId] : undefined;
  const prev = prevDef?.properties[at.prop];
  // One the design did not show (#6508), where no value was asked for, is asked for one again once something shows it.
  const again = unusedProps(before, prevDef).includes(at.prop);
  if (was.definitionId !== now.definitionId || (!again && !changed.has(now.definitionId))) return false;
  // A value of another type before is not one that was empty under this rule (a picture is no text).
  const typeAt = (s: PropSchema | undefined) =>
    at.field === undefined
      ? s?.type
      : s && (s.type === 'list' || s.type === 'object') && Object.hasOwn(s.fields, at.field)
        ? s.fields[at.field].type
        : undefined;
  if (!schema || !prev || typeAt(prev) !== typeAt(schema)) return false;
  // What it showed before: its own value, or the default its choices gave it (each it could have, where the page
  // decides that as it runs).
  const rules = propRuleState(prevDef!, { props: was.props, variants: was.variants });
  const fallback = rules.defaultOf(at.prop);
  const shown =
    was.props && Object.hasOwn(was.props, at.prop)
      ? [was.props[at.prop]]
      : fallback === UNKNOWN
        ? possibleDefaults(prev, rules)
        : [fallback];
  if (shown.some(isBinding)) return false;
  // Empty already before the change (or maybe so), judged by the rule it now has.
  const head = `${d.owner.kind}|${d.owner.id}|${d.nodeId}|${at.prop}|`;
  const asked = again && at.field === undefined ? { ...schema, required: true as const } : schema;
  return shown.some((v) => requiredValueProblems(asked, v, '').some((p) => head + p.key === d.site));
}

/**
 * Whether a property a rule requires (#4531) was left empty by a change to something else: the placement's variant or
 * another property made the rule hold, and the property's own value (or its having none) and its component's defaults
 * for it are as they were. Switching a layout that needs a picture is reported, so the author can add one; emptying the
 * picture while the rule holds is refused.
 */
function revealedByRule(
  before: ProjectState,
  after: ProjectState,
  was: InstanceNode,
  now: InstanceNode,
  at: { prop: string; field?: string }
): boolean {
  if (at.field !== undefined || was.definitionId !== now.definitionId) return false;
  const schemaIn = (state: ProjectState) => {
    const def = Object.hasOwn(state.components, now.definitionId) ? state.components[now.definitionId] : undefined;
    return def && Object.hasOwn(def.properties ?? {}, at.prop) ? def.properties[at.prop] : undefined;
  };
  const schema = schemaIn(after);
  const prev = schemaIn(before);
  if (!schema || !prev || schema.required || !requiredRules(schema)) return false;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const ownOf = (n: InstanceNode) => (n.props && Object.hasOwn(n.props, at.prop) ? [n.props[at.prop]] : []);
  if (
    !same(ownOf(was), ownOf(now)) ||
    prev.type !== schema.type ||
    !same(prev.default, schema.default) ||
    !same(prev.conditionalDefaults, schema.conditionalDefaults)
  )
    return false;
  // One a rule already required, and filled, before the change: the change emptied it (its default followed the new
  // choice to nothing), which is refused as any emptying is.
  const rules = propRuleState(before.components[was.definitionId], { props: was.props, variants: was.variants });
  if (rules.requiredByRule(at.prop) !== true) return true;
  const value = Object.hasOwn(was.props ?? {}, at.prop) ? was.props[at.prop] : rules.defaultOf(at.prop);
  if (isBinding(value)) return true;
  // One decided as the page runs was empty before only if a default it could have shown was.
  return value === UNKNOWN ? possibleDefaults(prev, rules).some((v) => isEmptyPropValue(prev, v)) : isEmptyPropValue(prev, value);
}

/** What one placement of a component with required properties leaves empty, in its own values or (with `bindings`) through a binding. */
function placementProblems(state: ProjectState, owner: OwnerRef, n: InstanceNode, label: string, bindings: boolean): RequiredProblem[] {
  const out: RequiredProblem[] = [];
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  if (!def || !n.props || typeof n.props !== 'object') return out;
  // What the placement's property rules decide (#4531), worked out once it has one.
  let rules: PropRuleState | undefined;
  const ruled = () => (rules ??= propRuleState(def, { props: n.props, variants: n.variants }));
  let unused: readonly string[] | undefined;
  for (const [k, s] of Object.entries(def.properties ?? {})) {
    if (!s || typeof s !== 'object') continue;
    const byRule = requiredRules(s) ? ruleRequirement(def, ruled(), k) : null;
    if (!hasRequired(s) && !byRule) continue;
    // Required by a rule: the schema as it would be with the property required, its message naming the rule.
    const schema: PropSchema = byRule ? { ...s, required: true } : s;
    // Without a value of its own, a placement shows the default: the conditional one that holds for it, if any. One
    // the site decides as it runs is any of those it may be: the first of them left empty is checked, and only maybe so
    // unless every one is.
    const fallback = Array.isArray(s.conditionalDefaults) && s.conditionalDefaults.length ? ruled().defaultOf(k) : s.default;
    let varies = false;
    let v: unknown;
    if (Object.hasOwn(n.props, k)) v = n.props[k];
    else if (fallback !== UNKNOWN) v = fallback;
    else {
      const possible = possibleDefaults(s, ruled());
      const empty = possible.filter((x) => isEmptyPropValue(schema, x));
      v = empty.length ? empty[0] : possible[0];
      varies = empty.length > 0 && empty.length < possible.length;
    }
    // Nothing is missing from the site where the design does not show the property (#6508).
    if ((unused ??= unusedProps(state, def)).includes(k)) continue;
    const key = `${owner.kind}|${owner.id}|${n.id}|${k}`;
    if (isBinding(v)) {
      // One a rule requires is said wherever its binding may pass nothing (#4531): the design around it decides, so
      // only maybe.
      if (!bindings && !byRule) continue;
      const from = bindingSource(state, owner, n, v, schema);
      const gap = from ? requiredGap(from, schema) : null;
      if (gap)
        out.push({
          key,
          message: `${label}: ${def.name} → ${s.label} takes “${from!.label}”: ${gap}${byRule ? ` while ${byRule.when}` : ''}.`,
          owner,
          nodeId: n.id,
          bound: true,
          ...(byRule ? { maybe: true as const } : {})
        });
      continue;
    }
    const path = `${label}: ${def.name} → ${s.label}`;
    for (const p of requiredValueProblems(schema, v, path)) {
      // Only the property itself is required by its rule: its fields' own requirements are as they always are.
      const ruleOnly = !!byRule && p.key === '';
      out.push({
        key: `${key}|${p.key}`,
        message: ruleOnly
          ? `${path} is required ${byRule!.at === UNKNOWN ? 'whenever' : 'while'} ${byRule!.when}: ${requiredHint(s)}.`
          : p.message,
        owner,
        nodeId: n.id,
        ...((ruleOnly && byRule!.at === UNKNOWN) || (varies && p.key === '') ? { maybe: true as const } : {})
      });
    }
  }
  return out;
}

/**
 * What a set of definitions leaves empty though required, as they are (a package's copies, say): their defaults, and
 * the values of the components their designs place. `state` holds the definitions those placements are of.
 */
export function definitionRequiredProblems(state: ProjectState, defs: ComponentDefinition[]): RequiredProblem[] {
  const out: RequiredProblem[] = [];
  // A placement shows its component as the set has it (a package's copy), else as the project does.
  state = { ...state, components: { ...state.components, ...Object.fromEntries(defs.map((d) => [d.id, d])) } };
  for (const def of defs) {
    if (hasRequiredProps(def)) out.push(...defaultProblems(def));
    for (const n of Object.values(def.tree?.nodes ?? {}))
      if (n?.kind === 'instance') out.push(...placementProblems(state, { kind: 'component', id: def.id }, n, def.name, false));
  }
  return out;
}
