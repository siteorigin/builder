/**
 * JSON Schema for component properties, generated from the component's own contract. Every object is closed
 * and every value has a concrete type, so the same schema works for native tool calling and for
 * grammar-constrained decoding on a local model.
 */
import type { ComponentDefinition, PropSchema, ScalarPropSchema, ShopifyBindingProp } from '@shared/types';
import { teaserFields } from '@shared/page-teasers';
import { MAX_CHOICES } from '@engine/values';
import { TABLE_LIMITS } from '@engine/table';
import { TEXT_LIMITS } from '@shared/text-limits';
import { requiredHint } from '@shared/required';
import { MAX_FILE_URL } from '@shared/video';
import { choosesEntries, LEAVE_OUT_PROP, listsEntries, SKIP_SHOWN_PROP } from '@shared/entry-feed';

export type JsonSchema = Record<string, unknown>;

const LINK_HELP = 'An internal route such as /about/, an https:// URL, mailto:, tel:, #anchor, or "" for no link.';
/** Text every link property's description holds, which tells a link field from other text. */
export const LINK_HELP_MARK = 'an https:// URL, mailto:, tel:, #anchor';

/** The same image shape, shared by reference where one schema covers many components. */
export const IMAGE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    assetId: { type: ['string', 'null'], description: 'An ID from search_assets, or null.' },
    alt: { type: 'string', maxLength: TEXT_LIMITS.imageAlt }
  },
  required: ['assetId', 'alt'],
  additionalProperties: false
};

/** Text every video property's description holds, which tells a video field from other text. */
export const VIDEO_HELP_MARK = "A library video's assetId";

/** A video (#1899), written as text: a library video's assetId, or an address. The stored value says which it is. */
const VIDEO_SCHEMA: JsonSchema = { type: 'string', maxLength: MAX_FILE_URL };

/**
 * A recording to play (#1945): a library recording's ID from search_assets, or an https:// address of one, never both.
 * Both keys are always sent, the one not used as null or "", so the shape works for constrained decoding too.
 */
export const AUDIO_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    assetId: { type: ['string', 'null'], description: 'The ID of a library recording from search_assets, or null.' },
    url: { type: 'string', maxLength: 2048, description: 'An https:// address of a recording, or "" when assetId is set.' }
  },
  required: ['assetId', 'url'],
  additionalProperties: false
};

/** A set of choices: `{ label }` adds one, and a saved `{ id, label, value }` keeps it (renamed or not). */
function choicesSchema(description?: string): JsonSchema {
  return {
    type: 'array',
    maxItems: MAX_CHOICES,
    ...(description ? { description } : {}),
    items: {
      type: 'object',
      properties: { id: { type: 'string' }, label: { type: 'string', maxLength: 200 }, value: { type: 'string', maxLength: 200 } },
      required: ['label'],
      additionalProperties: false
    }
  };
}

/** A required image: its assetId is a library image's ID, never null. */
export const REQUIRED_IMAGE_SCHEMA: JsonSchema = {
  ...IMAGE_SCHEMA,
  properties: {
    ...(IMAGE_SCHEMA.properties as Record<string, JsonSchema>),
    assetId: { type: 'string', minLength: 1, description: 'An ID from search_assets. Required: never null.' }
  }
};

/**
 * What a required property (see shared/required.ts) adds to a value's schema: no empty text, no missing picture, no
 * empty list, and the word in its description. The keys stay optional in their object: a patch leaves out what it
 * keeps.
 */
function requiring(s: PropSchema, schema: JsonSchema, compact = false): JsonSchema {
  if (!s.required) return schema;
  const out: JsonSchema = { ...schema };
  switch (s.type) {
    case 'string':
    case 'richtext':
    case 'link':
    case 'icon':
      out.minLength = 1;
      break;
    case 'enum':
      out.enum = s.options.map((o) => o.value).filter((v) => v.trim());
      break;
    case 'image':
      return compact
        ? { $ref: '#/$defs/requiredImage' }
        : { ...REQUIRED_IMAGE_SCHEMA, ...(schema.description ? { description: schema.description } : {}) };
    case 'choices':
    case 'list':
      out.minItems = Math.max(1, (schema.minItems as number | undefined) ?? 0);
      break;
    case 'table':
      out.properties = {
        ...(schema.properties as Record<string, JsonSchema>),
        rows: { ...((schema.properties as Record<string, JsonSchema>).rows ?? {}), minItems: 1 }
      };
      break;
    case 'number':
    case 'boolean':
    case 'object':
    case 'token':
    case 'audio':
    case 'video':
    case 'shopify':
      // Required in their description alone, below.
      break;
  }
  // A required link offers no "" for no link.
  if (typeof out.description === 'string')
    out.description = `${(s.type === 'link' ? out.description.replace(LINK_HELP, LINK_HELP.replace(', or "" for no link', '')) : out.description).replace(/\.$/, '')}. Required: ${requiredHint(s)}.`;
  return out;
}

