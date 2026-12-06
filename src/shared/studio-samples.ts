/**
 * Component Studio's sample content: the property values a component is previewed with, to see how its design holds
 * up. Never stored: they reach only the isolated preview (see @shared/component-preview), so a design is tried with
 * long copy or empty fields without touching its starting content or any placement.
 */
import type { ComponentDefinition, ListItem, ListProp, ObjectProp, PropSchema, ScalarPropSchema, StringProp } from '@shared/types';
import { isImageBlock, isListBlock, mapRuns, spanRuns, toRichText, type RichBlock, type RichSpan, type RichText } from '@shared/richtext';
import { MAX_RICH_BLOCKS, MAX_RICH_CHARS } from '@engine/values';
import { tableSamples } from '@engine/table-fixtures';
import { FORM_SERVICES, TURNSTILE_PROP, namesFormFields, readsFormServices } from '@shared/form-contract';

/** What the studio fills the component with: its starting content, long copy, nothing in the fields that can be empty, or a table to try. */
export type StudioSample = 'defaults' | 'long' | 'empty' | 'rtl' | 'largest';
export const STUDIO_SAMPLES: ReadonlyArray<{ value: StudioSample; label: string; hint: string }> = [
  { value: 'defaults', label: 'Starting content', hint: 'The content a new placement starts with' },
  { value: 'long', label: 'Long copy', hint: 'Longer text and more list items, to see how the design copes' },
  { value: 'empty', label: 'Empty fields', hint: 'Text, images and lists left empty, to see what shows without them' },
  { value: 'rtl', label: 'Right-to-left table', hint: 'Tables filled with right-to-left words, on a right-to-left page' },
  { value: 'largest', label: 'Largest table', hint: 'The most a table holds, 12 columns by 60 rows' }
];
export const isStudioSample = (v: unknown): v is StudioSample => STUDIO_SAMPLES.some((s) => s.value === v);

const FILLER =
  'This is a longer sample line, written to show how the design copes when an author writes more than the starting content does, across several lines on a narrow screen.';
/** At most this many items in a list made longer, so a stress test never becomes a wall of cards. */
const LONG_ITEMS = 8;

/** Text made longer, kept inside the property's own limit (and on one line when it takes one). */
function longer(text: string, max = 2000, multiline = false): string {
  const base = text.trim();
  const joined = base ? `${base} ${FILLER}` : FILLER;
  const out = multiline && base ? `${base}\n${FILLER}` : joined;
  return out.length > max ? out.slice(0, max).trimEnd() : out;
}

function longerSpans(spans: RichSpan[]): RichSpan[] {
  if (!spans.length) return [{ text: FILLER }];
  return [...spans.map((s) => ({ ...s })), { text: ` ${FILLER}` }];
}

/** The characters rich text holds, counted as the normalizer counts them against its limit. */
const richChars = (blocks: RichText) =>
  blocks.reduce(
    (n, b) =>
      n +
      (isImageBlock(b)
        ? b.alt.length + (b.caption?.length ?? 0)
        : spanRuns(b)
            .flat()
            .reduce((m, sp) => m + sp.text.length, 0)),
    0
  );

/** Rich text made longer, or undefined (its starting value kept) when the longer form would pass rich text's limits. */
function longerRich(value: unknown): RichText | undefined {
  // Stored as the canonical blocks, or as a hand-edited document may still hold it (plain strings).
  const blocks = toRichText(value);
  if (!blocks.length) return [{ type: 'p', spans: [{ text: FILLER }] }];
  // A picture (only an article's text has them) keeps its caption as it is.
  // A block of code keeps its text as written.
  const out = blocks.map((b): RichBlock => (b.type === 'pre' ? b : mapRuns(b, longerSpans)));
  // One more paragraph after the last text block, so a design sized for one paragraph shows how it grows.
  const longer: RichText = [...out, { type: 'p', spans: [{ text: FILLER }] }];
  return longer.length > MAX_RICH_BLOCKS || richChars(longer) > MAX_RICH_CHARS ? undefined : longer;
}

