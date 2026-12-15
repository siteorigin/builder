/**
 * Part variables and the canvas handles bound to them (docs/themes.md, "Part variables" and "Handles"). A code
 * component's part may declare layout values its own stylesheet reads (`PartDef.variables`), each a number with bounds
 * and steps: a value only the component understands, such as how many of twelve columns its copy takes beside its
 * picture. Each has a stable ID (`copyShare`) and the CSS custom property it is written as (`css: "--hero-split"`), which
 * a later release may rename without touching what is saved. A placement sets one like any style of the part, by scope,
 * in its overrides for the part, under `var:<id>`, and the generator writes it into the part's override class under its
 * CSS name (`--hero-split: 6`); the component's CSS turns it into layout. A top-level `handles` list binds a canvas
 * control to a variable: a `split` is the divider between two parts side by side, an `edge` one side of a part's box.
 * Either may name the variant options it belongs to (`variants`, VariantMatch), and is offered only on a placement
 * showing them; what a placement holds for it is kept meanwhile, and written as ever (the layout's CSS decides whether
 * it reads it). Validated where a release loads (main/packs/loader.ts) and a package is imported
 * (engine/component-package.ts), and where a value is written (engine/apply-nodes.ts).
 */
import { isBindingRef, parseStyleScopeKey } from './types';
import type {
  ComponentDefinition,
  ComponentHandle,
  EdgeHandle,
  InstanceNode,
  PartDef,
  PartVariable,
  ResponsiveStyles,
  SplitHandle,
  VariantMatch
} from './types';

/** A variable's ID: named for its meaning in the component, camelCase, unique among the component's parts. */
export const VARIABLE_ID_RE = /^[a-z][a-zA-Z0-9]{0,47}$/;
/**
 * A variable's CSS name: a custom property of the component's own, never the theme contract's (`--so-*`) or the
 * SiteOrigin Studio's private ones (`--_*`).
 */
export const VARIABLE_CSS_RE = /^--(?!so-)[a-z][a-z0-9-]{1,47}$/;
const KEY_PREFIX = 'var:';

/** The key a placement stores a variable's value under, beside the part's styles: `var:<id>`. */
export const variableKey = (id: string): string => `${KEY_PREFIX}${id}`;
/** Whether a style key is a part variable's (`var:<id>`) rather than a style property's. */
export const isVariableKey = (key: string): boolean => key.startsWith(KEY_PREFIX) && VARIABLE_ID_RE.test(key.slice(KEY_PREFIX.length));
/** Whether a name is a CSS custom property a variable may be written as. */
export const isVariableCss = (name: string): boolean => VARIABLE_CSS_RE.test(name);
/**
 * Whether a style key is meant as a variable at all: a `var:` key or a custom property, well formed or not. Only a
 * declared `var:<id>` on a code part's override is ever written; every other such key writes nothing.
 */
export const isVariableStyleKey = (key: string): boolean => key.startsWith(KEY_PREFIX) || key.startsWith('--');

/** The most variables one part declares, and one component's handles. */
const MAX_VARIABLES = 8;
const MAX_HANDLES = 8;
const MAX_PRESETS = 12;
/** The share count a split may divide its parts by: a grid of 2 to 24 columns. */
export const SPLIT_OF = { least: 2, most: 24 } as const;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** How many decimal places `n` is written with (none for a whole number), as JSON carries it. */
function decimals(n: number): number {
  const [digits, exp] = String(n).split('e');
  const places = (digits.split('.')[1] ?? '').length - Number(exp ?? 0);
  return Math.max(0, places);
}

/** What reading a declaration needs of its component: its kind, its parts, and the variant axes it may name. */
type Declaring = Pick<ComponentDefinition, 'kind' | 'parts' | 'variantAxes'>;

