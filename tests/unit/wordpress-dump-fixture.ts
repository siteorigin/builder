/**
 * A WordPress site written out as the MySQL dump of its database (#3701), as mysqldump writes one: the site a WXR
 * export holds (readWxr), so a test imports the same site from either and compares what comes in. Each item's address
 * is left to the dump's reader, which rebuilds it from `permalink_structure` as WordPress does.
 */
import { readFileSync } from 'node:fs';
import { readWxr } from '../../src/main/posts-import/wxr';
import type { WordPressSite } from '../../src/main/posts-import/wordpress-site';

type Value = string | number | null;
interface Table {
  name: string;
  columns: Array<[string, 'num' | 'text']>;
  rows: Value[][];
}

const sqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
/** Columns by name, `#` marking a numeric one. */
const cols = (spec: string) =>
  spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));

/** mysqldump's dump of `tables` under `prefix`: each table's CREATE, then its rows, tables in alphabetical order. */
export function mysqldump(prefix: string, tables: Table[]): string {
  const out = [
    '-- MySQL dump 10.13  Distrib 8.0.36, for Linux (x86_64)\n--\n-- Host: localhost    Database: wp\n\n/*!40101 SET NAMES utf8mb4 */;\n\n'
  ];
  for (const t of [...tables].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = `${prefix}${t.name}`;
    out.push(
      `DROP TABLE IF EXISTS \`${name}\`;\nCREATE TABLE \`${name}\` (\n${t.columns.map(([c, kind]) => `  \`${c}\` ${kind === 'num' ? 'bigint(20) unsigned NOT NULL' : 'longtext NOT NULL'}`).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n\n`
    );
    if (t.rows.length)
      out.push(
        `LOCK TABLES \`${name}\` WRITE;\nINSERT INTO \`${name}\` VALUES ${t.rows.map((row) => `(${row.map((v, k) => (v === null ? 'NULL' : t.columns[k][1] === 'num' ? String(v) : sqlString(String(v)))).join(',')})`).join(',')};\nUNLOCK TABLES;\n\n`
      );
  }
  out.push('-- Dump completed on 2026-12-01 10:00:00\n');
  return out.join('');
}

export interface DumpOptions {
  /** The tables' prefix: `wp_` by default. */
  prefix?: string;
  /** WordPress's `permalink_structure`: dated post names by default, as the fixture export's addresses are. */
  structure?: string;
  /** More of the site's options, such as `active_plugins` and `rewrite_rules`, after the ones every dump holds. */
  options?: Array<[string, string]>;
  /** The Redirection plugin's rules (#6157), in its own table, which a site without the plugin has not. */
  redirections?: RedirectionRule[];
}

/** A rule of the Redirection plugin: an enabled exact-path 301 unless it says otherwise, numbered and placed in order. */
export interface RedirectionRule {
  url: string;
  to?: string | null;
  regex?: boolean;
  position?: number;
  status?: 'enabled' | 'disabled';
  action?: string;
  code?: number;
  match?: string;
}

/** The plugin's table as its 5.10 release makes it. */
const redirectionTable = (rules: RedirectionRule[]): Table => ({
  name: 'redirection_items',
  columns: cols(
    '#id url match_url match_data #regex #position #last_count last_access #group_id status action_type #action_code action_data match_type title'
  ),
  rows: rules.map((r, i) => [
    i + 1,
    r.url,
    r.regex ? 'regex' : r.url.toLowerCase().replace(/(.)\/$/, '$1'),
    null,
    r.regex ? 1 : 0,
    r.position ?? i,
    4,
    '2026-11-02 08:00:00',
    1,
    r.status ?? 'enabled',
    r.action ?? 'url',
    r.code ?? 301,
    r.to ?? null,
    r.match ?? 'url',
    null
  ])
});

