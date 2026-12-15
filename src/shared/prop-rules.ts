/**
 * Property rules and conditional defaults (#4531, PropBase.rules and PropBase.conditionalDefaults): when a placement's
 * Content shows a field, when it must be filled in, and the default it shows without a value of its own, each decided
 * by another property's value or a variant axis's option.
 *
 * A condition reads what the placement shows: its own value, or the default it shows without one (itself perhaps a
 * conditional default, so conditions can chain; a cycle is refused). A variant axis reads the placement's choice, or
 * the axis default for a choice that names none of its options, as the generated site does. A value bound to
 * something known only where the site runs (the design's own property, its UI state, an entry's field) is UNKNOWN
 * unless the caller can resolve it: an unknown condition never hides a field, makes it required only as a "maybe"
 * (reported as a warning, never refused), and leaves the default to the generated site, which decides it as it runs.
 */
import type { BindingRef, ComponentDefinition, ConditionalDefault, InstanceNode, PropCondition, PropRule, PropSchema } from './types';
import { isBindingRef, PROP_RULE_EFFECTS } from './types';
import { choosesEntries, ENTRY_QUERY_PROPS } from './entry-feed';
import { isFormDefinition } from './form-contract';

/** A value a rule cannot decide where it is read: a binding whose value is known only on the site. */
export const UNKNOWN: unique symbol = Symbol('unknown');
type Unknown = typeof UNKNOWN;
/** True, false, or not known here. */
export type Tri = boolean | Unknown;

/** The property types that can have conditional defaults: settings, never content (#4531). */
export const CONDITIONAL_DEFAULT_TYPES: readonly PropSchema['type'][] = ['boolean', 'enum', 'number'];
/** The most rules, and the most conditional defaults, one property can have. */
export const MAX_PROP_RULES = 20;

type Def = Pick<ComponentDefinition, 'properties' | 'variantAxes'>;

export interface RuleInputs {
  /** The placement's own values, bindings included. */
  props: Record<string, unknown> | undefined;
  /** The placement's variant choices. */
  variants?: InstanceNode['variants'];
  /** A bound value's value where the caller knows it (a check's scope), or UNKNOWN (the default) where it does not. */
  resolve?: (ref: BindingRef) => unknown;
}

const own = <T>(map: Record<string, T> | undefined | null, key: string): T | undefined =>
  map && typeof map === 'object' && Object.hasOwn(map, key) ? map[key] : undefined;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const rulesOf = (s: PropSchema | undefined): PropRule[] => (s && Array.isArray(s.rules) ? s.rules.filter(isRecord) : []) as PropRule[];
const defaultsOf = (s: PropSchema | undefined): ConditionalDefault[] =>
  (s && Array.isArray(s.conditionalDefaults) ? s.conditionalDefaults.filter(isRecord) : []) as ConditionalDefault[];

/** Whether a property has any rule or conditional default, so a placement's evaluation is needed for it at all. */
export const hasPropRules = (s: PropSchema | undefined): boolean => rulesOf(s).length > 0 || defaultsOf(s).length > 0;
/** Whether any property of a definition has a rule or a conditional default. */
export const definitionHasPropRules = (def: Def | undefined): boolean =>
  !!def && isRecord(def.properties) && Object.values(def.properties).some((s) => isRecord(s) && hasPropRules(s as PropSchema));
/** Whether a property has conditional defaults. */
export const hasConditionalDefaults = (s: PropSchema | undefined): boolean => defaultsOf(s).length > 0;

/** What one placement's rules decide, worked out as asked and kept: each property's value once. */
export interface PropRuleState {
  /** What the placement shows for a property: its own value (a binding resolved, or UNKNOWN) or its default. */
  value(name: string): unknown;
  /** The default a property shows without a value of its own: the first conditional default that holds, or its own. */
  defaultOf(name: string): unknown;
  /** Which conditional default a property shows without a value of its own: its index, -1 for none, UNKNOWN. */
  defaultBranch(name: string): number | Unknown;
  /** Whether a condition holds. */
  holds(c: PropCondition): Tri;
  /** Whether the property's field shows: false only when its rules surely hide it. */
  visible(name: string): Tri;
  /** Whether a `required` rule makes the property required here (its `required` setting aside). */
  requiredByRule(name: string): Tri;
}

