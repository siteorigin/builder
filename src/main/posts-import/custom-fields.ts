/**
 * The custom fields a WordPress import offers (#3879), from those its posts have (wordpress-fields.ts): each typed by
 * what ACF says of it, else by its values, and named for the collection it would be a field of; and each post's value
 * as that field keeps it.
 */
import { checkPropName } from '@engine/schema';
import { isCalendarDate } from '@shared/dates';
import type { LinkValue } from '@shared/types';
import { ACF_TYPES, MAX_FIELD_CHARS, type CustomFieldType, type SourceField, type SourceFields } from './wordpress-fields';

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

/** `base` with number `i` on the end, within a name's 40 characters, never a reserved name (`item2`). */
function numbered(base: string, i: number): string {
  const name = `${base.slice(0, 40 - String(i).length)}${i}`;
  return validName(name) ? name : `wp${base[0].toUpperCase()}${base.slice(1, 38 - String(i).length)}${i}`;
}

/**
 * The custom fields `posts` have (each post's, as customFieldsOf read them), as the review offers them, in the order
 * they are first found: each typed by what ACF says of every value it has, else by the values themselves, and named
 * for the collection, which has `fields` already (by name, with their kinds and descriptions). A field an import made
 * for the same key is filled again; one the author made is filled only by the one key whose name is its own; any
 * other name already there, or another key's, is never taken. `chosen` are the meta keys ticked.
 */
export function offerCustomFields(
  posts: Iterable<SourceFields | undefined>,
  fields: Readonly<Record<string, { type: string; description?: string }>>,
  chosen: ReadonlySet<string>
): CustomFieldOffer[] {
  const found = new Map<string, { values: string[]; acf: Set<string>; untyped: boolean; label?: string }>();
  for (const p of posts) {
    for (const [key, f] of Object.entries(p ?? {})) {
      let k = found.get(key);
      if (!k) {
        // A key ticked already always counts, however many came before it.
        if (found.size >= MAX_OFFERS && !chosen.has(key)) continue;
        found.set(key, (k = { values: [], acf: new Set(), untyped: false }));
      }
      k.values.push(f.value);
      if (!f.acf) k.untyped = true;
      else {
        k.acf.add(f.acf);
        if (f.label && !k.label) k.label = f.label;
      }
    }
  }
  // Each key's kind: ACF's when every value has the same one (two post types may keep the same name as different
  // fields), else the narrowest every value fits.
  const typeOf = new Map(
    [...found].map(([key, k]) => [key, k.acf.size === 1 && !k.untyped ? ACF_TYPES[[...k.acf][0]] : inferType(k.values)])
  );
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
  // First the fields an earlier import made for these very keys, of the same kind.
  const made = new Map(
    Object.entries(fields).flatMap(([name, f]) => (f.description ? [[`${f.type}\n${f.description}`, name] as const] : []))
  );
  for (const key of found.keys()) {
    const name = made.get(`${typeOf.get(key)}\n${sourceNote(key)}`);
    if (name !== undefined && !taken.has(name)) {
      names.set(key, name);
      taken.add(name);
    }
  }
  // Then the rest, in the keys' own order, so the same keys always get the same names whatever order the export lists
  // them in. A field already there is filled by its name alone when this key alone names it and it says nothing of where
  // it came from: one with a hint may be an import's whose note the author changed, and another key's.
  const next = new Map<string, number>();
  for (const key of [...found.keys()].sort()) {
    if (names.has(key)) continue;
    const type = typeOf.get(key)!;
    const base = baseOf.get(key)!;
    const own = (n: string) => Object.hasOwn(fields, n);
    let name = base;
    if (taken.has(name) || (own(name) && (fields[name].type !== type || bases.get(base) !== 1 || fields[name].description))) {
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
  return [...found].map(([key, { values, acf, label }]) => {
    const type = typeOf.get(key)!;
    const name = names.get(key)!;
    const text = type === 'string';
    return {
      key,
      name,
      label: label || keyLabel(key),
      type,
      count: values.length,
      chosen: chosen.has(key),
      ...(Object.hasOwn(fields, name) ? { existing: true as const } : {}),
      ...(text && (acf.has('textarea') || values.some((v) => v.includes('\n'))) ? { multiline: true as const } : {}),
      ...(text && values.some((v) => v.length > TEXT_FIELD_CHARS) ? { long: true as const } : {})
    };
  });
}

/** What a collection field of `offer`'s kind is made with, as `collection.create` and `collection.update` take it. */
export function customFieldSchema(offer: CustomFieldOffer): Record<string, unknown> {
  return {
    type: offer.type,
    label: offer.label,
    description: sourceNote(offer.key),
    ...(offer.multiline ? { multiline: true } : {}),
    ...(offer.long ? { maxLength: MAX_FIELD_CHARS } : {})
  };
}

/** A post's value for `offer`, as the collection field keeps it; undefined when it can't be one. */
export function customFieldValue(offer: CustomFieldOffer, field: SourceField): string | number | boolean | LinkValue | undefined {
  const v = field.value;
  switch (offer.type) {
    case 'number': {
      const n = Number(v);
      return v && Number.isFinite(n) ? n : undefined;
    }
    case 'boolean':
      // ACF's true / false keeps 1 and 0.
      return /^(1|true)$/i.test(v) ? true : /^(0|false)$/i.test(v) ? false : undefined;
    case 'date':
      return compactDay(v) ?? undefined;
    case 'link':
      return webAddress(v) ? { type: 'url', target: v } : undefined;
    default:
      // A word operations keep for themselves is never the value of a field they read as a key (one named `…Id`).
      return /Id$/.test(offer.name) && (v === '__proto__' || v === 'constructor' || v === 'prototype') ? undefined : v;
  }
}
