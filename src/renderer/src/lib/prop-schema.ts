import type { ComponentDefinition, ProjectState, PropSchema, TokenGroup } from '@shared/types';
import type { CodePropsTaken } from '@shared/api';
import { CODE_STARTER_PROPERTIES } from '@shared/code-starter';
import { propRuleProblems, renameRuleRefs } from '@shared/prop-rules';
import { checkPropName } from '@engine/schema';
import { DEFAULT_TEXT_MAX, normalizeProp } from '@engine/values';
import { isGroupValue } from '@shared/site-grid';

/** Text as a valid code name, or null when it makes none: "Hero Title" becomes heroTitle. */
export function toCodeName(text: string): string | null {
  const words = text.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  const joined = words
    .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w))
    .join('')
    .replace(/^[0-9]+/, '');
  const candidate = (joined.charAt(0).toLowerCase() + joined.slice(1)).slice(0, 40);
  if (!candidate) return null;
  try {
    checkPropName(candidate);
    return candidate;
  } catch {
    return null;
  }
}

/**
 * The editable property schema (manifest) of a code component, as rows. Each row is one property: its name and the
 * schema it is saved with. A list property's item fields are rows of their own, so each keeps its identity while it
 * is renamed or retyped. The engine validates the whole schema when it is saved; these checks catch what a row would
 * otherwise lose on the way there.
 */
export interface SchemaRow {
  key: string;
  name: string;
  /** The name the property was stored under, to tell a rename from a new property. */
  orig?: string;
  /**
   * The name the other properties' rules call this one by (#4531), while its own is empty or another's: a rename
   * through a name taken (typing "image2" past "image") leaves them on it, rather than on the other property.
   */
  ruleName?: string;
  /** A choice's options whose values just changed, for the other properties' conditions to follow (withRowRenamed). */
  valueRenames?: Array<{ from: string; to: string }>;
  /** The schema; a list's `fields` in it are as stored, since `fields` below holds the edited ones. */
  schema: Record<string, unknown>;
  /** Text a setting refused, by setting, kept so it can be corrected. Saving is held until it is fixed. */
  drafts?: Record<string, { text: string; message: string }>;
  /** A list's item fields. */
  fields?: SchemaRow[];
  /**
   * A choice's options, once they have been edited here: each keeps its identity while it is renamed or moved, and a
   * set the schema cannot take yet stays as typed (`drafts.options` says why).
   */
  options?: OptionRow[];
}

export type PropType = PropSchema['type'];

export const TYPES: Array<[PropType, string]> = [
  ['string', 'Text'],
  ['richtext', 'Rich text'],
  ['number', 'Number'],
  ['boolean', 'On/off'],
  ['enum', 'Choice'],
  ['link', 'Link'],
  ['image', 'Image'],
  ['video', 'Video'],
  ['audio', 'Audio'],
  ['icon', 'Icon'],
  ['list', 'List'],
  ['table', 'Table']
];
/** The token groups a token property can take, as the Type list names them (engine/schema.ts TOKEN_PROP_GROUPS). */
export const TOKEN_TYPES: Array<[TokenGroup, string]> = [
  ['color', 'Theme color'],
  ['font', 'Theme font'],
  ['space', 'Spacing'],
  ['container', 'Page width'],
  ['radius', 'Corners'],
  ['shadow', 'Shadow'],
  ['border', 'Border']
];
/** An entry of the Type list: a property type, or a token property of one group. */
export type TypeChoice = PropType | `token:${TokenGroup}`;
export const typeChoice = (schema: Record<string, unknown>): TypeChoice =>
  schema.type === 'token' ? `token:${schema.tokenGroup as TokenGroup}` : (schema.type as PropType);
/** A list item's fields are single values: no lists or tables inside one, but several choices can be. */
const ITEM_TYPES: Array<[PropType, string]> = [...TYPES.filter(([t]) => t !== 'list' && t !== 'table'), ['choices', 'Multiple choice']];
/** The most item fields a list can have. */
export const MAX_ITEM_FIELDS = 20;

/**
 * The types a row can pick from, plus its own type when they leave it out (several choices, or a Shopify product or collection, set in code). A token
 * type is offered for each group in `groups` (those the site has tokens of), and for the row's own group.
 */
export function typeOptions(type: TypeChoice, inList: boolean, groups: ReadonlySet<TokenGroup> = new Set()): Array<[TypeChoice, string]> {
  const tokens = TOKEN_TYPES.filter(([g]) => groups.has(g) || type === `token:${g}`).map(([g, label]): [TypeChoice, string] => [
    `token:${g}`,
    label
  ]);
  const types: Array<[TypeChoice, string]> = [...(inList ? ITEM_TYPES : TYPES), ...tokens];
  return types.some(([t]) => t === type)
    ? types
    : [[type, type === 'choices' ? 'Multiple choice' : type === 'shopify' ? 'Shopify product or collection' : type], ...types];
}

let rowSeq = 0;
export const rowKey = () => `r${++rowSeq}`;

function toRow(name: string, raw: unknown, stored: boolean): SchemaRow {
  const schema = structuredClone(raw) as Record<string, unknown>;
  const row: SchemaRow = { key: rowKey(), name, ...(stored ? { orig: name } : {}), schema };
  if (schema.type === 'list')
    row.fields = Object.entries((schema.fields ?? {}) as Record<string, unknown>).map(([k, f]) => toRow(k, f, stored));
  return row;
}

/** Rows for a schema. `stored` is false for one that was never saved (a new component), so nothing is a rename. */
export function rowsFromProperties(props: Record<string, unknown>, stored = true): SchemaRow[] {
  return Object.entries(props).map(([name, schema]) => toRow(name, schema, stored));
}