/**
 * Whether a placement choosing `chosen` shows what `match` names (VariantMatch): on every axis it names, one of the
 * options it lists. An axis's choice is the placement's own where that is one of its options, else its default; a
 * choice the editor can't know (bound to a property or a UI state, or on a code placement an option the component no
 * longer has, for which the site passes nothing and the code's own fallback shows) holds only where every option of
 * the axis is listed, so nothing is offered that might do nothing. No match: every placement.
 */
export function variantsMatch(
  def: Pick<ComponentDefinition, 'kind' | 'variantAxes'> | undefined,
  match: VariantMatch | undefined,
  chosen: InstanceNode['variants'] | undefined
): boolean {
  if (match === undefined) return true;
  if (!plain(match)) return false;
  const axes = def?.variantAxes;
  return Object.entries(match).every(([axisId, listed]) => {
    const axis = axes && Object.hasOwn(axes, axisId) ? axes[axisId] : undefined;
    if (!plain(axis) || !plain(axis.options) || !Array.isArray(listed)) return false;
    const options = Object.keys(axis.options);
    // One naming an option the component no longer has (a hand edit, which Project health reports) is offered nowhere.
    if (listed.some((o) => typeof o !== 'string' || !Object.hasOwn(axis.options, o))) return false;
    const own = chosen && Object.hasOwn(chosen, axisId) ? chosen[axisId] : undefined;
    const unknown = isBindingRef(own) || (def?.kind === 'code' && typeof own === 'string' && !Object.hasOwn(axis.options, own));
    if (unknown) return options.every((o) => listed.includes(o));
    // A default naming none of the options is its first, as the site and the Inspector read it (variants.ts axesOf).
    const fallback = typeof axis.default === 'string' && Object.hasOwn(axis.options, axis.default) ? axis.default : options[0];
    const shows = typeof own === 'string' && Object.hasOwn(axis.options, own) ? own : fallback;
    return listed.includes(shows);
  });
}

/** Why `match`, a declaration's `variants`, is not a record of axes each listing options once, or null. */
function variantsShapeProblem(match: unknown): string | null {
  if (match === undefined) return null;
  if (!plain(match)) return 'has "variants" that is not a record of variant axes, each listing its options';
  for (const [axisId, listed] of Object.entries(match)) {
    const shown = axisId.slice(0, 60);
    if (!Array.isArray(listed) || !listed.length || listed.some((o) => typeof o !== 'string'))
      return `lists no options of its "${shown}" axis; "variants" maps each axis to a list of its option IDs`;
    if (new Set(listed).size !== listed.length) return `lists an option of its "${shown}" axis twice`;
  }
  return null;
}

/**
 * Why `match`, a declaration's `variants`, is not one `def` can hold: misshapen, or naming an axis or an option it does
 * not have. Such a declaration is refused where a release loads, a package is imported and a component is edited, and
 * Project health reports one a project holds; read, it is still a declaration, offered nowhere it names nothing.
 */
function variantsProblem(def: Pick<ComponentDefinition, 'variantAxes'>, match: unknown): string | null {
  const shape = variantsShapeProblem(match);
  if (shape || match === undefined) return shape;
  for (const [axisId, listed] of Object.entries(match as VariantMatch)) {
    const shown = axisId.slice(0, 60);
    const axis = def.variantAxes && Object.hasOwn(def.variantAxes, axisId) ? def.variantAxes[axisId] : undefined;
    if (!plain(axis) || !plain(axis.options)) return `names the variant axis "${shown}", which the component does not have`;
    const missing = listed.find((o) => !Object.hasOwn(axis.options, o));
    if (missing !== undefined) return `names the ${shown} "${String(missing).slice(0, 60)}", which the component does not have`;
  }
  return null;
}

/** A variable's step: 1 when it names none. */
export const variableStep = (v: Pick<PartVariable, 'step'>): number => (finite(v.step) && v.step > 0 ? v.step : 1);

