/**
 * The form a code component's layout controls are edited in (panels/LayoutControls.tsx, #6333): what a declared variable
 * and its canvas handle read as while they are typed, what is wrong with them field by field, and the operation that
 * saves them. The engine holds the result to everything else a declaration must be (shared/part-variables.ts).
 */
import type { ComponentDefinition, ComponentHandle, PartVariable } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { SPLIT_OF, VARIABLE_ID_RE, isVariableCss, onStep, variableStep } from '@shared/part-variables';
import { handleOf } from '@engine/layout-controls';
import { toCodeName } from './prop-schema';

type Declared = Pick<ComponentDefinition, 'parts' | 'handles' | 'variantAxes'>;
export type HandleChoice = 'none' | 'split' | 'edge';
type Edge = 'top' | 'bottom' | 'left' | 'right';
export type Grows = 'up' | 'down' | 'left' | 'right';

/** One layout control as its form holds it: numbers as typed, every handle field kept whichever handle is chosen. */
export interface ControlDraft {
  /** The ID it is saved under, or null for one being added: its ID follows its name. */
  id: string | null;
  label: string;
  description: string;
  part: string;
  css: string;
  min: string;
  max: string;
  step: string;
  start: string;
  presets: Array<{ key: number; value: string; label: string }>;
  variants: Record<string, string[]>;
  handle: HandleChoice;
  /** The handle's own name, or '' while it goes by the control's. */
  handleLabel: string;
  /** The options the handle is offered for, among the control's. */
  handleVariants: Record<string, string[]>;
  first: string;
  second: string;
  of: string;
  sizing: 'tracks' | 'space';
  edgePart: string;
  edge: Edge;
  grows: Grows;
}

/** The fields a problem is said beside. */
export type ControlField = 'label' | 'css' | 'part' | 'min' | 'max' | 'step' | 'start' | 'presets' | 'second' | 'of' | 'edgePart';

/** The two ways a drag across each side can make the value larger. */
export const GROWS: Record<Edge, readonly [Grows, Grows]> = {
  top: ['up', 'down'],
  bottom: ['down', 'up'],
  left: ['left', 'right'],
  right: ['right', 'left']
};

/** The controls a component declares, in its parts' order, each with the handle bound to it. */
export function declaredControls(
  def: Declared
): Array<{ id: string; partId: string; variable: PartVariable; handle: ComponentHandle | undefined }> {
  return Object.entries(def.parts).flatMap(([partId, part]) =>
    Object.entries(part.variables ?? {}).map(([id, variable]) => ({ id, partId, variable, handle: handleOf(def, id) }))
  );
}

/** A part's name, as the Inspector shows it. */
export const partLabel = (def: Pick<ComponentDefinition, 'parts'>, id: string): string => def.parts[id]?.label || id;

/** A control's handle in words, for its line in the list. */
export function handleWords(def: Pick<ComponentDefinition, 'parts'>, h: ComponentHandle | undefined): string {
  if (!h) return 'Set in the Inspector';
  if (h.kind === 'split') return `Divider between ${partLabel(def, h.between[0])} and ${partLabel(def, h.between[1])}`;
  return `${h.edge[0].toUpperCase()}${h.edge.slice(1)} edge of ${partLabel(def, h.edgePart ?? h.part)}`;
}

/** A control's values in words: "5 to 8, starts at 6". */
export const valueWords = (v: PartVariable): string =>
  `${v.min} to ${v.max}${variableStep(v) === 1 ? '' : ` in steps of ${variableStep(v)}`}, starts at ${v.default}`;

