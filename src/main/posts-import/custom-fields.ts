/**
 * The custom fields a WordPress import offers (#3879), from those its posts have (wordpress-fields.ts): each typed by
 * what ACF says of it, else by its values, and named for the collection it would be a field of; and each post's value
 * as that field keeps it.
 */
import { loopCollection, loopMembers, queryCollectionOf } from '@engine/collection-sources';
import { fieldValue } from '@engine/collections';
import { checkPropName } from '@engine/schema';
import { allTrees, displayName } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { contentModeRefusal } from '@pipeline/content-mode';
import { normalizeCollectionQuery } from '@shared/collection-query';
import { newFieldSchema } from '@shared/content';
import { clipAtWord } from '@shared/clip-text';
import { isCalendarDate, isCalendarDateTime } from '@shared/dates';
import { isLookupKey, validateOperation, type EditOperation } from '@shared/ops';
import {
  isCollectionLoop,
  type Collection,
  type CollectionFieldSchema,
  type LinkValue,
  type OwnerRef,
  type ProjectState,
  type RepeatNode
} from '@shared/types';
import {
  ACF_POST_TYPES,
  ACF_TYPES,
  MAX_FIELD_CHARS,
  POST_ID,
  type AcfChoice,
  type CustomFieldType,
  type SourceField,
  type SourceFields
} from './wordpress-fields';

export type { CustomFieldType };

/** A custom field the review offers (#3879). */
export interface CustomFieldOffer {
  /** Its meta key on the old site, which the author ticks it by. */
  key: string;
  /** The collection field it becomes, by name. */
  name: string;
  label: string;
  type: CustomFieldType;
  /** How many of the posts have a value for it. */
  count: number;
  /** The author ticked it: the import makes it a field and fills it in. */
  chosen: boolean;
  /** The collection has a field of that name and kind already, which it fills in. */
  existing?: true;
  /** Text with line breaks in it, which a text field keeps only when it says so. */
  multiline?: true;
  /** Text longer than a text field holds unless it says more. */
  long?: true;
  /**
   * The choices it offers (#6205), when ACF says every value is one of the same set: a choice field of them, with “None”
   * first (the field's default, as an entry left without one shows it) and then any value a post keeps that ACF no
   * longer lists, labelled by itself. `choices` holds ACF's own, which an earlier import's field takes the labels of.
   */
  options?: AcfChoice[];
  choices?: AcfChoice[];
  /** The import updates the choices of the field an earlier import made for it to this export's (#6205). */
  relabel?: true;
  /**
   * The field an earlier import made for this key is another kind than this export says it is (#6144): ACF says so
   * (`acf`), or some of its values aren't of the field's kind. `kind` is the export's, `own` the field's and `field` its
   * label; `type` is `own`, which the values are read as, unless the author chose to change the field to the export's
   * kind (`conversion`, which the plan works out against the project).
   */
  conflict?: { kind: CustomFieldType; own: CustomFieldType; acf?: true; field: string; conversion?: FieldConversion };
  /**
   * The field is a list (#6204): some post keeps the key more than once (`add_post_meta` again under it), or an earlier
   * import made a list for it. Each post's values are its rows, in WordPress's order, each a value of `type`.
   */
  list?: true;
  /**
   * Some posts keep the key more than once, but it fills a field of one value an earlier import made (#6204): only each
   * post's first value comes in. `posts` keep it more than once, with `extra` values after their first in all; `example`
   * is the first such post's values, in order.
   */
  firstOnly?: { posts: number; extra: number; example: string[] };
  /**
   * Every value is a plain number, and they name the old site's posts and pages by their WordPress IDs (#6146): read as
   * links to them when `chosen`, each going to the post or page it names on the new site. `found` values name one the
   * import brings or the project has, and `unfound` name none: of those, `types` are the old site's types of the ones
   * the import doesn't bring, and `examples` the first few values. `fixed`: the field an earlier import made for the key
   * is a link field, which its values go in as links to whatever is chosen.
   */
  ids?: FieldIds;
  /**
   * The first few different values its posts keep, as the export has them (#6151), for the author to recognise the field
   * by: each post's first value, blanks left out, each cut short at a word.
   */
  values: string[];
}

/** What reading a custom field's values as links to the posts they name would do (#6146): see CustomFieldOffer.ids. */
export interface FieldIds {
  chosen: boolean;
  fixed?: true;
  found: number;
  unfound: number;
  types: string[];
  examples: string[];
}

/** What changing a field to the kind an export says it is would do (#6144), as the review shows it. */
export interface FieldConversion {
  /** The author chose it, and it can be done: the import changes the field. */
  chosen: boolean;
  /** Why the field can't be changed, when it can't: the field keeps its kind whatever was chosen. */
  blocked?: string;
  /** How many of the collection's entries have a value in it, each changed to the same value of the new kind. */
  values: number;
  /** The first of them, as it is and as it becomes. */
  example?: { from: string; to: string };
  /** How many entries with no value would show another default. */
  unset: number;
  /** What else of the collection reads the field and follows its new kind (its index's filters, its cards' facts...). */
  uses?: string[];
}

/** Text fields hold this many characters unless they say more. */
const TEXT_FIELD_CHARS = 2000;

const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/;
const BOOLEAN = /^(true|false)$/i;

/** An http(s) address, whole. */
function webAddress(v: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(v)) return false;
  try {
    return !!new URL(v).host;
  } catch {
    return false;
  }
}