function schemaOf(row: SchemaRow): Record<string, unknown> {
  let out = row.schema;
  if (row.fields) {
    // Replacing the stored `fields` keeps its place, so an unedited schema reads exactly as it was saved.
    out = { ...out, fields: Object.fromEntries(row.fields.map((f) => [f.name.trim(), schemaOf(f)])), ...listSettings(row) };
    for (const k of ['titleField', 'pageTeaser', 'default']) if (out[k] === undefined) delete out[k];
  }
  // Refused text counts as an unsaved change, so a host's dirty check and its schemaProblems gate both see it. That
  // gate stops any save while it is there, so the marker never reaches the engine.
  return row.drafts ? { ...out, refusedDrafts: row.drafts } : out;
}

export function propertiesFromRows(rows: SchemaRow[]): Record<string, unknown> {
  return Object.fromEntries(rows.map((r) => [r.name.trim(), schemaOf(r)]));
}

/** Stored properties saved under a new name, so their placement content moves with them. */
export function renamesFromRows(rows: SchemaRow[]): Array<{ from: string; to: string }> {
  return rows.filter((r) => r.orig !== undefined && r.orig !== r.name.trim()).map((r) => ({ from: r.orig!, to: r.name.trim() }));
}

/**
 * Edits the built schema cannot show: two rows with one name, at either depth, which building the schema collapses
 * into one. They are unsaved, and saving refuses them until they are fixed.
 */
export function hiddenEdits(rows: SchemaRow[]): boolean {
  const names = rows.map((r) => r.name.trim());
  return new Set(names).size !== names.length || rows.some((r) => hiddenEdits(r.fields ?? []));
}

export const RANGE_PROBLEM = 'Maximum must be at least the minimum.';

/** What is wrong with a row's settings: text they refused, and a range that cannot hold a value. */
export function settingProblems(row: SchemaRow): string[] {
  const s = row.schema;
  const out = Object.values(row.drafts ?? {}).map((d) => d.message);
  // A range is judged on the values it holds; while a minimum or maximum holds refused text, that text is the problem.
  if (
    s.type === 'number' &&
    !row.drafts?.min &&
    !row.drafts?.max &&
    typeof s.min === 'number' &&
    typeof s.max === 'number' &&
    s.min > s.max
  )
    out.push(RANGE_PROBLEM);
  return out;
}

/** Problems with a list's item fields: their names, their number, and fields a page list still needs. */
function fieldProblems(row: SchemaRow, at: string): string[] {
  const fields = row.fields ?? [];
  const out: string[] = [];
  if (!fields.length) out.push(`${at}: add at least one item field.`);
  if (fields.length > MAX_ITEM_FIELDS) out.push(`${at}: a list can have up to ${MAX_ITEM_FIELDS} item fields.`);
  const seen = new Set<string>();
  for (const f of fields) {
    const n = f.name.trim();
    try {
      checkPropName(n, 'Field');
      if (seen.has(n)) out.push(`${at}: the field name “${n}” is used twice.`);
    } catch (e) {
      out.push(`${at}: ${(e as Error).message}`);
    }
    seen.add(n);
    for (const message of settingProblems(f)) out.push(`${at} → ${n}: ${message}`);
  }
  const teaser = listSettings(row).pageTeaser as Record<string, string> | undefined;
  for (const what of ['link', 'title'])
    if (teaser && !seen.has(teaser[what]))
      out.push(`${at}: its items show pages, using the field “${teaser[what]}” as the ${what}. Keep that field as it was, or revert.`);
  return out;
}

/**
 * Problems the person can fix before saving; the engine checks everything else. With `rules` (the component's variant
 * axes), the properties' rules too (#4531), once every property has a name of its own to be tested by.
 */
export function schemaProblems(rows: SchemaRow[], rules?: { variantAxes?: ComponentDefinition['variantAxes'] }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const n = r.name.trim();
    try {
      checkPropName(n);
      if (seen.has(n)) out.push(`The property name “${n}” is used twice.`);
    } catch (e) {
      out.push((e as Error).message);
    }
    seen.add(n);
    for (const message of settingProblems(r)) out.push(`${n}: ${message}`);
    if (r.schema.type === 'list') out.push(...fieldProblems(r, n));
  }
  if (rules && !out.length)
    for (const messages of groupedRuleProblems(ruleDefinition(rows, rules.variantAxes)).values()) out.push(...messages);
  return out;
}

/** The name a row's rules call it by: its last name of its own while its new one is empty or taken (#4531). */
export const ruleKey = (row: SchemaRow) => (row.ruleName ?? row.name).trim();

/**
 * The component as its properties' rules read it, the rows as they stand, each by the name rules call it (ruleKey), so
 * a condition picked while a rename waits names the row it was picked for (#4531).
 */
export const ruleDefinition = (rows: SchemaRow[], variantAxes?: ComponentDefinition['variantAxes']) => ({
  properties: Object.fromEntries(rows.map((r) => [ruleKey(r), schemaOf(r)])) as unknown as Record<string, PropSchema>,
  variantAxes
});