/** Whether `value` is `min` plus a whole number of the variable's steps (to a millionth of a step). */
export function onStep(v: Pick<PartVariable, 'min' | 'step'>, value: number): boolean {
  const n = (value - v.min) / variableStep(v);
  return Math.abs(n - Math.round(n)) < 1e-6;
}

/** The nearest value a variable takes to `value`: on a step, within its bounds. */
export function snapVariable(v: Pick<PartVariable, 'min' | 'max' | 'step'>, value: number): number {
  const step = variableStep(v);
  const n = Math.round((Math.min(v.max, Math.max(v.min, finite(value) ? value : v.min)) - v.min) / step);
  // Kept to the precision of its steps and of where they start, so 0.1 steps never write 0.30000000000000004 and a
  // value the variable takes always snaps to itself.
  const places = Math.min(20, Math.max(decimals(step), decimals(v.min)));
  const at = Number((v.min + n * step).toFixed(places));
  return at > v.max ? Number((at - step).toFixed(places)) : at;
}

/** Why `value` is not one a variable takes, or null when it is. */
export function variableValueProblem(v: PartVariable, value: unknown): string | null {
  const what = v.label;
  if (!finite(value)) return `${what} takes a number from ${v.min} to ${v.max}.`;
  if (value < v.min || value > v.max) return `${what} takes a number from ${v.min} to ${v.max}; ${value} is outside that.`;
  if (!onStep(v, value)) return `${what} goes in steps of ${variableStep(v)} from ${v.min}; ${value} is between two of them.`;
  return null;
}

/**
 * The variable stored under `key` (`var:<id>`) that part `partId` of `def` declares, if it does, and in a form this app
 * reads: a declaration a hand-edited project or an imported package holds that is not one counts as none (as does any
 * on a component that is not code), so nothing writes, offers or draws it.
 */
export function partVariable(def: Declaring | undefined, partId: string, key: string): PartVariable | undefined {
  if (!isVariableKey(key) || !def) return undefined;
  const id = key.slice(KEY_PREFIX.length);
  const part = def.kind === 'code' && Object.hasOwn(def.parts, partId) ? def.parts[partId] : undefined;
  const vars = part?.variables;
  const v = vars && plain(vars) && Object.hasOwn(vars, id) ? vars[id] : undefined;
  return v !== undefined && !variableProblem(v) ? v : undefined;
}

/**
 * `rs`, a placement's styles for part `partId` (or one item's), as the site writes them: each variable the part
 * declares, at rest and with a value it takes, under its CSS name, and no other. One a pattern, a swap or a theme switch
 * leaves behind (which Project health reports, so it can be cleared) changes nothing on the page. `rs` itself when it
 * sets no variable; nothing for a hand-edited part's styles that are not a record.
 */
export function liveVariables(
  def: Declaring | undefined,
  partId: string,
  rs: ResponsiveStyles | null | undefined
): ResponsiveStyles | undefined {
  if (!plain(rs)) return undefined;
  let out: ResponsiveStyles | null = null;
  for (const [key, scope] of Object.entries(rs)) {
    if (!plain(scope) || !Object.keys(scope).some(isVariableStyleKey)) continue;
    const resting = !parseStyleScopeKey(key)?.state;
    const kept: Record<string, unknown> = {};
    for (const [k, value] of Object.entries(scope)) {
      if (!isVariableStyleKey(k)) {
        kept[k] = value;
        continue;
      }
      // A CSS name is never a stored key: only a declared ID says what may be written under one.
      const v = partVariable(def, partId, k);
      if (v && resting && variableValueProblem(v, value) === null) kept[v.css] = value;
    }
    out ??= { ...rs };
    (out as Record<string, unknown>)[key] = kept;
  }
  return out ?? rs;
}

/**
 * `rs`, the styles a placement of `from` sets on part `partId` (or one item's), as they carry to a placement of `to`
 * there (a section swap): each variable only where `to` is the same component (by its contract, `componentId`) and its
 * part declares the same ID and takes the value, at rest; every style besides. `dropped` names each variable left
 * behind, by the label `from` gives it, once.
 */
