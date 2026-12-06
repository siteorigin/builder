/**
 * A WordPress post's search settings as its SEO plugin kept them in the post's meta (#1514): Yoast SEO's first, then
 * Rank Math's, then SEOPress's, field by field. A value written with the plugin's placeholders (`%%title%% %%sep%%
 * %%sitename%%`) is filled in as the plugin filled it, from what the export holds about the item; the plugin's stock
 * title is left out, since the post's page shows its title and the site's name without one.
 */
import { checkCanonicalUrl, seoText } from '@shared/seo';
import type { PostMeta } from './wordpress-meta';
import { decodeEntities } from '@shared/html-entities';
import type { SourceSeo, SourceTerm } from './source';

/** The most characters of a search title or description read: the plan shortens what it keeps to the project's limits, and says so. */
const META_CHARS = 4000;

/** What the export says about an item that a placeholder can stand for. Empty or null: the export doesn't say. */
export interface SeoItem {
  title: string;
  /** The site's name. */
  site: string;
  /** The excerpt the author wrote, as plain text. */
  excerpt: string;
  /** Its excerpt is held back, as the plugins hold back a password-protected post's. */
  protected: boolean;
  categories: SourceTerm[];
  tags: SourceTerm[];
  /** The site's categories' slugs by their term IDs, which a primary category is kept as. */
  categorySlugs: ReadonlyMap<string, string>;
  /** Those slugs alone: which categories the export lists. */
  listedSlugs: ReadonlySet<string>;
  /** The days it was published and last changed (`2019-03-01`). */
  date: string | null;
  modified: string | null;
  /** The author's display name. */
  author: string;
  /** The site's language (`en-US`), which dates are written in. */
  language: string;
}

/** What a placeholder can stand for, whatever a plugin calls it. */
type Value =
  | 'title'
  | 'site'
  | 'sep'
  | 'page'
  | 'excerpt'
  | 'shortExcerpt'
  | 'ownExcerpt'
  | 'categories'
  | 'category'
  | 'primary'
  | 'chosen'
  | 'tags'
  | 'tag'
  | 'date'
  | 'modified'
  | 'author';

/** Placeholders all three plugins are read by: a post's title, the site's name, the separator, and the page number (none on a post's own page). */
const COMMON: Record<string, Value> = {
  title: 'title',
  post_title: 'title',
  sitename: 'site',
  sitetitle: 'site',
  site_title: 'site',
  sep: 'sep',
  page: 'page'
};

/**
 * Each plugin's meta keys, in the order they are read, how it writes a placeholder: `%%title%%` (Yoast, SEOPress),
 * or `%title%` and `%date(F j, Y)%` (Rank Math, whose names are lowercase), so other text with percent signs stays text;
 * and what its own placeholders stand for (a plugin's `category` is every category, or only one).
 */
const PLUGINS: ReadonlyArray<{
  name: string;
  title: string;
  description: string;
  canonical: string;
  token: RegExp;
  names: Record<string, Value>;
}> = [
  {
    name: 'Yoast SEO',
    title: '_yoast_wpseo_title',
    description: '_yoast_wpseo_metadesc',
    canonical: '_yoast_wpseo_canonical',
    token: /%%([a-z0-9_]+)%%/gi,
    names: {
      excerpt: 'excerpt',
      excerpt_only: 'ownExcerpt',
      category: 'categories',
      primary_category: 'primary',
      tag: 'tags',
      date: 'date',
      modified: 'modified',
      name: 'author'
    }
  },
  {
    name: 'Rank Math',
    title: 'rank_math_title',
    description: 'rank_math_description',
    canonical: 'rank_math_canonical_url',
    token: /%([a-z_]+)(?:\(([^()%]*)\))?%/g,
    names: {
      excerpt: 'excerpt',
      excerpt_only: 'ownExcerpt',
      category: 'category',
      categories: 'categories',
      tag: 'tag',
      tags: 'tags',
      date: 'date',
      modified: 'modified',
      name: 'author',
      post_author: 'author'
    }
  },
  {
    name: 'SEOPress',
    title: '_seopress_titles_title',
    description: '_seopress_titles_desc',
    canonical: '_seopress_robots_canonical',
    token: /%%([a-z0-9_]+)%%/gi,
    names: {
      excerpt: 'shortExcerpt',
      post_excerpt: 'shortExcerpt',
      post_category: 'chosen',
      post_tag: 'tag',
      date: 'date',
      post_date: 'date',
      post_modified_date: 'modified',
      post_author: 'author'
    }
  }
];

