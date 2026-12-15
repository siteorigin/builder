/**
 * Layout controls of a project's own code component (#6333): the part variables its stylesheet reads and the canvas
 * handles bound to them (shared/part-variables.ts; docs/themes.md, "Part variables" and "Handles"), declared, changed
 * and taken away like the rest of a component's contract. What may be declared is what a theme's release may declare;
 * whether the code sets and reads each one is checked by the session, against the code it lands with
 * (main/codecheck.ts controlProblems). A change that placements' values don't fit is refused, naming where they are,
 * until it is asked for with `clearValues`.
 */
import { parseStyleScopeKey } from '@shared/types';
import type { ComponentDefinition, ComponentHandle, InstanceNode, PartVariable, ProjectState, ResponsiveStyles } from '@shared/types';
import {
  handlesProblems,
  partVariable,
  partVariablesProblems,
  variableKey,
  variableStep,
  variableValueProblem
} from '@shared/part-variables';
import type { Op } from '@shared/ops';
import type { OpResult } from './apply-types';
import { own, projectDef, pruneEmptyItemStyles } from './apply-helpers';
import { isProtoKey } from './schema';
import { fail, instancesOf } from './tree';

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The project's own code component an operation names, for its layout controls. */
function codeDef(state: ProjectState, id: string): ComponentDefinition {
  const def = projectDef(state, id);
  if (def.kind !== 'code')
    fail(`"${def.name}" is a design, with no stylesheet of its own: only a code component declares layout controls.`);
  return def;
}

/** The part of `def` that declares the variable `id`, in whatever form, or undefined. */
export const variablePart = (def: Pick<ComponentDefinition, 'parts'>, id: string): string | undefined =>
  Object.keys(def.parts).find((p) => plain(def.parts[p]?.variables) && Object.hasOwn(def.parts[p].variables!, id));

/** The handle bound to the variable `id` of `def`, or undefined. Read defensively: a hand-edited project's may be damaged. */
export const handleOf = (def: Pick<ComponentDefinition, 'handles'>, id: string): ComponentHandle | undefined =>
  Array.isArray(def.handles) ? def.handles.find((h) => plain(h) && h.variable === id) : undefined;

/** Every set of rules a placement keeps for part `partId`: the part's own, then each of its items'. */
function* rulesOf(node: InstanceNode, partId: string): Generator<ResponsiveStyles> {
  const shared = own(node.overrides ?? {}, partId);
  if (plain(shared)) yield shared as ResponsiveStyles;
  const items: unknown = own(node.itemOverrides ?? {}, partId)?.items;
  if (plain(items)) for (const rs of Object.values(items)) if (plain(rs)) yield rs as ResponsiveStyles;
}

/** The scopes of `rs` that set `key` to a value `lost` picks, with whether each is at rest. */
function* valuesIn(
  rs: ResponsiveStyles,
  key: string,
  lost: (value: unknown, resting: boolean) => boolean
): Generator<Record<string, unknown>> {
  for (const [scope, values] of Object.entries(rs))
    if (plain(values) && Object.hasOwn(values, key) && lost(values[key], !parseStyleScopeKey(scope)?.state)) yield values;
}

/** The placements that would lose a value of a variable, as a question or a refusal names them. */
export interface ControlLoss {
  placements: number;
  /** Where they are ("Home", "Sidebar on About" for one the author named), each once, in the project's order. */
  places: string[];
  /** Whether one is in a collection's layout, which only the editor changes. */
  layouts: boolean;
}

/** Where `loss` is, in words: "on 2 placements (Home, About)". Every place is named: none is cleared unsaid. */
export const lossWords = ({ placements, places }: ControlLoss): string =>
  `on ${placements === 1 ? '1 placement' : `${placements} placements`} (${places.join(', ')})`;

type Lost = (value: unknown, resting: boolean) => boolean;

/**
 * Which of a placement's values for the variable `id` of part `partId` a change would lose: without `next` (it is taken
 * away) every one, and with it each the site writes now that `next` no longer takes. One the site already ignores has
 * nothing to lose, and Project health reports it. Values kept while the placement shows other variant options count: they
 * come back with the options.
 */
function lostTo(def: ComponentDefinition, partId: string, id: string, next?: PartVariable): Lost {
  if (!next) return () => true;
  const was = partVariable(def, partId, variableKey(id));
  return (value, resting) => !!was && resting && variableValueProblem(was, value) === null && variableValueProblem(next, value) !== null;
}

/** The placements of `def`, anywhere in the project, that a change of the variable `id` to `next` (or its removal) would take a value from. */
export function controlLoss(state: ProjectState, def: ComponentDefinition, id: string, next?: PartVariable): ControlLoss {
  const partId = variablePart(def, id);
  if (partId === undefined) return { placements: 0, places: [], layouts: false };
  const lost = lostTo(def, partId, id, next);
  const uses = instancesOf(state, def.id).filter(({ node }) =>
    [...rulesOf(node, partId)].some((rs) => !valuesIn(rs, variableKey(id), lost).next().done)
  );
  return {
    placements: uses.length,
    places: [...new Set(uses.map((u) => (u.node.name ? `${u.node.name} on ${u.label}` : u.label)))],
    layouts: uses.some((u) => u.owner.kind === 'template' || u.owner.kind === 'archive')
  };
}

