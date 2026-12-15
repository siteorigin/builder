import { z } from 'zod';
import { isCalendarDate, isDateFieldValue } from '../dates';
import { ID_SCHEMA } from './wire';

/**
 * The words and pictures a brief carries out to a writer and a submission carries back, as strict schemas that stand
 * on their own: no project model, no engine, nothing but zod, so the browser writer and the relay take them as they
 * are. They follow the project's own shapes (shared/richtext.ts, shared/types.ts) closely enough to convert one way and
 * the other, but they are the protocol's contract: what SiteOrigin Studio does with a value is the desktop's to check when it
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
/** The highest number a numbered list begins at, as shared/richtext.ts has it. */
export const MAX_LIST_START = 999_999_999;
export const MAX_TABLE_COLUMNS = 30;
export const MAX_TABLE_CELLS = 5000;
/** As shared/types.ts bounds a collection's gallery and list fields. */
export const MAX_GALLERY_PHOTOS = 24;
export const MAX_LIST_ROWS = 50;
export const MAX_LIST_CELLS = 20;
/** As shared/gallery-field.ts bounds a photo's caption, and engine/collections.ts a reference field's entries. */
export const GALLERY_CAPTION_MAX = 300;
export const MAX_REFERENCES = 50;
/** A gallery photo's or a list row's ID, as shared/gallery-field.ts and shared/list-field.ts write them. */
const ITEM_ID_SCHEMA = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** How many custom fields, taxonomies, terms, credits and choices a brief offers. */
export const MAX_BRIEF_FIELDS = 60;
export const MAX_CHOICES = 500;

const label = z.string().min(1).max(LABEL_MAX);
const line = z.string().max(LINE_MAX);
const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;
const MAX_LINK_TARGET = 2048;

/**
 * Whether a link's target is an address its kind goes to. Zod runs this even when the target's own length check has
 * failed, so it bounds the length first, and every pattern here matches in one pass.
 */
function linkTargetFits(type: string, target: string): boolean {
  if (target.length > MAX_LINK_TARGET || !target.trim()) return false;
  switch (type) {
    case 'url':
      // A full web address, or one on this site (`/about/`, `#team`), which the engine reads as a page link.
      return /^https?:\/\/[^\s<>"]+$/i.test(target) || /^\/(?!\/)\S*$/.test(target) || /^#[A-Za-z][\w-]*$/.test(target);
    case 'email': {
      // The engine's rule (`name@domain.tld`, the domain holding a dot with something either side), checked in parts.
      if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(target)) return false;
      const domain = target.slice(target.indexOf('@') + 1);
      return domain.slice(1, -1).includes('.');
    }
    case 'tel':
      // As shared/richtext.ts's isTelephone: digits and the usual marks, with at least three digits.
      return /^[+0-9 ()./-]{3,30}$/.test(target) && !/\s\/|\/\s/.test(target) && (target.match(/\d/g)?.length ?? 0) >= 3;
    case 'anchor':
      return /^#?[A-Za-z][\w-]*$/.test(target);
    default:
      return true;
  }
}

/**
 * A link in text or a link field, as LinkValue writes it. Web, email and section links are held to the engine's own
 * rules (engine/values.ts), so no other scheme (javascript:, data:, file:) is ever proposed; a link to a page, an entry
 * or a library document is the desktop's to resolve when it applies the proposal.
 */