/**
 * Words of a property's name that mark a string a component reads as data rather than shows as copy: the last word
 * (`feedUrl`, `propertySlug`, `APIKey`, `currencySymbol`, `latitude`, a map's `address`), or `currency` anywhere (`currencyCode`).
 */
const DATA_NAME_WORDS = new Set([
  'url',
  'uri',
  'href',
  'src',
  'slug',
  'endpoint',
  'path',
  'id',
  'key',
  'token',
  'symbol',
  'currency',
  'email',
  'domain',
  'host',
  'latitude',
  'longitude',
  'lat',
  'lng',
  'lon',
  'address'
]);
const nameWords = (name: string) => name.split(/(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|[_-]/u).map((w) => w.toLowerCase());
function dataNamed(name: string): boolean {
  const words = nameWords(name);
  return DATA_NAME_WORDS.has(words[words.length - 1]) || words.includes('currency');
}

/**
 * Whether a string value is shaped like data, not prose: one unbroken token that is an address (a URL, a path, an
 * anchor) or a lowercase slug or identifier (`cliffside-lantern`, `pk_live_123`). A single word of copy (`Services`),
 * a price (`$49`) or a figure (`98%`) is still copy.
 */
function dataShaped(value: string): boolean {
  const v = value.trim();
  if (!v || /\s/.test(v)) return false;
  return (
    /^(?:https?|mailto|tel|wss?|ftp|data):/i.test(v) ||
    /^(?:\.{0,2}\/|#|\?)/.test(v) ||
    /^[^/]+(?:\/[^/]*){2,}$/.test(v) ||
    /^[\p{Ll}\d]+(?:[-_.][\p{Ll}\d]+)+$/u.test(v)
  );
}

/**
 * Whether long copy leaves a string as it is: one with a format (a date) or that a component reads as data (a URL, a
 * slug, an identifier, a symbol), judged by its name and its value, so a component that fetches with it still loads.
 */
function keepsAsData(name: string, schema: StringProp, value: string): boolean {
  return !!schema.format || dataNamed(name) || dataShaped(value);
}

/** A scalar's long sample, or undefined to keep its starting value (numbers, choices, links, images, icons and data). */
function longScalar(name: string, schema: ScalarPropSchema, value: unknown): unknown {
  if (schema.type === 'string') {
    const text = typeof value === 'string' ? value : typeof schema.default === 'string' ? schema.default : '';
    return keepsAsData(name, schema, text) ? undefined : longer(text, schema.maxLength, schema.multiline);
  }
  if (schema.type === 'richtext') return longerRich(value);
  return undefined;
}

/** A scalar's empty sample, or undefined to keep its starting value (what has no empty form: numbers, choices, icons). */
function emptyScalar(schema: ScalarPropSchema): unknown {
  if (schema.type === 'string') return '';
  if (schema.type === 'richtext') return [];
  if (schema.type === 'image') return { assetId: null, alt: '' };
  // A link to nowhere, as clearing it in the Inspector leaves it: what shows only with a link (a button) goes.
  if (schema.type === 'link') return { type: 'none', target: '' };
  return undefined;
}

function fieldsOf(
  fields: Record<string, ScalarPropSchema>,
  values: Record<string, unknown>,
  make: (schema: ScalarPropSchema, value: unknown, name: string) => unknown,
  keep?: string
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...values };
  for (const [name, schema] of Object.entries(fields)) {
    if (name === keep) continue;
    const v = make(schema, Object.hasOwn(values, name) ? values[name] : schema.default, name);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

/**
 * The fields of a list item or an object, their text longer; undefined when one holds rich text that cannot grow
 * within its limits, which a sample cannot send as it is either (the preview checks it afresh, with no saved value
 * to let it stand): the property then keeps its starting value.
 */
function longFields(
  fields: Record<string, ScalarPropSchema>,
  values: Record<string, unknown>,
  key?: string
): Record<string, unknown> | undefined {
  let fits = true;
  const out = fieldsOf(
    fields,
    values,
    (schema, value, name) => {
      const v = longScalar(name, schema, value);
      if (v === undefined && schema.type === 'richtext') fits = false;
      return v;
    },
    key
  );
  return fits ? out : undefined;
}

/**
 * A list made fuller, its items' text longer. `key` names a field that identifies an item (a form field's name): the
 * starting items keep theirs, and the added ones are left without, for the preview to give them names of their own.
 */
function longList(schema: ListProp, key?: string): ListItem[] | undefined {
  const base = Array.isArray(schema.default) ? schema.default : [];
  const max = Math.min(schema.max ?? LONG_ITEMS, LONG_ITEMS);
  const count = Math.max(base.length, Math.min(max, Math.max(base.length * 2, 3)));
  const items: ListItem[] = [];
  for (let i = 0; i < count; i++) {
    const from = base.length ? base[i % base.length] : ({ id: '' } as ListItem);
    // Items repeated past the starting ones get IDs of their own, so each is its own item on the page.
    const id = i < base.length ? from.id : `${from.id || 'item'}-sample-${i}`;
    const fields = longFields(schema.fields, from, key);
    if (!fields) return undefined;
    const item = { ...fields, id } as ListItem;
    if (key && i >= base.length) item[key] = '';
    items.push(item);
  }
  return items;
}

/**
 * The sample property values to preview `def` with (undefined for its starting content): long copy makes every text
 * longer and lists fuller, within each property's limits; empty clears every text, rich text, image and link and keeps
 * lists to their fewest items, cleared the same way. Lists that fill themselves from a collection's entries are left as
 * they are.
 */
export function studioSampleProps(def: ComponentDefinition, sample: StudioSample): Record<string, unknown> | undefined {
  if (sample === 'defaults') return undefined;
  // A table's own samples change nothing else.
  if (sample === 'rtl' || sample === 'largest') {
    const tables = tableSamples(def, {}, sample);
    return Object.keys(tables).length ? tables : undefined;
  }
  const out: Record<string, unknown> = tableSamples(def, {}, sample);
  // A form's fields are sent under their names: those stay, so no two fields share one.
  const formKey = namesFormFields(def) ? 'name' : undefined;
  // Settings read as data however they are written: what a form service needs (a Netlify form name, an access key),
  // and the collection, category, tag and pinned entry an entry feed lists.
  const dataProps = new Set<string>(readsFormServices(def) ? [...Object.values(FORM_SERVICES).map((s) => s.prop), TURNSTILE_PROP] : []);
  if (Object.values(def.properties).some((s) => s.type === 'list' && s.feed === 'entries'))
    for (const p of ['collection', 'category', 'tag', 'entry']) dataProps.add(p);
  for (const [name, schema] of Object.entries(def.properties) as Array<[string, PropSchema]>) {
    let v: unknown;
    if (schema.type === 'list') {
      if (schema.feed) continue;
      const key = name === 'fields' ? formKey : undefined;
      // Empty keeps the fewest items the list allows, each with its fields cleared.
      v =
        sample === 'long'
          ? longList(schema, key)
          : (Array.isArray(schema.default) ? schema.default : [])
              .slice(0, schema.min ?? 0)
              .map((it) => ({ ...fieldsOf(schema.fields, it, (s) => emptyScalar(s), key), id: it.id }));
    } else if (schema.type === 'object') {
      const values = (schema as ObjectProp).default ?? {};
      v = sample === 'long' ? longFields(schema.fields, values) : fieldsOf(schema.fields, values, (s) => emptyScalar(s));
    } else if (schema.type === 'table') continue;
    else if (sample === 'long' && dataProps.has(name)) continue;
    else v = sample === 'long' ? longScalar(name, schema, schema.default) : emptyScalar(schema);
    if (v !== undefined) out[name] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Whether a sample fills at least one of the component's fields with something other than its starting value. */
export function sampleChanges(def: ComponentDefinition, sample: StudioSample): boolean {
  const props = studioSampleProps(def, sample);
  if (!props) return false;
  return Object.entries(props).some(
    ([name, v]) => JSON.stringify(v) !== JSON.stringify((def.properties as Record<string, { default?: unknown }>)[name]?.default)
  );
}