/** Takes those values away, leaving no empty records behind. */
function clearLost(state: ProjectState, def: ComponentDefinition, partId: string, id: string, lost: Lost) {
  const key = variableKey(id);
  for (const { node } of instancesOf(state, def.id)) {
    let cleared = false;
    for (const rs of rulesOf(node, partId))
      for (const values of [...valuesIn(rs, key, lost)]) {
        delete values[key];
        cleared = true;
      }
    if (!cleared) continue;
    const shared = own(node.overrides ?? {}, partId) as Record<string, unknown> | undefined;
    if (plain(shared)) {
      for (const scope of Object.keys(shared)) if (plain(shared[scope]) && !Object.keys(shared[scope]).length) delete shared[scope];
      if (!Object.keys(shared).length) delete node.overrides![partId];
      if (!Object.keys(node.overrides!).length) delete node.overrides;
    }
    pruneEmptyItemStyles(node);
  }
}

/** What is wrong with `def`'s layout controls, a handle's problem told without its place in the list, which an edit may move. */
const problemsOf = (def: ComponentDefinition) =>
  [...partVariablesProblems(def), ...handlesProblems(def)].map((p) => p.replace(/^handle \d+ /, 'the handle '));

/** `raw` as it is kept: its words trimmed, what says nothing left out. */
function declarationOf(raw: Op<'component.setPartVariable'>['declaration']): PartVariable {
  const description = raw.description?.trim();
  const variants = raw.variants && Object.keys(raw.variants).length ? raw.variants : undefined;
  return {
    css: raw.css.trim(),
    kind: raw.kind,
    label: raw.label.trim(),
    ...(description ? { description } : {}),
    min: raw.min,
    max: raw.max,
    ...(raw.step !== undefined ? { step: raw.step } : {}),
    default: raw.default,
    ...(raw.presets?.length ? { presets: raw.presets.map((p) => ({ value: p.value, label: p.label.trim() })) } : {}),
    ...(variants ? { variants } : {})
  };
}

/** Declares a variable on a part of a code component, or changes the one it has, with the canvas handle bound to it. */
export function setPartVariable(state: ProjectState, op: Op<'component.setPartVariable'>): OpResult {
  const def = codeDef(state, op.definitionId);
  const id = op.variable;
  const part = own(def.parts, op.partId);
  if (!part)
    fail(
      `"${def.name}" has no part "${op.partId}". Its parts: ${Object.keys(def.parts).join(', ')}. Give an element in its code the part's class (class={so_o?.${op.partId.slice(0, 40)}}) and data-so-part first.`
    );
  if (isProtoKey(id)) fail(`"${id}" cannot be a variable ID.`);
  const on = variablePart(def, id);
  if (on !== undefined && on !== op.partId)
    fail(`"${def.name}" declares ${id} on its part "${on}". Remove it there first, or give this one another ID.`);
  const next = declarationOf(op.declaration);
  const was = handleOf(def, id);
  const handle =
    op.handle === undefined ? was : op.handle === null ? undefined : ({ ...op.handle, part: op.partId, variable: id } as ComponentHandle);
  // The handle keeps its place in the list; a new one goes last.
  const list = Array.isArray(def.handles) ? def.handles : [];
  const handles = was ? list.flatMap((h) => (h === was ? (handle ? [handle] : []) : [h])) : handle ? [...list, handle] : list;
  const changed: ComponentDefinition = {
    ...def,
    parts: { ...def.parts, [op.partId]: { ...part, variables: { ...part.variables, [id]: next } } },
    handles
  };
  if (!handles.length) delete changed.handles;
  // Held to what a theme's release may declare: this one whole, its own values first (a handle bound to a variable that
  // is none would only say so), and nothing else of the component's newly broken by it.
  const before = new Set(problemsOf(def));
  const after = problemsOf(changed);
  const mine = handle ? handlesProblems(changed).find((p) => p.startsWith(`handle ${handles.indexOf(handle) + 1} `)) : undefined;
  const problem =
    after.find((p) => p.startsWith(`part "${op.partId}": the variable ${id} `)) ??
    mine?.replace(/^handle \d+ /, 'the handle ') ??
    after.find((p) => !before.has(p));
  if (problem) fail(`"${def.name}": ${problem}`);
  const loss = controlLoss(state, def, id, next);
  if (loss.placements && !op.clearValues)
    fail(
      `"${def.name}": “${next.label}” is set ${lossWords(loss)} to a value it would no longer take (${next.min} to ${next.max} in steps of ${variableStep(next)}). Keep bounds that take it, or send clearValues: true to put what it doesn't take back to the default there.`
    );
  if (loss.placements) clearLost(state, def, op.partId, id, lostTo(def, op.partId, id, next));
  def.parts = changed.parts;
  if (changed.handles) def.handles = changed.handles;
  else delete def.handles;
  return loss.placements ? { cleared: loss.placements } : {};
}

/** Takes a variable away from a code component, with the handle bound to it and, once asked for, what placements set. */
export function removePartVariable(state: ProjectState, op: Op<'component.removePartVariable'>): OpResult {
  const def = codeDef(state, op.definitionId);
  const id = op.variable;
  const partId = variablePart(def, id);
  if (partId === undefined) fail(`"${def.name}" declares no variable "${id}".`);
  const label = partVariable(def, partId, variableKey(id))?.label ?? id;
  const loss = controlLoss(state, def, id);
  if (loss.placements && !op.clearValues)
    fail(
      `"${def.name}": “${label}” is set ${lossWords(loss)}, which would go back to the component's own layout. Send clearValues: true to remove it with those values.`
    );
  if (loss.placements) clearLost(state, def, partId, id, lostTo(def, partId, id));
  const { [id]: _gone, ...variables } = def.parts[partId].variables!;
  const { variables: _was, ...part } = def.parts[partId];
  def.parts[partId] = Object.keys(variables).length ? { ...part, variables } : part;
  if (Array.isArray(def.handles)) {
    const kept = def.handles.filter((h) => !(plain(h) && h.variable === id));
    if (kept.length) def.handles = kept;
    else delete def.handles;
  }
  return loss.placements ? { cleared: loss.placements } : {};
}