/** The custom properties a component's code sets that no control is written as yet: what a new one is probably for. */
export function unusedProperties(source: string, def: Pick<ComponentDefinition, 'parts'>): string[] {
  const used = new Set(Object.values(def.parts).flatMap((p) => Object.values(p.variables ?? {}).map((v) => v.css)));
  const style = /<style[^>]*>([\s\S]*)<\/style>/.exec(source)?.[1].replace(/\/\*[\s\S]*?\*\//g, '') ?? '';
  const set = [...style.matchAll(/(--[a-z][a-z0-9-]*)\s*:/g)].map((m) => m[1]);
  return [...new Set(set)].filter((name) => isVariableCss(name) && !used.has(name));
}

/** The number a component's code starts `css` at, where each rule that sets it writes the same plain number; or null. */
export function codeStart(source: string, css: string): number | null {
  const style = /<style[^>]*>([\s\S]*)<\/style>/.exec(source)?.[1].replace(/\/\*[\s\S]*?\*\//g, '') ?? '';
  const set = [...style.matchAll(/(--[a-z][a-z0-9-]*)\s*:\s*([^;}]+)/g)].filter((m) => m[1] === css.trim()).map((m) => m[2].trim());
  return new Set(set).size === 1 ? num(set[0]) : null;
}

/** A new control's form, filled in with what the component suggests: its first named parts, the property its code sets. */
export function newControl(def: Declared, source: string): ControlDraft {
  const named = Object.keys(def.parts).filter((id) => id !== 'root' && def.parts[id].list === undefined);
  return {
    id: null,
    label: '',
    description: '',
    part: named[0] ?? 'root',
    css: unusedProperties(source, def)[0] ?? '',
    min: '',
    max: '',
    step: '1',
    start: '',
    presets: [],
    variants: {},
    handle: 'none',
    handleLabel: '',
    handleVariants: {},
    first: named[1] ?? named[0] ?? '',
    second: named[2] ?? '',
    of: '12',
    sizing: 'tracks',
    edgePart: named[0] ?? '',
    edge: 'right',
    grows: 'right'
  };
}

/** A declared control as its form starts. */
export function controlDraft(def: Declared, id: string, source: string): ControlDraft | null {
  const found = declaredControls(def).find((c) => c.id === id);
  if (!found) return null;
  const { partId, variable: v, handle: h } = found;
  return {
    ...newControl(def, source),
    id,
    label: v.label,
    description: v.description ?? '',
    part: partId,
    css: v.css,
    min: String(v.min),
    max: String(v.max),
    step: String(variableStep(v)),
    start: String(v.default),
    presets: (v.presets ?? []).map((p, key) => ({ key, value: String(p.value), label: p.label })),
    variants: structuredClone(v.variants ?? {}),
    handle: h?.kind ?? 'none',
    ...(h ? { handleLabel: h.label === v.label ? '' : h.label, handleVariants: structuredClone(h.variants ?? {}) } : {}),
    ...(h?.kind === 'split' ? { first: h.between[0], second: h.between[1], of: String(h.of), sizing: h.sizing } : {}),
    ...(h?.kind === 'edge' ? { edgePart: h.edgePart ?? h.part, edge: h.edge, grows: h.grows } : { edgePart: partId })
  };
}

/** The ID a control is saved under: its own, or one made from its name that no other control has. */
export function controlId(def: Pick<ComponentDefinition, 'parts'>, d: Pick<ControlDraft, 'id' | 'label'>): string | null {
  if (d.id) return d.id;
  const base = toCodeName(d.label)?.replace(/[^a-zA-Z0-9]/g, '');
  if (!base || !VARIABLE_ID_RE.test(base)) return null;
  const taken = new Set(Object.values(def.parts).flatMap((p) => Object.keys(p.variables ?? {})));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
  return id;
}

const num = (s: string): number | null => (s.trim() && Number.isFinite(Number(s)) ? Number(s) : null);

/** What is wrong with a control's fields as typed, by field, said as the author would fix it. */
export function controlProblems(def: Pick<ComponentDefinition, 'parts'>, d: ControlDraft): Partial<Record<ControlField, string>> {
  const out: Partial<Record<ControlField, string>> = {};
  if (!d.label.trim()) out.label = 'Give the control a name.';
  else if (!controlId(def, d)) out.label = 'Use a name with a few letters in it.';
  const css = d.css.trim();
  if (!css) out.css = 'Enter the CSS property your code reads.';
  else if (!isVariableCss(css))
    out.css = css.startsWith('--so-')
      ? 'Names starting with --so- belong to the site’s styles.'
      : 'Use two hyphens, then lowercase letters, digits and hyphens: --copy-share.';
  const [min, max, step, start] = [num(d.min), num(d.max), num(d.step), num(d.start)];
  if (min === null) out.min = 'Enter a number.';
  if (max === null) out.max = 'Enter a number.';
  else if (min !== null && max <= min) out.max = 'Must be more than the smallest.';
  if (step === null || step <= 0) out.step = 'Enter a number above 0.';
  const bounds = min !== null && max !== null && max > min && step !== null && step > 0 ? { min, max, step } : null;
  const fits = (n: number) => !bounds || (n >= bounds.min && n <= bounds.max && onStep(bounds, n));
  if (start === null) out.start = 'Enter a number.';
  else if (!fits(start)) out.start = `Use one of its values, from ${min} to ${max}.`;
  for (const p of d.presets) {
    const value = num(p.value);
    if (!p.label.trim() || value === null) out.presets = 'Give every quick choice a name and a number.';
    else if (!fits(value)) out.presets = `“${p.label.trim()}” is not one of the control’s values.`;
  }
  if (d.handle !== 'none' && d.part === 'root') out.part = 'A handle needs a named part of the component.';
  if (d.handle === 'split') {
    const of = num(d.of);
    if (!d.first || !d.second || d.first === d.second) out.second = 'Choose two different parts.';
    if (of === null || !Number.isInteger(of) || of < SPLIT_OF.least || of > SPLIT_OF.most)
      out.of = `Enter a whole number from ${SPLIT_OF.least} to ${SPLIT_OF.most}.`;
    else if (bounds && bounds.max > of - 1) out.max ??= `Leave the other part some room: ${of - 1} at most.`;
    if (bounds && (bounds.step !== 1 || !Number.isInteger(bounds.min))) out.step ??= 'A divider moves in whole steps of 1.';
    if (bounds && bounds.min < 1) out.min ??= 'A divider leaves each part at least 1.';
  }
  if (d.handle === 'edge' && !d.edgePart) out.edgePart = 'Choose a part.';
  return out;
}

type SetControl = Extract<EditOperation, { type: 'component.setPartVariable' }>;

/** The options ticked, an axis with none of them left out: it is shown for every option. */
const ticked = (variants: Record<string, string[]>) => {
  const some = Object.fromEntries(Object.entries(variants).filter(([, options]) => options.length));
  return Object.keys(some).length ? { variants: some } : {};
};

/** The operation that saves a control's form, which has no problem left (controlProblems). */
export function controlOperation(def: ComponentDefinition, d: ControlDraft): SetControl {
  const id = controlId(def, d)!;
  const step = Number(d.step);
  const own = ticked(d.handleVariants);
  const label = d.handleLabel.trim() || d.label.trim();
  const handle =
    d.handle === 'split'
      ? { kind: 'split' as const, label, between: [d.first, d.second], of: Number(d.of), sizing: d.sizing, ...own }
      : d.handle === 'edge'
        ? {
            kind: 'edge' as const,
            label,
            ...(d.edgePart !== d.part ? { edgePart: d.edgePart } : {}),
            edge: d.edge,
            grows: d.grows,
            ...own
          }
        : null;
  return {
    type: 'component.setPartVariable',
    definitionId: def.id,
    partId: d.part,
    variable: id,
    declaration: {
      css: d.css.trim(),
      kind: 'number',
      label: d.label.trim(),
      ...(d.description.trim() ? { description: d.description.trim() } : {}),
      min: Number(d.min),
      max: Number(d.max),
      ...(step !== 1 ? { step } : {}),
      default: Number(d.start),
      ...(d.presets.length ? { presets: d.presets.map((p) => ({ value: Number(p.value), label: p.label.trim() })) } : {}),
      ...ticked(d.variants)
    },
    handle
  };
}