/** ACF's date picker keeps a day as `20240115`: the day it names, written YYYY-MM-DD, or null. */
function compactDay(v: string): string | null {
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  const day = d ? `${d[1]}-${d[2]}-${d[3]}` : v;
  return isCalendarDate(day) ? day : null;
}

/**
 * Whether WordPress's value `v` reads as a value of a field of kind `type` exactly, nothing of it lost: a date with a
 * time only in a date field that includes one (`time`).
 */
function readsAs(type: CustomFieldType, v: string, time?: boolean): boolean {
  switch (type) {
    case 'number':
      // No more digits than a number keeps: `999999999999999.99` would be rounded.
      return NUMBER.test(v) && v.replace(/^-|\./g, '').replace(/^0+/, '').length <= 15;
    case 'boolean':
      return /^(1|0|true|false)$/i.test(v);
    case 'date':
      // A day and a time is a date too, for a date field that includes one (#6144).
      return compactDay(v) !== null || (!!time && isCalendarDateTime(v));
    case 'link':
      return webAddress(v);
    default:
      // A choice is any text: whether it is one of a field's own choices is the field's to say.
      return true;
  }
}

/** What a value of each kind of field is, as the review says one isn't. */
const KIND_NAMES: Record<CustomFieldType, string> = {
  string: 'text',
  number: 'a number',
  boolean: 'yes or no',
  date: 'a date',
  link: 'a web address',
  enum: 'a choice'
};

/**
 * The kinds of field an import may change (#6144). A choice is never changed back: it takes plain text, so one an
 * import made, or the author made, is filled with the values that are its options.
 */
const KINDS = new Set<string>(['string', 'number', 'boolean', 'date', 'link']);
/** The kinds of field a later import fills again: those, and a choice. */
const FILLABLE = new Set<string>([...KINDS, 'enum']);
/** The most choices one field offers, and the longest value one keeps, as the engine has them. */
const MAX_OPTIONS = 50;
const MAX_OPTION_CHARS = 60;
/** The label of the choice of none, which an entry with no value shows. */
const NO_CHOICE = 'None';

/**
 * The choices a field of ACF's `choices` offers (#6205), given the values the posts keep: a choice of none first (an
 * entry without a value shows the field's first choice), then ACF's in its order, then each value ACF doesn't list,
 * labelled by itself, so no post's value is lost. Undefined when they are more, or longer, than a choice field holds.
 */
function optionsFor(choices: readonly AcfChoice[], values: readonly string[]): AcfChoice[] | undefined {
  // A choice of none needs a label to be offered by.
  const blank = choices.find((c) => c.value === '');
  const none = { value: '', label: blank?.label.trim() ? blank.label : NO_CHOICE };
  return withValues([none, ...choices.filter((c) => c.value !== '').map((c) => ({ ...c }))], values);
}

/** `options` with each of `values` they don't offer after them, labelled by itself; undefined past what a choice field holds. */
function withValues(options: readonly AcfChoice[], values: Iterable<string>): AcfChoice[] | undefined {
  const out = [...options];
  const listed = new Set(out.map((o) => o.value));
  for (const v of values) {
    if (listed.has(v)) continue;
    listed.add(v);
    out.push({ value: v, label: v.replace(/\s+/g, ' ').trim().slice(0, 80) || v });
  }
  return out.length <= MAX_OPTIONS && out.every((o) => o.value.length <= MAX_OPTION_CHARS) ? out : undefined;
}

/**
 * An earlier import's choice field's choices (`own`) as this export has them (#6205): each it has keeps its value, with
 * ACF's label for it now when ACF lists it, and each it lacks (ACF's new ones, and values ACF doesn't list) comes after.
 * Undefined when that is more than a choice field holds.
 */
export function mergedOptions(own: readonly AcfChoice[], offer: CustomFieldOffer, add = true): AcfChoice[] | undefined {
  // A blank label is no label: the field keeps its own.
  const acf = new Map((offer.choices ?? []).filter((c) => c.label.trim()).map((c) => [c.value, c.label]));
  const merged = own.map((o) => ({ value: o.value, label: acf.get(o.value) ?? o.label }));
  const had = new Set(own.map((o) => o.value));
  if (add) for (const o of offer.options ?? []) if (!had.has(o.value)) merged.push({ ...o });
  return merged.length <= MAX_OPTIONS ? merged : undefined;
}

/** A field's settings, as offerCustomFields reads those the collection has. */
type OwnField = {
  type: string;
  label?: string;
  description?: string;
  time?: boolean;
  /** A list's cells, by name. */
  fields?: Readonly<Record<string, { type: string; format?: string }>>;
};

/** The one cell a list field an import makes holds each value in (#6204). */
export const LIST_CELL = 'value';

/** The kind of value a list field `f` an import made holds in each row (#6204): undefined when it isn't one. */
function listKind(f: OwnField): CustomFieldType | undefined {
  const cells = f.type === 'list' ? Object.entries(f.fields ?? {}) : [];
  if (cells.length !== 1 || cells[0][0] !== LIST_CELL) return undefined;
  const cell = cells[0][1];
  if (cell.type === 'string') return cell.format === 'date' ? 'date' : 'string';
  if (cell.type === 'enum') return 'enum';
  return cell.type === 'number' || cell.type === 'boolean' || cell.type === 'link' ? cell.type : undefined;
}