/** Defaults that make sense when a property changes type, so the engine never receives a mismatched default. */
export function retype(row: SchemaRow, choice: TypeChoice, tokens: ReadonlyArray<{ id: string; group: TokenGroup }> = []): SchemaRow {
  const s = row.schema;
  const group = choice.startsWith('token:') ? (choice.slice('token:'.length) as TokenGroup) : null;
  const type = group ? 'token' : (choice as PropType);
  const schema: Record<string, unknown> = { type, label: s.label };
  if (s.description) schema.description = s.description;
  if (s.group) schema.group = s.group;
  if (group) {
    // It starts on the group's first token, as the engine would start it, so the row shows what it holds.
    schema.tokenGroup = group;
    const first = tokens.find((t) => isGroupValue(t, group));
    if (first) schema.default = { token: first.id };
  }
  // A choice, or several choices (an item field), starts with two options to edit rather than none. Several choices
  // hold theirs as the default: the set each item starts with.
  const starting = () => [
    { value: 'one', label: 'One' },
    { value: 'two', label: 'Two' }
  ];
  // The default is named, so moving the options does not move it to whichever is first.
  if (type === 'enum') Object.assign(schema, { options: starting(), default: 'one' });
  if (type === 'choices') schema.default = starting();
  // A new table starts from the engine's starter grid, which is sample content: shown checked, as it will be saved.
  if (type === 'table') schema.sampleDefault = true;
  const next: SchemaRow = { key: row.key, name: row.name, ...(row.orig !== undefined ? { orig: row.orig } : {}), schema };
  if (type === 'list') {
    schema.itemLabel = 'Item';
    next.fields = [{ key: rowKey(), name: 'title', schema: { type: 'string', label: 'Title', default: '' } }];
  }
  return next;
}

// ---------------------------------------------------------------------------
// List item fields
// ---------------------------------------------------------------------------

type Items = Array<Record<string, unknown>>;

/** Whether a default item's value still fits a field: a choice still offered, a number still in range. */
function fits(field: Record<string, unknown>, v: unknown): boolean {
  if (field.type === 'enum')
    return (
      Array.isArray(field.options) &&
      field.options.some((o: unknown) => (typeof o === 'string' ? o : (o as { value?: unknown })?.value) === v)
    );
  if (field.type === 'number' && typeof v === 'number')
    return !(typeof field.min === 'number' && v < field.min) && !(typeof field.max === 'number' && v > field.max);
  return true;
}

/**
 * A list's title field, page teaser and default items, following each item field from the name it was stored under
 * to the name it has now. Worked out from the stored list when the schema is built, so names typed in between (a
 * name another field still has, a blank one) never move anything. A field that is new, retyped or removed has no
 * stored values: the default items leave it out and the engine fills its default.
 */
function listSettings(row: SchemaRow): Record<string, unknown> {
  const stored = (row.schema.fields ?? {}) as Record<string, { type?: unknown; tokenGroup?: unknown }>;
  const fields = row.fields ?? [];
  const now = (name: unknown) => {
    // A token field that takes another group is retyped: no stored token of the old group fits it.
    const f =
      typeof name === 'string'
        ? fields.find(
            (x) =>
              x.orig === name &&
              Object.hasOwn(stored, name) &&
              stored[name].type === x.schema.type &&
              stored[name].tokenGroup === x.schema.tokenGroup
          )
        : undefined;
    return f?.name.trim();
  };
  const out: Record<string, unknown> = {};
  // Any type of field can title an item, so the title follows its field through a retype too.
  if (row.schema.titleField !== undefined) out.titleField = fields.find((x) => x.orig === row.schema.titleField)?.name.trim();
  if (row.schema.pageTeaser && typeof row.schema.pageTeaser === 'object') {
    const teaser: Record<string, unknown> = {};
    // The link and title must stay: one that is gone keeps its old name, for schemaProblems to explain.
    for (const [k, v] of Object.entries(row.schema.pageTeaser as Record<string, unknown>))
      teaser[k] = now(v) ?? (k === 'link' || k === 'title' ? v : undefined);
    for (const k of Object.keys(teaser)) if (teaser[k] === undefined) delete teaser[k];
    out.pageTeaser = teaser;
  }
  const items = row.schema.default;
  if (!Array.isArray(items)) return out;
  // Fields that are all as stored, holding values that all still fit, keep the default items exactly as stored.
  const same = fields.length === Object.keys(stored).length && fields.every((f) => f.orig === f.name.trim() && now(f.orig) !== undefined);
  if (
    same &&
    (items as Items).every(
      (item) => !!item && fields.every((f) => !Object.hasOwn(item, f.name.trim()) || fits(f.schema, item[f.name.trim()]))
    )
  )
    out.default = items;
  else
    out.default = (items as Items).map((item) => {
      if (!item || typeof item !== 'object') return item;
      const next: Record<string, unknown> = Object.hasOwn(item, 'id') ? { id: item.id } : {};
      for (const f of fields) {
        const from = f.orig;
        if (from !== undefined && now(from) !== undefined && Object.hasOwn(item, from) && fits(f.schema, item[from]))
          next[f.name.trim()] = item[from];
      }
      return next;
    });
  return out;
}

/** Replace item field `index` of a list row. */
export function setItemField(row: SchemaRow, index: number, field: SchemaRow): SchemaRow {
  return { ...row, fields: (row.fields ?? []).map((f, i) => (i === index ? field : f)) };
}

export function addItemField(row: SchemaRow): SchemaRow {
  const fields = row.fields ?? [];
  const used = new Set(fields.map((f) => f.name.trim()));
  let n = fields.length + 1;
  while (used.has(`field${n}`)) n++;
  return {
    ...row,
    fields: [...fields, { key: rowKey(), name: `field${n}`, schema: { type: 'string', label: `Field ${n}`, default: '' } }]
  };
}

export function removeItemField(row: SchemaRow, index: number): SchemaRow {
  return { ...row, fields: (row.fields ?? []).filter((_, i) => i !== index) };
}

/** What saving loses that the author may not expect: item content under a stored item field that was renamed. */
export function itemFieldNote(field: SchemaRow): string | null {
  const name = field.name.trim();
  if (field.orig === undefined || field.orig === name) return null;
  return `Renamed from “${field.orig}”. Items already placed lose what they hold in it: list content stays with a field’s name.`;
}

/** Shown on a renamed property: its content moves, but the source is the author's to change. */
export function renameNote(row: SchemaRow): string | null {
  const name = row.name.trim();
  if (row.orig === undefined || row.orig === name) return null;
  return `Renamed from “${row.orig}”. Placements keep their content; update the source to read ${name}.`;
}