export function propRuleState(def: Def, inputs: RuleInputs): PropRuleState {
  const values = new Map<string, unknown>();
  const visiting = new Set<string>();
  const resolve = inputs.resolve ?? (() => UNKNOWN);
  const props = isRecord(inputs.props) ? inputs.props : {};
  const axisValue = (axis: string): unknown => {
    const a = own(def.variantAxes, axis);
    if (!isRecord(a) || !isRecord(a.options)) return UNKNOWN;
    const v = isRecord(inputs.variants) ? own(inputs.variants as Record<string, unknown>, axis) : undefined;
    const got = isBindingRef(v) ? resolve(v) : v;
    if (got === UNKNOWN) return UNKNOWN;
    // A choice that names none of the axis's options shows its default, as the generated site does.
    return typeof got === 'string' && Object.hasOwn(a.options, got) ? got : a.default;
  };
  const holds = (c: PropCondition): Tri => {
    if (!isRecord(c)) return false;
    const v = 'axis' in c ? axisValue(c.axis) : 'prop' in c ? value(c.prop) : undefined;
    return v === UNKNOWN ? UNKNOWN : v === c.equals;
  };
  const defaultBranch = (name: string): number | Unknown => {
    const list = defaultsOf(own(def.properties, name));
    for (const [i, d] of list.entries()) {
      const h = holds(d.when);
      if (h === UNKNOWN) return UNKNOWN;
      if (h) return i;
    }
    return -1;
  };
  const defaultOf = (name: string): unknown => {
    const s = own(def.properties, name);
    if (!s) return undefined;
    const at = defaultBranch(name);
    return at === UNKNOWN ? UNKNOWN : at < 0 ? s.default : defaultsOf(s)[at].value;
  };
  function value(name: string): unknown {
    if (values.has(name)) return values.get(name);
    // A property its own conditions read again (refused as a cycle) is known nowhere.
    if (visiting.has(name)) return UNKNOWN;
    visiting.add(name);
    let out: unknown;
    if (Object.hasOwn(props, name)) {
      const v = props[name];
      out = isBindingRef(v) ? resolve(v) : v;
      // A yes/no that is not true or false shows its default, as the site reads one.
      const s = own(def.properties, name);
      if (s?.type === 'boolean' && out !== UNKNOWN && typeof out !== 'boolean') out = defaultOf(name);
    } else out = defaultOf(name);
    visiting.delete(name);
    values.set(name, out);
    return out;
  }
  const visible = (name: string): Tri => {
    const rules = rulesOf(own(def.properties, name));
    let hide: Tri = false;
    let show: Tri = !rules.some((r) => r.effect === 'show');
    for (const r of rules) {
      if (r.effect !== 'hide' && r.effect !== 'show') continue;
      const h = holds(r.when);
      if (r.effect === 'hide') {
        if (h === true) return false;
        if (h === UNKNOWN) hide = UNKNOWN;
      } else if (h === true) show = true;
      else if (h === UNKNOWN && show !== true) show = UNKNOWN;
    }
    if (show === false) return false;
    return hide === UNKNOWN || show === UNKNOWN ? UNKNOWN : true;
  };
  const requiredByRule = (name: string): Tri => {
    let req: Tri = false;
    for (const r of rulesOf(own(def.properties, name))) {
      if (r.effect !== 'required') continue;
      const h = holds(r.when);
      if (h === true) {
        req = true;
        break;
      }
      if (h === UNKNOWN) req = UNKNOWN;
    }
    if (req === false) return false;
    const shown = visible(name);
    if (shown === false) return false;
    return req === true && shown === true ? true : UNKNOWN;
  };
  return { value, defaultOf, defaultBranch, holds, visible, requiredByRule };
}