/** Types only, for a schema that lists every component: labels there would cost more than the rest together. */
/** The first page grammar on a very small model can point only at real page routes. All other
 * destinations and optional image fields come back together with the full section definitions. */
export type InitialFields = { routes: readonly string[]; omitImages: boolean };
function compactScalar(s: ScalarPropSchema, first?: InitialFields): JsonSchema {
  if (s.type === 'link' && first?.routes.length) return { type: 'string', enum: s.required ? first.routes : ['', ...first.routes] };
  return requiring(s, compactScalarType(s), true);
}

function compactScalarType(s: ScalarPropSchema): JsonSchema {
  switch (s.type) {
    case 'choices':
      return choicesSchema();
    case 'shopify':
      return shopifySchema(s);
    case 'number':
      return { type: 'number', ...(s.min !== undefined ? { minimum: s.min } : {}), ...(s.max !== undefined ? { maximum: s.max } : {}) };
    case 'boolean':
      return { type: 'boolean' };
    case 'enum':
      return { type: 'string', enum: s.options.map((o) => o.value) };
    case 'image':
      return { $ref: '#/$defs/image' };
    case 'audio':
      return AUDIO_SCHEMA;
    default:
      // Text, links, icons and videos are written as strings, and so is a token: its ID.
      return { type: 'string' };
  }
}

function scalarSchema(s: ScalarPropSchema): JsonSchema {
  return requiring(s, scalarType(s));
}

function scalarType(s: ScalarPropSchema): JsonSchema {
  const description = s.label;
  switch (s.type) {
    case 'string':
      if (s.format === 'date')
        return { type: 'string', maxLength: 10, description: `${description}. A date written as YYYY-MM-DD, or "" for none.` };
      return { type: 'string', maxLength: s.maxLength ?? 2000, description };
    case 'richtext':
      // A plain string is the smallest form the value normalizer accepts, whatever the stored shape is.
      return {
        type: 'string',
        description: `${description}. Separate paragraphs with a blank line; **bold** and *italic* are allowed. End a line with \\ for a line break inside a paragraph.`
      };
    case 'number':
      return {
        type: 'number',
        ...(s.min !== undefined ? { minimum: s.min } : {}),
        ...(s.max !== undefined ? { maximum: s.max } : {}),
        description
      };
    case 'boolean':
      return { type: 'boolean', description };
    case 'enum':
      return { type: 'string', enum: s.options.map((o) => o.value), description };
    case 'link':
      return { type: 'string', description: `${description}. ${LINK_HELP}` };
    case 'image':
      return { ...IMAGE_SCHEMA, description };
    case 'video':
      return {
        ...VIDEO_SCHEMA,
        description: `${description}. ${VIDEO_HELP_MARK} from search_assets, or the address of a YouTube or Vimeo video or an MP4 or WebM file. Never make one up.`
      };
    case 'audio':
      return { ...AUDIO_SCHEMA, description: `${description}. A recording from the library (assetId) or an https:// address (url).` };
    case 'icon':
      return {
        type: 'string',
        maxLength: 80,
        description: `${description}. An icon name such as sparkles, compass, leaf, phone or mail, or an SVG's iconValue from search_assets ("asset:<assetId>").`
      };
    case 'choices':
      return choicesSchema(
        `${description}, in the order shown. Add a choice as { label }. Keep a saved choice by sending its id, label and value as read: renaming it keeps its id and value, so earlier answers stay together. Leave a choice out to remove it.`
      );
    case 'token':
      return {
        type: 'string',
        maxLength: 80,
        description: `${description}. The ID of one of the site's ${s.tokenGroup} tokens, such as ${TOKEN_EXAMPLES[s.tokenGroup] ?? `${s.tokenGroup}.name`}.`
      };
    case 'shopify':
      return {
        ...shopifySchema(s),
        description: `${description}. The Shopify ${s.bindingKind} it shows, copied exactly as another placement on this site holds it. Never make one up: bind_shopify_${s.bindingKind} chooses one from the store where it is offered, or the author chooses it in the Inspector.`
      };
  }
}