// ---------------------------------------------------------------------------
// A choice's options
// ---------------------------------------------------------------------------

/**
 * One option as the editor holds it. A choice (`enum`) keeps its options in the schema's `options`; several choices
 * (`choices`) keep theirs as its `default`, each with the id the engine gave it.
 */
export interface OptionRow {
  key: string;
  label: string;
  value: string;
  /** Its value in the last set the schema took, which is what the schema's default names it by. */
  was?: string;
  id?: string;
}

/** The most options of a choice, and of several choices, with the longest label and value of each (engine/values.ts). */
export const OPTION_LIMITS = {
  enum: { count: 50, label: 80, value: 60 },
  choices: { count: 24, label: 200, value: 200 }
} as const;

export function optionRows(row: SchemaRow): OptionRow[] {
  if (row.options) return row.options;
  const stored = row.schema.type === 'choices' ? row.schema.default : row.schema.options;
  if (!Array.isArray(stored)) return [];
  return (stored as Array<{ id?: string; label: string; value: string }>).map((o, i) => ({
    key: `${row.key}.${i}`,
    label: o.label,
    value: o.value,
    was: o.value,
    ...(o.id ? { id: o.id } : {})
  }));
}

/** The first thing wrong with a set of options, and the field it is wrong in. */
/** Whether two values are one: the engine takes several choices' values that differ only in case for the same. */
const sameValue = (type: 'enum' | 'choices', a: string, b: string) => (type === 'choices' ? a.toLowerCase() === b.toLowerCase() : a === b);

export function optionProblem(
  type: 'enum' | 'choices',
  options: OptionRow[]
): { message: string; index: number; field: 'label' | 'value' } | null {
  const max = OPTION_LIMITS[type];
  const labels = new Set<string>();
  const values: string[] = [];
  const short = (text: string) => (text.length > 24 ? `${text.slice(0, 24)}…` : text);
  for (const [index, o] of options.entries()) {
    const at = (field: 'label' | 'value', message: string) => ({ message, index, field });
    // Several choices are told apart by what visitors read, and one left without a value is sent as its label.
    const value = type === 'choices' ? o.value || o.label : o.value;
    if (type === 'choices') {
      if (!o.label) return at('label', 'Each choice needs a label.');
      const label = o.label.toLowerCase();
      if (labels.has(label)) return at('label', `“${short(o.label)}” is offered twice. Give each choice its own label.`);
      labels.add(label);
    } else if (!o.label && !o.value) return at('label', 'Each option needs a label or a value.');
    if (o.label.length > max.label) return at('label', `Option labels can be up to ${max.label} characters.`);
    if (value.length > max.value) return at('value', `“${short(value)}” is too long. Option values can be up to ${max.value} characters.`);
    if (values.some((v) => sameValue(type, v, value)))
      return at(
        'value',
        value ? `“${short(value)}” is used twice. Each option needs its own value.` : 'Only one option can have no value.'
      );
    values.push(value);
  }
  return null;
}

/** The row with these options: taken into its schema, or kept as typed with the reason they cannot be. */
export function withOptions(row: SchemaRow, options: OptionRow[]): SchemaRow {
  const type = row.schema.type === 'choices' ? 'choices' : 'enum';
  const { options: _was, ...others } = row.drafts ?? {};
  const problem = optionProblem(type, options);
  if (problem) return { ...row, options, drafts: { ...others, options: { text: '', message: problem.message } } };
  const taken = options.map((o) => ({ ...o, label: o.label || o.value, value: type === 'choices' ? o.value || o.label : o.value }));
  const schema = { ...row.schema };
  if (type === 'choices') schema.default = taken.map((o) => ({ ...(o.id ? { id: o.id } : {}), label: o.label, value: o.value }));
  else {
    // The default stays with its option, whatever that is now called; one that was removed leaves the first.
    schema.default = (taken.find((o) => o.was !== undefined && o.was === row.schema.default) ?? taken[0])?.value;
    schema.options = taken.map((o) => ({ value: o.value, label: o.label }));
  }
  // A choice's option given another value (#4531): its own conditional defaults that start on it follow it, and the
  // other properties' conditions that test for it follow it once the rows take this one (withRowRenamed).
  const renamed =
    type === 'enum' ? taken.flatMap((o) => (o.was !== undefined && o.was !== o.value ? [{ from: o.was, to: o.value }] : [])) : [];
  if (renamed.length && Array.isArray(schema.conditionalDefaults))
    schema.conditionalDefaults = (schema.conditionalDefaults as Array<Record<string, unknown>>).map((d) => {
      const r = renamed.find((x) => x.from === d.value);
      return r ? { ...d, value: r.to } : d;
    });
  const next: SchemaRow = { ...row, schema, options: taken.map((o) => ({ ...o, was: o.value })) };
  if (renamed.length) next.valueRenames = renamed;
  else delete next.valueRenames;
  if (Object.keys(others).length) next.drafts = others;
  else delete next.drafts;
  return next;
}

/** Typed text as a label or value is saved: several choices keep single spaces, as the engine does. */
export const optionText = (type: 'enum' | 'choices', text: string) => (type === 'choices' ? text.replace(/\s+/g, ' ') : text).trim();

/** The first `length` units of `text`, never half of a character that takes two. */
const cut = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');

/**
 * The value a new option takes from its label while its value has not been typed: for a choice, the label in code form
 * (`Extra large` is `extra-large`); for several choices, the label itself. Null when the label makes none.
 */
export function optionValueFrom(type: 'enum' | 'choices', label: string, taken: string[]): string | null {
  const max = OPTION_LIMITS[type].value;
  const base =
    type === 'choices'
      ? cut(label, max)
      : cut(
          label
            .toLowerCase()
            .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
            .replace(/^-+|-+$/g, ''),
          max
        );
  if (!base) return null;
  let next = base;
  for (let n = 2; taken.some((t) => sameValue(type, t, next)); n++) next = `${cut(base, max - String(n).length - 1)}-${n}`;
  return next;
}