/** The properties a placement's Content leaves out because their rules hide them. Each keeps its value. */
export function ruleHiddenProps(
  def: Def | undefined,
  props: Record<string, unknown> | undefined,
  variants: InstanceNode['variants']
): string[] {
  if (!def || !definitionHasPropRules(def)) return [];
  const st = propRuleState(def, { props, variants });
  return Object.keys(def.properties).filter((k) => rulesOf(def.properties[k]).length > 0 && st.visible(k) === false);
}

/**
 * The default a placement shows for a property without a value of its own: the first of its conditional defaults
 * that holds, or its own default, also when that cannot be known here (the site decides it as it runs).
 */
export function placementDefault(def: Def, name: string, inputs: RuleInputs): unknown {
  const s = own(def.properties, name);
  if (!s) return undefined;
  if (!hasConditionalDefaults(s)) return s.default;
  const v = propRuleState(def, inputs).defaultOf(name);
  return v === UNKNOWN ? s.default : v;
}

/**
 * What a placement holds for a property: its own value (a binding as it is stored) or the default it shows without
 * one (placementDefault). Where a reader used `props[name]` or the property's default.
 */
export function placementValue(
  def: Def,
  node: { props?: Record<string, unknown>; variants?: InstanceNode['variants'] },
  name: string,
  resolve?: RuleInputs['resolve']
): unknown {
  const props = node.props ?? {};
  if (Object.hasOwn(props, name)) return props[name];
  return placementDefault(def, name, { props, variants: node.variants, resolve });
}

/**
 * What a placement's Content shows of its property rules (#4531). `fallback`: what a field shows while the placement
 * has no value of its own (the default chosen for it, or its own where that is decided only as the site runs). `from`:
 * the condition, in words, of the conditional default that chose it. `varies`: the default is decided only as the site
 * runs. `schema`: the property's schema, required while one of its rules requires it here.
 */
export function placementRuleFields(
  def: Def,
  node: { props?: Record<string, unknown>; variants?: InstanceNode['variants'] }
): {
  fallback: (key: string) => unknown;
  from: (key: string) => string | undefined;
  varies: (key: string) => boolean;
  schema: <T extends PropSchema>(key: string, schema: T) => T;
} {
  const st = definitionHasPropRules(def) ? propRuleState(def, { props: node.props, variants: node.variants }) : null;
  const ruled = (key: string) => {
    const s = own(def.properties, key);
    return st && s && hasConditionalDefaults(s) ? s : undefined;
  };
  return {
    fallback: (key) => {
      const s = ruled(key);
      if (!s) return own(def.properties, key)?.default;
      const v = st!.defaultOf(key);
      return v === UNKNOWN ? s.default : v;
    },
    from: (key) => {
      const s = ruled(key);
      const at = s ? st!.defaultBranch(key) : -1;
      return s && typeof at === 'number' && at >= 0 ? conditionWords(def, defaultsOf(s)[at].when) : undefined;
    },
    varies: (key) => !!ruled(key) && st!.defaultBranch(key) === UNKNOWN,
    schema: (key, schema) => (st && !schema.required && st.requiredByRule(key) === true ? { ...schema, required: true } : schema)
  };
}

/** One thing a condition can test, as the condition builder offers it: a variant axis, or a choice or yes/no property. */
export interface RuleSource {
  /** `axis:{id}` or `prop:{name}`. */
  key: string;
  label: string;
  kind: 'axis' | 'prop';
  name: string;
  /** The values it can be tested for, each with its label. */
  values: Array<{ value: string | boolean; label: string }>;
}

/** The key of what a condition tests, as RuleSource.key. */
export const conditionKey = (c: PropCondition): string => ('axis' in c ? `axis:${c.axis}` : `prop:${c.prop}`);