export function carriedVariables(
  from: (Declaring & Pick<ComponentDefinition, 'componentId'>) | undefined,
  to: (Declaring & Pick<ComponentDefinition, 'componentId'>) | undefined,
  partId: string,
  rs: ResponsiveStyles
): { styles: ResponsiveStyles; dropped: string[] } {
  if (!plain(rs)) return { styles: rs, dropped: [] };
  const same = !!from && !!to && from.componentId === to.componentId;
  const dropped = new Set<string>();
  const styles = Object.fromEntries(
    Object.entries(rs).map(([key, scope]) => {
      if (!plain(scope) || !Object.keys(scope).some(isVariableStyleKey)) return [key, scope];
      const resting = !parseStyleScopeKey(key)?.state;
      return [
        key,
        Object.fromEntries(
          Object.entries(scope).filter(([k, value]) => {
            if (!isVariableStyleKey(k)) return true;
            const v = same ? partVariable(to, partId, k) : undefined;
            if (v && resting && variableValueProblem(v, value) === null) return true;
            dropped.add(partVariable(from, partId, k)?.label ?? k);
            return false;
          })
        )
      ];
    })
  ) as ResponsiveStyles;
  return { styles, dropped: [...dropped] };
}

/**
 * `rs` without any part variable: what every rule but a code part's own override writes (an element's styles, a
 * design's options), where no declaration says what a variable may be. `rs` itself when it sets none.
 */
export function withoutVariables(rs: ResponsiveStyles | null | undefined): ResponsiveStyles | undefined {
  if (!plain(rs)) return undefined;
  let out: ResponsiveStyles | null = null;
  for (const [key, scope] of Object.entries(rs)) {
    if (!plain(scope) || !Object.keys(scope).some(isVariableStyleKey)) continue;
    out ??= { ...rs };
    (out as Record<string, unknown>)[key] = Object.fromEntries(Object.entries(scope).filter(([k]) => !isVariableStyleKey(k)));
  }
  return out ?? rs;
}

/**
 * The variables a part declares, in their order, each under its key (`var:<id>`) as partVariable reads it: every one,
 * whatever the variant options it belongs to (see offeredVariables for those a placement offers).
 */
export function partVariables(def: Declaring | undefined, partId: string): Array<[string, PartVariable]> {
  const part = def?.kind === 'code' && Object.hasOwn(def.parts, partId) ? def.parts[partId] : undefined;
  if (!part?.variables || !plain(part.variables)) return [];
  return Object.keys(part.variables).flatMap((id) => {
    const key = variableKey(id);
    const v = partVariable(def, partId, key);
    return v ? [[key, v] as [string, PartVariable]] : [];
  });
}

/**
 * The variables part `partId` offers a placement choosing `chosen`: those that belong to the variant options it shows
 * (variantsMatch). One that does not keeps its value, which comes back with the options.
 */
export function offeredVariables(
  def: Declaring | undefined,
  partId: string,
  chosen: InstanceNode['variants'] | undefined
): Array<[string, PartVariable]> {
  return partVariables(def, partId).filter(([, v]) => variantsMatch(def, v.variants, chosen));
}

/**
 * Every variable `def`'s parts declare, by part and then by key (`var:<id>`), as the assistant reads them: what each is,
 * its bounds, steps and default, and its presets. Undefined where none does.
 */
export function declaredVariables(
  def: Declaring | undefined
): Record<string, Record<string, Omit<PartVariable, 'css' | 'kind'>>> | undefined {
  const out: Record<string, Record<string, Omit<PartVariable, 'css' | 'kind'>>> = {};
  for (const partId of Object.keys(def?.parts ?? {})) {
    const vars = partVariables(def, partId);
    if (!vars.length) continue;
    out[partId] = Object.fromEntries(
      vars.map(([key, v]) => [
        key,
        {
          label: v.label,
          ...(v.description ? { description: v.description } : {}),
          min: v.min,
          max: v.max,
          step: variableStep(v),
          default: v.default,
          ...(v.presets?.length ? { presets: v.presets } : {}),
          ...(v.variants ? { variants: v.variants } : {})
        }
      ])
    );
  }
  return Object.keys(out).length ? out : undefined;
}