/** A new option after the others, under a label and value none of them has. */
export function newOption(type: 'enum' | 'choices', options: OptionRow[]): OptionRow {
  const word = type === 'choices' ? 'Choice' : 'Option';
  let n = options.length + 1;
  const used = (n: number) =>
    options.some(
      (o) => o.label.toLowerCase() === `${word} ${n}`.toLowerCase() || sameValue(type, o.value, optionValueFrom(type, `${word} ${n}`, [])!)
    );
  while (used(n)) n++;
  const label = `${word} ${n}`;
  return { key: rowKey(), label, value: optionValueFrom(type, label, [])! };
}

// ---------------------------------------------------------------------------
// Properties from the code
// ---------------------------------------------------------------------------

/** Where a component's properties and the props its code takes disagree, as declaring them from the code settles it. */
export interface CodePropsSync {
  /** Props the code takes that no property declares, as the properties declaring them would be. */
  add: Array<{ name: string; schema: Record<string, unknown> }>;
  /**
   * Properties whose default is not the one the code writes for them, with the default they have and the code's, and
   * where the code writes it (`at`, offsets in the code checked) when it is one plain literal there.
   */
  defaults: Array<{ name: string; was: unknown; value: string | number | boolean; at?: [number, number] }>;
  /**
   * Props the code takes that no property declares, whose default no property declared from it would hand the code
   * as it is (a list, an object, null, a value it works out, text too long for a default): declared by hand.
   */
  manual: string[];
  /** Props the code takes under a name no property can have, which the code has to take under another. */
  invalid: string[];
  /** Properties the code never takes, by code name. */
  unread: string[];
  /** Two rows share a code name: nothing is worked out until that is fixed, as which one the code reads is unclear. */
  ambiguous: boolean;
}

/** The most properties a component can have (engine/schema.ts normalizeProperties). */
export const MAX_PROPERTIES = 60;

/** A label for a code name: `monthlyPrice` reads "Monthly price". */
export function labelFromCodeName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();
  return words[0].toUpperCase() + words.slice(1);
}

const isPrimitive = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

/**
 * Whether a property takes `value` as its default as it is: the same kind, a number in its range, and text within
 * its length that a required property is not left empty by, on one line unless it is multiline.
 */
function takesDefault(schema: Record<string, unknown>, value: string | number | boolean): boolean {
  if (schema.type !== typeof value) return false;
  if (typeof value === 'number')
    return !(typeof schema.min === 'number' && value < schema.min) && !(typeof schema.max === 'number' && value > schema.max);
  if (typeof value !== 'string') return true;
  const max = typeof schema.maxLength === 'number' ? schema.maxLength : DEFAULT_TEXT_MAX;
  return value.length <= max && !(schema.required && !value.trim()) && (!!schema.multiline || !/\n/.test(value));
}

/**
 * What declaring a component's properties from its code would change: a property for each prop the code takes that
 * none declares, typed from the default the code writes (text, number, on/off; text when it writes none), and the
 * default of each property whose code writes another it takes as it is. Props whose default is some other value are
 * left to declare by hand. The properties the code never takes are listed, though none while the code hands its props
 * on, as a property may be read where the check cannot follow.
 */
export function codePropsSync(rows: SchemaRow[], taken: CodePropsTaken): CodePropsSync {
  const out: CodePropsSync = { add: [], defaults: [], manual: [], invalid: [], unread: [], ambiguous: false };
  const names = rows.map((r) => r.name.trim());
  if (new Set(names).size !== names.length) return { ...out, ambiguous: true };
  const byName = new Map(rows.map((r) => [r.name.trim(), r]));
  for (const { name, default: written, computed } of taken.props) {
    const value = written?.value;
    const row = byName.get(name);
    if (row) {
      if (isPrimitive(value) && row.schema.default !== value && takesDefault(row.schema, value))
        out.defaults.push({ name, was: row.schema.default, value, ...(written?.at ? { at: written.at } : {}) });
      continue;
    }
    try {
      checkPropName(name);
    } catch {
      out.invalid.push(name);
      continue;
    }
    const schema: Record<string, unknown> = {
      type: isPrimitive(value) ? typeof value : 'string',
      label: labelFromCodeName(name),
      default: isPrimitive(value) ? value : ''
    };
    if (typeof value === 'string' && /\n/.test(value)) schema.multiline = true;
    if ((written || computed) && !(isPrimitive(value) && takesDefault(schema, value))) out.manual.push(name);
    else out.add.push({ name, schema });
  }
  const reads = new Set([...taken.props.map((p) => p.name), ...taken.axes]);
  if (!taken.handed) out.unread = names.filter((n) => n && !reads.has(n));
  return out;
}

/**
 * The rows with each default the saved code changed carried into its property (#2831), so the placements that follow
 * the default show the new one: where the stored code wrote one literal for a stored property and the saved code
 * another, and the property's stored default was the stored code's while the rows leave it as stored (an edit of the
 * default in Properties in the same save wins). A renamed property is read under its stored name in the stored code and
 * its new one in the saved code. A default the property cannot take as it is stays for Declare from code to report.
 * `saved` is the stored schema the rows were made from. The same rows when nothing moves.
 */