/**
 * The first of `sources` a new rule or conditional default of `prop` can test without closing a circle (#4531): `make`
 * gives the property's rules and defaults with the new one testing a source. A condition reading a property that
 * already depends on this one would make one, which saving refuses.
 */
export function openSource(
  def: Def,
  prop: string,
  sources: RuleSource[],
  make: (src: RuleSource) => Pick<PropSchema, 'rules' | 'conditionalDefaults'>
): RuleSource | undefined {
  const schema = own(def.properties, prop);
  if (!schema) return sources[0];
  return sources.find(
    (src) => !ruleCycle({ ...def, properties: { ...def.properties, [prop]: { ...schema, ...make(src) } as PropSchema } })
  );
}

/** A condition on a source, testing for `value`. */
export const sourceCondition = (src: RuleSource, value: string | boolean): PropCondition =>
  src.kind === 'axis' ? { axis: src.name, equals: String(value) } : { prop: src.name, equals: value };

/**
 * What the rules and conditional defaults of property `self` can test: each variant axis, then each other choice or
 * yes/no property, in the definition's order.
 */
export function ruleSources(def: Def, self: string): RuleSource[] {
  const out: RuleSource[] = [];
  for (const [axis, a] of Object.entries(def.variantAxes ?? {})) {
    if (!isRecord(a) || !isRecord(a.options)) continue;
    const values = Object.entries(a.options).map(([id, o]) => ({ value: id, label: String((isRecord(o) && o.label) || id) }));
    if (values.length) out.push({ key: `axis:${axis}`, label: String(a.label || axis), kind: 'axis', name: axis, values });
  }
  for (const [name, s] of Object.entries(def.properties ?? {})) {
    if (name === self || !isRecord(s)) continue;
    if (s.type === 'boolean')
      out.push({
        key: `prop:${name}`,
        label: String(s.label || name),
        kind: 'prop',
        name,
        values: [
          { value: true, label: 'On' },
          { value: false, label: 'Off' }
        ]
      });
    else if (s.type === 'enum' && Array.isArray(s.options) && s.options.length)
      out.push({
        key: `prop:${name}`,
        label: String(s.label || name),
        kind: 'prop',
        name,
        values: s.options.filter(isRecord).map((o) => ({ value: String(o.value), label: String(o.label || o.value) }))
      });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** What a condition's value reads as: a choice's option label, on or off, a variant option's label. */
export function conditionValueWords(def: Def, c: PropCondition): string {
  if ('axis' in c) {
    const a = own(def.variantAxes, c.axis);
    const o = a && isRecord(a.options) ? own(a.options, c.equals) : undefined;
    return `“${(o?.label || c.equals).trim()}”`;
  }
  const s = own(def.properties, c.prop);
  if (s?.type === 'boolean' || typeof c.equals === 'boolean') return c.equals ? 'on' : 'off';
  const o = s?.type === 'enum' && Array.isArray(s.options) ? s.options.find((x) => x?.value === c.equals) : undefined;
  return `“${(o?.label || String(c.equals)).trim()}”`;
}

/** What a condition tests, in words: “Layout” is “Split”, “Show image” is on. */
export function conditionWords(def: Def, c: PropCondition): string {
  const name =
    'axis' in c ? (own(def.variantAxes, c.axis)?.label ?? c.axis) : 'prop' in c ? (own(def.properties, c.prop)?.label ?? c.prop) : '?';
  return `“${String(name).trim()}” is ${conditionValueWords(def, c)}`;
}

const EFFECT_WORDS: Record<PropRule['effect'], string> = { show: 'Shown only when', hide: 'Hidden when', required: 'Required when' };
/** A rule in words: Shown only when “Layout” is “Split”. */
export const ruleWords = (def: Def, r: PropRule) => `${EFFECT_WORDS[r.effect]} ${conditionWords(def, r.when)}`;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface PropRuleProblem {
  /** The property whose rule or default it is. */
  prop: string;
  /** Tells it apart from the property's other problems: `rule:{i}`, `default:{i}`, `required`, `cycle`. */
  site: string;
  message: string;
}

/** Why a condition's shape is wrong, or null: one property or one axis, and a value to compare with. */
export function conditionShapeProblem(c: unknown): string | null {
  if (!isRecord(c)) return 'its condition must name a property or a variant axis and the value it tests for';
  const byProp = Object.hasOwn(c, 'prop');
  const byAxis = Object.hasOwn(c, 'axis');
  if (byProp === byAxis) return 'its condition must name either one property (prop) or one variant axis (axis)';
  if (typeof (byProp ? c.prop : c.axis) !== 'string' || !String(byProp ? c.prop : c.axis).trim())
    return `its condition's ${byProp ? 'prop' : 'axis'} must be a name`;
  if (byAxis ? typeof c.equals !== 'string' : typeof c.equals !== 'string' && typeof c.equals !== 'boolean')
    return byAxis
      ? 'its condition must test for one of the axis’s option IDs (equals)'
      : 'its condition must test for an option value or true or false (equals)';
  for (const k of Object.keys(c))
    if (k !== 'prop' && k !== 'axis' && k !== 'equals') return `its condition has an unknown key "${k.slice(0, 40)}"`;
  return null;
}

/** Why a condition on property `self` of `def` names nothing it can test, or null. */
function conditionProblem(def: Def, self: string, c: PropCondition): string | null {
  const shape = conditionShapeProblem(c);
  if (shape) return shape;
  if ('axis' in c) {
    const a = own(def.variantAxes, c.axis);
    if (!a || !isRecord(a.options)) return `it tests the variant axis "${c.axis.slice(0, 60)}", which the component does not have`;
    if (!Object.hasOwn(a.options, c.equals))
      return `it tests for “${c.equals.slice(0, 60)}”, which is not an option of the “${a.label ?? c.axis}” variant axis`;
    return null;
  }
  if (c.prop === self) return 'it tests the property’s own value';
  const s = own(def.properties, c.prop);
  if (!s || !isRecord(s)) return `it tests "${c.prop.slice(0, 60)}", which is not one of the component’s properties`;
  if (s.type === 'boolean')
    return typeof c.equals === 'boolean' ? null : `it tests “${s.label}”, which is on or off, for “${String(c.equals).slice(0, 60)}”`;
  if (s.type === 'enum') {
    if (typeof c.equals !== 'string') return `it tests “${s.label}”, a choice, for ${c.equals ? 'on' : 'off'}`;
    const options = Array.isArray(s.options) ? s.options : [];
    return options.some((o) => o?.value === c.equals)
      ? null
      : `it tests for “${c.equals.slice(0, 60)}”, which is not an option of “${s.label}”`;
  }
  return `it tests “${s.label}”, which is not a choice or a yes/no property`;
}

/** Why a conditional default's value is not one the property can show, or null. */
export function conditionalValueProblem(s: PropSchema, v: unknown): string | null {
  switch (s.type) {
    case 'boolean':
      return typeof v === 'boolean' ? null : 'its value must be true or false';
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'its value must be a number';
      if (s.min !== undefined && v < s.min) return `its value is below the minimum, ${s.min}`;
      if (s.max !== undefined && v > s.max) return `its value is above the maximum, ${s.max}`;
      return null;
    case 'enum':
      return typeof v === 'string' && Array.isArray(s.options) && s.options.some((o) => o?.value === v)
        ? null
        : `its value must be one of the options of “${s.label}”`;
    default:
      return null;
  }
}

/** Types whose value is never empty, so a `required` rule would never ask anything of a placement. */
const NEVER_EMPTY = new Set(['boolean', 'number', 'token']);

/**
 * Every problem with a definition's property rules and conditional defaults: their shape, what each condition names (a
 * property of the component that is a choice or a yes/no, with one of its values, or a variant axis with one of its
 * options), conditional defaults only on settings with values they take, no rules on a list's or an object's fields,
 * and no cycle among the properties they read.
 */
export function propRuleProblems(def: Def & Partial<Pick<ComponentDefinition, 'componentId' | 'provenance'>>): PropRuleProblem[] {
  const out: PropRuleProblem[] = [];
  if (!isRecord(def.properties)) return out;
  const say = (prop: string, site: string, message: string) => out.push({ prop, site, message });
  // Settings SiteOrigin Studio reads itself, as it builds the site, keep one default: which entries a feed lists, and where a
  // form sends visitors' messages.
  const fixed = new Map<string, string>([
    ...ENTRY_QUERY_PROPS.filter((p) => choosesEntries(def.properties, p)).map((p): [string, string] => [
      p,
      'it chooses the entries the feed lists'
    ]),
    ...(isFormDefinition({ componentId: def.componentId ?? '', provenance: def.provenance })
      ? [['provider', 'it chooses where the form sends visitors’ messages'] as [string, string]]
      : [])
  ]);
  for (const [name, s] of Object.entries(def.properties)) {
    if (!isRecord(s)) continue;
    const label = `“${s.label ?? name}”`;
    const raw = s as unknown as Record<string, unknown>;
    if (raw.rules !== undefined) {
      if (!Array.isArray(raw.rules) || raw.rules.length > MAX_PROP_RULES)
        say(name, 'rules', `${label}: its rules must be a list of at most ${MAX_PROP_RULES}.`);
      else
        for (const [i, r] of (raw.rules as unknown[]).entries()) {
          const rule = r as PropRule;
          const problem = !isRecord(r)
            ? 'a rule must have an effect and a condition'
            : !(PROP_RULE_EFFECTS as readonly unknown[]).includes(rule.effect)
              ? 'a rule’s effect must be show, hide or required'
              : rule.effect === 'required' && NEVER_EMPTY.has(s.type)
                ? 'a required rule asks nothing of a property that always has a value'
                : conditionProblem(def, name, rule.when);
          if (problem) say(name, `rule:${i}`, `${label}: rule ${i + 1}: ${problem}.`);
        }
      if (s.required && rulesOf(s).some((r) => r.effect === 'show' || r.effect === 'hide'))
        say(
          name,
          'required',
          `${label} is required on every placement, so it is always shown: use a rule that makes it required instead of hiding it.`
        );
    }
    if (raw.conditionalDefaults !== undefined) {
      if (!(CONDITIONAL_DEFAULT_TYPES as readonly string[]).includes(s.type))
        say(name, 'defaults', `${label}: only a yes/no, a choice or a number property has conditional defaults.`);
      else if (fixed.has(name) && Array.isArray(raw.conditionalDefaults) && raw.conditionalDefaults.length)
        say(name, 'defaults', `${label}: ${fixed.get(name)}, so its default can’t follow a choice.`);
      else if (!Array.isArray(raw.conditionalDefaults) || raw.conditionalDefaults.length > MAX_PROP_RULES)
        say(name, 'defaults', `${label}: its conditional defaults must be a list of at most ${MAX_PROP_RULES}.`);
      else
        for (const [i, d] of (raw.conditionalDefaults as unknown[]).entries()) {
          const problem = !isRecord(d)
            ? 'a conditional default must have a condition and a value'
            : (conditionProblem(def, name, d.when as PropCondition) ?? conditionalValueProblem(s, d.value));
          if (problem) say(name, `default:${i}`, `${label}: conditional default ${i + 1}: ${problem}.`);
        }
    }
    // A list's or an object's fields: a rule there would need a condition read on the same item.
    if ((s.type === 'list' || s.type === 'object') && isRecord(s.fields))
      for (const [f, fs] of Object.entries(s.fields))
        if (isRecord(fs) && (fs.rules !== undefined || fs.conditionalDefaults !== undefined))
          say(name, `field:${f}`, `${label}: its field “${fs.label ?? f}” has rules or conditional defaults, which only a property has.`);
  }
  const cycle = ruleCycle(def);
  if (cycle)
    say(
      cycle[0],
      'cycle',
      cycle.length === 2
        ? `“${labelOf(def, cycle[0])}” depends on its own value.`
        : `“${labelOf(def, cycle[0])}” depends on “${labelOf(def, cycle[1])}”${cycle
            .slice(2)
            .map((p) => `, which depends on “${labelOf(def, p)}”`)
            .join('')}: a property’s rules and defaults can’t depend on each other in a circle.`
    );
  return out;
}

const labelOf = (def: Def, prop: string) => own(def.properties, prop)?.label ?? prop;

/** The properties each property's rules and conditional defaults read. */
export function ruleDependencies(def: Def): Map<string, string[]> {
  const deps = new Map<string, string[]>();
  for (const [name, s] of Object.entries(def.properties ?? {})) {
    if (!isRecord(s)) continue;
    const reads = [...rulesOf(s).map((r) => r.when), ...defaultsOf(s).map((d) => d.when)]
      .filter((c): c is { prop: string; equals: string | boolean } => isRecord(c) && typeof (c as { prop?: unknown }).prop === 'string')
      .map((c) => c.prop)
      .filter((p) => !!own(def.properties, p));
    if (reads.length) deps.set(name, [...new Set(reads)]);
  }
  return deps;
}

/** A cycle among the properties rules and defaults read, as the path that closes it (first and last the same), or null. */
export function ruleCycle(def: Def): string[] | null {
  const deps = ruleDependencies(def);
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (p: string): string[] | null => {
    if (state.get(p) === 'done') return null;
    if (state.get(p) === 'open') return [...path.slice(path.indexOf(p)), p];
    state.set(p, 'open');
    path.push(p);
    for (const q of deps.get(p) ?? []) {
      const found = visit(q);
      if (found) return found;
    }
    path.pop();
    state.set(p, 'done');
    return null;
  };
  for (const p of deps.keys()) {
    const found = visit(p);
    if (found) return found;
  }
  return null;
}

/**
 * The properties whose rules or conditional defaults read `target`: a property, or a variant axis (with `option`, only
 * those testing for that option). What a removal of it would leave naming nothing.
 */
export function ruleReaders(def: Def, target: { prop: string } | { axis: string; option?: string }): string[] {
  const reads = (c: unknown) =>
    isRecord(c) &&
    ('prop' in target ? c.prop === target.prop : c.axis === target.axis && (target.option === undefined || c.equals === target.option));
  return Object.entries(def.properties ?? {})
    .filter(([, s]) => isRecord(s) && [...rulesOf(s).map((r) => r.when), ...defaultsOf(s).map((d) => d.when)].some(reads))
    .map(([k]) => k);
}

/**
 * Properties with their rules and conditional defaults following properties that were renamed (a code component's
 * manifest saved with renames), so a condition keeps testing the property it named.
 */
export function renameRuleRefs<T extends Record<string, unknown>>(properties: T, renames: ReadonlyArray<{ from: string; to: string }>): T {
  if (!renames.length) return properties;
  const to = new Map(renames.map((r) => [r.from, r.to]));
  const move = (c: unknown) => (isRecord(c) && typeof c.prop === 'string' && to.has(c.prop) ? { ...c, prop: to.get(c.prop) } : c);
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(properties)) {
    if (!isRecord(s) || (!Array.isArray(s.rules) && !Array.isArray(s.conditionalDefaults))) {
      out[k] = s;
      continue;
    }
    out[k] = {
      ...s,
      ...(Array.isArray(s.rules) ? { rules: s.rules.map((r) => (isRecord(r) ? { ...r, when: move(r.when) } : r)) } : {}),
      ...(Array.isArray(s.conditionalDefaults)
        ? { conditionalDefaults: s.conditionalDefaults.map((d) => (isRecord(d) ? { ...d, when: move(d.when) } : d)) }
        : {})
    };
  }
  return out as T;
}
