import { z } from 'zod';
import { ID_SCHEMA } from './wire';

/**
 * The words and pictures a brief carries out to a writer and a submission carries back, as strict schemas that stand
 * on their own: no project model, no engine, nothing but zod, so the browser writer and the relay take them as they
 * are. They follow the project's own shapes (shared/richtext.ts, shared/types.ts) closely enough to convert one way and
 * the other, but they are the protocol's contract: what Builder does with a value is the desktop's to check when it
 * applies a proposal (#4336, #4337), through the same validated edits as everything else.
 */

/** A project's own identifier, as briefs name pages, nodes, entries, collections, fields, terms, authors and assets. */
export const PROJECT_KEY_SCHEMA = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/)
  // A record keyed by one of these would reach the object's prototype rather than a member of its own.
  .refine((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype', 'Not a usable identifier.');

/** A label or name shown to a writer. */
export const LABEL_MAX = 200;
/** One line a writer writes: a title, a description, a picture's description, a caption. */
export const LINE_MAX = 1000;
/** Free text: a plain text field, a note to the owner, a brief's instructions, a decision's feedback. */
export const TEXT_MAX = 20_000;
/** The most blocks one piece of rich text holds, and the most spans one run of text. */
export const MAX_RICH_BLOCKS = 2000;
export const MAX_RUN_SPANS = 500;
/** As shared/richtext.ts bounds them. */
export const MAX_LIST_DEPTH = 7;
export const MAX_TABLE_COLUMNS = 30;
export const MAX_TABLE_CELLS = 5000;
/** As shared/types.ts bounds a collection's gallery and list fields. */
export const MAX_GALLERY_PHOTOS = 24;
export const MAX_LIST_ROWS = 50;
export const MAX_LIST_CELLS = 20;
/** How many custom fields, taxonomies, terms, credits and choices a brief offers. */
export const MAX_BRIEF_FIELDS = 60;
export const MAX_CHOICES = 500;

const label = z.string().min(1).max(LABEL_MAX);
const line = z.string().max(LINE_MAX);
const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;

/** A link in text or a link field, as LinkValue writes it. */
export const LINK_SCHEMA = z.strictObject({
  type: z.enum(['page', 'url', 'email', 'tel', 'anchor', 'document', 'entry', 'collection', 'feed', 'storefront']),
  target: z.string().min(1).max(2048),
  anchor: z.string().max(LABEL_MAX).optional(),
  query: z.string().max(LINE_MAX).optional(),
  term: z.strictObject({ taxonomy: PROJECT_KEY_SCHEMA, id: PROJECT_KEY_SCHEMA }).optional(),
  newTab: z.boolean().optional(),
  rel: z
    .array(z.enum(['nofollow', 'sponsored', 'ugc']))
    .max(3)
    .refine(unique, 'A link relationship is named twice.')
    .optional(),
  count: z.strictObject({ event: z.string().max(LABEL_MAX).optional() }).optional()
});
export type EditorialLink = z.infer<typeof LINK_SCHEMA>;

/** A picture: one the library already has, offered by the brief, or one the writer attached to the submission. */
export const IMAGE_SOURCE_SCHEMA = z.union([z.strictObject({ assetId: PROJECT_KEY_SCHEMA }), z.strictObject({ attachmentId: ID_SCHEMA })]);
export type ImageSource = z.infer<typeof IMAGE_SOURCE_SCHEMA>;
/** A picture with its description, as an image field or slot holds it. No picture is a null source. */
export const IMAGE_REF_SCHEMA = z.strictObject({ source: IMAGE_SOURCE_SCHEMA.nullable(), alt: line, decorative: z.boolean().optional() });
export type ImageRef = z.infer<typeof IMAGE_REF_SCHEMA>;
const placedImage = IMAGE_REF_SCHEMA.refine((i) => i.source !== null, 'A picture is missing.');

export const SPAN_SCHEMA = z.strictObject({
  text: z.string().max(TEXT_MAX),
  strong: z.boolean().optional(),
  em: z.boolean().optional(),
  code: z.boolean().optional(),
  link: LINK_SCHEMA.optional()
});
/** One run of text: spans one after another, as a paragraph, a list item or a table cell holds them. */
export const RUN_SCHEMA = z.array(SPAN_SCHEMA).max(MAX_RUN_SPANS);
export type EditorialRun = z.infer<typeof RUN_SCHEMA>;

const textBlock = z.strictObject({
  type: z.enum(['p', 'h2', 'h3', 'h4', 'blockquote', 'pre']),
  spans: RUN_SCHEMA,
  lang: z
    .string()
    .regex(/^[\w+#.-]{1,40}$/)
    .optional()
});
const listBlock = z.strictObject({
  type: z.enum(['ul', 'ol', 'check']),
  items: z.array(RUN_SCHEMA).min(1).max(MAX_RICH_BLOCKS),
  depth: z.number().int().min(1).max(MAX_LIST_DEPTH).optional()
});
const tableBlock = z
  .strictObject({
    type: z.literal('table'),
    rows: z.array(z.array(RUN_SCHEMA).min(1).max(MAX_TABLE_COLUMNS)).min(1).max(MAX_TABLE_CELLS),
    head: z.literal(true).optional()
  })
  .refine(
    (t) => t.rows.every((r) => r.length === t.rows[0].length) && t.rows.length * t.rows[0].length <= MAX_TABLE_CELLS,
    'A table’s rows are not all as wide, or it has too many cells.'
  );
const ruleBlock = z.strictObject({ type: z.literal('hr') });
const imageBlock = z.strictObject({ type: z.literal('image'), image: placedImage, caption: line.optional() });

/** Rich text: blocks of text, lists, tables, rules and pictures, as shared/richtext.ts stores them but for its pictures. */
export const RICH_TEXT_SCHEMA = z.array(z.union([textBlock, listBlock, tableBlock, ruleBlock, imageBlock])).max(MAX_RICH_BLOCKS);
export type EditorialRichText = z.infer<typeof RICH_TEXT_SCHEMA>;

/** One credit of an entry's ordered byline: a site author by ID, or a name written as it is shown. */
export const CREDIT_SCHEMA = z.union([z.strictObject({ authorId: PROJECT_KEY_SCHEMA }), z.strictObject({ credit: label })]);
export type Credit = z.infer<typeof CREDIT_SCHEMA>;
/** A credit a brief offers: a site author with the name the writer sees, or a literal credit. */
export const CREDIT_OPTION_SCHEMA = z.union([z.strictObject({ authorId: PROJECT_KEY_SCHEMA, name: label }), z.strictObject({ credit: label })]);
export type CreditOption = z.infer<typeof CREDIT_OPTION_SCHEMA>;
/** A credit's identity, for comparing a submission's credits with a brief's offers. */
export const creditKey = (c: { authorId: string } | { credit: string }): string => ('authorId' in c ? `a:${c.authorId}` : `c:${c.credit}`);

const choice = <K extends string>(key: K) => z.strictObject({ [key]: PROJECT_KEY_SCHEMA, label } as { [P in K]: typeof PROJECT_KEY_SCHEMA } & { label: typeof label });

const fieldBase = {
  /** The field's name in the collection. */
  name: PROJECT_KEY_SCHEMA,
  label,
  required: z.boolean().optional(),
  help: line.optional()
};
const stringField = z.strictObject({
  ...fieldBase,
  kind: z.literal('string'),
  multiline: z.boolean().optional(),
  maxLength: z.number().int().min(1).max(TEXT_MAX).optional()
});
const numberField = z.strictObject({
  ...fieldBase,
  kind: z.literal('number'),
  min: z.number().optional(),
  max: z.number().optional(),
  integer: z.boolean().optional()
});
const booleanField = z.strictObject({ ...fieldBase, kind: z.literal('boolean') });
const enumField = z.strictObject({
  ...fieldBase,
  kind: z.literal('enum'),
  options: z
    .array(z.strictObject({ value: z.string().max(LABEL_MAX), label }))
    .min(1)
    .max(MAX_CHOICES)
    .refine((o) => unique(o.map((x) => x.value)), 'An option is offered twice.')
});
const imageField = z.strictObject({ ...fieldBase, kind: z.literal('image') });
const linkField = z.strictObject({ ...fieldBase, kind: z.literal('link') });
const richTextField = z.strictObject({ ...fieldBase, kind: z.literal('richtext') });
const dateField = z.strictObject({ ...fieldBase, kind: z.literal('date') });
const referenceField = z.strictObject({
  ...fieldBase,
  kind: z.literal('reference'),
  collectionId: PROJECT_KEY_SCHEMA,
  multiple: z.boolean().optional(),
  choices: z
    .array(choice('entryId'))
    .max(MAX_CHOICES)
    .refine((c) => unique(c.map((x) => x.entryId)), 'An entry is offered twice.')
});
const galleryField = z.strictObject({ ...fieldBase, kind: z.literal('gallery'), max: z.number().int().min(1).max(MAX_GALLERY_PHOTOS).optional() });
const audioField = z.strictObject({
  ...fieldBase,
  kind: z.literal('audio'),
  choices: z
    .array(choice('assetId'))
    .max(MAX_CHOICES)
    .refine((c) => unique(c.map((x) => x.assetId)), 'A recording is offered twice.')
});
/** What one cell of a list field's rows can be: single values only, never a list inside a list. */
const cellField = z.discriminatedUnion('kind', [stringField, numberField, booleanField, enumField, imageField, linkField, richTextField, audioField]);
const listField = z
  .strictObject({
    ...fieldBase,
    kind: z.literal('list'),
    itemLabel: label,
    fields: z
      .array(cellField)
      .min(1)
      .max(MAX_LIST_CELLS)
      .refine((f) => unique(f.map((x) => x.name)), 'A cell is named twice.'),
    min: z.number().int().min(0).max(MAX_LIST_ROWS).optional(),
    max: z.number().int().min(1).max(MAX_LIST_ROWS).optional()
  })
  .refine((l) => l.min === undefined || l.max === undefined || l.min <= l.max, 'The fewest rows are more than the most.');

/**
 * A collection's custom field as a writer is offered it: its name, its label and what it takes, in every kind a
 * collection has. Never the field's design or default: only what the writer needs to fill it in.
 */
export const FIELD_DESCRIPTOR_SCHEMA = z.discriminatedUnion('kind', [
  stringField,
  numberField,
  booleanField,
  enumField,
  imageField,
  linkField,
  richTextField,
  dateField,
  referenceField,
  galleryField,
  audioField,
  listField
]);
export type FieldDescriptor = z.infer<typeof FIELD_DESCRIPTOR_SCHEMA>;
type CellDescriptor = z.infer<typeof cellField>;

const inSet = (values: readonly string[], what: string) => z.string().refine((v) => values.includes(v), `Not one of the ${what} offered.`);

/** The schema a value of the field `d` must meet: its kind, and the bounds and choices the brief offered with it. */
export function fieldValueSchema(d: FieldDescriptor | CellDescriptor): z.ZodType {
  switch (d.kind) {
    case 'string': {
      const s = z.string().max(d.maxLength ?? TEXT_MAX);
      return d.multiline ? s : s.refine((v) => !/[\r\n]/.test(v), 'A one-line field holds a line break.');
    }
    case 'number': {
      let n = z.number();
      if (d.integer) n = n.int();
      if (d.min !== undefined) n = n.min(d.min);
      if (d.max !== undefined) n = n.max(d.max);
      return n;
    }
    case 'boolean':
      return z.boolean();
    case 'enum':
      return inSet(
        d.options.map((o) => o.value),
        'options'
      );
    case 'image':
      return IMAGE_REF_SCHEMA;
    case 'link':
      return LINK_SCHEMA.nullable();
    case 'richtext':
      return RICH_TEXT_SCHEMA;
    case 'date':
      return z.string().regex(/^(?:\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))?$/, 'Not a calendar day written YYYY-MM-DD.');
    case 'reference': {
      const ids = d.choices.map((c) => c.entryId);
      return d.multiple
        ? z
            .array(inSet(ids, 'entries'))
            .max(ids.length)
            .refine(unique, 'An entry is named twice.')
        : z.union([z.literal(''), inSet(ids, 'entries')]);
    }
    case 'gallery':
      return z
        .array(z.strictObject({ id: PROJECT_KEY_SCHEMA, image: placedImage, caption: line }))
        .max(d.max ?? MAX_GALLERY_PHOTOS)
        .refine((items) => unique(items.map((i) => i.id)), 'A photo is named twice.');
    case 'audio':
      return z
        .strictObject({
          assetId: inSet(
            d.choices.map((c) => c.assetId),
            'recordings'
          )
        })
        .nullable();
    case 'list': {
      const cells = Object.fromEntries(d.fields.map((f) => [f.name, fieldValueSchema(f).optional()]));
      return z
        .array(z.strictObject({ id: PROJECT_KEY_SCHEMA, values: z.strictObject(cells) }))
        .min(d.min ?? 0)
        .max(d.max ?? MAX_LIST_ROWS)
        .refine((rows) => unique(rows.map((r) => r.id)), 'A row is named twice.');
    }
  }
}

/** Every attachment ID a value names as a picture's source, wherever it sits in the value. */
export function attachmentRefs(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const v of value) attachmentRefs(v, into);
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.attachmentId === 'string' && Object.keys(record).length === 1) into.add(record.attachmentId);
    else for (const v of Object.values(record)) attachmentRefs(v, into);
  }
  return into;
}