export function sourceDefaults(
  rows: SchemaRow[],
  saved: Record<string, unknown>,
  before: CodePropsTaken | null | undefined,
  after: CodePropsTaken | null | undefined
): SchemaRow[] {
  if (!before || !after) return rows;
  const names = rows.map((r) => r.name.trim());
  if (new Set(names).size !== names.length) return rows;
  const literals = (taken: CodePropsTaken) =>
    new Map(taken.props.flatMap((p) => (isPrimitive(p.default?.value) ? [[p.name, p.default!.value] as const] : [])));
  const was = literals(before);
  const now = literals(after);
  const moved = new Map<string, string | number | boolean>();
  for (const row of rows) {
    const name = row.name.trim();
    const stored =
      row.orig !== undefined && Object.hasOwn(saved, row.orig) ? (saved[row.orig] as { default?: unknown } | undefined) : undefined;
    const old = row.orig === undefined ? undefined : was.get(row.orig);
    const value = now.get(name);
    if (!stored || old === undefined || value === undefined || old === value) continue;
    if (stored.default === old && row.schema.default === old && takesLiteral(row.schema, value)) moved.set(name, value);
  }
  if (!moved.size) return rows;
  return rows.map((r) => (moved.has(r.name.trim()) ? { ...r, schema: { ...r.schema, default: moved.get(r.name.trim()) } } : r));
}

/** Whether a property takes a literal the code writes as its default: as Declare from code would, or one of its choices. */
function takesLiteral(schema: Record<string, unknown>, value: string | number | boolean): boolean {
  if (schema.type === 'enum')
    return Array.isArray(schema.options) && (schema.options as Array<{ value?: unknown }>).some((o) => o?.value === value);
  // A date takes a calendar date (YYYY-MM-DD) or nothing; other text would be refused, and the save with it.
  if (schema.format === 'date' && typeof value === 'string' && value !== '' && !isCalendarDate(value)) return false;
  return takesDefault(schema, value);
}

const isCalendarDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/**
 * Declare from the code what `sync` found: the defaults it writes, then the properties it adds after those there
 * are. `drop` holds the keys of rows to take out at the same time (a new component's starter properties, never edited).
 */
export function declareFromCode(rows: SchemaRow[], sync: CodePropsSync, drop: string[] = []): SchemaRow[] {
  const defaults = new Map(sync.defaults.map((d) => [d.name, d.value]));
  const next = rows
    .filter((r) => !drop.includes(r.key))
    .map((r) => (defaults.has(r.name.trim()) ? { ...r, schema: { ...r.schema, default: defaults.get(r.name.trim()) } } : r));
  return [...next, ...sync.add.map((a): SchemaRow => ({ key: rowKey(), name: a.name, schema: structuredClone(a.schema) }))];
}

/**
 * The defaults the properties have that the code writes otherwise, which writing them into the code can settle (#3152):
 * where the code writes one plain literal of the same kind (text, number, on/off) that can be written over as it is,
 * and the property takes its own default (in its range, one of its choices), whether or not it could take the code's.
 * Nothing while two properties share a code name. `source` is the code the check read, which the offsets are in.
 */
export function defaultsForCode(
  rows: SchemaRow[],
  taken: CodePropsTaken,
  source: string
): Array<{ name: string; value: string | number | boolean; code: unknown; at: [number, number] }> {
  const names = rows.map((r) => r.name.trim());
  if (new Set(names).size !== names.length) return [];
  const byName = new Map(rows.map((r) => [r.name.trim(), r]));
  return taken.props.flatMap(({ name, default: written }) => {
    const row = byName.get(name);
    const value = row?.schema.default;
    if (
      !row ||
      !written?.at ||
      !isPrimitive(value) ||
      !isPrimitive(written.value) ||
      typeof value !== typeof written.value ||
      value === written.value
    )
      return [];
    const [start, end] = written.at;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= source.length)) return [];
    // An icon's default is an icon's name, which the code is handed as text.
    const takes = row.schema.type === 'icon' ? typeof value === 'string' && value !== '' : takesLiteral(row.schema, value);
    if (!takes || codeLiteral(value, source.slice(start, end)) === null) return [];
    return [{ name, value, code: written.value, at: written.at }];
  });
}

/**
 * The code with each default `defaultsForCode` found written in place of the literal there, as that literal is
 * quoted, leaving any it cannot write as it is; null when it writes none. `source` is the code the check read, which
 * the offsets are in.
 */
export function writeDefaultsToCode(source: string, defaults: ReturnType<typeof defaultsForCode>): string | null {
  let out = source;
  let limit = source.length;
  let wrote = false;
  for (const { value, at } of [...defaults].sort((a, b) => b.at[0] - a.at[0])) {
    const [start, end] = at;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= limit)) continue;
    const literal = codeLiteral(value, source.slice(start, end));
    if (literal === null) continue;
    out = out.slice(0, start) + literal + out.slice(end);
    limit = start;
    wrote = true;
  }
  return wrote ? out : null;
}

/**
 * The code with the properties it never reads written into its `$props()` (#5239), each with the property's default
 * when that is one plain value the code is handed as it is (text, a number, on/off, a choice, an icon), quoted as the
 * code quotes its other text defaults: after the last prop it takes by name, or before its `...rest`, one to a line
 * when the destructuring takes several lines. Null when the code has no one destructured `$props()` to write into, or
 * none of `names` can be written: one the script already declares, or one no property has under that name. `source`
 * is the code the check read, which the offsets are in.
 */