/** A Shopify product or collection as a placement holds it, or null for none unless one is required. */
function shopifySchema(s: ShopifyBindingProp): JsonSchema {
  const text = (maxLength: number): JsonSchema => ({ type: 'string', maxLength });
  return {
    type: s.required ? 'object' : ['object', 'null'],
    properties: { kind: { type: 'string', enum: [s.bindingKind] }, connectionId: text(64), id: text(300), handle: text(255) },
    required: ['kind', 'connectionId', 'id', 'handle'],
    additionalProperties: false
  };
}

/** A token ID of each group, as an example in a token property's description. */
const TOKEN_EXAMPLES: Partial<Record<string, string>> = {
  color: 'color.brand',
  space: 'space.md',
  radius: 'radius.md',
  shadow: 'shadow.md',
  font: 'font.body',
  container: 'container.content',
  border: 'border.default'
};

/** An object's fields, each a single value. Fields left out keep their current values. */
function objectSchema(s: Extract<PropSchema, { type: 'object' }>, compact: boolean, first?: InitialFields): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const [k, f] of Object.entries(s.fields))
    if (!(first?.omitImages && f.type === 'image' && !f.required)) properties[k] = compact ? compactScalar(f, first) : scalarSchema(f);
  return {
    type: 'object',
    ...(compact ? {} : { description: `${s.label}. Send the fields to change; fields left out keep their values.` }),
    properties,
    additionalProperties: false
  };
}

/**
 * A whole table in its short form: column names, then each row's texts in column order. Writing it replaces
 * the table; one cell, row or column is changed by ID with instance.editTable instead.
 */
function tableSchema(description?: string): JsonSchema {
  const text = (max: number): JsonSchema => (description ? { type: 'string', maxLength: max } : { type: 'string' });
  return {
    type: 'object',
    ...(description
      ? {
          description: `${description}. Column names, then one row per entry with one text per column, in column order; a cell is one line that may hold **bold**, *italic* and [label](/route/) links. A row { heading } heads the rows below it. Replaces the whole table; align a column (end for prices and times) with instance.editTable alignColumn.`
        }
      : {}),
    properties: {
      columns: { type: 'array', minItems: 1, maxItems: TABLE_LIMITS.columns, items: text(TABLE_LIMITS.label) },
      rows: {
        type: 'array',
        maxItems: TABLE_LIMITS.rows,
        items: {
          anyOf: [
            { type: 'array', maxItems: TABLE_LIMITS.columns, items: text(TABLE_LIMITS.cellSource) },
            { type: 'object', properties: { heading: text(TABLE_LIMITS.cellSource) }, required: ['heading'], additionalProperties: false }
          ]
        }
      }
    },
    required: ['columns', 'rows'],
    additionalProperties: false
  };
}

export function propJsonSchema(s: PropSchema): JsonSchema {
  if (s.type === 'table') return requiring(s, tableSchema(s.label));
  if (s.type === 'object') return requiring(s, objectSchema(s, false));
  if (s.type !== 'list') return scalarSchema(s);
  return requiring(s, listSchema(s));
}

function listSchema(s: Extract<PropSchema, { type: 'list' }>): JsonSchema {
  const properties: Record<string, JsonSchema> = {
    id: { type: 'string', description: 'Keep the existing item ID when editing an item. Omit it for a new item.' }
  };
  // A page list's fields left empty show the linked page's own values, which follow that page's later edits.
  const follows = new Map(s.pageTeaser ? teaserFields(s.pageTeaser) : []);
  for (const [k, f] of Object.entries(s.fields)) {
    const field = scalarSchema(f);
    const what = follows.get(k);
    if (what)
      field.description =
        what === 'image'
          ? `${field.description}. Leave assetId null to show the linked page's sharing image; choose one only to override it on this card.`
          : `${field.description}. Leave empty ("") to show the linked page's ${what}; set it only to override it on this card.`;
    else if (k === s.pageTeaser?.link) field.description = `${field.description}. The page this card stands for, by its route.`;
    properties[k] = field;
  }
  return {
    type: 'array',
    description: s.pageTeaser
      ? `${s.label}. One card per page, in the order shown; deleting a page removes its card.`
      : s.maxTopLevel !== undefined
        ? `${s.label}. At most ${s.maxTopLevel} items at the top level${s.fields.sub?.type === 'boolean' ? '; the rest show under a link above (sub: true)' : ''}.`
        : s.label,
    ...(s.min !== undefined ? { minItems: s.min } : {}),
    ...(s.max !== undefined ? { maxItems: s.max } : {}),
    items: { type: 'object', properties, additionalProperties: false }
  };
}