export const LINK_SCHEMA = z
  .strictObject({
    type: z.enum(['page', 'url', 'email', 'tel', 'anchor', 'document', 'entry', 'collection', 'feed', 'storefront']),
    target: z.string().min(1).max(MAX_LINK_TARGET),
    anchor: z.string().max(LABEL_MAX).optional(),
    query: z.string().max(LINE_MAX).optional(),
    // As long as a document link keeps (MAX_LINK_FRAGMENT), so no stored link leaves a body out of a brief.
    fragment: z.string().max(MAX_LINK_TARGET).optional(),
    open: z.literal(true).optional(),
    term: z.strictObject({ taxonomy: PROJECT_KEY_SCHEMA, id: PROJECT_KEY_SCHEMA }).optional(),
    authorId: PROJECT_KEY_SCHEMA.optional(),
    newTab: z.boolean().optional(),
    rel: z
      .array(z.enum(['nofollow', 'sponsored', 'ugc']))
      .max(3)
      .refine(unique, 'A link relationship is named twice.')
      .optional(),
    count: z.strictObject({ event: z.string().max(LABEL_MAX).optional() }).optional()
  })
  .refine((l) => linkTargetFits(l.type, l.target), 'Not an address a link of its kind goes to.');
export type EditorialLink = z.infer<typeof LINK_SCHEMA>;

/** A picture: one the library already has, offered by the brief, or one the writer attached to the submission. */
export const IMAGE_SOURCE_SCHEMA = z.union([z.strictObject({ assetId: PROJECT_KEY_SCHEMA }), z.strictObject({ attachmentId: ID_SCHEMA })]);
export type ImageSource = z.infer<typeof IMAGE_SOURCE_SCHEMA>;
/** A picture with its description, as an image field or slot holds it. No picture is a null source. */
export const IMAGE_REF_SCHEMA = z.strictObject({ source: IMAGE_SOURCE_SCHEMA.nullable(), alt: line, decorative: z.boolean().optional() });
export type ImageRef = z.infer<typeof IMAGE_REF_SCHEMA>;
const placedImage = IMAGE_REF_SCHEMA.refine((i) => i.source !== null, 'A picture is missing.');

/** The ID of a place in a text that links go to, as shared/richtext.ts has it: a heading's, or where a span's words begin (#6187). */
const PLACE_ID_SCHEMA = z.string().regex(/^[A-Za-z][\w-]{0,60}$/);
export const SPAN_SCHEMA = z.strictObject({
  text: z.string().max(TEXT_MAX),
  strong: z.boolean().optional(),
  em: z.boolean().optional(),
  code: z.boolean().optional(),
  id: PLACE_ID_SCHEMA.optional(),
  link: LINK_SCHEMA.optional()
});
/** One run of text: spans one after another, as a paragraph, a list item or a table cell holds them. */
export const RUN_SCHEMA = z.array(SPAN_SCHEMA).max(MAX_RUN_SPANS);
export type EditorialRun = z.infer<typeof RUN_SCHEMA>;