/** Why one declared variable is not one this app reads, or null. */
function variableProblem(v: unknown): string | null {
  if (!plain(v)) return 'is not a declaration';
  if (typeof v.css !== 'string' || !VARIABLE_CSS_RE.test(v.css))
    return `has the CSS name ${JSON.stringify(v.css)?.slice(0, 62)}; "css" is a custom property of the component's own: -- then a lower-case letter and up to 47 lower-case letters, digits and hyphens, never --so-`;
  if (v.kind !== 'number') return `is of kind ${JSON.stringify(v.kind)?.slice(0, 20)}; a variable is a "number"`;
  const known = ['css', 'kind', 'label', 'description', 'min', 'max', 'step', 'default', 'presets', 'variants'];
  const extra = Object.keys(v).find((k) => !known.includes(k));
  if (extra) return `has "${extra.slice(0, 30)}", which a variable does not take`;
  if (!text(v.label, 60)) return 'has no label (up to 60 characters)';
  if (v.description !== undefined && !text(v.description, 300)) return 'has a description that is empty or longer than 300 characters';
  if (!finite(v.min) || !finite(v.max) || v.min >= v.max) return 'needs a min below its max';
  if (v.step !== undefined && !(finite(v.step) && v.step > 0)) return 'has a step that is not a positive number';
  const spec = v as unknown as PartVariable;
  if (!finite(v.default) || v.default < v.min || v.default > v.max || !onStep(spec, v.default))
    return `has a default that is not one of its values (from ${v.min} to ${v.max}, in steps of ${variableStep(spec)})`;
  if (v.presets !== undefined) {
    if (!Array.isArray(v.presets) || v.presets.length > MAX_PRESETS) return `has presets that are not a list of at most ${MAX_PRESETS}`;
    const seen = new Set<number>();
    for (const p of v.presets) {
      if (!plain(p) || !text(p.label, 60) || Object.keys(p).some((k) => k !== 'value' && k !== 'label'))
        return 'has a preset without a label (up to 60 characters), or with something besides its value and label';
      if (variableValueProblem(spec, p.value)) return `has a preset, “${String(p.label).slice(0, 60)}”, that is not one of its values`;
      if (seen.has(p.value as number)) return `has two presets for ${String(p.value)}`;
      seen.add(p.value as number);
    }
  }
  return variantsShapeProblem(v.variants);
}

/**
 * Why the variables `def`'s parts declare are not ones this app reads: each under an ID used once in the component,
 * written as a CSS custom property of the component's own that no other of its variables is written as, on a code
 * component (a managed design has no stylesheet to read them).
 */
export function partVariablesProblems(def: Declaring): string[] {
  const out: string[] = [];
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  for (const [partId, part] of Object.entries(def.parts) as Array<[string, PartDef & { variables?: unknown }]>) {
    const vars = part?.variables;
    if (vars === undefined) continue;
    const where = `part "${partId.slice(0, 60)}"`;
    if (def.kind !== 'code') {
      out.push(`${where} declares variables, which only a code component's stylesheet reads.`);
      continue;
    }
    if (!plain(vars) || Object.keys(vars).length > MAX_VARIABLES) {
      out.push(`${where}: variables must be a record of at most ${MAX_VARIABLES}, keyed by variable ID.`);
      continue;
    }
    for (const [id, v] of Object.entries(vars)) {
      const shown = id.slice(0, 60);
      if (!VARIABLE_ID_RE.test(id)) {
        out.push(
          `${where}: “${shown}” is not a variable ID this app takes: a lower-case letter, then up to 47 letters and digits (copyShare).`
        );
        continue;
      }
      const other = ids.get(id);
      if (other !== undefined) out.push(`${where} declares the variable ${shown}, which part "${other.slice(0, 60)}" declares too.`);
      ids.set(id, partId);
      const problem = variableProblem(v) ?? variantsProblem(def, (v as PartVariable).variants);
      if (problem) {
        out.push(`${where}: the variable ${shown} ${problem}.`);
        continue;
      }
      const css = (v as PartVariable).css;
      const twin = names.get(css);
      if (twin !== undefined) out.push(`${where}: the variable ${shown} is written as ${css}, as the variable ${twin} is.`);
      names.set(css, shown);
    }
  }
  return out;
}

