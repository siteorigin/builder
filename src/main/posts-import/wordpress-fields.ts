/**
 * A WordPress post's own custom fields (#3879): the scalar values its custom fields plugin (ACF) or its theme keeps in
 * its meta, such as an event's venue, a project's year or a team member's role. The reader keeps each post's that could
 * be one (customFieldsOf); the plan offers each one, typed from what ACF says of it or from the values themselves
 * (custom-fields.ts), and an import the author ticks it for makes it a field of the collection, each entry's value
 * its post's. The reader runs this half, apart from the engine.
 */
import type { PostMeta } from './wordpress-meta';
import { phpUnserialize } from './siteorigin';
import type { WordPressItem } from './wordpress-site';

/** One custom field's value as a post's meta holds it, with what its ACF field says of it, when the export has that. */
export interface SourceField {
  value: string;
  /** Its ACF field's type (`text`, `number`, `true_false`, `date_picker`, `url`...). */
  acf?: string;
  /** Its ACF field's label. */
  label?: string;
}

/** A post's custom fields by their meta key. */
export type SourceFields = Record<string, SourceField>;

/** What an ACF field (an `acf-field` item of the export) says of the values it keeps. */
export interface AcfField {
  type: string;
  label: string;
  /** It is inside another field (a repeater's or a flexible content block's): its values are rows of that one. */
  nested: boolean;
}

/** The longest value kept: as long as a text field can be. */
export const MAX_FIELD_CHARS = 4096;
/** The most custom fields read of one post: a site's own are a handful, a plugin's settings can be hundreds. */
const MAX_POST_FIELDS = 100;

/** The most of an ACF field's settings read: they are a few hundred characters. */
const ACF_SETTINGS_CHARS = 100_000;

/** A meta key that could be a field of the author's: letters, digits, dashes and underscores, not starting with one of the last two. */
const META_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * Meta keys plugins and themes keep for themselves (SEO settings, page builders' layouts and switches, sharing and
 * layout options), read elsewhere or never content: never offered. WordPress's own and ACF's references start with `_`.
 */
const PLUGIN_KEYS =
  /^(footnotes$|panels_data$|enclosure$|classic-editor-remember$|inline_featured_image$|sharing_disabled$|switch_like_status$|jabber_published$|email_notification$|timeline_notification$|spay_|jetpack|wpcom_|wp_|yoast|wpseo|rank_math|aioseo|seopress|elementor|siteorigin|so_|fl_builder|vc_|wpb_|tve_|ct_builder|oxygen|brizy|fusion_|avada_|et_|mfn-|ocean_|neve_|generate_|kadence_|astra|ast-|site-sidebar-layout$|site-content-layout$|site-post-title$|theme-transparent-header-meta$|slide_template$|amp_|ampforwp|essb_|geo_|wpml_|_?edit_)/i;

/** The kinds of collection field a custom field can become. */
export type CustomFieldType = 'string' | 'number' | 'boolean' | 'date' | 'link';

/** ACF field types whose stored value is one plain value, and the kind of field each becomes. */
export const ACF_TYPES: Record<string, CustomFieldType> = {
  text: 'string',
  textarea: 'string',
  email: 'string',
  password: 'string',
  select: 'string',
  radio: 'string',
  button_group: 'string',
  color_picker: 'string',
  time_picker: 'string',
  date_time_picker: 'string',
  number: 'number',
  range: 'number',
  true_false: 'boolean',
  date_picker: 'date',
  url: 'link'
};

/** ACF field types that keep other fields' values under their own name (`team_0_name`), each a row of theirs. */
const ACF_CONTAINERS = new Set(['repeater', 'flexible_content', 'group', 'clone']);

/**
 * The ACF field an `acf-field` item of the export defines, by its key (`field_5f1a...`, the item's slug), or null for
 * any other item or one that can't be read. `fieldIds` are the post IDs of the export's ACF fields, which a field
 * inside another has as its parent.
 */
export function acfFieldOf(item: WordPressItem, fieldIds: ReadonlySet<string>): [string, AcfField] | null {
  if (item.type !== 'acf-field' || !/^field_[A-Za-z0-9]+$/.test(item.slug)) return null;
  const settings = phpUnserialize(item.content.slice(0, ACF_SETTINGS_CHARS));
  const type = settings && typeof settings === 'object' && !Array.isArray(settings) && typeof settings.type === 'string' ? settings.type : '';
  if (!type) return null;
  return [item.slug, { type, label: item.title.replace(/\s+/g, ' ').trim().slice(0, 80), nested: fieldIds.has(item.parent) }];
}

/**
 * Whether customFieldsOf may read a post's meta `key` holding `value`, so a review keeps it between its choices (#3699):
 * any key that could be a field, hold a repeater's rows or be one of them (starting with a letter or digit), and any of
 * WordPress's own (starting with `_`) that is an ACF field's reference.
 */
