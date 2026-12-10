/**
 * What a theme's newer version of an installed component changes (#692, #5358): what it adds that a placement or its
 * styles can use, and whether it changes how its sections look. The assistant reads the additions by ID beside the
 * installed definition (`themeUpdateChanges`), and Project health lists each update with the same additions by the
 * labels the author sees (`themeUpdatePreview`), worked out with the offer itself (themeUpdates), from the release the
 * component came from.
 */
import type { ComponentDefinition, PropSchema } from '@shared/types';
import { partStyleControls, styleControlLabel } from '@shared/styles';
import { axesOf } from '@shared/variants';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);
type Option = { value: string; label: string };
/** A choice's options as they can be read: a release whose list holds something else is described by the rest. */
const optionsOf = (options: unknown): Option[] =>
  Array.isArray(options)
    ? options.filter(
        (o): o is Option =>
          !!o && typeof o === 'object' && typeof (o as Option).value === 'string' && typeof (o as Option).label === 'string'
      )
    : [];
const optionLabels = (options: unknown) => Object.fromEntries(optionsOf(options).map((o) => [o.value, o.label]));

/** A property as the newer version offers it: its label and type, and for a choice its options by stored value and label. */
function propShape(s: PropSchema) {
  if (s.type === 'enum') return { label: s.label, type: 'enum', options: optionLabels(s.options) };
  if (s.type === 'list' || s.type === 'object')
    return {
      label: s.label,
      type: s.type,
      fields: Object.fromEntries(
        Object.entries(s.fields).map(([f, fs]) => [
          f,
          fs.type === 'enum' ? { type: 'enum', label: fs.label, options: optionLabels(fs.options) } : { type: fs.type, label: fs.label }
        ])
      )
    };
  return { label: s.label, type: s.type };
}

/** New choices of an enum: by stored value and label. */
function newOptions(was: unknown, now: unknown) {
  const had = new Set(optionsOf(was).map((o) => o.value));
  return optionsOf(now).filter((o) => !had.has(o.value));
}

export interface ThemeUpdateChanges {
  /** New properties, each with its label and type, and a choice's options as { storedValue: label }. */
  properties?: Record<string, unknown>;
  /** New choices on properties the installed version has: { property: { storedValue: label } }, or a list or object field's as "property.field". */
  options?: Record<string, Record<string, string>>;
  /** New fields of a list's items or an object property: "property.field" with its label and type. */
  fields?: Record<string, unknown>;
  /** New public parts to style, by part ID and label. */
  parts?: Record<string, string>;
  /** New style controls on parts the installed version has. */
  styleControls?: Record<string, string[]>;
  /** New variant axes, or new options on an axis, by option ID and label. */
  variants?: Record<string, Record<string, string>>;
  /** New slots for placed content, by slot ID and label. */
  slots?: Record<string, string>;
}

/** What the theme's newer version of a definition adds that a placement or its styles can use; empty when it changes only its design or code. */
export function themeUpdateChanges(def: ComponentDefinition, next: ComponentDefinition): ThemeUpdateChanges {
  const out: Required<ThemeUpdateChanges> = {
    properties: {},
    options: {},
    fields: {},
    parts: {},
    styleControls: {},
    variants: {},
    slots: {}
  };
  for (const [p, now] of Object.entries(next.properties)) {
    const was = own(def.properties, p);
    if (!was || was.type !== now.type) {
      out.properties[p] = propShape(now);
      continue;
    }
    if (was.type === 'enum' && now.type === 'enum') {
      const added = newOptions(was.options, now.options);
      if (added.length) out.options[p] = optionLabels(added);
    }
    if ((was.type === 'list' && now.type === 'list') || (was.type === 'object' && now.type === 'object')) {
      for (const [f, nf] of Object.entries(now.fields)) {
        const wf = own(was.fields, f);
        if (!wf || wf.type !== nf.type)
          out.fields[`${p}.${f}`] =
            nf.type === 'enum' ? { type: 'enum', label: nf.label, options: optionLabels(nf.options) } : { type: nf.type, label: nf.label };
        else if (wf.type === 'enum' && nf.type === 'enum') {
          const added = newOptions(wf.options, nf.options);
          if (added.length) out.options[`${p}.${f}`] = optionLabels(added);
        }
      }
    }
  }
  for (const [k, part] of Object.entries(next.parts)) {
    if (!own(def.parts, k)) {
      out.parts[k] = part.label;
      continue;
    }
    // A part without a list of its own (or with an empty one) already offers every control: a list adds none.
    const was = partStyleControls(def, k);
    if (!was?.length) continue;
    const had = new Set(was);
    const added = (partStyleControls(next, k) ?? []).filter((c) => !had.has(c));
    if (added.length) out.styleControls[k] = added;
  }
  const axesWas = new Map(axesOf(def));
  for (const [axis, a] of axesOf(next)) {
    const was = axesWas.get(axis);
    const added = Object.entries(a.options).filter(([id]) => !own(was?.options, id));
    if (added.length) out.variants[axis] = Object.fromEntries(added.map(([id, v]) => [id, v.label]));
  }
  for (const [slot, d] of Object.entries(next.slots ?? {})) if (!own(def.slots, slot)) out.slots[slot] = d.label;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => Object.keys(v).length)) as ThemeUpdateChanges;
}