type HandleDef = Declaring;
// A part a hand edit left damaged (not a record) is none a handle can name.
const hasPart = (def: HandleDef, id: unknown): id is string =>
  typeof id === 'string' && Object.hasOwn(def.parts, id) && plain(def.parts[id]);

/**
 * Why a handle's binding is not one this app can draw: its `part` a named part shown once that declares its
 * `variable`, which no earlier handle that holds binds, and the variant options it belongs to ones some placement
 * shows along with its variable's. Else its variable, for the kind's own checks.
 */
function bindingProblem(
  def: HandleDef,
  h: Record<string, unknown>,
  known: string[],
  kind: string,
  bound: Map<string, number>
): string | PartVariable {
  const extra = Object.keys(h).find((k) => !known.includes(k));
  if (extra) return `has "${extra.slice(0, 30)}", which ${kind} does not take`;
  if (!text(h.label, 60)) return 'has no label (up to 60 characters)';
  if (!hasPart(def, h.part)) return `names the part ${JSON.stringify(h.part)?.slice(0, 62)}, which the component does not have`;
  // The canvas shows a drag on a named part's own elements; the root's are the placement's, which it cannot single out.
  if (h.part === 'root') return 'sets its variable on the root part; declare it on a part the component names';
  if (typeof h.variable !== 'string') return 'names no variable';
  const v = partVariable(def, h.part, variableKey(h.variable));
  if (!v) return `binds ${h.variable.slice(0, 60)}, which part "${h.part}" does not declare`;
  if (def.parts[h.part].list !== undefined) return `sets ${h.variable} on part "${h.part}", which is repeated for each item of a list`;
  const was = bound.get(h.variable);
  if (was !== undefined) return `binds ${h.variable}, which handle ${was + 1} binds too`;
  const variants = variantsProblem(def, h.variants);
  if (variants) return variants;
  // Drawn only where both its own options and its variable's hold: some placement must show both.
  const apart = Object.keys(h.variants ?? {}).find((axis) => {
    const mine = (h.variants as VariantMatch)[axis];
    const its = v.variants && Object.hasOwn(v.variants, axis) ? v.variants[axis] : undefined;
    return its !== undefined && !mine.some((o) => its.includes(o));
  });
  if (apart !== undefined)
    return `belongs to ${apart} options that ${h.variable} does not, so no placement would show it; list some its variable does`;
  return v;
}

const COLUMN_PLACERS = ['columnSpan', 'columnStart'];