const textBlock = z
  .strictObject({
    type: z.enum(['p', 'h2', 'h3', 'h4', 'blockquote', 'pre']),
    spans: RUN_SCHEMA,
    id: PLACE_ID_SCHEMA.optional(),
    lang: z
      .string()
      .regex(/^[\w+#.-]{1,40}$/)
      .optional()
  })
  .refine((b) => b.id === undefined || /^h[234]$/.test(b.type), 'Only a heading has an ID of its own.')
  // As shared/richtext.ts has it: only a block of code names a language.
  .refine((b) => b.lang === undefined || b.type === 'pre', 'Only a block of code names a language.');
const listBlock = z
  .strictObject({
    type: z.enum(['ul', 'ol', 'check']),
    items: z.array(RUN_SCHEMA).min(1).max(MAX_RICH_BLOCKS),
    depth: z.number().int().min(1).max(MAX_LIST_DEPTH).optional(),
    start: z.number().int().min(0).max(MAX_LIST_START).optional()
  })
  .refine((b) => b.start === undefined || b.type === 'ol', 'Only a numbered list begins at a number.');
const tableBlock = z
  .strictObject({
    type: z.literal('table'),
    rows: z.array(z.array(RUN_SCHEMA).min(1).max(MAX_TABLE_COLUMNS)).min(1).max(MAX_TABLE_CELLS),
    head: z.literal(true).optional()
  })
  .refine(
    // An empty table is the row minimum's to refuse; zod runs this check on it all the same.
    (t) => !t.rows.length || (t.rows.every((r) => r.length === t.rows[0].length) && t.rows.length * t.rows[0].length <= MAX_TABLE_CELLS),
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
export const CREDIT_OPTION_SCHEMA = z.union([
  z.strictObject({ authorId: PROJECT_KEY_SCHEMA, name: label }),
  z.strictObject({ credit: label })
]);
export type CreditOption = z.infer<typeof CREDIT_OPTION_SCHEMA>;
/** A credit's identity, for comparing a submission's credits with a brief's offers. */
export const creditKey = (c: { authorId: string } | { credit: string }): string => ('authorId' in c ? `a:${c.authorId}` : `c:${c.credit}`);

const choice = <K extends string>(key: K) =>
  z.strictObject({ [key]: PROJECT_KEY_SCHEMA, label } as { [P in K]: typeof PROJECT_KEY_SCHEMA } & { label: typeof label });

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
// A date that includes a time takes a day alone or a day and its time of day, YYYY-MM-DDTHH:MM (#4228).
const dateField = z.strictObject({ ...fieldBase, kind: z.literal('date'), time: z.literal(true).optional() });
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
const galleryField = z.strictObject({
  ...fieldBase,
  kind: z.literal('gallery'),
  max: z.number().int().min(1).max(MAX_GALLERY_PHOTOS).optional()
});
const audioField = z.strictObject({
  ...fieldBase,
  kind: z.literal('audio'),
  choices: z
    .array(choice('assetId'))
    .max(MAX_CHOICES)
    .refine((c) => unique(c.map((x) => x.assetId)), 'A recording is offered twice.')
});
/** What one cell of a list field's rows can be: single values only, never a list inside a list. */
const cellField = z.discriminatedUnion('kind', [
  stringField,
  numberField,
  booleanField,
  enumField,
  imageField,
  linkField,
  richTextField,
  audioField
]);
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
/** Text of at most `max` UTF-16 code units, as the engine counts a field's length (zod's own max counts code points). */
const upTo = (max: number) => z.string().refine((v) => v.length <= max, `Longer than ${max} characters.`);

/**
 * The schema a value of the field `d` must meet: its kind, and the bounds and choices the brief offered with it. With
 * `filled` (a submission, not a brief's starting content), each required cell of a list's rows must be filled in.
 */
export function fieldValueSchema(d: FieldDescriptor | CellDescriptor, filled = true): z.ZodType {
  switch (d.kind) {
    case 'string': {
      const s = upTo(d.maxLength ?? TEXT_MAX);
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
      return 'time' in d && d.time
        ? z.string().refine((v) => v === '' || isDateFieldValue(v, true), 'Not a date written YYYY-MM-DD or YYYY-MM-DDTHH:MM.')
        : z.string().refine((v) => v === '' || isCalendarDate(v), 'Not a calendar day written YYYY-MM-DD.');
    case 'reference': {
      const ids = d.choices.map((c) => c.entryId);
      return d.multiple
        ? z.array(inSet(ids, 'entries')).max(MAX_REFERENCES).refine(unique, 'An entry is named twice.')
        : z.union([z.literal(''), inSet(ids, 'entries')]);
    }
    case 'gallery':
      return z
        .array(z.strictObject({ id: ITEM_ID_SCHEMA, image: placedImage, caption: upTo(GALLERY_CAPTION_MAX) }))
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
      const cells = Object.fromEntries(d.fields.map((f) => [f.name, fieldValueSchema(f, filled).optional()]));
      // A row's cells are read as its own members only, so a cell named like an object's method (`toString`) that the
      // row leaves out is absent rather than the inherited function.
      const ownCells = z.preprocess(
        (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.assign(Object.create(null), v) : v),
        z.strictObject(cells)
      );
      const row = z.strictObject({ id: ITEM_ID_SCHEMA, values: ownCells }).superRefine((r, ctx) => {
        if (!filled) return;
        for (const f of d.fields)
          if (f.required && fieldEmpty(f, Object.hasOwn(r.values, f.name) ? r.values[f.name] : undefined))
            ctx.addIssue({ code: 'custom', message: `“${f.label}” is required in every ${d.itemLabel}.` });
      });
      return z
        .array(row)
        .min(d.min ?? 0)
        .max(d.max ?? MAX_LIST_ROWS)
        .refine((rows) => unique(rows.map((r) => r.id)), 'A row is named twice.');
    }
  }
}

const blank = (v: unknown) => typeof v !== 'string' || v.trim() === '';
const runFilled = (run: unknown) => Array.isArray(run) && run.some((span) => !blank((span as { text?: unknown } | null)?.text));

/** Whether rich text says anything: a picture, or a word in any block, as shared/required.ts reads it. */
function richFilled(blocks: unknown): boolean {
  if (!Array.isArray(blocks)) return false;
  return blocks.some((b) => {
    const block = (b ?? {}) as { type?: unknown; spans?: unknown; items?: unknown; rows?: unknown };
    if (block.type === 'image') return true;
    if (runFilled(block.spans)) return true;
    if (Array.isArray(block.items) && block.items.some(runFilled)) return true;
    return Array.isArray(block.rows) && block.rows.some((r) => Array.isArray(r) && r.some(runFilled));
  });
}

/**
 * Whether a value of the field `d` leaves it empty, by shared/required.ts's rules: blank text, no picture, no link, no
 * recording, no entry, no photo, no row, rich text with nothing in it. False and zero are values.
 */
export function fieldEmpty(d: FieldDescriptor | CellDescriptor, v: unknown): boolean {
  if (v === undefined || v === null) return true;
  switch (d.kind) {
    case 'string':
    case 'enum':
    case 'date':
      return blank(v);
    case 'number':
      return typeof v !== 'number' || !Number.isFinite(v);
    case 'boolean':
      return typeof v !== 'boolean';
    case 'image':
      return !(v as { source?: unknown }).source;
    case 'richtext':
      return !richFilled(v);
    case 'reference':
      return d.multiple ? !Array.isArray(v) || !v.length : blank(v);
    case 'gallery':
    case 'list':
      return !Array.isArray(v) || !v.length;
    case 'link':
      return blank((v as { target?: unknown }).target);
    case 'audio':
      return false;
  }
}

/*
 * The picture walkers below read a value by its field's kind. A brief's own refinement runs them over its starting
 * content even where one of its values failed a check (zod runs an object's refinements after a child's check fails),
 * so each takes whatever it is given and never throws; on a value that met its schema, it finds every picture placed.
 */

/** The picture an image value places, if any. */
export function imageRefSources(image: unknown): ImageSource[] {
  const source = (image as { source?: unknown } | null | undefined)?.source;
  return source && typeof source === 'object' ? [source as ImageSource] : [];
}

/** Every picture a piece of rich text places. */
export function richTextImages(blocks: unknown): ImageSource[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((b) =>
    (b as { type?: unknown } | null)?.type === 'image' ? imageRefSources((b as { image?: unknown }).image) : []
  );
}

/**
 * Every picture a value of the field `d` places, read by the field's kind: never by a member's name, so a text field
 * called `assetId` is text and a recording is never a picture.
 */
export function fieldImages(d: FieldDescriptor | CellDescriptor, v: unknown): ImageSource[] {
  switch (d.kind) {
    case 'image':
      return imageRefSources(v);
    case 'richtext':
      return richTextImages(v);
    case 'gallery':
      return Array.isArray(v) ? v.flatMap((photo) => imageRefSources((photo as { image?: unknown } | null)?.image)) : [];
    case 'list':
      return Array.isArray(v)
        ? v.flatMap((row) => {
            const values = (row as { values?: unknown } | null)?.values;
            if (!values || typeof values !== 'object') return [];
            const cells = values as Record<string, unknown>;
            return d.fields.flatMap((f) => (Object.hasOwn(cells, f.name) ? fieldImages(f, cells[f.name]) : []));
          })
        : [];
    default:
      return [];
  }
}