export function writePropsToCode(
  source: string,
  rows: SchemaRow[],
  taken: CodePropsTaken,
  names: string[]
): { code: string; names: string[] } | null {
  const pattern = taken.pattern;
  if (!pattern) return null;
  const [start, end] = pattern.at;
  const inside = (n: number | undefined) => n === undefined || (Number.isInteger(n) && n > start && n < end);
  if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= source.length)) return null;
  if (source[start] !== '{' || source[end - 1] !== '}' || !inside(pattern.last) || !inside(pattern.rest)) return null;
  const all = rows.map((r) => r.name.trim());
  if (new Set(all).size !== all.length) return null;
  const declared = new Set([...pattern.names, ...taken.props.map((p) => p.name)]);
  const quoteFrom = taken.props.find((p) => typeof p.default?.value === 'string' && p.default.at)?.default?.at;
  const quote = quoteFrom && ['"', "'", '`'].includes(source[quoteFrom[0]]) ? source[quoteFrom[0]] : "'";
  const entries: string[] = [];
  const wrote: string[] = [];
  for (const name of names) {
    const row = rows.find((r) => r.name.trim() === name);
    if (!row || declared.has(name) || !/^[A-Za-z_$][\w$]*$/.test(name)) continue;
    try {
      checkPropName(name);
    } catch {
      continue;
    }
    declared.add(name);
    const value = row.schema.default;
    // A default the property itself takes (in its range, one of its choices, a date), as the code is handed it.
    const takes =
      isPrimitive(value) &&
      PREVIEWED.has(String(row.schema.type)) &&
      (row.schema.type === 'icon' ? typeof value === 'string' : takesLiteral(row.schema, value));
    const literal = takes
      ? codeLiteral(value, typeof value === 'string' ? `${quote}${quote}` : typeof value === 'number' ? '0' : 'false')
      : null;
    entries.push(literal === null ? name : `${name} = ${literal}`);
    wrote.push(name);
  }
  if (!entries.length) return null;
  const eol = /\r\n/.test(source) ? '\r\n' : '\n';
  const lineStart = (at: number) => source.lastIndexOf('\n', at - 1) + 1;
  // The indentation of the line a prop already taken stands on, for a destructuring one prop to a line.
  const indentAt = (at: number) => /^[ \t]*/.exec(source.slice(lineStart(at)))![0];
  const insert = (at: number, text: string) => ({ code: source.slice(0, at) + text + source.slice(at), names: wrote });
  if (pattern.rest !== undefined) {
    const at = pattern.rest;
    // The rest stays last: on a line of its own, the new props go on lines of their own above it, comments and all.
    if (/^[ \t]*$/.test(source.slice(lineStart(at), at))) {
      const from = lineStart(at);
      return insert(from, entries.map((e) => `${indentAt(at)}${e},${eol}`).join(''));
    }
    return insert(at, entries.map((e) => `${e}, `).join(''));
  }
  if (pattern.last !== undefined) {
    const at = pattern.last;
    const nl = source.indexOf('\n', at);
    const close = end - 1;
    // What follows the last prop on its line: its comma and a comment, which stay with it.
    const after = nl >= 0 && nl < close ? source.slice(at, source[nl - 1] === '\r' ? nl - 1 : nl) : null;
    // A comment, a comma, and a comment after it, each one optional: a block comment closes on this line.
    const block = String.raw`\/\*(?:(?!\*\/).)*\*\/[ \t]*`;
    const tail = after === null ? null : new RegExp(String.raw`^[ \t]*(?:${block})?(,[ \t]*)?(?:\/\/.*|${block})?$`).exec(after);
    if (tail) {
      const indent = indentAt(at);
      const comma = tail[1] !== undefined;
      const lines = entries.map((e, i) => `${eol}${indent}${e}${comma || i < entries.length - 1 ? ',' : ''}`).join('');
      const eolAt = at + tail[0].length;
      // The last prop gets the comma it had none of, ahead of its comment.
      const code = comma
        ? source.slice(0, eolAt) + lines + source.slice(eolAt)
        : source.slice(0, at) + ',' + source.slice(at, eolAt) + lines + source.slice(eolAt);
      return { code, names: wrote };
    }
    return insert(at, entries.map((e) => `, ${e}`).join(''));
  }
  return insert(start + 1, ` ${entries.join(', ')} `);
}

/** `value` as the code writes a literal in the place of `written` (the literal there now, whose quotes it keeps); null when `written` is not a literal of that kind. */
function codeLiteral(value: string | number | boolean, written: string): string | null {
  if (typeof value === 'boolean') return written === 'true' || written === 'false' ? String(value) : null;
  // A number as written (`2`, `-2`, `- 2`), never one with a comment inside it to keep.
  if (typeof value === 'number')
    return /^-?\s*(?:\d|\.\d)[\w.+-]*$/.test(written) && Number.isFinite(value) ? String(Object.is(value, -0) ? 0 : value) : null;
  const quote = written[0];
  if (!['"', "'", '`'].includes(quote) || written[written.length - 1] !== quote || written.length < 2) return null;
  // Never a closing script tag inside the component's script.
  const safe = (text: string) => text.replace(/<\//g, '<\\/');
  // A carriage return written as one, since a template literal reads a written one as a line feed.
  if (quote === '`') return safe(`\`${value.replace(/[\\`]/g, '\\$&').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r')}\``);
  const json = JSON.stringify(value);
  if (quote === '"') return safe(json);
  return safe(`'${json.slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`);
}

/** The kinds of property whose unsaved default the preview shows: one plain value each. */
const PREVIEWED = new Set(['string', 'number', 'boolean', 'enum', 'icon']);

/**
 * The defaults edited in the rows that differ from the saved ones (`saved`, the schema the rows were made from), by
 * property name: only of properties kept under their saved name and type, of a kind with one plain value (text, a
 * number, on/off, a choice, an icon), and only defaults that are set.
 */
export function unsavedDefaults(rows: SchemaRow[], saved: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const name = row.name.trim();
    const was = row.orig === name && Object.hasOwn(saved, name) ? (saved[name] as Record<string, unknown> | undefined) : undefined;
    const schema = schemaOf(row);
    const value = schema.default;
    // Plain values only: a list's or rich text's default is laid out against its own schema as edited (a field
    // renamed), which the saved one would read otherwise.
    if (!was || !isPrimitive(value) || !PREVIEWED.has(String(schema.type)) || was.type !== schema.type || value === was.default) continue;
    out[name] = value;
  }
  return out;
}