/** Why one split handle is not one this app can draw, or null. */
function splitProblem(def: HandleDef, h: Record<string, unknown>, bound: Map<string, number>): string | null {
  const v = bindingProblem(def, h, ['kind', 'label', 'part', 'variable', 'between', 'of', 'sizing', 'variants'], 'a split', bound);
  if (typeof v === 'string') return v;
  if (!Number.isInteger(h.of) || (h.of as number) < SPLIT_OF.least || (h.of as number) > SPLIT_OF.most)
    return `divides by ${JSON.stringify(h.of)?.slice(0, 20)}; "of" is a whole number from ${SPLIT_OF.least} to ${SPLIT_OF.most}`;
  if (h.sizing !== 'tracks' && h.sizing !== 'space')
    return `sizes by ${JSON.stringify(h.sizing)?.slice(0, 20)}; "sizing" is "tracks" (a grid's tracks) or "space" (the row after its gap)`;
  const of = h.of as number;
  if (variableStep(v) !== 1 || !Number.isInteger(v.min) || !Number.isInteger(v.max))
    return `binds ${h.variable as string}, which goes in steps of ${variableStep(v)} from ${v.min} to ${v.max}; a split's shares are whole`;
  if (v.min < 1 || v.max > of - 1) return `binds ${h.variable as string}, from ${v.min} to ${v.max}; a split of ${of} takes 1 to ${of - 1}`;
  const between = h.between;
  if (
    !Array.isArray(between) ||
    between.length !== 2 ||
    !hasPart(def, between[0]) ||
    !hasPart(def, between[1]) ||
    between[0] === between[1]
  )
    return 'needs "between": two different parts of the component';
  for (const id of between as string[]) {
    if (id === 'root') return 'splits the root part, which holds the others';
    const part = def.parts[id];
    const placed = Array.isArray(part.styleControls) ? part.styleControls.find((c) => COLUMN_PLACERS.includes(c)) : undefined;
    if (placed) return `splits part "${id}", which declares ${placed}: the two would fight over its columns`;
  }
  // Two parts shown once, or two shown for each item of the same list: the divider stands in one item's row, and its
  // variable, on a part outside the list, gives every row the same proportion.
  const [a, b] = between as [string, string];
  const [listA, listB] = [def.parts[a].list, def.parts[b].list];
  const rule = 'a split is between two parts shown once, or two repeated for each item of the same list';
  if (listA === listB) {
    if (listA === undefined) return null;
    // The list they repeat for is one of the component's list properties, where it declares them.
    const props = (def as { properties?: unknown }).properties;
    const prop = plain(props) && typeof listA === 'string' && Object.hasOwn(props, listA) ? props[listA] : undefined;
    if (typeof listA !== 'string' || (plain(props) && !(plain(prop) && prop.type === 'list')))
      return `splits parts "${a}" and "${b}", repeated for ${JSON.stringify(listA)?.slice(0, 62)}, which is not one of the component's list properties`;
    return null;
  }
  if (listA === undefined || listB === undefined) {
    const [repeated, once] = listA === undefined ? [b, a] : [a, b];
    return `splits part "${repeated}", which is repeated for each item of a list, from part "${once}", which is shown once; ${rule}`;
  }
  return `splits parts "${a}" and "${b}", which are repeated for the items of different lists; ${rule}`;
}

/** The list a split's two parts are each shown once per item of, or undefined for a split of two parts shown once. */
export function splitList(def: Pick<ComponentDefinition, 'parts'>, h: Pick<SplitHandle, 'between'>): string | undefined {
  const list = Object.hasOwn(def.parts, h.between[0]) ? def.parts[h.between[0]].list : undefined;
  return typeof list === 'string' ? list : undefined;
}

/** The way a drag across each side makes it larger, by the side's axis. */
const EDGE_GROWS: Record<EdgeHandle['edge'], readonly string[]> = {
  top: ['up', 'down'],
  bottom: ['up', 'down'],
  left: ['left', 'right'],
  right: ['left', 'right']
};