/** The database dump of WordPress `site`, as WordPress itself would keep it. */
export function dumpOfSite(
  site: WordPressSite,
  { prefix = 'wp_', structure = '/%year%/%monthnum%/%postname%/', options: more = [], redirections }: DumpOptions = {}
): string {
  const zero = '0000-00-00 00:00:00';
  const users = site.authors.map((a, i) => ({ id: i + 1, ...a }));
  const userId = (login: string) => users.find((u) => u.login === login)?.id ?? 0;
  // Every term the site defines or files an item under, each with an ID of its own.
  const terms: Array<{ id: number; taxonomy: string; slug: string; name: string; parent: number }> = [];
  const termOf = (taxonomy: string, slug: string, name: string) => {
    let t = terms.find((x) => x.taxonomy === taxonomy && x.slug === slug);
    if (!t) terms.push((t = { id: terms.length + 1, taxonomy, slug, name, parent: 0 }));
    return t;
  };
  for (const t of site.terms) termOf(t.taxonomy, t.slug, t.name);
  // Each term under another of its taxonomy, by the parent's ID here.
  for (const t of site.terms) {
    const up = t.parent ? site.terms.find((x) => x.id === t.parent) : undefined;
    if (up) termOf(t.taxonomy, t.slug, t.name).parent = termOf(up.taxonomy, up.slug, up.name).id;
  }
  const uploads = `${(site.url || site.home).replace(/\/+$/, '')}/wp-content/uploads/`;
  const meta: Value[][] = [];
  const relationships: Value[][] = [];
  const posts = site.items.map((p) => {
    // Every row of a key the item keeps more than once (#6204), as its own row.
    for (const [k, v] of p.meta) for (const x of p.metaRows?.get(k) ?? [v]) meta.push([meta.length + 1, Number(p.id), k, x]);
    // An attachment's file, by its place in the uploads folder, from which WordPress makes its address.
    if (p.type === 'attachment' && p.attachmentUrl?.startsWith(uploads) && !p.meta.has('_wp_attached_file'))
      meta.push([meta.length + 1, Number(p.id), '_wp_attached_file', p.attachmentUrl.slice(uploads.length)]);
    for (const t of p.terms) relationships.push([Number(p.id), termOf(t.taxonomy, t.slug, t.name).id + 100, 0]);
    // An export may leave a slug out that its address still spells: a database always holds one.
    const slug = p.slug || (p.status === 'draft' || p.link.includes('?') ? '' : (p.link.replace(/\/+$/, '').split('/').pop() ?? ''));
    const date = p.date || zero;
    const gmt = p.status === 'draft' ? zero : p.dateGmt || date;
    return [
      Number(p.id),
      userId(p.author),
      date,
      gmt,
      p.content,
      p.title,
      p.excerpt,
      p.status,
      'open',
      'open',
      p.password ? 'secret' : '',
      slug,
      '',
      '',
      p.modified || date,
      p.modifiedGmt || gmt,
      '',
      Number(p.parent) || 0,
      `${site.home}/?p=${p.id}`,
      Number.isFinite(p.menuOrder) ? p.menuOrder : 0,
      p.type,
      p.mimeType ?? '',
      0
    ];
  });
  const options: Array<[string, string]> = [
    ['siteurl', site.url || site.home],
    ['home', site.home],
    ['blogname', site.name],
    ['blogdescription', ''],
    ['permalink_structure', structure],
    ['default_category', '1'],
    ['show_on_front', 'posts'],
    ['WPLANG', site.language.replace('-', '_')],
    ...more
  ];
  // Its sticky posts, as WordPress keeps them: a serialized list of their IDs.
  const sticky = site.items.filter((p) => p.sticky).map((p) => Number(p.id));
  if (sticky.length) options.push(['sticky_posts', `a:${sticky.length}:{${sticky.map((id, i) => `i:${i};i:${id};`).join('')}}`]);
  return mysqldump(prefix, [
    {
      name: 'posts',
      columns: cols(
        '#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status comment_status ping_status post_password post_name to_ping pinged post_modified post_modified_gmt post_content_filtered #post_parent guid #menu_order post_type post_mime_type #comment_count'
      ),
      rows: posts
    },
    { name: 'postmeta', columns: cols('#meta_id #post_id meta_key meta_value'), rows: meta },
    {
      name: 'comments',
      columns: cols(
        '#comment_ID #comment_post_ID comment_author comment_author_email comment_author_IP comment_date comment_content comment_approved comment_type #comment_parent #user_id'
      ),
      rows: site.items
        .flatMap((p) => Array.from({ length: p.comments ?? 0 }, () => Number(p.id)))
        .map((id, i) => [i + 1, id, 'A reader', 'reader@example.test', '192.0.2.1', zero, 'A letter', '1', 'comment', 0, 0])
    },
    { name: 'terms', columns: cols('#term_id name slug #term_group'), rows: terms.map((t) => [t.id, t.name, t.slug, 0]) },
    {
      name: 'term_taxonomy',
      columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'),
      rows: terms.map((t) => [t.id + 100, t.id, t.taxonomy, '', t.parent, 0])
    },
    { name: 'term_relationships', columns: cols('#object_id #term_taxonomy_id #term_order'), rows: relationships },
    {
      name: 'users',
      columns: cols('#ID user_login user_pass user_nicename user_email display_name'),
      rows: users.map((u) => [u.id, u.login, '$P$Bhash', u.slug ?? u.login, `${u.login}@example.test`, u.name])
    },
    {
      name: 'options',
      columns: cols('#option_id option_name option_value autoload'),
      rows: options.map(([name, value], i) => [i + 1, name, value, 'yes'])
    },
    { name: 'comments', columns: cols('#comment_ID #comment_post_ID comment_author comment_content'), rows: [] },
    ...(redirections ? [redirectionTable(redirections)] : [])
  ]);
}

/** The dump of the WXR export at `file`. */
export const dumpOfExport = (file: string, options?: DumpOptions) => dumpOfSite(readWxr(readFileSync(file, 'utf8'), 'export.xml'), options);