/** The separator a plugin puts between a post's title and the site's name unless its settings choose another. */
const SEPARATOR = '-';

/** The most words SEOPress takes of an excerpt. */
const SEOPRESS_EXCERPT_WORDS = 50;

/** The longest date format read: a date takes a few letters, and each costs time to write. */
const FORMAT_CHARS = 60;

/** A meta value as the plugin saved it, trimmed: empty when it has none. */
function metaText(meta: PostMeta, key: string): string {
  return meta.get(key)?.trim() ?? '';
}

/** The item's category the plugin's `key` meta marks as its primary one, if the item is in it. */
function primaryCategory(meta: PostMeta, key: string, about: SeoItem): SourceTerm | undefined {
  const slug = about.categorySlugs.get(metaText(meta, key));
  return slug ? about.categories.find((c) => c.slug === slug) : undefined;
}

const ORDINALS = new Intl.PluralRules('en', { type: 'ordinal' });

/** Date formatters by language and shape: making one costs far more than writing with it, and an export asks for many. */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(language: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${language} ${JSON.stringify(options)}`;
  let made = FORMATTERS.get(key);
  if (!made) {
    const all: Intl.DateTimeFormatOptions = { ...options, timeZone: 'UTC', calendar: 'gregory', numberingSystem: 'latn' };
    try {
      made = new Intl.DateTimeFormat([language || 'en-US', 'en-US'], all);
    } catch {
      // A language tag that is none.
      made = new Intl.DateTimeFormat('en-US', all);
    }
    // One export has one language and a few shapes: more than that is some other export's.
    if (FORMATTERS.size >= 32) FORMATTERS.clear();
    FORMATTERS.set(key, made);
  }
  return made;
}

/**
 * `day` (`2019-03-01`) in the site's `language`: written out in full, or as a PHP date `format` says. Undefined for a
 * format that asks for more than the day.
 */
function writeDay(day: string, language: string, format: string | undefined): string | undefined {
  if (format && format.length > FORMAT_CHARS) return undefined;
  const at = new Date(`${day}T00:00:00Z`);
  const parts = (options: Intl.DateTimeFormatOptions) => dateFormatter(language, options);
  const full = parts({ year: 'numeric', month: 'long', day: 'numeric' });
  if (!format) return full.format(at);
  const [year, month, date] = day.split('-');
  /** A name as it reads beside the day, which in some languages is not how it reads alone. */
  const named = (options: Intl.DateTimeFormatOptions, type: 'month' | 'weekday') =>
    parts({ year: 'numeric', day: 'numeric', ...options })
      .formatToParts(at)
      .find((p) => p.type === type)?.value ?? '';
  const english = full.resolvedOptions().locale.startsWith('en');
  const letters: Record<string, () => string> = {
    d: () => date,
    j: () => String(Number(date)),
    S: () => (english ? (({ one: 'st', two: 'nd', few: 'rd' } as Record<string, string>)[ORDINALS.select(Number(date))] ?? 'th') : ''),
    D: () => named({ month: 'long', weekday: 'short' }, 'weekday'),
    l: () => named({ month: 'long', weekday: 'long' }, 'weekday'),
    m: () => month,
    n: () => String(Number(month)),
    M: () => named({ month: 'short' }, 'month'),
    F: () => named({ month: 'long' }, 'month'),
    Y: () => year,
    y: () => year.slice(2)
  };
  let out = '';
  for (const [, escaped, c] of format.matchAll(/\\(.)|(.)/g)) {
    if (escaped) out += escaped;
    else if (Object.hasOwn(letters, c)) out += letters[c]();
    else if (/[a-z]/i.test(c)) return undefined;
    else out += c;
  }
  return out;
}

/** What `value` is for the item, or undefined when the export doesn't say. */
function valueOf(value: Value, meta: PostMeta, about: SeoItem, format: string | undefined): string | undefined {
  const excerpt = about.protected ? undefined : about.excerpt;
  const list = (terms: SourceTerm[]) => terms.map((t) => t.label).join(', ') || undefined;
  /** The only category, which needs no marking as the primary one. */
  const only = about.categories.length === 1 ? about.categories[0] : undefined;
  // Options on a term placeholder (`%categories(limit=1)%`) say which terms to name: never name ones they leave out.
  if (format !== undefined && (value === 'categories' || value === 'category' || value === 'tags' || value === 'tag')) return undefined;
  switch (value) {
    case 'title':
      return about.title;
    case 'site':
      return about.site || undefined;
    case 'sep':
      return SEPARATOR;
    case 'page':
      return '';
    // With no excerpt of its own, a plugin makes one from the text by rules of its settings: never a guess here.
    case 'excerpt':
      return excerpt || undefined;
    case 'shortExcerpt':
      return excerpt?.split(/\s+/).slice(0, SEOPRESS_EXCERPT_WORDS).join(' ') || undefined;
    case 'ownExcerpt':
      return excerpt;
    case 'categories':
      return list(about.categories);
    case 'category':
      return about.categories[0]?.label;
    case 'primary':
      return (only ?? primaryCategory(meta, '_yoast_wpseo_primary_category', about))?.label;
    case 'chosen': {
      // A mark the export can't place (a Posts export lists no categories' IDs) is never guessed past. Where it lists
      // every category the post is in, a mark naming none of them is stale, and the first stands.
      const marked = metaText(meta, '_seopress_robots_primary_cat');
      if (
        !only &&
        /^[1-9]\d*$/.test(marked) &&
        !about.categorySlugs.has(marked) &&
        !about.categories.every((c) => c.slug && about.listedSlugs.has(c.slug))
      )
        return undefined;
      return (only ?? primaryCategory(meta, '_seopress_robots_primary_cat', about) ?? about.categories[0])?.label;
    }
    case 'tags':
      return list(about.tags);
    case 'tag':
      return about.tags[0]?.label;
    case 'date':
    case 'modified': {
      const day = value === 'date' ? about.date : about.modified;
      return day ? writeDay(day, about.language, format) : undefined;
    }
    case 'author':
      return about.author || undefined;
  }
}

type Filled = { text: string } | { stock: true } | { unknown: string };

/**
 * `raw`, plain text as the plugins save it (its character references read, never parsed as HTML), with its
 * placeholders filled in; or the placeholder that can't be; or, for a title, `stock` when it is only the post's title
 * and the site's name, as every page here is titled without one of its own.
 */
function fill(raw: string, plugin: (typeof PLUGINS)[number], meta: PostMeta, about: SeoItem, isTitle: boolean): Filled {
  const text = decodeEntities(raw.slice(0, META_CHARS), true);
  const found = new Map<string, string>();
  const used = new Set<Value>();
  for (const [whole, name, format] of text.matchAll(plugin.token)) {
    if (found.has(whole)) continue;
    const key = name.toLowerCase();
    const value = Object.hasOwn(plugin.names, key) ? plugin.names[key] : Object.hasOwn(COMMON, key) ? COMMON[key] : undefined;
    const said = value ? valueOf(value, meta, about, format) : undefined;
    if (!value || said === undefined) return { unknown: key };
    found.set(whole, said.slice(0, META_CHARS));
    if (said) used.add(value);
  }
  const words = text.replace(plugin.token, '').replace(/[\s\-–—|·•:]+/g, '');
  if (isTitle && !words && used.has('title') && used.has('site') && [...used].every((v) => v === 'title' || v === 'site' || v === 'sep'))
    return { stock: true };
  const filled = text.replace(plugin.token, (whole) => found.get(whole) ?? '');
  // A placeholder used many times never makes more text than a value read.
  return { text: filled.replace(/\s+/g, ' ').trim().slice(0, META_CHARS) };
}

/** A URL part with its percent escapes in capitals, so `%C3%A9` and `%c3%a9` are one letter; `%26` stays apart from `&`. */
const escapes = (s: string) => s.replace(/%[0-9a-f]{2}/gi, (e) => e.toUpperCase());

/** Whether `a` and `b` are one address, whatever slash ends its path and however its letters are escaped. */
function sameAddress(a: URL, b: URL): boolean {
  const path = (u: URL) => escapes(u.pathname.replace(/\/+$/, ''));
  return a.origin === b.origin && path(a) === path(b) && escapes(a.search) === escapes(b.search);
}

/** The note on two SEO plugins giving the post different values for `what`, and what the import `kept` (#2785). */
const disagree = (what: string, kept: string) => `Its SEO plugins disagree on its ${what}, so ${kept}: check it in Search & sharing.`;

/** What the post's robots settings say: `true` asks search engines not to list it, `false` to list it, undefined leaves it to the site. */
function robots(meta: PostMeta): { noindex?: boolean; conflict?: true } {
  const said: boolean[] = [];
  const yoast = metaText(meta, '_yoast_wpseo_meta-robots-noindex');
  if (yoast === '1') said.push(true);
  else if (yoast === '2') said.push(false);
  // Rank Math keeps its directives as a PHP-serialized list of words: `a:1:{i:0;s:7:"noindex";}`.
  const rank = [
    ...metaText(meta, 'rank_math_robots')
      .slice(0, META_CHARS)
      .matchAll(/s:\d+:"([^"]*)"/g)
  ].map((m) => m[1].toLowerCase());
  if (rank.includes('noindex')) said.push(true);
  else if (rank.includes('index')) said.push(false);
  if (metaText(meta, '_seopress_robots_index').toLowerCase() === 'yes') said.push(true);
  if (!said.length) return {};
  // Two plugins that disagree (one the site has left behind): the site's own setting, never a guess.
  if (said.some((s) => s !== said[0])) return { conflict: true };
  return { noindex: said[0] };
}

/**
 * The search settings an item's SEO plugin gave it in its `meta`, and notes on what was left out. `about` is what the export says of
 * the item, which fills the plugins' placeholders, and `ownLink` the post's address on the old site, which a canonical address naming it leaves to
 * the new site (each page tells search engines its own).
 */
export function wordpressSeo(
  meta: PostMeta,
  about: SeoItem,
  ownLink: string,
  siteOrigin: string | undefined
): { seo?: SourceSeo; notes: string[] } {
  const seo: SourceSeo = {};
  const notes: string[] = [];
  for (const field of ['title', 'description'] as const) {
    const what = field === 'title' ? 'search title' : 'search description';
    let refused: string | undefined;
    let kept: (typeof PLUGINS)[number] | undefined;
    for (const plugin of PLUGINS) {
      const raw = metaText(meta, plugin[field]);
      if (!raw) continue;
      const f = fill(raw, plugin, meta, about, field === 'title');
      if (kept) {
        // A plugin the site left behind with words of its own that differ from the kept ones (#2785).
        if ('text' in f && f.text && seoText(f.text) !== seoText(seo[field])) {
          notes.push(disagree(what, `${kept.name}’s was kept`));
          break;
        }
        continue;
      }
      if ('stock' in f) break;
      if ('unknown' in f) {
        refused ??= `Its ${what} was left out: it uses the SEO plugin’s “${f.unknown}” placeholder, which the import can’t fill in.`;
        continue;
      }
      if (f.text) {
        seo[field] = f.text;
        refused = undefined;
        kept = plugin;
      }
    }
    if (refused) notes.push(refused);
  }
  let own: URL | undefined;
  try {
    own = ownLink ? new URL(ownLink, siteOrigin ? `${siteOrigin}/` : undefined) : undefined;
  } catch {
    own = undefined;
  }
  let canonicalRefused: string | undefined;
  let canonicalKept: { plugin: (typeof PLUGINS)[number]; url: URL } | undefined;
  for (const plugin of PLUGINS) {
    const raw = metaText(meta, plugin.canonical);
    if (!raw) continue;
    const check = checkCanonicalUrl(raw);
    if (!check.ok || !check.url) {
      if (!canonicalKept)
        canonicalRefused ??= `Its canonical address (${raw.slice(0, 200)}) was left out: ${check.ok ? 'it is empty' : check.message.charAt(0).toLowerCase() + check.message.slice(1).replace(/\.$/, '')}.`;
      continue;
    }
    const url = new URL(check.url);
    if (canonicalKept) {
      // Another plugin naming another address (#2785), however it ends its path or escapes its letters.
      if (!sameAddress(url, canonicalKept.url)) {
        notes.push(
          disagree(
            'canonical address',
            seo.canonical === '' ? 'its page gives its own new address' : `${canonicalKept.plugin.name}’s was kept`
          )
        );
        break;
      }
      continue;
    }
    canonicalRefused = undefined;
    canonicalKept = { plugin, url };
    // Its own old address: the new page tells search engines its new one, putting back any other one it had (#2276).
    if (own && sameAddress(url, own)) {
      seo.canonical = '';
      continue;
    }
    seo.canonical = check.url;
    if (siteOrigin && url.origin === siteOrigin)
      notes.push(
        `Its canonical address (${check.url}) is on the old site: change it in Search & sharing if the new site replaces that address.`
      );
  }
  if (canonicalRefused) notes.push(canonicalRefused);
  const r = robots(meta);
  // Listing it said outright too, so an update clears a noindex the post or page has (#2276).
  if (r.noindex !== undefined) seo.noindex = r.noindex;
  if (r.conflict)
    notes.push(
      'Its SEO plugins disagree on whether search engines may list it, so it is listed as the site’s other posts are: check Search & sharing.'
    );
  return { ...(Object.keys(seo).length ? { seo } : {}), notes };
}

/** Each plugin's sharing picture, as the attachment ID it keeps and the address beside it. */
const SOCIAL_FIELDS: ReadonlyArray<[string, string]> = [
  ['_yoast_wpseo_opengraph-image-id', '_yoast_wpseo_opengraph-image'],
  ['rank_math_facebook_image_id', 'rank_math_facebook_image'],
  ['_seopress_social_fb_img_attachment_id', '_seopress_social_fb_img']
];

/** Every meta key the readers here look at (#3699): what a review keeps of an item's meta between its choices. */
export const SEO_META_KEYS: ReadonlySet<string> = new Set([
  ...PLUGINS.flatMap((p) => [p.title, p.description, p.canonical]),
  '_yoast_wpseo_primary_category',
  '_seopress_robots_primary_cat',
  '_yoast_wpseo_meta-robots-noindex',
  'rank_math_robots',
  '_seopress_robots_index',
  ...SOCIAL_FIELDS.flat()
]);

/**
 * The picture each SEO plugin shares an item with, by its `meta`, on social media (#2230), in the order its search settings are read
 * (Yoast SEO, Rank Math, SEOPress): each as the attachment ID the plugin keeps and the address it keeps beside it,
 * either of which may be empty. A plugin that names neither is left out.
 */
export function wordpressSocialImages(meta: PostMeta): Array<{ id: string; url: string }> {
  return SOCIAL_FIELDS.flatMap(([idKey, urlKey]) => {
    const id = metaText(meta, idKey);
    const url = metaText(meta, urlKey);
    return /^[1-9]\d*$/.test(id) || url ? [{ id: /^[1-9]\d*$/.test(id) ? id : '', url }] : [];
  });
}