/** Why one edge handle is not one this app can draw, or null. */
function edgeProblem(def: HandleDef, h: Record<string, unknown>, bound: Map<string, number>): string | null {
  const v = bindingProblem(def, h, ['kind', 'label', 'part', 'variable', 'edgePart', 'edge', 'grows', 'variants'], 'an edge', bound);
  if (typeof v === 'string') return v;
  if (h.edgePart !== undefined) {
    if (!hasPart(def, h.edgePart))
      return `drags a side of the part ${JSON.stringify(h.edgePart)?.slice(0, 62)}, which the component does not have`;
    if (h.edgePart === 'root') return 'drags a side of the root part; name a part the component holds';
    if (def.parts[h.edgePart].list !== undefined)
      return `drags a side of part "${h.edgePart}", which is repeated for each item of a list; an edge is a part shown once`;
  }
  if (typeof h.edge !== 'string' || !Object.hasOwn(EDGE_GROWS, h.edge))
    return `drags the side ${JSON.stringify(h.edge)?.slice(0, 20)}; "edge" is "top", "bottom", "left" or "right"`;
  const ways = EDGE_GROWS[h.edge as EdgeHandle['edge']];
  if (typeof h.grows !== 'string' || !ways.includes(h.grows))
    return `grows ${JSON.stringify(h.grows)?.slice(0, 20)}; a drag across its ${h.edge} side grows "${ways[0]}" or "${ways[1]}"`;
  return null;
}

/** Why `def`'s handles are not ones this app can draw: each bound to a variable its parts declare, once. */
export function handlesProblems(def: Declaring & { handles?: unknown }): string[] {
  const list = def.handles;
  if (list === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares handles: they are bound to its parts’ variables.'];
  if (!Array.isArray(list) || list.length > MAX_HANDLES) return [`handles must be a list of at most ${MAX_HANDLES}.`];
  const out: string[] = [];
  const bound = new Map<string, number>();
  list.forEach((h: unknown, i) => {
    const where = `handle ${i + 1}`;
    if (!plain(h)) return void out.push(`${where} is not a declaration.`);
    if (h.kind !== 'split' && h.kind !== 'edge')
      return void out.push(`${where} is of kind ${JSON.stringify(h.kind)?.slice(0, 20)}; a handle is a "split" or an "edge".`);
    const problem = h.kind === 'split' ? splitProblem(def, h, bound) : edgeProblem(def, h, bound);
    // A variable is claimed by a handle that holds: one refused for its own reasons leaves it to the next.
    if (!problem) bound.set(h.variable as string, i);
    if (problem) out.push(`${where} (${typeof h.label === 'string' ? h.label.slice(0, 60) : h.kind}) ${problem}.`);
  });
  return out;
}

/** Every part a handle names: the part its variable is set on, and the two it splits or the one whose side it drags. */
export const handleParts = (h: ComponentHandle): string[] =>
  h.kind === 'split' ? [...new Set([h.between[0], h.between[1], h.part])] : [...new Set([h.part, h.edgePart ?? h.part])];

/** The parts of `def` its layout controls need on the page: each that declares a variable, and each a handle names. */
export function controlParts(def: Pick<ComponentDefinition, 'kind' | 'parts' | 'handles'>): string[] {
  const named = Array.isArray(def.handles) && !handlesProblems(def).length ? def.handles.flatMap(handleParts) : [];
  return Object.keys(def.parts).filter((id) => partVariables(def, id).length > 0 || named.includes(id));
}

/** The handles of `def` that name `partId`: as the part their variable is set on, or as one they split or drag a side of. */
export function handlesOn(def: Pick<ComponentDefinition, 'handles'> | undefined, partId: string): ComponentHandle[] {
  return (def?.handles ?? []).filter((h) => handleParts(h).includes(partId));
}

/**
 * Whether a placement choosing `chosen` shows handle `h`: where the variant options it belongs to and its variable's
 * both hold (variantsMatch).
 */
export function handleShown(def: Declaring, h: ComponentHandle, chosen: InstanceNode['variants'] | undefined): boolean {
  const v = partVariable(def, h.part, variableKey(h.variable));
  return !!v && variantsMatch(def, h.variants, chosen) && variantsMatch(def, v.variants, chosen);
}

/** Every part a split's divider needs the page to measure: the two it splits, and the one its variable is set on. */
export const splitParts = (h: SplitHandle): string[] => handleParts(h);