/** The ACF kind every value of a key has, when they all have one: two ACF types may be the same kind of field. */
function acfKind(k: { acf: Set<string>; untyped: boolean }): CustomFieldType | undefined {
  if (k.untyped || !k.acf.size) return undefined;
  const kinds = new Set([...k.acf].map((t) => ACF_TYPES[t]));
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

/** The kind of field values `values` read as when ACF doesn't say: the narrowest every one of them fits. */
function inferType(values: string[]): CustomFieldType {
  if (values.every((v) => NUMBER.test(v))) return 'number';
  if (values.every((v) => BOOLEAN.test(v))) return 'boolean';
  if (values.every((v) => isCalendarDate(v))) return 'date';
  if (values.every(webAddress)) return 'link';
  return 'string';
}

/** A field name from a meta key: `venue_url` is `venueUrl`. */
function fieldName(key: string): string {
  const words = key.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const name = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w[0].toLowerCase() + w.slice(1))).join('');
  return (/^[a-z]/.test(name) ? name : `field${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`).slice(0, 40);
}

/** Whether `name` can be a field's name, and a key an operation may carry. */
function validName(name: string): boolean {
  if (name === 'prototype') return false;
  try {
    checkPropName(name, 'Field');
    return true;
  } catch {
    return false;
  }
}

/** A label from a meta key: `venue_url` is “Venue url”. */
function keyLabel(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').trim();
  return (words[0].toUpperCase() + words.slice(1)).slice(0, 80);
}

/** The most custom fields a review offers: a site's own are a handful, and a plugin's settings are never worth hundreds. */
const MAX_OFFERS = 200;

/** What a field the import makes says of where it came from: how a later import of the same key knows it again. */
const SOURCE_NOTE = 'From the WordPress custom field “';
export const sourceNote = (key: string) => `${SOURCE_NOTE}${key}”.`;
/** What a field says of the key whose values it holds as links to the posts they name (#6146): a later import reads them so again. */
export const linksNote = (key: string) => `${SOURCE_NOTE}${key}”, linking to the posts it names.`;
/** The note the field `offer` fills says it came from. */
export const offerNote = (offer: Pick<CustomFieldOffer, 'key' | 'ids'>) =>
  offer.ids?.chosen ? linksNote(offer.key) : sourceNote(offer.key);

/** `base` with number `i` on the end, within a name's 40 characters, never a reserved name (`item2`). */
function numbered(base: string, i: number): string {
  const name = `${base.slice(0, 40 - String(i).length)}${i}`;
  return validName(name) ? name : `wp${base[0].toUpperCase()}${base.slice(1, 38 - String(i).length)}${i}`;
}

/** Whether `f` is a link field, or a list of links an import made (#6204): what a key read as links to posts fills (#6146). */
const linkField = (f: OwnField) => f.type === 'link' || listKind(f) === 'link';

/**
 * The custom fields `posts` have (each post's, as customFieldsOf read them), as the review offers them, in the order
 * they are first found: each typed by what ACF says of every value it has, else by the values themselves, and named
 * for the collection, which has `fields` already (by name, with their kinds and descriptions). A field an import made
 * for the same key is filled again; one the author made is filled only by the one key whose name is its own; any
 * other name already there, or another key's, is never taken. `chosen` are the meta keys ticked, and `links` those
 * whose values the author chose to read as links to the posts they name by their IDs (#6146): offered for a number
 * field whose every value is a plain number naming the old site's posts or pages (see idKeys). A field an earlier import
 * made a link for it reads them so whatever is chosen, and one it made of another kind never does.
 */