/** One thing a newer version adds, by the labels the author sees in the Inspector. */
export type ThemeUpdateAddition =
  /** A setting, with its choices when it is one. */
  | { kind: 'setting'; label: string; options?: string[] }
  /** New choices on a setting the installed version has, or on a field of its items (`field`). */
  | { kind: 'options'; setting: string; field?: string; options: string[] }
  /** A setting of each of a list's items (`each`), or of an object setting, with its choices when it is one. */
  | { kind: 'field'; setting: string; label: string; each: boolean; options?: string[] }
  /** Parts to style. */
  | { kind: 'parts'; labels: string[] }
  /** Style controls on a part the installed version has. */
  | { kind: 'styles'; part: string; controls: string[] }
  /** Variants: a whole new set of them (`added`), or new options in a set the installed version has. */
  | { kind: 'variants'; axis: string; options: string[]; added: boolean }
  /** Slots for placed content. */
  | { kind: 'slots'; labels: string[] };

/** What updating an installed theme component changes, as Project health lists it before the author takes it. */
export interface ThemeUpdatePreview {
  /** What it adds to set or style, in the order the Inspector shows them. */
  adds: ThemeUpdateAddition[];
  /** Its code, design, variant styles or where its parts are drawn differ: it looks different, whether or not it adds anything. */
  redesigned: boolean;
}

const json = (v: unknown) => JSON.stringify(v ?? null);
/** A design's tree as it renders: what Reset restores (`startStyles`) is the editor's alone. */
const rendered = (tree: ComponentDefinition['tree']) =>
  JSON.stringify(tree ?? null, (k, v: unknown) => (k === 'startStyles' ? undefined : v));
/**
 * Where each part is drawn, and what its layout values draw when a placement sets none or one out of their new bounds:
 * saved part styles follow the part. A value's label and quick choices are the Inspector's, not the section's.
 */
const partPlaces = (def: ComponentDefinition) =>
  json(
    Object.fromEntries(
      Object.entries(def.parts).map(([id, p]) => [
        id,
        {
          nodeId: p.nodeId,
          list: p.list,
          variables:
            p.variables &&
            Object.fromEntries(
              Object.entries(p.variables).map(([k, v]) => [k, { css: v.css, min: v.min, max: v.max, step: v.step, default: v.default }])
            )
        }
      ])
    )
  );
/** Each variant option's styles, by axis and option: the looks a variant gives, without its labels. */
const variantStyles = (def: ComponentDefinition) =>
  json(
    Object.fromEntries(
      axesOf(def).map(([axis, a]) => [axis, Object.fromEntries(Object.entries(a.options).map(([id, o]) => [id, o.styles]))])
    )
  );

/**
 * Whether `next` draws its sections differently from `def`: its code, its design's tree, the UI state that tree reads,
 * the styles its variants apply, or where its parts are drawn. Anything else (its description, labels, the theme's
 * notes about it, the defaults placements keep through the update) is not read as a new look, and Project health then
 * claims nothing about how it looks.
 */
function redesigned(def: ComponentDefinition, next: ComponentDefinition): boolean {
  return (
    def.kind !== next.kind ||
    json(def.source) !== json(next.source) ||
    rendered(def.tree) !== rendered(next.tree) ||
    json(def.state) !== json(next.state) ||
    variantStyles(def) !== variantStyles(next) ||
    partPlaces(def) !== partPlaces(next)
  );
}

/** What updating `def` to the theme's `next` changes, by the labels the author sees: see themeUpdateChanges. */
export function themeUpdatePreview(def: ComponentDefinition, next: ComponentDefinition): ThemeUpdatePreview {
  const c = themeUpdateChanges(def, next);
  const adds: ThemeUpdateAddition[] = [];
  const label = (p: string) => own(next.properties, p)?.label ?? p;
  const fieldOf = (p: string, f: string) => {
    const s = own(next.properties, p);
    return s && (s.type === 'list' || s.type === 'object') ? own(s.fields, f) : undefined;
  };
  const choices = (schema: { type: string; options?: unknown } | undefined) => {
    const options = schema?.type === 'enum' ? optionsOf(schema.options) : [];
    return options.length ? { options: options.map((o) => o.label) } : {};
  };
  for (const p of Object.keys(c.properties ?? {})) adds.push({ kind: 'setting', label: label(p), ...choices(own(next.properties, p)) });
  for (const [key, options] of Object.entries(c.options ?? {})) {
    const dot = key.indexOf('.');
    const p = dot < 0 ? key : key.slice(0, dot);
    const field = dot < 0 ? undefined : (fieldOf(p, key.slice(dot + 1))?.label ?? key.slice(dot + 1));
    adds.push({ kind: 'options', setting: label(p), ...(field ? { field } : {}), options: Object.values(options) });
  }
  for (const key of Object.keys(c.fields ?? {})) {
    const dot = key.indexOf('.');
    const p = key.slice(0, dot);
    const f = fieldOf(p, key.slice(dot + 1));
    adds.push({
      kind: 'field',
      setting: label(p),
      label: f?.label ?? key.slice(dot + 1),
      each: own(next.properties, p)?.type === 'list',
      ...choices(f)
    });
  }
  if (c.parts) adds.push({ kind: 'parts', labels: Object.values(c.parts) });
  for (const [k, controls] of Object.entries(c.styleControls ?? {})) {
    // By the controls it names: an entry that names none (a release's list holds something else) is left out.
    const named = (controls as unknown[]).filter((id): id is string => typeof id === 'string');
    if (named.length) adds.push({ kind: 'styles', part: own(next.parts, k)?.label ?? k, controls: named.map(styleControlLabel) });
  }
  const axesWas = new Map(axesOf(def));
  const axesNow = new Map(axesOf(next));
  for (const [axis, options] of Object.entries(c.variants ?? {}))
    adds.push({ kind: 'variants', axis: axesNow.get(axis)?.label ?? axis, options: Object.values(options), added: !axesWas.has(axis) });
  if (c.slots) adds.push({ kind: 'slots', labels: Object.values(c.slots) });
  return { adds, redesigned: redesigned(def, next) };
}