/**
 * The unsaved defaults a component's preview shows in place of its saved ones (#3152): those of properties it has
 * saved that differ from the saved default and that the saved property takes as a value, as the preview checks them
 * (a number past a range widened in the same edit, or a choice added, waits for the save). Null when there are none.
 */
export function previewDefaults(
  def: ComponentDefinition,
  state: ProjectState,
  defaults: Record<string, unknown> | undefined
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(defaults ?? {})) {
    const saved = Object.hasOwn(def.properties, name) ? def.properties[name] : undefined;
    if (!saved || value === undefined || value === null || JSON.stringify(value) === JSON.stringify(saved.default)) continue;
    try {
      normalizeProp(saved, value, state, name);
    } catch {
      continue;
    }
    out[name] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** The rows without the properties named. */
export function removeProperties(rows: SchemaRow[], names: string[]): SchemaRow[] {
  const gone = new Set(names);
  return rows.filter((r) => !gone.has(r.name.trim()));
}

/** Whether a row is one of a new component's starter properties as the dialog began with it, never edited. */
export function starterUntouched(row: SchemaRow): boolean {
  const name = row.name.trim();
  return (
    !row.drafts &&
    row.orig === undefined &&
    Object.hasOwn(CODE_STARTER_PROPERTIES, name) &&
    JSON.stringify(schemaOf(row)) === JSON.stringify(CODE_STARTER_PROPERTIES[name as keyof typeof CODE_STARTER_PROPERTIES])
  );
}

/** Each property's rule problems (#4531), by property name, for the condition builder under it. */
export function groupedRuleProblems(def: Pick<ComponentDefinition, 'properties' | 'variantAxes'>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of propRuleProblems(def)) out.set(p.prop, [...(out.get(p.prop) ?? []), p.message]);
  return out;
}

/**
 * The rows with row `i` replaced by `next`, the other properties' rules following it when its name changes (#4531).
 * They follow it by the row, not the name: while the new name is empty or another row's, they stay on the last name
 * it had of its own (`ruleName`), and move on once it has one again.
 */
export function withRowRenamed(rows: SchemaRow[], i: number, taken: SchemaRow): SchemaRow[] {
  const { valueRenames, ...next } = taken;
  const named = withRowName(rows, i, next);
  if (!valueRenames?.length) return named;
  // Conditions testing for one of its options by an old value test for it by its new one.
  const prop = (named[i].ruleName ?? named[i].name).trim();
  return named.map((r, j) => {
    if (j === i) return r;
    const moved = renameRuleValues(r.schema, prop, valueRenames);
    return moved === r.schema ? r : { ...r, schema: moved };
  });
}

/** `schema` with each condition testing `prop` for a value renamed testing for its new one; the same object if none does. */
function renameRuleValues(
  schema: Record<string, unknown>,
  prop: string,
  renames: ReadonlyArray<{ from: string; to: string }>
): Record<string, unknown> {
  let changed = false;
  const move = (items: unknown) =>
    Array.isArray(items)
      ? items.map((x) => {
          const when = (x as { when?: { prop?: unknown; equals?: unknown } } | null)?.when;
          const r = when && when.prop === prop ? renames.find((y) => y.from === when.equals) : undefined;
          if (!r) return x;
          changed = true;
          return { ...(x as object), when: { ...when, equals: r.to } };
        })
      : items;
  const rules = move(schema.rules);
  const conditionalDefaults = move(schema.conditionalDefaults);
  if (!changed) return schema;
  return {
    ...schema,
    ...(schema.rules !== undefined ? { rules } : {}),
    ...(schema.conditionalDefaults !== undefined ? { conditionalDefaults } : {})
  };
}

function withRowName(rows: SchemaRow[], i: number, next: SchemaRow): SchemaRow[] {
  const was = rows[i];
  const ref = (was.ruleName ?? was.name).trim();
  // The row keeps the name the rules call it by until that can move to its new one.
  const placed = rows.map((x, j) =>
    j !== i ? x : next.name.trim() === ref ? { ...next, ruleName: undefined } : { ...next, ruleName: ref }
  );
  return settledRuleNames(placed);
}

/** The rows without row `i`: a name it held that another row's rules wait to move onto is free for them now (#4531). */
export function withRowRemoved(rows: SchemaRow[], i: number): SchemaRow[] {
  return settledRuleNames(rows.filter((_, j) => j !== i));
}

/**
 * The rows with the rules moved onto each row's own name from the one they still call it by (`ruleName`), all at once,
 * for every row whose name is now its own: not empty, no other row's, and not a name the rules still call another row
 * by (#4531). Two properties that swap names swap their rules too, once both have.
 */
function settledRuleNames(rows: SchemaRow[]): SchemaRow[] {
  const names = rows.map((r) => r.name.trim());
  const settling = new Set(
    rows.flatMap((r, i) => (r.ruleName !== undefined && names[i] && names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? [i] : []))
  );
  // A name the rules still call a row by that stays unsettled can't be taken yet: they would read the newcomer.
  for (let changed = true; changed;) {
    changed = false;
    for (const i of settling)
      if (rows.some((r, j) => j !== i && !settling.has(j) && r.ruleName !== undefined && r.ruleName.trim() === names[i])) {
        settling.delete(i);
        changed = true;
      }
  }
  if (!settling.size) return rows;
  const renames = [...settling].flatMap((i) =>
    rows[i].ruleName!.trim() !== names[i] ? [{ from: rows[i].ruleName!.trim(), to: names[i] }] : []
  );
  return rows.map((r, i) => {
    const moved = renames.length ? (renameRuleRefs({ [r.key]: r.schema }, renames)[r.key] as Record<string, unknown>) : r.schema;
    if (!settling.has(i)) return moved === r.schema ? r : { ...r, schema: moved };
    const { ruleName: _settled, ...rest } = r;
    return { ...rest, schema: moved };
  });
}