export function offerCustomFields(
  posts: Iterable<SourceFields | undefined>,
  fields: Readonly<Record<string, OwnField>>,
  chosen: ReadonlySet<string>,
  links: ReadonlySet<string> = new Set()
): CustomFieldOffer[] {
  const found = new Map<
    string,
    {
      values: string[];
      /** Each post's first value: all a field of one value takes (#6204). */
      firsts: string[];
      /** How many posts have it: `values` holds every value of a post that keeps it more than once (#6204). */
      posts: number;
      acf: Set<string>;
      untyped: boolean;
      label?: string;
      /** The posts that keep it more than once (#6204), the values after their first, and the first such post's. */
      repeats?: { posts: number; extra: number; example: string[] };
      /** ACF's choices for every value read so far, or null once one has none or another set (#6205). */
      choices?: AcfChoice[] | null;
      /**
       * Its values naming posts and pages by their IDs (#6146): how many are plain numbers, how many name a post or
       * page the import brings or the project has, how many one it doesn't (the types of those), the types of all
       * those named and which IDs they are, and the first few naming none the import brings.
       */
      ids: {
        plain: number;
        found: number;
        named: number;
        types: Set<string>;
        kinds: Set<string>;
        distinct: Set<string>;
        examples: string[];
      };
    }
  >();
  /** Value `v` of a key, counted among those naming posts by their IDs (#6146). */
  const countId = (
    ids: (typeof found extends Map<string, infer K> ? K : never)['ids'],
    v: Pick<SourceField, 'value' | 'ref' | 'refType'>
  ) => {
    // `0` names none: a placeholder for a post with nothing chosen.
    if (!POST_ID.test(v.value) && v.value !== '0') return;
    ids.plain++;
    if (v.ref || v.refType) ids.distinct.add(v.value);
    if (v.refType) ids.kinds.add(v.refType);
    if (v.ref) return void ids.found++;
    if (v.refType) {
      ids.named++;
      ids.types.add(v.refType);
    }
    if (ids.examples.length < 3 && !ids.examples.includes(v.value)) ids.examples.push(v.value);
  };
  for (const p of posts) {
    for (const [key, f] of Object.entries(p ?? {})) {
      let k = found.get(key);
      if (!k) {
        // A key ticked already always counts, however many came before it.
        if (found.size >= MAX_OFFERS && !chosen.has(key)) continue;
        found.set(
          key,
          (k = {
            values: [],
            firsts: [],
            posts: 0,
            acf: new Set(),
            untyped: false,
            ids: { plain: 0, found: 0, named: 0, types: new Set(), kinds: new Set(), distinct: new Set(), examples: [] }
          })
        );
      }
      k.values.push(f.value);
      k.firsts.push(f.value);
      k.posts++;
      countId(k.ids, f);
      // Kept more than once, even when only one of its rows holds a value (#6204).
      if (f.more) {
        // Every value is the field's (#6204), and says what kind it is.
        for (const m of f.more) {
          k.values.push(m.value);
          countId(k.ids, m);
        }
        k.repeats ??= { posts: 0, extra: 0, example: [] };
        if (f.more.length && !k.repeats.example.length) k.repeats.example = [f.value, ...f.more.map((m) => m.value)].slice(0, 5);
        if (f.more.length) k.repeats.posts++;
        k.repeats.extra += f.more.length;
      }
      if (!f.acf) k.untyped = true;
      else {
        k.acf.add(f.acf);
        if (f.label && !k.label) k.label = f.label;
      }
      // Choices only when every value's ACF field offers the same ones: two post types may keep one name as two fields.
      if (!f.choices) k.choices = null;
      else if (k.choices === undefined) k.choices = f.choices;
      // The values of one ACF field share its list: only another field's is compared.
      else if (k.choices && k.choices !== f.choices && JSON.stringify(k.choices) !== JSON.stringify(f.choices)) k.choices = null;
    }
  }
  // The choices of each key ACF says every value is one of the same set of (#6205), when a choice field holds them.
  const choicesOf = new Map<string, AcfChoice[]>();
  const optionsOf = new Map<string, AcfChoice[]>();
  for (const [key, k] of found) {
    if (!k.choices || k.untyped || acfKind(k) !== 'string') continue;
    choicesOf.set(key, k.choices);
    const options = optionsFor(k.choices, k.values);
    if (options) optionsOf.set(key, options);
  }
  // Each key's kind: ACF's when every value has one of the same kind (two post types may keep the same name as
  // different fields), a choice when it says which, else the narrowest every value fits.
  const typeOf = new Map<string, CustomFieldType>(
    [...found].map(([key, k]) => [key, optionsOf.has(key) ? 'enum' : (acfKind(k) ?? inferType(k.values))])
  );
  // The fields an earlier import made for keys whose values it read as links to the posts they name (#6146), by note.
  const madeLinks = new Set(Object.values(fields).flatMap((f) => (f.description && linkField(f) ? [f.description] : [])));
  // The keys whose values are numbers naming posts and pages by their IDs (#6146): every one plain, and a link made for
  // them before, or ACF saying they name posts and one of them doing so, or else (a count can happen to be a post's ID,
  // the default page's 2) at least half of them naming two or more posts and pages of the old site, all of one type.
  const idKeys = new Set(
    [...found].flatMap(([key, { values, acf, ids }]) => {
      const naming = ids.found + ids.named;
      // A link made before goes on only while the values name the old site's posts: another site's codes are no such links.
      const enough =
        (madeLinks.has(linksNote(key)) && naming > 0) ||
        ([...acf].some((t) => ACF_POST_TYPES.has(t))
          ? naming > 0
          : ids.distinct.size > 1 && ids.kinds.size <= 1 && naming * 2 >= values.length);
      return typeOf.get(key) === 'number' && ids.plain === values.length && enough ? [key] : [];
    })
  );
  const linked = new Set([...links].filter((key) => idKeys.has(key)));
  /** The keys whose field an earlier import made links to the posts they name (#6146), and those whose field can't be. */
  const fixed = new Set<string>();
  const unlinkable = new Set<string>();
  for (const key of idKeys) if (madeLinks.has(linksNote(key))) linked.add(key);
  for (const key of linked) typeOf.set(key, 'link');
  const baseOf = new Map(
    [...found.keys()].map((key) => {
      const base = fieldName(key);
      return [key, validName(base) ? base : `wp${base[0].toUpperCase()}${base.slice(1)}`.slice(0, 40)];
    })
  );
  const bases = new Map<string, number>();
  for (const base of baseOf.values()) bases.set(base, (bases.get(base) ?? 0) + 1);
  const names = new Map<string, string>();
  const taken = new Set<string>();
  const conflicts = new Map<string, NonNullable<CustomFieldOffer['conflict']>>();
  /** The keys that fill a list field (#6204): a new one, or one an earlier import made. */
  const lists = new Set([...found].flatMap(([key, k]) => (k.repeats ? [key] : [])));
  /**
   * Key `key` fills the collection's field `name`, whatever kind this export says it is (#6144): one key is never two
   * fields. Its values are read as the field's own kind. ACF saying it is another, or a value that isn't one of the
   * field's, is the author's to settle: the field keeps its kind, or becomes the export's (a choice, when ACF offers one:
   * #6205). A choice takes the values as text, as the field allows them, and is never changed.
   */
  const fill = (key: string, name: string) => {
    names.set(key, name);
    taken.add(name);
    const k = found.get(key)!;
    // Values naming posts (#6146) go on filling a link field the project has, whatever is chosen, since it holds no
    // number; never a field of another kind as links.
    if (idKeys.has(key)) {
      if (linkField(fields[name])) {
        fixed.add(key);
        linked.add(key);
      } else {
        unlinkable.add(key);
        linked.delete(key);
      }
    }
    // A list an earlier import made (#6204) takes every value as a row, read as its rows' kind: one that isn't is left out.
    const rowKind = listKind(fields[name]);
    if (rowKind) {
      lists.add(key);
      return void typeOf.set(key, rowKind);
    }
    // A field of one value takes each post's first (#6204), which alone say what kind they are.
    lists.delete(key);
    if (linked.has(key)) return void typeOf.set(key, 'link');
    // A choice an earlier import made keeps being one (#6205), whatever the repeats.
    if (k.repeats) typeOf.set(key, fields[name].type === 'enum' && optionsOf.has(key) ? 'enum' : (acfKind(k) ?? inferType(k.firsts)));
    else if (idKeys.has(key)) typeOf.set(key, acfKind(k) ?? inferType(k.values));
    const kind = typeOf.get(key)!;
    const own = fields[name].type;
    if (own === kind) return;
    if (!KINDS.has(own)) return void typeOf.set(key, 'string');
    const acf = acfKind(k) !== undefined;
    // Only each post's first value goes in it (#6204).
    if (acf || !k.firsts.every((v) => readsAs(own as CustomFieldType, v, fields[name].time)))
      conflicts.set(key, {
        kind,
        own: own as CustomFieldType,
        ...(acf ? { acf: true as const } : {}),
        field: fields[name].label || name
      });
    typeOf.set(key, own as CustomFieldType);
  };
  // First the fields an earlier import made for these very keys, whatever their kind. Of several made for the same
  // key, the one of the kind it says, else the first.
  const made = new Map<string, string[]>();
  for (const [name, f] of Object.entries(fields))
    if (f.description && (FILLABLE.has(f.type) || listKind(f))) made.set(f.description, [...(made.get(f.description) ?? []), name]);
  for (const key of found.keys()) {
    // Of a key read as links to posts (#6146), the fields made of it so first.
    const mine = [...(made.get(linksNote(key)) ?? []), ...(made.get(sourceNote(key)) ?? [])].filter((n) => !taken.has(n));
    if (mine.length) {
      // Of several, the one that holds as many values as the posts have, of the kind they are.
      const fits = (n: string) => (lists.has(key) ? listKind(fields[n]) === typeOf.get(key) : fields[n].type === typeOf.get(key));
      fill(
        key,
        mine.find(fits) ??
          (lists.has(key) ? (mine.find((n) => listKind(fields[n])) ?? mine.find((n) => fields[n].type === typeOf.get(key))) : undefined) ??
          mine[0]
      );
    }
  }
  // Then the rest, in the keys' own order, so the same keys always get the same names whatever order the export lists
  // them in. A field already there is filled by its name alone when this key alone names it, it is of the same kind and
  // it says nothing of where it came from: one with a hint may be an import's whose note the author changed, and
  // another key's. Filled, it takes this key's note (planOperations), and a later import knows it by that.
  const next = new Map<string, number>();
  for (const key of [...found.keys()].sort()) {
    if (names.has(key)) continue;
    const type = typeOf.get(key)!;
    const base = baseOf.get(key)!;
    const own = (n: string) => Object.hasOwn(fields, n);
    let name = base;
    // A list (#6204) is never one the author made: it takes a name of its own.
    if (
      taken.has(name) ||
      (own(name) && (lists.has(key) || fields[name].type !== type || bases.get(base) !== 1 || fields[name].description))
    ) {
      // A number on the end: never a name the collection has, nor another key's own, nor a reserved one. Counted on
      // from the last one this name was given, so many keys of one name never each count from 2.
      let i = next.get(base) ?? 2;
      do name = numbered(base, i++);
      while (taken.has(name) || own(name) || bases.has(name));
      next.set(base, i);
    }
    taken.add(name);
    names.set(key, name);
  }
  return [...found].map(([key, { values, firsts, posts, acf, label, repeats, ids }]) => {
    const type = typeOf.get(key)!;
    const options = optionsOf.get(key);
    // ACF's own choices, which an earlier import's choice field takes the labels of even when they are more than a new
    // field could offer.
    const choices = choicesOf.get(key);
    const name = names.get(key)!;
    const conflict = conflicts.get(key);
    const offered = idKeys.has(key) && !unlinkable.has(key);
    // What text keeps of its values, for a text field it is or may become.
    const text = type === 'string' || conflict?.kind === 'string';
    return {
      key,
      name,
      label: label || keyLabel(key),
      type,
      count: posts,
      chosen: chosen.has(key),
      ...(Object.hasOwn(fields, name) ? { existing: true as const } : {}),
      ...(text && (acf.has('textarea') || values.some((v) => v.includes('\n'))) ? { multiline: true as const } : {}),
      ...(text && values.some((v) => v.length > TEXT_FIELD_CHARS) ? { long: true as const } : {}),
      ...(options ? { options } : {}),
      ...(choices ? { choices } : {}),
      ...(conflict ? { conflict } : {}),
      // A field of one value is warned of only when a post has values it leaves out.
      ...(lists.has(key) ? { list: true as const } : repeats?.extra ? { firstOnly: repeats } : {}),
      values: valuesShown(lists.has(key) ? values : firsts),
      ...(offered
        ? {
            ids: {
              chosen: linked.has(key),
              ...(fixed.has(key) ? { fixed: true as const } : {}),
              found: ids.found,
              unfound: ids.plain - ids.found,
              types: [...ids.types].sort(),
              examples: ids.examples
            }
          }
        : {})
    };
  });
}