export function customFieldMeta(key: string, value: string): boolean {
  return /^[A-Za-z0-9]/.test(key) || (key.startsWith('_') && /^field_[A-Za-z0-9]+$/.test(value.trim()));
}

/**
 * What acfFieldOf reads of an `acf-field` item, so a review keeps it between its choices (#3699): its post ID, key,
 * parent, label and settings.
 */
export function keptAcfField(item: WordPressItem): Pick<WordPressItem, 'id' | 'slug' | 'parent' | 'title' | 'content'> {
  return { id: item.id, slug: item.slug, parent: item.parent, title: item.title, content: item.content.slice(0, ACF_SETTINGS_CHARS) };
}

/** A value PHP serialized or JSON holding a list or an object: never one plain value. */
function structured(value: string): boolean {
  if (/^(a|O|C):\d+:/.test(value)) return true;
  if (!/^[[{]/.test(value)) return false;
  try {
    const v: unknown = JSON.parse(value);
    return !!v && typeof v === 'object';
  } catch {
    return false;
  }
}

/**
 * The custom fields of a post whose meta is `meta` that could be the author's own: each plain value whose key is no
 * plugin's or WordPress's, nor a row of a repeater, flexible content block or group (with its count). `acf` holds the
 * export's ACF fields by key. Undefined when it has none.
 */
export function customFieldsOf(meta: PostMeta, acf: ReadonlyMap<string, AcfField>): SourceFields | undefined {
  /** The ACF field a key's companion `_key` row names, when the export defines it. */
  const acfOf = (key: string): AcfField | undefined => {
    const ref = meta.get(`_${key}`)?.trim();
    return ref && /^field_[A-Za-z0-9]+$/.test(ref) ? acf.get(ref) : undefined;
  };
  // The keys holding other fields' values: a repeater's, flexible content's or group's own value is its count or its
  // layouts, and its values are under its name, `<name>_<row>_<field>` (a group's `<name>_<field>`).
  const containers = new Set<string>();
  for (const key of meta.keys()) {
    const def = acfOf(key);
    if (def && ACF_CONTAINERS.has(def.type)) containers.add(key);
  }
  // Without the field's definition, a key counting rows whose values the post has under its name: a row within the
  // count, or one ACF keeps a reference for (under layouts, only those). A key ACF defines as one plain value is
  // never one; every place a row number could start is tried, so `team_2026_0_name` is found under `team_2026` as well
  // as `team`.
  const counts = new Map<string, number>();
  const rowOf = (key: string, name: string, row: number): boolean => {
    const count = counts.get(name);
    return count !== undefined && (row < count || /^field_[A-Za-z0-9]+$/.test(meta.get(`_${key}`)?.trim() ?? ''));
  };
  for (const [name, raw] of meta) {
    const def = acfOf(name);
    if (containers.has(name) || (def && !ACF_CONTAINERS.has(def.type))) continue;
    const count = raw.trim();
    // Flexible content's layouts: its rows are known by ACF's references alone.
    if (/^a:\d+:/.test(count)) counts.set(name, 0);
    else if (/^\d+$/.test(count)) counts.set(name, Number(count));
  }
  // Only keys some row of it was found under: a count alone is a number.
  const rows = new Set<string>();
  for (const key of meta.keys()) for (const m of key.matchAll(/(?=_(\d+)_.)/g)) if (rowOf(key, key.slice(0, m.index), Number(m[1]))) rows.add(key.slice(0, m.index));
  const inside = (key: string) => {
    for (const name of containers) if (key === name || key.startsWith(`${name}_`)) return true;
    if (rows.has(key)) return true;
    for (const m of key.matchAll(/(?=_(\d+)_.)/g)) if (rows.has(key.slice(0, m.index)) && rowOf(key, key.slice(0, m.index), Number(m[1]))) return true;
    return false;
  };
  const out: SourceFields = {};
  let n = 0;
  for (const [key, raw] of meta) {
    if (n >= MAX_POST_FIELDS) break;
    if (!META_KEY.test(key) || PLUGIN_KEYS.test(key) || inside(key)) continue;
    const value = raw.trim();
    // A value longer than a text field holds is no field's: a plugin's cache, or a page of text.
    if (!value || value.length > MAX_FIELD_CHARS || structured(value)) continue;
    const def = acfOf(key);
    // A field inside another, or one ACF keeps as something other than one plain value (a picture's ID, the posts a
    // relationship names), is left to the author.
    if (def && (def.nested || !Object.hasOwn(ACF_TYPES, def.type))) continue;
    out[key] = { value, ...(def ? { acf: def.type, ...(def.label ? { label: def.label } : {}) } : {}) };
    n++;
  }
  return n ? out : undefined;
}