/** The closed object of a component's properties. */
/** Whether the model may write a property: a computed list (a feed of posts) is filled from a collection's entries. */
export function writableProp(s: PropSchema): boolean {
  return !(s.type === 'list' && s.feed);
}

/** An entry feed's `entry` property, for the model: the one entry it pins by ID, or empty for the automatic choice. */
const PINNED_ENTRY =
  'Pinned entry: the entryId (en_…, from list_collection_entries) of one published entry of the chosen collection to show in place of the automatic choice, whatever the category and tag; "" for automatic.';

/** An entry feed's `skipShown` property, for the model (#5748). */
const SKIP_SHOWN =
  "Leave out entries shown above: true to leave out the entries the post sections placed above this one on the same page list (a Featured post's lead, say), filling the count with the next ones instead.";

/** An entry feed's `leaveOut` property, for the model (#6717). */
const LEAVE_OUT =
  'Leave out this entry: one entry the page already shows some other way (a featured book above an "Also by" list), as entry:en_… (its entryId, from list_collection_entries), left out of this list before its category, tag and count, so the count fills with others; "" for none.';

export function propsJsonSchema(def: Pick<ComponentDefinition, 'properties'>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const pins = listsEntries(def);
  const told = (k: string, s: PropSchema) =>
    pins && k === 'entry' && s.type === 'string'
      ? PINNED_ENTRY
      : pins && k === SKIP_SHOWN_PROP && s.type === 'boolean'
        ? SKIP_SHOWN
        : pins && k === LEAVE_OUT_PROP && s.type === 'link'
          ? LEAVE_OUT
          : undefined;
  for (const [k, s] of Object.entries(def.properties))
    if (writableProp(s)) {
      const description = told(k, s);
      properties[k] = description ? { ...propJsonSchema(s), description } : propJsonSchema(s);
    }
  return { type: 'object', properties, additionalProperties: false };
}

/** Closed props with types only. The caller's schema must define #/$defs/image (IMAGE_SCHEMA), and #/$defs/requiredImage (REQUIRED_IMAGE_SCHEMA) when a component has a required image. */
export function compactPropsSchema(def: Pick<ComponentDefinition, 'properties'>, first?: InitialFields): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const [k, s] of Object.entries(def.properties)) {
    if (!writableProp(s) || (first?.omitImages && s.type === 'image' && !s.required)) continue;
    // These controls change the presentation, not the copy. Restore them with the full section grammar.
    if (first && !s.required && ['enum', 'token', 'boolean', 'number'].includes(s.type)) continue;
    // The entry a feed leaves out names an entry, which a grammar of page routes cannot (#6717): the full grammar has it.
    if (first && !s.required && k === LEAVE_OUT_PROP && choosesEntries(def.properties, k)) continue;
    if (s.type === 'table') {
      properties[k] = requiring(s, tableSchema(), true);
      continue;
    }
    if (s.type === 'object') {
      properties[k] = requiring(s, objectSchema(s, true, first), true);
      continue;
    }
    if (s.type !== 'list') {
      properties[k] = compactScalar(s, first);
      continue;
    }
    const fields: Record<string, JsonSchema> = { id: { type: 'string' } };
    for (const [f, x] of Object.entries(s.fields))
      if (!(first?.omitImages && x.type === 'image' && !x.required)) fields[f] = compactScalar(x, first);
    properties[k] = requiring(
      s,
      {
        type: 'array',
        ...(s.min !== undefined ? { minItems: s.min } : {}),
        ...(s.max !== undefined ? { maxItems: s.max } : {}),
        items: { type: 'object', properties: fields, additionalProperties: false }
      },
      true
    );
  }
  return { type: 'object', properties, additionalProperties: false };
}

/** Whether a schema has an object that accepts anything, or a value with no type. */
export function hasOpenSchema(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasOpenSchema);
  if (!v || typeof v !== 'object') return true;
  const o = v as Record<string, unknown>;
  if (!('type' in o || 'enum' in o || 'const' in o || 'oneOf' in o || 'anyOf' in o || '$ref' in o)) return true;
  if (o.type === 'object' && o.additionalProperties !== false) return true;
  for (const key of ['properties', '$defs']) if (o[key] && Object.values(o[key] as object).some(hasOpenSchema)) return true;
  for (const key of ['items', 'oneOf', 'anyOf']) if (o[key] !== undefined && hasOpenSchema(o[key])) return true;
  return false;
}