/** The most different values a field's offer shows (#6151), and how long each may be before it is cut short at a word. */
const VALUES_SHOWN = 3;
const VALUE_CHARS = 60;
const URL_CHARS = 400;

/** The first few different values of `values` an offer shows (#6151): blanks left out, runs of spaces as one, each cut at a word. */
function valuesShown(values: readonly string[]): string[] {
  const shown: string[] = [];
  for (const v of values) {
    const one = v.replace(/\s+/g, ' ').trim();
    if (!one) continue;
    // A web address is kept whole enough for the review to show its site and the end of its path (#6151).
    const { text } = clipAtWord(one, /^https?:\/\//i.test(one) ? URL_CHARS : VALUE_CHARS);
    if (!shown.includes(text)) shown.push(text);
    if (shown.length === VALUES_SHOWN) break;
  }
  return shown;
}

/**
 * What a collection field of `offer`'s kind is made with, as `collection.create` and `collection.update` take it. A list
 * (#6204) holds each value in its rows' one cell, a date as a day written YYYY-MM-DD, since a row holds no date field.
 */
export function customFieldSchema(offer: CustomFieldOffer): Record<string, unknown> {
  const text = {
    ...(offer.type === 'string' && offer.multiline ? { multiline: true } : {}),
    ...(offer.type === 'string' && offer.long ? { maxLength: MAX_FIELD_CHARS } : {}),
    // A choice keeps each post's value and offers ACF's label for it (#6205); “None” first is what an entry without one shows.
    ...(offer.type === 'enum' ? choiceSettings(offer.options ?? []) : {})
  };
  if (offer.list) {
    const cell =
      offer.type === 'date'
        ? { type: 'string', format: 'date', label: offer.label, default: '' }
        : offer.type === 'string'
          ? { type: 'string', label: offer.label, default: '', ...text }
          : offer.type === 'enum'
            ? { type: 'enum', label: offer.label, ...choiceSettings(offer.options ?? []) }
            : newFieldSchema(offer.type, offer.label, '');
    return {
      type: 'list',
      label: offer.label,
      description: offerNote(offer),
      itemLabel: offer.label.slice(0, 40),
      ...(offer.type === 'string' || offer.type === 'date' ? { titleField: LIST_CELL } : {}),
      fields: { [LIST_CELL]: cell },
      default: []
    };
  }
  return { type: offer.type, label: offer.label, description: offerNote(offer), ...text };
}

/** A choice field's options and its default: the choice of none, wherever it is, else the first. */
function choiceSettings(options: readonly AcfChoice[]): { options: AcfChoice[]; default: string } {
  return { options: options.map((o) => ({ ...o })), default: options.some((o) => o.value === '') ? '' : (options[0]?.value ?? '') };
}

/** A post's value for `offer`, as the collection field keeps it; undefined when it can't be one. */
export function customFieldValue(offer: CustomFieldOffer, field: SourceField): string | number | boolean | LinkValue | undefined {
  const v = field.value;
  switch (offer.type) {
    case 'number': {
      // One the export says is another kind is taken only as it is (#6144): a code such as `00123` is no number.
      if (offer.conflict && offer.conflict.kind !== offer.type && !readsAs('number', v)) return undefined;
      // Nor is it a row of a list of numbers (#6204), which a later export may fill with text.
      if (offer.list && !NUMBER.test(v)) return undefined;
      const n = Number(v);
      return v && Number.isFinite(n) ? n : undefined;
    }
    case 'boolean':
      // ACF's true / false keeps 1 and 0.
      return /^(1|true)$/i.test(v) ? true : /^(0|false)$/i.test(v) ? false : undefined;
    case 'date':
      // A day and a time goes in a date field that includes one (#6144): one that doesn't refuses it.
      return compactDay(v) ?? (isCalendarDateTime(v) ? v : undefined);
    case 'link':
      // A post's ID goes to the post or page it names (#6146), when the author chose to read it so; one naming none is no link.
      if (offer.ids?.chosen) return field.ref ? { ...field.ref } : undefined;
      // An address on the old site goes where the reader found it goes on the new one (#6136).
      return field.link ? { ...field.link } : webAddress(v) ? { type: 'url', target: v } : undefined;
    default:
      // A word operations keep for themselves is never the value of a field they read as a key (one named `…Id`, `field`).
      return isLookupKey(offer.name, v) ? undefined : v;
  }
}

/** A field's value as WordPress would keep it: what an export of it would say, read again as another kind of field. */
function storedText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  // A web address alone: a link that opens in a new tab, or says more of itself, is more than text keeps.
  if (v && typeof v === 'object' && (v as LinkValue).type === 'url' && Object.keys(v).every((k) => k === 'type' || k === 'target'))
    return (v as LinkValue).target;
  return undefined;
}

/** A field's value as the review shows it. */
function shown(v: unknown): string {
  return typeof v === 'boolean' ? (v ? 'yes' : 'no') : (storedText(v) ?? '');
}

/** The settings of a collection that read its fields by name, which changing a field's kind may undo, as the review names each. */
const FIELD_USES: Array<[keyof Collection['settings'], string]> = [
  ['browse', 'the filters and sort its index gives visitors'],
  ['archiveSort', 'the order its index lists entries in'],
  ['archiveDates', 'which entries its index lists by date'],
  ['structuredData', 'what its entries tell search engines'],
  ['cardFields', 'the facts its cards show']
];

/** A field changed to the kind an export says it is (#6144): its new schema, and each entry's value as it becomes. */
/** A change chosen for a field (#6144): from the kind it was to the kind the export says. */
export interface FieldKindChoice {
  own: CustomFieldType;
  kind: CustomFieldType;
}

export interface FieldChange {
  name: string;
  schema: CollectionFieldSchema;
  /** Each entry's value that changes kind with it, by entry ID. */
  values: Record<string, unknown>;
  /** Only its choices change, to the export's labels and those it lacks (#6205): its kind and values stay. */
  relabel?: true;
}

/**
 * What changing `collection`'s field `offer.name` to the kind its export says (`offer.conflict.kind`) would do to
 * `state` (#6144), and the change itself when `chosen` and it can be made. It keeps its label, note, group and whether
 * it is required, and every value any entry has in it, written as the same value of the new kind; it can't be changed
 * when one of them, or a default of its own, has none, or when the engine would refuse it or undo another setting that
 * reads it (a layout showing it, a list of entries filtered by it, the index's sort).
 */
export function fieldConversion(
  state: ProjectState,
  collection: Collection,
  offer: CustomFieldOffer,
  chosen: boolean
): { conversion: FieldConversion; change?: FieldChange } {
  const { kind, field: label } = offer.conflict!;
  const { name } = offer;
  const settings = collection.settings;
  const was = settings.fields![name];
  const id = settings.id;
  /** `v` as a value of the new kind, or undefined when it has none. */
  const asNew = (v: unknown, schema: CollectionFieldSchema): unknown => {
    const text = storedText(v);
    // An empty date is a date's own blank: text left blank on purpose stays blank.
    if (text === '' && kind === 'date') return '';
    if (text === undefined || !readsAs(kind, text)) return undefined;
    const next = customFieldValue({ ...offer, type: kind, conflict: undefined, ids: undefined }, { value: text });
    if (next === undefined) return undefined;
    try {
      const kept = fieldValue(state, schema, next, label);
      return JSON.stringify(kept) === JSON.stringify(next) ? kept : undefined;
    } catch {
      return undefined;
    }
  };
  // A choice offers, after ACF's, each value an entry already keeps that ACF doesn't list (#6205), as one a post brings
  // would be: an entry's code the export has dropped is no reason to refuse the change.
  const ownDefault = JSON.stringify(was.default) !== JSON.stringify(newFieldSchema(was.type, was.label, id).default);
  const kept = [
    // A default of its own too, which entries without a value show.
    ownDefault ? storedText(was.default) : undefined,
    ...Object.values(collection.entries).map((e) => (Object.hasOwn(e.values ?? {}, name) ? storedText(e.values[name]) : undefined))
  ].filter((t): t is string => !!t);
  const options = kind === 'enum' ? (withValues(offer.options ?? [], kept) ?? offer.options) : offer.options;
  // Its own settings that every kind has; the rest are the old kind's, and the new one's start as a new field's.
  const base = customFieldSchema({ ...offer, type: kind, label: was.label, ...(options ? { options } : {}) });
  const schema = {
    ...base,
    ...(was.description !== undefined ? { description: was.description } : {}),
    ...(was.group !== undefined ? { group: was.group } : {}),
    ...(was.required !== undefined ? { required: was.required } : {})
  } as CollectionFieldSchema;
  const fresh = newFieldSchema(kind, was.label, id).default;
  let blocked: string | undefined;
  if (ownDefault) {
    // A default of its own is changed with it, when it can be.
    const d = asNew(was.default, { ...schema, default: fresh } as CollectionFieldSchema);
    if (d === undefined) blocked = `${label} has a default of its own (“${shown(was.default)}”), which isn’t ${KIND_NAMES[kind]}.`;
    else (schema as { default: unknown }).default = d;
  }
  const values: Record<string, unknown> = {};
  let unset = 0;
  let example: FieldConversion['example'];
  // An entry with no value shows the field's default, which may show something else once it is another kind.
  const nowShown = asNew(was.default, schema);
  const defaultChanges = JSON.stringify(nowShown) !== JSON.stringify((schema as { default?: unknown }).default ?? fresh);
  for (const e of Object.values(collection.entries)) {
    if (!Object.hasOwn(e.values ?? {}, name)) {
      if (defaultChanges) unset++;
      continue;
    }
    const v = e.values[name];
    const next = asNew(v, schema);
    if (next === undefined) {
      blocked ??=
        storedText(v) === undefined
          ? `“${e.title}” has a link in ${label} with settings of its own, which ${KIND_NAMES[kind]} can’t keep.`
          : `“${e.title}” has “${shown(v).slice(0, 60)}” in ${label}, which isn’t ${KIND_NAMES[kind]}.`;
      continue;
    }
    values[e.id] = next;
    // A choice is shown by its label (#6205): what an editor picks it by.
    const picked = schema.type === 'enum' ? schema.options.find((o) => o.value === next)?.label : undefined;
    example ??= { from: shown(v), to: picked ?? shown(next) };
  }
  // Anything on the site that reads the field from the collection's entries: its layout and archive layout, a loop of
  // them, or a list or a question's choices filled from them, whether it shows the field, passes it on, compares it,
  // sorts by it or is shown by it. What it shows, or what it picks, may change with the kind, as the engine says of the
  // layout, so the author takes it out there first (#6144).
  const named = new RegExp(`"field\\.${name}[".]`);
  /** Whether `raw` is a query of the collection's entries. */
  const ofIt = (owner: OwnerRef, raw: unknown) => {
    const q = normalizeCollectionQuery(raw);
    return !!q && queryCollectionOf(state, owner, q)?.settings.id === id;
  };
  let reader: string | undefined;
  let unread: string | undefined;
  if (!blocked)
    for (const { owner, tree, label: page } of allTrees(state)) {
      // A theme's designs are fixed theme data.
      if (owner.kind === 'component' && state.components[owner.id]?.owner === 'theme') continue;
      const layout = (owner.kind === 'template' || owner.kind === 'archive') && owner.id === id;
      let loops: ReadonlyMap<string, RepeatNode> | undefined;
      try {
        for (const n of Object.values(tree?.nodes ?? {})) {
          if (!n || typeof n !== 'object' || !named.test(JSON.stringify(n))) continue;
          const itsOwn =
            layout ||
            (n.kind === 'repeat' && isCollectionLoop(n) && loopCollection(state, owner, n)?.settings.id === id) ||
            // A list or a question's choices filled from the entries, each by its own query.
            (n.kind === 'instance' &&
              [...Object.values(n.listSources ?? {}), ...Object.values(n.choiceSources ?? {})].some(
                (raw) => ofIt(owner, (raw as { query?: unknown } | undefined)?.query) && named.test(JSON.stringify(raw))
              )) ||
            ((loops ??= loopMembers(tree)).has(n.id) && loopCollection(state, owner, loops.get(n.id)!)?.settings.id === id);
          if (!itsOwn) continue;
          let shown: string | undefined;
          try {
            shown = displayName(state, n);
          } catch {
            // A node damaged by hand is named by its ID.
          }
          reader = `“${shown || n.id}” in ${page}`;
          break;
        }
      } catch {
        // A tree damaged by hand can't be read through: whether it reads the field can't be told.
        unread ??= page;
      }
      if (reader) break;
    }
  if (!blocked && !reader && unread)
    blocked = `${unread} can’t be read through to tell whether it reads ${label}: fix it before changing the field’s kind.`;
  if (!blocked && reader)
    blocked = `${reader} reads ${label}, and may show or pick something else once it is ${KIND_NAMES[kind]}: take it out there before changing its kind.`;
  // What else of the collection reads the field by its name: each follows its new kind, or is undone by it.
  const reads = (v: unknown) => {
    const json = JSON.stringify(v ?? null);
    return json.includes(`"field.${name}"`) || json.includes(`"${name}"`);
  };
  const uses: string[] = [];
  if (!blocked) {
    // Tried as the import makes it: each value taken out, the field changed, and each put back as the new kind.
    const entries = Object.keys(values);
    const ops = [
      ...entries.map((entryId) => ({ type: 'entry.update', collectionId: id, entryId, values: { [name]: null } })),
      { type: 'collection.update', collectionId: id, fields: { ...settings.fields, [name]: schema } },
      ...entries.map((entryId) => ({ type: 'entry.update', collectionId: id, entryId, values: { [name]: values[entryId] } }))
    ] as EditOperation[];
    try {
      for (const op of ops) {
        const v = validateOperation(op);
        if (!v.ok) throw new Error(v.message);
      }
      // Content mode keeps the collection's fields as they are.
      const refused = contentModeRefusal(state, ops);
      if (refused) throw new Error(refused.message);
      const after = applyOperations(state, ops).state.collections[id].settings;
      // Against the settings as any change to the fields leaves them, so tidying what reads no field is no change.
      let before = settings;
      try {
        const same = [
          { type: 'collection.update', collectionId: id, fields: { ...settings.fields } as Record<string, unknown> }
        ] as EditOperation[];
        before = applyOperations(state, same).state.collections[id].settings;
      } catch {
        // Settings the engine can't keep as they are: compared as they are.
      }
      const undone = FIELD_USES.filter(([k]) => JSON.stringify(after[k]) !== JSON.stringify(before[k])).map(([, what]) => what);
      if (undone.length) blocked = `${settings.name} reads ${label} for ${undone.join(' and ')}, which changing its kind would undo.`;
      else if (was.required && !(after.fields?.[name] as { required?: boolean } | undefined)?.required)
        blocked = `${label} is required, which it can’t be as ${KIND_NAMES[kind]}.`;
      else uses.push(...FIELD_USES.filter(([k]) => reads(settings[k])).map(([, what]) => what));
    } catch (e) {
      blocked = (e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '');
    }
  }
  const conversion: FieldConversion = {
    chosen: chosen && !blocked,
    ...(blocked ? { blocked } : {}),
    values: Object.keys(values).length,
    ...(example ? { example } : {}),
    unset,
    ...(uses.length && !blocked ? { uses } : {})
  };
  return conversion.chosen ? { conversion, change: { name, schema, values } } : { conversion };
}
