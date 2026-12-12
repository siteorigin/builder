/**
 * A WordPress database dump read into the site model (#3700): the same site as a dump and as its WXR export gives the
 * same posts, pages, pictures, old addresses and report, whatever its permalink structure and wherever it is installed;
 * and nothing private in the dump (a password hash, an email address, an option or meta the import doesn't use) gets
 * into the model, the stored review, or an error.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { gzipSync } from 'node:zlib';
import { createStarterState } from '@catalogue/starters';
import { readDumpSite, readWordPressDump } from '../../src/main/posts-import/wordpress-dump';
import { archiveStamp } from '../../src/main/posts-import/files';
import { MAX_NETWORK_SITES } from '../../src/main/posts-import/source';
import { DumpPrefixError } from '../../src/main/posts-import/sql-dump';
import { readWxr } from '../../src/main/posts-import/wxr';
import { wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { wordpressSiteKey, type WordPressItem, type WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { checkPlan, knownPosts, planOperations, planPostImport, selectPlan, type PostImportPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { suggestedParts } from '../../src/main/posts-import/menus';
import { applyOperations } from '@pipeline/apply';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { PostImportSettingKey } from '@shared/api';
import { dropPlan, siteFolder, storePlan } from '../../src/main/posts-import/review-store';

/** A dump read for its site: a network's sites (#4438) are not what these tests read. */
async function readSite(...args: Parameters<typeof readWordPressDump>) {
  const read = await readWordPressDump(...args);
  if ('sites' in read) throw new Error('read for its sites');
  return read;
}

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-dump-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

/** Values only the dump holds, which the import never uses: none may come out of it anywhere. */
const PRIVATE = {
  hash: '$P$BPRIVATEhashOfThePassword1',
  email: 'person@private-example.test',
  option: 'PRIVATE-option-value',
  meta: 'PRIVATE-meta-value',
  mod: 'PRIVATE-theme-mod',
  order: 'PRIVATE-order-key',
  comment: 'PRIVATE-comment-email@example.test',
  revision: 'PRIVATE-revision-text',
  session: 'PRIVATE-session-token'
};

/** A value as PHP's serialize() writes it: lengths in bytes. */
function ser(v: unknown): string {
  if (v === null || v === undefined) return 'N;';
  if (typeof v === 'boolean') return `b:${v ? 1 : 0};`;
  if (typeof v === 'number') return Number.isInteger(v) ? `i:${v};` : `d:${v};`;
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as Record<string, unknown>);
  return `a:${entries.length}:{${entries.map(([k, x]) => `${typeof k === 'number' ? `i:${k};` : ser(k)}${ser(x)}`).join('')}}`;
}

/** A Page Builder layout: one row, one column, a text widget. */
const PANELS = ser({
  widgets: [
    {
      title: 'Our story',
      text: '<p>Baking since 1990.</p>',
      filter: true,
      panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0, id: 0, widget_index: 0 }
    }
  ],
  grids: [{ cells: 1 }],
  grid_cells: [{ grid: 0, weight: 1 }]
});
/** An Elementor layout: a heading and some text. */
const ELEMENTOR = JSON.stringify([
  {
    id: 'a1',
    elType: 'section',
    settings: {},
    isInner: false,
    elements: [
      {
        id: 'a2',
        elType: 'column',
        settings: { _column_size: 100 },
        isInner: false,
        elements: [
          { id: 'a3', elType: 'widget', widgetType: 'heading', settings: { title: 'Fresh every day' }, elements: [] },
          { id: 'a4', elType: 'widget', widgetType: 'text-editor', settings: { editor: '<p>Come and see us.</p>' }, elements: [] }
        ]
      }
    ]
  }
]);

interface Post {
  id: number;
  type: string;
  status: string;
  slug: string;
  title: string;
  date: string;
  content?: string;
  excerpt?: string;
  parent?: number;
  order?: number;
  mime?: string;
  password?: string;
  /** The term IDs it is filed under, in the database's order. */
  terms?: number[];
  meta?: Array<[string, string]>;
}

/** The site's terms: term ID, taxonomy, slug, name, parent. Each is filed by its term taxonomy ID, its term ID + 100. */
const TERMS: Array<[number, string, string, string, number]> = [
  [1, 'category', 'uncategorized', 'Uncategorized', 0],
  [2, 'category', 'news', 'News', 0],
  [3, 'category', 'events', 'Events', 2],
  [4, 'post_tag', 'bread', 'Bread', 0],
  [5, 'nav_menu', 'main-menu', 'Main menu', 0],
  [6, 'project_type', 'bridges', 'Bridges', 0]
];

/** The site's items, as both its database and its export hold them. */
function items(at: SiteAt): Post[] {
  return [
    {
      id: 5,
      type: 'attachment',
      status: 'inherit',
      slug: 'loaf',
      title: 'Loaf',
      date: '2019-03-01 09:00:00',
      excerpt: 'Fresh from the oven',
      parent: 10,
      mime: 'image/jpeg',
      meta: [
        ['_wp_attached_file', '2019/03/loaf.jpg'],
        [
          '_wp_attachment_metadata',
          ser({
            width: 1200,
            height: 800,
            file: '2019/03/loaf.jpg',
            sizes: { medium: { file: 'loaf-300x200.jpg', width: 300, height: 200 } }
          })
        ],
        ['_wp_attachment_image_alt', 'A crusty loaf']
      ]
    },
    {
      id: 10,
      type: 'post',
      status: 'publish',
      slug: 'winter-workshop',
      title: 'Winter workshop &amp; tasting',
      date: '2019-03-01 10:00:00',
      // A link to another post by its ID, and a resized copy of a picture, at the site's own addresses.
      content: `<!-- wp:paragraph -->\n<p>Join us. Then read about our <a href="${at.home}/?p=11">spring menu</a>.</p>\n<!-- /wp:paragraph -->\n\n<!-- wp:image {"id":5} -->\n<figure class="wp-block-image"><img src="${at.siteurl}/wp-content/uploads/2019/03/loaf-300x200.jpg" alt="" class="wp-image-5"/></figure>\n<!-- /wp:image -->`,
      // Filed under Events before News, which has the lower ID.
      terms: [4, 3, 2],
      meta: [
        ['_thumbnail_id', '5'],
        ['_yoast_wpseo_title', 'Bread workshop %%sep%% %%sitename%%'],
        ['_yoast_wpseo_metadesc', 'Learn to bake bread with us.'],
        ['_yoast_wpseo_primary_category', '3'],
        ['_edit_lock', PRIVATE.meta]
      ]
    },
    {
      id: 11,
      type: 'post',
      status: 'publish',
      slug: 'spring-menu',
      title: 'Spring menu',
      date: '2019-04-02 08:30:00',
      content: '<p>Asparagus tart.</p>',
      terms: [3]
    },
    {
      id: 12,
      type: 'post',
      status: 'publish',
      slug: 'caf%c3%a9-notes',
      title: 'Café notes',
      date: '2019-05-20 12:00:00',
      content: '<p>Coffee.</p>',
      terms: [2]
    },
    {
      id: 13,
      type: 'post',
      status: 'draft',
      slug: '',
      title: 'Draft idea',
      date: '2019-06-01 12:00:00',
      content: '<p>Later.</p>',
      terms: [1]
    },
    {
      id: 20,
      type: 'page',
      status: 'publish',
      slug: 'about',
      title: 'About us',
      date: '2019-01-01 00:00:00',
      content: '<p>Copy the builder keeps of its text.</p>',
      meta: [['panels_data', PANELS]]
    },
    {
      id: 21,
      type: 'page',
      status: 'publish',
      slug: 'team',
      title: 'Team',
      date: '2019-01-02 00:00:00',
      content: '<p>Sam and Alex.</p>',
      parent: 20,
      order: 2
    },
    {
      id: 22,
      type: 'page',
      status: 'publish',
      slug: 'home',
      title: 'Home',
      date: '2019-01-03 00:00:00',
      content: '<p>Copy Elementor keeps of its text.</p>',
      meta: [
        ['_elementor_edit_mode', 'builder'],
        ['_elementor_data', ELEMENTOR]
      ]
    },
    { id: 23, type: 'page', status: 'publish', slug: 'journal', title: 'Journal', date: '2019-01-04 00:00:00' },
    {
      id: 30,
      type: 'project',
      status: 'publish',
      slug: 'bridge',
      title: 'The bridge',
      date: '2019-07-01 00:00:00',
      content: '<p>A footbridge.</p>',
      terms: [6]
    },
    {
      id: 40,
      type: 'nav_menu_item',
      status: 'publish',
      slug: '40',
      title: '',
      date: '2019-01-05 00:00:00',
      order: 1,
      terms: [5],
      meta: [
        ['_menu_item_type', 'post_type'],
        ['_menu_item_object', 'page'],
        ['_menu_item_object_id', '20'],
        ['_menu_item_menu_item_parent', '0']
      ]
    }
  ];
}

/** What a database holds that its export never does: a revision, an order and an auto-draft. */
const DATABASE_ONLY: Post[] = [
  {
    id: 50,
    type: 'revision',
    status: 'inherit',
    slug: '10-revision-v1',
    title: 'Winter workshop',
    date: '2019-03-01 10:00:00',
    content: PRIVATE.revision,
    parent: 10,
    meta: [['footnotes', PRIVATE.revision]]
  },
  {
    id: 51,
    type: 'shop_order',
    status: 'wc-completed',
    slug: 'order-1',
    title: 'Order &ndash; March 1',
    date: '2019-03-01 11:00:00',
    excerpt: PRIVATE.order,
    password: PRIVATE.order,
    meta: [
      ['_billing_email', PRIVATE.email],
      ['_thumbnail_id', '5'],
      ['footnotes', PRIVATE.order]
    ]
  },
  { id: 52, type: 'post', status: 'auto-draft', slug: '', title: 'Auto Draft', date: '2019-03-01 12:00:00', content: PRIVATE.revision }
];

interface SiteAt {
  home: string;
  siteurl: string;
  structure: string;
}

/** Each item's old address on the site, by structure, as WordPress gives it: written out, never worked out. */
const PATHS: Record<string, Record<number, string>> = {
  '/%postname%/': {
    5: '/winter-workshop/loaf/',
    10: '/winter-workshop/',
    11: '/spring-menu/',
    12: '/caf%c3%a9-notes/',
    13: '/?p=13',
    20: '/about/',
    21: '/about/team/',
    22: '/',
    23: '/journal/',
    30: '/project/bridge/',
    40: '/40/'
  },
  '/%year%/%monthnum%/%postname%/': {
    5: '/2019/03/winter-workshop/loaf/',
    10: '/2019/03/winter-workshop/',
    11: '/2019/04/spring-menu/',
    12: '/2019/05/caf%c3%a9-notes/',
    13: '/?p=13',
    20: '/about/',
    21: '/about/team/',
    22: '/',
    23: '/journal/',
    30: '/project/bridge/',
    40: '/2019/01/40/'
  },
  // The post's primary category (Yoast's, Events) under its parent, rather than its first (News).
  '/%category%/%postname%/': {
    5: '/news/events/winter-workshop/attachment/loaf/',
    10: '/news/events/winter-workshop/',
    11: '/news/events/spring-menu/',
    12: '/news/caf%c3%a9-notes/',
    13: '/?p=13',
    20: '/about/',
    21: '/about/team/',
    22: '/',
    23: '/journal/',
    30: '/project/bridge/',
    40: '/uncategorized/40/'
  }
};

// ---------------------------------------------------------------------------
// The dump
// ---------------------------------------------------------------------------

type Value = number | string | null;
interface Table {
  name: string;
  columns: Array<[string, 'num' | 'text']>;
  rows: Value[][];
}

const sqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;

/** mysqldump's dump of `tables`: each table's CREATE, then its rows two to an INSERT, tables in alphabetical order. */
function mysqldump(prefix: string, tables: Table[]): string {
  const out = [
    '-- MySQL dump 10.13  Distrib 8.0.36, for Linux (x86_64)\n--\n-- Host: localhost    Database: wp\n\n/*!40101 SET NAMES utf8mb4 */;\n\n'
  ];
  for (const t of [...tables].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = `${prefix}${t.name}`;
    out.push(
      `DROP TABLE IF EXISTS \`${name}\`;\nCREATE TABLE \`${name}\` (\n${t.columns.map(([c, kind]) => `  \`${c}\` ${kind === 'num' ? 'bigint(20) unsigned NOT NULL' : 'longtext NOT NULL'}`).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n\n`
    );
    out.push(`LOCK TABLES \`${name}\` WRITE;\n`);
    t.rows.forEach((row, r) => {
      out.push(r % 2 === 0 ? `${r ? ';\n' : ''}INSERT INTO \`${name}\` VALUES (` : ',(');
      out.push(row.map((v, k) => (v === null ? 'NULL' : t.columns[k][1] === 'num' ? String(v) : sqlString(String(v)))).join(','), ')');
    });
    if (t.rows.length) out.push(';\n');
    out.push('UNLOCK TABLES;\n\n');
  }
  out.push('-- Dump completed on 2026-12-01 10:00:00\n');
  return out.join('');
}

/** Columns by name, `#` marking a numeric one. */
const cols = (spec: string) =>
  spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));

/** The whole database of the site at `at`, its own tables and plugins', with everything private a database holds. */
function database(at: SiteAt, extra: Array<[string, string]> = [], extraPosts: Post[] = []): Table[] {
  const posts = [...items(at), ...DATABASE_ONLY, ...extraPosts];
  const zero = '0000-00-00 00:00:00';
  const settings: Array<[string, string]> = [
    ['siteurl', at.siteurl],
    ['home', at.home],
    ['blogname', 'Riverside &amp; Co'],
    ['blogdescription', 'Bread and cakes'],
    ['admin_email', PRIVATE.email],
    ['mailserver_pass', PRIVATE.option],
    ['permalink_structure', at.structure],
    ['category_base', 'topics'],
    ['tag_base', ''],
    ['default_category', '1'],
    ['active_plugins', ser(['wordpress-seo/wp-seo.php', 'woocommerce/woocommerce.php'])],
    ['show_on_front', 'page'],
    ['page_on_front', '22'],
    ['page_for_posts', '23'],
    ['site_icon', '5'],
    ['upload_path', ''],
    ['upload_url_path', ''],
    ['WPLANG', 'en_GB'],
    // Another theme's mods before the active one's.
    ['theme_mods_oldtheme', ser({ custom_logo: 99, nav_menu_locations: { primary: 6 }, background_image: PRIVATE.mod })],
    ['stylesheet', 'bakery'],
    ['theme_mods_bakery', ser({ custom_logo: 5, nav_menu_locations: { primary: 5, footer: 0 }, header_textcolor: PRIVATE.mod })],
    ['woocommerce_stripe_settings', ser({ secret_key: PRIVATE.option })]
  ];
  // A setting given again takes the place of the site's: a database holds each option once.
  const options = [...new Map([...settings, ...extra])];
  return [
    {
      name: 'posts',
      columns: cols(
        '#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status comment_status ping_status post_password post_name to_ping pinged post_modified post_modified_gmt post_content_filtered #post_parent guid #menu_order post_type post_mime_type #comment_count'
      ),
      rows: posts.map((p) => {
        const gmt = p.status === 'draft' || p.status === 'auto-draft' ? zero : p.date;
        return [
          p.id,
          p.type === 'attachment' || p.type === 'shop_order' ? 0 : 1,
          p.date,
          gmt,
          p.content ?? '',
          p.title,
          p.excerpt ?? '',
          p.status,
          'open',
          'open',
          p.password ?? '',
          p.slug,
          '',
          '',
          p.date,
          gmt,
          '',
          p.parent ?? 0,
          `${at.home}/?p=${p.id}`,
          p.order ?? 0,
          p.type,
          p.mime ?? '',
          0
        ];
      })
    },
    {
      name: 'postmeta',
      columns: cols('#meta_id #post_id meta_key meta_value'),
      rows: posts.flatMap((p) => (p.meta ?? []).map(([k, v]) => [p.id, k, v])).map((r, i) => [i + 1, ...r])
    },
    { name: 'terms', columns: cols('#term_id name slug #term_group'), rows: TERMS.map(([id, , slug, name]) => [id, name, slug, 0]) },
    {
      name: 'term_taxonomy',
      columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'),
      rows: TERMS.map(([id, taxonomy, , , parent]) => [id + 100, id, taxonomy, '', parent, 0])
    },
    {
      name: 'term_relationships',
      columns: cols('#object_id #term_taxonomy_id #term_order'),
      rows: posts.flatMap((p) => (p.terms ?? []).map((t) => [p.id, t + 100, 0]))
    },
    {
      name: 'users',
      columns: cols(
        '#ID user_login user_pass user_nicename user_email user_url user_registered user_activation_key #user_status display_name'
      ),
      rows: [
        [1, 'sam', PRIVATE.hash, 'sam', PRIVATE.email, '', '2019-01-01 00:00:00', '', 0, 'Sam Baker'],
        [2, 'alex', PRIVATE.hash, 'alex', PRIVATE.email, '', '2019-01-01 00:00:00', '', 0, 'Alex Customer']
      ]
    },
    { name: 'usermeta', columns: cols('#umeta_id #user_id meta_key meta_value'), rows: [[1, 1, 'session_tokens', PRIVATE.session]] },
    {
      name: 'options',
      columns: cols('#option_id option_name option_value autoload'),
      rows: options.map(([name, value], i) => [i + 1, name, value, 'yes'])
    },
    {
      name: 'comments',
      columns: cols('#comment_ID #comment_post_ID comment_author comment_author_email comment_content'),
      rows: [[1, 10, 'A reader', PRIVATE.comment, 'Lovely!']]
    },
    { name: 'wc_customer_lookup', columns: cols('#customer_id email'), rows: [[1, PRIVATE.email]] }
  ];
}

/** The dump's bytes a few at a time, afresh each time it is read. */
const chunks = (bytes: Uint8Array, size = 997) =>
  async function* (): AsyncGenerator<Uint8Array> {
    for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
  };
const dumpOf = (at: SiteAt, prefix = 'wp_', options?: Array<[string, string]>, posts?: Post[]) =>
  Buffer.from(mysqldump(prefix, database(at, options, posts)), 'utf8');

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

const cdata = (v: string) => `<![CDATA[${v.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Tools → Export → All content of the site at `at`, as WordPress writes it: each item's address as PATHS gives it. */
function wxrOf(at: SiteAt): string {
  const paths = PATHS[at.structure];
  const termOf = (tt: number) => TERMS.find(([id]) => id === tt)!;
  const item = (p: Post) => {
    const gmt = p.status === 'draft' ? '0000-00-00 00:00:00' : p.date;
    // An item's terms in WordPress's order: by name.
    const terms = (p.terms ?? []).map(termOf).sort((a, b) => (a[3] < b[3] ? -1 : 1));
    const file = p.meta?.find(([k]) => k === '_wp_attached_file')?.[1];
    return [
      '\t<item>',
      `\t\t<title>${xml(p.title)}</title>`,
      `\t\t<link>${at.home}${paths[p.id]}</link>`,
      `\t\t<dc:creator>${cdata(p.type === 'attachment' ? '' : 'sam')}</dc:creator>`,
      `\t\t<content:encoded>${cdata(p.content ?? '')}</content:encoded>`,
      `\t\t<excerpt:encoded>${cdata(p.excerpt ?? '')}</excerpt:encoded>`,
      `\t\t<wp:post_id>${p.id}</wp:post_id>`,
      `\t\t<wp:post_date>${cdata(p.date)}</wp:post_date>`,
      `\t\t<wp:post_date_gmt>${cdata(gmt)}</wp:post_date_gmt>`,
      `\t\t<wp:post_modified>${cdata(p.date)}</wp:post_modified>`,
      `\t\t<wp:post_modified_gmt>${cdata(gmt)}</wp:post_modified_gmt>`,
      `\t\t<wp:post_name>${cdata(p.slug)}</wp:post_name>`,
      `\t\t<wp:status>${cdata(p.status)}</wp:status>`,
      `\t\t<wp:post_parent>${p.parent ?? 0}</wp:post_parent>`,
      `\t\t<wp:menu_order>${p.order ?? 0}</wp:menu_order>`,
      `\t\t<wp:post_type>${cdata(p.type)}</wp:post_type>`,
      `\t\t<wp:post_password>${cdata('')}</wp:post_password>`,
      ...(file ? [`\t\t<wp:attachment_url>${cdata(`${at.siteurl}/wp-content/uploads/${file}`)}</wp:attachment_url>`] : []),
      ...terms.map(([, taxonomy, slug, name]) => `\t\t<category domain="${taxonomy}" nicename="${slug}">${cdata(name)}</category>`),
      // An export carries every meta key.
      ...(p.meta ?? []).map(
        ([k, v]) => `\t\t<wp:postmeta><wp:meta_key>${cdata(k)}</wp:meta_key><wp:meta_value>${cdata(v)}</wp:meta_value></wp:postmeta>`
      ),
      '\t</item>'
    ].join('\n');
  };
  const term = ([id, taxonomy, slug, name, parent]: (typeof TERMS)[number]) => {
    if (taxonomy === 'category')
      return `\t<wp:category><wp:term_id>${id}</wp:term_id><wp:category_nicename>${cdata(slug)}</wp:category_nicename><wp:category_parent>${cdata(parent ? termOf(parent)[2] : '')}</wp:category_parent><wp:cat_name>${cdata(name)}</wp:cat_name></wp:category>`;
    if (taxonomy === 'post_tag')
      return `\t<wp:tag><wp:term_id>${id}</wp:term_id><wp:tag_slug>${cdata(slug)}</wp:tag_slug><wp:tag_name>${cdata(name)}</wp:tag_name></wp:tag>`;
    return `\t<wp:term><wp:term_id>${id}</wp:term_id><wp:term_taxonomy>${cdata(taxonomy)}</wp:term_taxonomy><wp:term_slug>${cdata(slug)}</wp:term_slug><wp:term_name>${cdata(name)}</wp:term_name></wp:term>`;
  };
  return [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wfw="http://wellformedweb.org/CommentAPI/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">',
    '<channel>',
    '\t<title>Riverside &amp;amp; Co</title>',
    `\t<link>${at.home}</link>`,
    '\t<description>Bread and cakes</description>',
    '\t<language>en-GB</language>',
    '\t<wp:wxr_version>1.2</wp:wxr_version>',
    // A single site's export names its address here, wherever WordPress itself is installed.
    `\t<wp:base_site_url>${at.home}</wp:base_site_url>`,
    `\t<wp:base_blog_url>${at.home}</wp:base_blog_url>`,
    `\t<wp:author><wp:author_id>1</wp:author_id><wp:author_login>${cdata('sam')}</wp:author_login><wp:author_display_name>${cdata('Sam Baker')}</wp:author_display_name></wp:author>`,
    ...TERMS.map(term),
    ...items(at).map(item),
    '</channel>',
    '</rss>'
  ].join('\n');
}

/** A folder holding the site's uploads, as both are read beside. */
function uploadsFolder(): string {
  const dir = mkdtempSync(join(scratch, 'site-'));
  const file = join(dir, 'uploads/2019/03/loaf.jpg');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'picture');
  return dir;
}

const SITES: SiteAt[] = Object.keys(PATHS).flatMap((structure) => [
  { home: 'https://riverside.example', siteurl: 'https://riverside.example', structure },
  // Installed in a folder of its own, with its addresses on another above it.
  { home: 'https://riverside.example/site', siteurl: 'https://riverside.example/site/wp', structure }
]);

// ---------------------------------------------------------------------------

describe('a WordPress database dump read into the site model (#3700)', () => {
  it.each(SITES)('gives the same posts, pages, pictures, old addresses and report as its export: $structure at $home', async (at) => {
    const dir = uploadsFolder();
    const opts = {
      label: 'riverside',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages,
      withPages: true,
      postTypes: ['post', 'project'],
      // The same words on both sides: only what was read may differ.
      readFrom: 'export' as const
    };
    const fromExport = await wordpressSource(readWxr(wxrOf(at), 'export.xml'), opts);
    const { settings, wordpressFolders, ...fromDump } = await wordpressSource(await readDumpSite(chunks(dumpOf(at))), opts);
    // Only the database knows the site's own settings (#3705): its icon and logo are the picture its posts show.
    expect(fromExport.settings).toBeUndefined();
    // And which folders its archives are in (#4103): its own category base, and WordPress's for its tags.
    expect(fromExport.wordpressFolders).toBeUndefined();
    expect(wordpressFolders).toEqual({ category: 'topics', tag: 'tag', author: 'author' });
    // A category under another is at its parent's address in both.
    expect(fromExport.categoryPaths).toEqual({ events: 'news/events' });
    expect(settings).toEqual({
      name: 'Riverside & Co',
      tagline: 'Bread and cakes',
      language: 'en-GB',
      icon: expect.any(String),
      logo: settings?.icon,
      front: 'page'
    });
    expect(fromDump.media.find((m) => m.key === settings?.icon)?.path).toMatch(/[\\/]2019[\\/]03[\\/]loaf\.jpg$/);
    // Only a database says which of the theme's locations a menu fills (#3706): the primary one suggests the header.
    expect(fromDump.menus?.map((m) => m.locations)).toEqual([['primary']]);
    expect(fromExport.menus?.map((m) => m.locations)).toEqual([[]]);
    expect(suggestedParts(fromDump.menus!)).toEqual(new Map([[fromDump.menus![0].id, 'header']]));
    // Only a database names the page that listed the latest posts (#4102): the collection's index is that page here, so
    // it is left out of the pages, its old address kept and the report saying so.
    const journal = 'The page “Journal”: it listed the site’s latest posts, which the collection’s index lists here.';
    const { postsPage, skipped, ...dumped } = fromDump;
    expect([postsPage, skipped]).toEqual([{ id: '23', oldPath: `${new URL(at.home).pathname.replace(/\/$/, '')}/journal/` }, [journal]]);
    expect({ ...dumped, menus: fromDump.menus!.map((m) => ({ ...m, locations: [] })) }).toEqual({
      ...fromExport,
      pages: fromExport.pages!.filter((p) => p.title !== 'Journal'),
      skipped: undefined
    });
    expect(fromExport.pages!.map((p) => p.title)).toContain('Journal');

    // Read for what the site holds, not as one empty source matching another.
    const paths = PATHS[at.structure];
    const sub = new URL(at.home).pathname.replace(/\/$/, '');
    expect(fromDump.siteKey).toBe(wordpressSiteKey(at.home));
    expect(fromDump.posts.map((p) => [p.title, p.oldPath])).toEqual([
      ['Winter workshop & tasting', `${sub}${paths[10]}`],
      ['Spring menu', `${sub}${paths[11]}`],
      ['Café notes', `${sub}${decodeURIComponent(paths[12])}`],
      ['Draft idea', undefined],
      ['The bridge', `${sub}${paths[30]}`]
    ]);
    expect(fromDump.pages?.map((p) => [p.title, p.oldPath, p.parent, p.menuOrder, p.frontPage])).toEqual([
      ['About us', `${sub}/about/`, undefined, undefined, undefined],
      ['Team', `${sub}/about/team/`, 'wp:20', 2, undefined],
      ['Home', `${sub}/`, undefined, undefined, true]
    ]);
    const [winter] = fromDump.posts;
    expect(winter).toMatchObject({
      postId: '10',
      author: 'Sam Baker',
      featured: expect.any(String),
      featuredAlt: 'A crusty loaf',
      categories: [{ label: 'Events' }, { label: 'News' }],
      tags: [{ label: 'Bread' }],
      seo: { title: 'Bread workshop - Riverside & Co', description: 'Learn to bake bread with us.' }
    });
    // The link to another post by its ID goes to that post, and the resized copy in its text is its original.
    expect(JSON.stringify(winter.body)).toContain('"target":"post:wp:11"');
    expect(fromDump.media.filter((m) => m.path).map((m) => m.path!.split(/[\\/]/).slice(-3).join('/'))).toEqual([
      '2019/03/loaf.jpg',
      '2019/03/loaf.jpg'
    ]);
    // Each page builder's layout is read, never the copy of its text the page keeps.
    for (const [title, layout] of [
      ['About us', 'Baking since 1990.'],
      ['Home', 'Come and see us.']
    ]) {
      const page = JSON.stringify(fromDump.pages?.find((p) => p.title === title));
      expect([page.includes(layout), page.includes('Copy ')]).toEqual([true, false]);
    }
    // Its menu item is a link of its menu, to the page it goes to.
    expect(fromDump.menus?.map((m) => [m.name, m.items.map((it) => [it.label, it.target.kind])])).toEqual([
      ['Main menu', [['About us', 'page']]]
    ]);
    expect(fromExport.skipped).toEqual([]);
  });

  it('keeps each archive at the address the site’s settings give it: its own bases, a category’s parents, the structure’s front (#4103)', async () => {
    const dir = uploadsFolder();
    const opts = { label: 'riverside', pictures: folderLookup(dir, realpathSync(dir)), pages, withPages: true, readFrom: 'dump' as const };
    const site = { home: 'https://riverside.example', siteurl: 'https://riverside.example' };
    const redirectsOf = async (structure: string, options: Array<[string, string]>) => {
      // No posts page, whose address goes to the index too (#4102): only the archives' are told of here.
      const dump = dumpOf({ ...site, structure }, 'wp_', [['page_for_posts', '0'], ...options]);
      const source = await wordpressSource(await readDumpSite(chunks(dump)), opts);
      const plan = planPostImport(state, source, '2026-12-07');
      const kept = plan.archiveRedirects.map((r) => [r.from, r.to]);
      // The review's choice keeps the same ones.
      expect(selectPlan(plan, 'skip').archiveRedirects.map((r) => [r.from, r.to])).toEqual(kept);
      return { kept, lost: plan.archiveRedirectsLost.map((r) => r.from) };
    };
    const bases: Array<[string, string]> = [
      ['category_base', '/thema'],
      ['tag_base', '/schlagwort']
    ];
    // The site's own bases, a category under another at its parents' address and at its own slug, which WordPress
    // sends on there; an author's archive after the structure's front.
    const own = await redirectsOf('/%category%/%postname%/', bases);
    expect(own.kept).toEqual([
      ['/thema/news/events/', '/blog/category/events/'],
      ['/thema/events/', '/blog/category/events/'],
      ['/thema/news/', '/blog/category/news/'],
      ['/schlagwort/bread/', '/blog/tag/bread/'],
      ['/author/sam/', '/blog/author/sam/']
    ]);
    expect(own.lost).toEqual([]);
    // No base of its own: WordPress's folders after the structure's front.
    const front = await redirectsOf('/journal/%postname%/', [['category_base', '']]);
    expect(front.kept).toEqual([
      ['/journal/category/news/events/', '/blog/category/events/'],
      ['/journal/category/events/', '/blog/category/events/'],
      ['/journal/category/news/', '/blog/category/news/'],
      ['/journal/tag/bread/', '/blog/tag/bread/'],
      ['/journal/author/sam/', '/blog/author/sam/']
    ]);
    // A base of its own leaves the front off, as WordPress does.
    expect((await redirectsOf('/journal/%postname%/', bases)).kept.map(([from]) => from)).toEqual([
      '/thema/news/events/',
      '/thema/events/',
      '/thema/news/',
      '/schlagwort/bread/',
      '/journal/author/sam/'
    ]);
    // Addresses through index.php keep it before a base of their own, where no website can answer: each is said to be lost.
    const indexed = await redirectsOf('/index.php/%postname%/', bases);
    expect(indexed.kept).toEqual([]);
    expect(indexed.lost).toEqual([
      '/index.php/thema/news/events/',
      '/index.php/thema/events/',
      '/index.php/thema/news/',
      '/index.php/schlagwort/bread/',
      '/index.php/author/sam/'
    ]);
    // The front joined to WordPress's folders as WordPress joins them, with nothing put between.
    expect((await redirectsOf('/journal%postname%/', [['category_base', '']])).kept.map(([from]) => from)).toEqual([
      '/journalcategory/news/events/',
      '/journalcategory/events/',
      '/journalcategory/news/',
      '/journaltag/bread/',
      '/journalauthor/sam/'
    ]);
    // A base no route spells as the old site did is said to be lost, never kept at another spelling; the rest are kept.
    const spaced = await redirectsOf('/%postname%/', [['category_base', '/les%20themes']]);
    expect(spaced.lost).toEqual(['/les themes/news/events/', '/les themes/events/', '/les themes/news/']);
    expect(spaced.kept.map(([from]) => from)).toEqual(['/tag/bread/', '/author/sam/']);
    // Plain addresses (`/?cat=2`) have no archive addresses to keep.
    const plain = await redirectsOf('', bases);
    expect([plain.kept, plain.lost]).toEqual([[], []]);
  });

  it('keeps the site’s settings, menus and each item’s address in the model', async () => {
    const at = SITES[5];
    const site = await readDumpSite(chunks(dumpOf(at)));
    expect({ url: site.url, home: site.home, siteKey: site.siteKey, name: site.name, language: site.language }).toEqual({
      url: 'https://riverside.example/site/wp',
      home: 'https://riverside.example/site',
      siteKey: 'https://riverside.example/site',
      name: 'Riverside &amp; Co',
      language: 'en-GB'
    });
    expect(Object.fromEntries(site.options!)).toEqual({
      siteurl: at.siteurl,
      home: at.home,
      blogname: 'Riverside &amp; Co',
      blogdescription: 'Bread and cakes',
      permalink_structure: at.structure,
      category_base: 'topics',
      tag_base: '',
      show_on_front: 'page',
      page_on_front: '22',
      page_for_posts: '23',
      site_icon: '5',
      upload_path: '',
      upload_url_path: '',
      WPLANG: 'en_GB',
      // The active theme's logo, never another theme's.
      custom_logo: '5'
    });
    expect(site.menus).toEqual([{ term: { id: '5', taxonomy: 'nav_menu', slug: 'main-menu', name: 'Main menu' }, locations: ['primary'] }]);
    // By user ID, with the slug of their public archive's address (its nicename): never their login.
    expect(site.authors).toEqual([{ login: '1', id: '1', name: 'Sam Baker', slug: 'sam' }]);
    // Each item's address as WordPress gives it, the attachment's and the menu item's too.
    expect(Object.fromEntries(site.items.map((i) => [i.id, i.link.slice(at.home.length)]))).toEqual(PATHS[at.structure]);
    const loaf = site.items.find((i) => i.id === '5')!;
    expect(loaf).toMatchObject({
      attachmentUrl: 'https://riverside.example/site/wp/wp-content/uploads/2019/03/loaf.jpg',
      mimeType: 'image/jpeg'
    });
    expect([...loaf.meta.keys()]).toEqual(['_wp_attached_file', '_wp_attachment_metadata', '_wp_attachment_image_alt']);
    expect(Object.fromEntries(site.items.find((i) => i.id === '40')!.meta)).toEqual({
      _menu_item_type: 'post_type',
      _menu_item_object: 'page',
      _menu_item_object_id: '20',
      _menu_item_menu_item_parent: '0'
    });
  });

  it('addresses a post by its category with the lowest ID when the SEO plugin that marked another primary is no longer active', async () => {
    const link = async (plugins: unknown) =>
      (await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', ser(plugins)]])))).items.find((i) => i.id === '10')!.link;
    expect(await link(['woocommerce/woocommerce.php'])).toBe('https://riverside.example/news/winter-workshop/');
    // A plugin turned off before Yoast leaves a gap in the list's keys: Yoast is still active.
    const gap = (
      await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', 'a:1:{i:1;s:24:"wordpress-seo/wp-seo.php";}']])))
    ).items.find((i) => i.id === '10')!.link;
    expect(gap).toBe('https://riverside.example/news/events/winter-workshop/');
  });

  it('takes the active theme and plugins from what holds the dump when its options leave them blank (#4104)', async () => {
    const blank: Array<[string, string]> = [
      ['stylesheet', ''],
      ['active_plugins', ser([])]
    ];
    const withoutRecord = await readDumpSite(chunks(dumpOf(SITES[5], 'wp_', blank)));
    expect(withoutRecord.options!.get('custom_logo')).toBeUndefined();
    expect(withoutRecord.menus!.map((m) => m.locations)).toEqual([[]]);
    const site = await readDumpSite(chunks(dumpOf(SITES[5], 'wp_', blank)), { active: { stylesheet: ' bakery ' } });
    expect(site.options!.get('custom_logo')).toBe('5');
    expect(site.menus!.map((m) => m.locations)).toEqual([['primary']]);
    // The dump's own theme still comes first.
    const own = await readDumpSite(chunks(dumpOf(SITES[5], 'wp_', [['stylesheet', 'oldtheme']])), { active: { stylesheet: 'bakery' } });
    expect(own.options!.get('custom_logo')).toBe('99');
  });

  it('knows the SEO plugin of the primary category from what holds the dump when its active plugins are blank (#4104)', async () => {
    const link = async (options: Array<[string, string]>, plugins?: string[]) =>
      (await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', options)), { active: { plugins } })).items.find((i) => i.id === '10')!.link;
    const blank: Array<[string, string]> = [['active_plugins', ser([])]];
    expect(await link(blank)).toBe('https://riverside.example/news/winter-workshop/');
    expect(await link(blank, ['wordpress-seo/wp-seo.php'])).toBe('https://riverside.example/news/events/winter-workshop/');
    // A list the dump does hold is the site's, whatever the record says.
    expect(await link([['active_plugins', ser(['woocommerce/woocommerce.php'])]], ['wordpress-seo/wp-seo.php'])).toBe(
      'https://riverside.example/news/winter-workshop/'
    );
  });

  it('addresses what WordPress addresses differently: a product, a numbered attachment, attachments of each other, a file by its place on the server', async () => {
    const at = { home: 'https://riverside.example', siteurl: 'https://riverside.example', structure: '/blog/%postname%/' };
    const extra: Post[] = [
      { id: 60, type: 'product', status: 'publish', slug: 'mug', title: 'Mug', date: '2019-08-01 00:00:00' },
      {
        id: 61,
        type: 'attachment',
        status: 'inherit',
        slug: '1e3',
        title: 'Numbered',
        date: '2019-08-01 00:00:00',
        parent: 11,
        meta: [['_wp_attached_file', '/srv/media/2019/08/n.jpg']]
      },
      { id: 62, type: 'attachment', status: 'inherit', slug: 'a', title: 'A', date: '2019-08-01 00:00:00', parent: 63 },
      { id: 63, type: 'attachment', status: 'inherit', slug: 'b', title: 'B', date: '2019-08-01 00:00:00', parent: 62 }
    ];
    const site = await readDumpSite(
      chunks(
        dumpOf(
          at,
          'wp_',
          [
            ['upload_path', '/srv/media'],
            ['home', '']
          ],
          extra
        )
      )
    );
    // A shop that chose its own base for its products' addresses.
    const shop = await readDumpSite(chunks(dumpOf(at, 'wp_', [['woocommerce_permalinks', ser({ product_base: '/blog/shop/' })]], extra)));
    expect(shop.items.find((i) => i.id === '60')!.link).toBe('https://riverside.example/blog/shop/mug/');
    const link = (id: string) => site.items.find((i) => i.id === id)!.link;
    // A site that names no address of its own is at WordPress's.
    expect(site.home).toBe('https://riverside.example');
    expect([link('30'), link('60'), link('61'), link('62')]).toEqual([
      'https://riverside.example/blog/project/bridge/',
      'https://riverside.example/product/mug/',
      'https://riverside.example/blog/spring-menu/attachment/1e3/',
      'https://riverside.example/?attachment_id=62'
    ]);
    expect(site.items.find((i) => i.id === '61')!.attachmentUrl).toBe('https://riverside.example/wp-content/uploads/2019/08/n.jpg');
  });

  it('builds each address from the site’s settings: plain addresses, an uploads address of its own, and a structure naming the author', async () => {
    const at = { home: 'https://riverside.example', siteurl: 'https://riverside.example', structure: '' };
    const link = (s: WordPressSite, id: string) => s.items.find((i) => i.id === id)!.link;
    const plain = await readDumpSite(chunks(dumpOf(at, 'wp_', [['upload_url_path', 'https://cdn.riverside.example/files/']])));
    expect(['10', '20', '22', '30', '5'].map((id) => link(plain, id))).toEqual([
      'https://riverside.example/?p=10',
      'https://riverside.example/?page_id=20',
      'https://riverside.example/',
      'https://riverside.example/?project=bridge',
      'https://riverside.example/?attachment_id=5'
    ]);
    expect(plain.items.find((i) => i.id === '5')!.attachmentUrl).toBe('https://cdn.riverside.example/files/2019/03/loaf.jpg');
    // Uploads in a folder of the site's own choosing, under its address.
    const folder = await readDumpSite(chunks(dumpOf(at, 'wp_', [['upload_path', 'files']])));
    expect(folder.items.find((i) => i.id === '5')!.attachmentUrl).toBe('https://riverside.example/files/2019/03/loaf.jpg');
    // An author's slug is never read: their posts are known by their ID.
    const byAuthor = await readDumpSite(chunks(dumpOf({ ...at, structure: '/%author%/%postname%/' })));
    expect([link(byAuthor, '10'), link(byAuthor, '20')]).toEqual(['https://riverside.example/?p=10', 'https://riverside.example/about/']);
  });

  it('says where the site keeps its uploads, its own folder and address only, and never a login in that address (#3704)', async () => {
    const uploadsOf = async (options: Array<[string, string]>) => (await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', options)))).uploads;
    // WordPress's own folder adds nothing to where any upload is looked for, so an export's pictures are found as before.
    expect(await uploadsOf([])).toEqual({ url: 'https://riverside.example/wp-content/uploads', folders: [] });
    expect(await uploadsOf([['upload_path', 'wp-content/uploads/']])).toEqual({
      url: 'https://riverside.example/wp-content/uploads',
      folders: []
    });
    expect((await uploadsOf([['upload_path', './wp-content//uploads']]))?.folders).toEqual([]);
    expect(await uploadsOf([['upload_path', 'media/originals']])).toEqual({
      url: 'https://riverside.example/media/originals',
      folders: [['media', 'originals']]
    });
    // A login in the site's address or its uploads address is no part of where they are.
    for (const [options, url] of [
      [[['siteurl', `https://admin:${PRIVATE.option}@riverside.example`]], 'https://riverside.example/wp-content/uploads'],
      [[['upload_url_path', `https://reader:${PRIVATE.option}@cdn.example.net/editorial`]], 'https://cdn.example.net/editorial']
    ] as Array<[Array<[string, string]>, string]>) {
      const site = await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', options)));
      expect(site.uploads, JSON.stringify(options)).toEqual({ url, folders: [] });
      const attachments = site.items.filter((i) => i.attachmentUrl).map((i) => i.attachmentUrl!);
      expect(attachments.length, JSON.stringify(options)).toBeGreaterThan(0);
      for (const a of attachments) expect(a, JSON.stringify(options)).toMatch(new RegExp(`^${url.replace(/[.]/g, '\\.')}/`));
    }
  });

  it('finds a picture beside a dump where an export’s is found: its uploads folder before a copy in wp-content', async () => {
    const dir = uploadsFolder();
    mkdirSync(join(dir, 'wp-content/uploads/2019/03'), { recursive: true });
    writeFileSync(join(dir, 'wp-content/uploads/2019/03/loaf.jpg'), 'another picture');
    writeFileSync(join(dir, 'site.sql'), dumpOf(SITES[0], 'wp_'));
    const source = await readSite(join(dir, 'site.sql'), pages, undefined, knownPosts(state), true, ['post']);
    const at = realpathSync(dir);
    expect(new Set(source.media.filter((m) => m.path).map((m) => relative(at, realpathSync(m.path!)).split(sep).join('/')))).toEqual(
      new Set(['uploads/2019/03/loaf.jpg'])
    );
  });

  it('reads a dump file, gzipped or not, under any prefix, with its pictures beside it', async () => {
    for (const [name, bytes] of [
      ['site.sql', dumpOf(SITES[0], 'wp_')],
      ['site.sql.gz', gzipSync(dumpOf(SITES[0], 'xyz_'))]
    ] as const) {
      const dir = uploadsFolder();
      writeFileSync(join(dir, name), bytes);
      const read: number[] = [];
      const source = await readSite(
        join(dir, name),
        pages,
        undefined,
        knownPosts(state),
        true,
        ['post'],
        (p) => p.phase === 'file' && read.push(p.done)
      );
      expect(source).toMatchObject({ kind: 'wordpress', label: name, siteKey: 'https://riverside.example' });
      expect(source.posts.map((p) => p.title)).toEqual(['Winter workshop & tasting', 'Spring menu', 'Café notes', 'Draft idea']);
      // Journal, the posts page its settings name, is the collection's index (#4102).
      expect(source.pages?.map((p) => p.title)).toEqual(['About us', 'Team', 'Home']);
      expect(source.media.filter((m) => m.path)).toHaveLength(2);
      // Read twice, start to end.
      expect([read[0], read.at(-1)]).toEqual([0, bytes.length * 2]);
    }
  });
});

describe('what a dump keeps private (#3700)', () => {
  /** Every private value found in `text`. */
  const leaks = (text: string) => Object.values(PRIVATE).filter((v) => text.includes(v));

  it('keeps the site a review read, nothing private in it, and converts it again as a fresh read does (#3699)', async () => {
    const dir = uploadsFolder();
    const file = join(dir, 'site.sql');
    writeFileSync(file, dumpOf(SITES[2]));
    const keep = await siteFolder(mkdtempSync(join(scratch, 'reviews-')));
    const first = await readSite(file, pages, undefined, undefined, true, undefined, undefined, { keep: keep.file });
    expect(first.kept?.bytes).toBeGreaterThan(0);
    const written = readFileSync(keep.file);
    expect([leaks(written.toString('latin1')), leaks(written.toString('utf8'))]).toEqual([[], []]);
    // A choice after converts what was kept: the dump itself is gone, and is not read again.
    rmSync(file);
    const again = await readSite(file, pages, undefined, undefined, true, undefined, undefined, {
      from: { file: keep.file, ...first.kept! }
    });
    const { kept: _kept, ...fresh } = first;
    expect(again).toEqual(fresh);
    // Stopped: the site kept is never converted.
    const stop = new AbortController();
    stop.abort(new Error('stopped'));
    await expect(
      readSite(
        file,
        pages,
        () => expect.unreachable(),
        undefined,
        true,
        undefined,
        undefined,
        { from: { file: keep.file, ...first.kept! } },
        stop.signal
      )
    ).rejects.toThrow('stopped');
    await dropPlan(keep);
  });

  it('keeps no password hash, email address, unlisted option, meta or theme mod, order or revision in the model or the stored review', async () => {
    const bytes = dumpOf(SITES[0]);
    // The dump holds them all, so finding none below means each was left behind.
    expect(leaks(bytes.toString('utf8'))).toEqual(Object.values(PRIVATE));
    const site = await readDumpSite(chunks(bytes));
    expect(leaks(serialize(site).toString('latin1'))).toEqual([]);
    expect(leaks(JSON.stringify(site, (_, v) => (v instanceof Map ? Object.fromEntries(v) : v)))).toEqual([]);
    expect(site.items.map((i) => i.id)).toEqual(['5', '10', '11', '12', '13', '20', '21', '22', '23', '30', '40']);
    // An order written over a post's ID takes the ID with it, however the ID is written: nothing filed under it is kept.
    const over: Post = {
      id: '011' as unknown as number,
      type: 'shop_order',
      status: 'wc-completed',
      slug: 'order-2',
      title: `Order for ${PRIVATE.email}`,
      date: '2019-03-02 11:00:00',
      excerpt: PRIVATE.order,
      meta: [['footnotes', PRIVATE.order]]
    };
    for (const id of ['011', '+11']) {
      const overwritten = await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', [], [{ ...over, id: id as unknown as number }])));
      expect(overwritten.items.map((i) => i.id)).not.toContain('11');
      expect(leaks(JSON.stringify(overwritten, (_, v) => (v instanceof Map ? Object.fromEntries(v) : v)))).toEqual([]);
    }

    const dir = uploadsFolder();
    const source = await wordpressSource(site, {
      label: 'site.sql',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages,
      withPages: true,
      postTypes: ['post', 'project'],
      readFrom: 'dump'
    });
    const stored = await storePlan(planPostImport(state, source, '2026-12-06'), join(scratch, 'reviews'));
    try {
      const written = readFileSync(stored.file);
      // Every string the review holds, keys and values, however it is encoded in its bytes.
      const strings: string[] = [];
      const walk = (v: unknown): void => {
        if (typeof v === 'string') strings.push(v);
        else if (v instanceof Map || v instanceof Set) for (const x of v.entries()) for (const y of x) walk(y);
        else if (v && typeof v === 'object')
          for (const [k, x] of Object.entries(v)) {
            strings.push(k);
            walk(x);
          }
      };
      walk(deserialize(written));
      const all = strings.join('\n');
      // The review holds the site's content and its author's name, and nothing private.
      expect([all.includes('Asparagus tart.'), all.includes('Sam Baker')]).toEqual([true, true]);
      expect(leaks(all)).toEqual([]);
      expect(leaks(written.toString('latin1'))).toEqual([]);
    } finally {
      await dropPlan(stored);
    }
  });

  it('never quotes what a row held when the dump is damaged', async () => {
    const text = dumpOf(SITES[0]).toString('utf8');
    // Inside the users' rows: cut off just past a password hash and an email address, or with junk after a whole row.
    const users = text.indexOf('INSERT INTO `wp_users`');
    const cut = text.indexOf(PRIVATE.email, users) + PRIVATE.email.length + 3;
    const row = text.indexOf("'Sam Baker')", users) + "'Sam Baker')".length;
    expect([users, text.indexOf(PRIVATE.hash, users)].every((i) => i > 0 && i < cut)).toBe(true);
    const errors: string[] = [];
    const gzipped = gzipSync(Buffer.from(text));
    for (const bytes of [
      Buffer.from(text.slice(0, cut)),
      Buffer.from(`${text.slice(0, row)} junk '${PRIVATE.hash}' ${PRIVATE.email}${text.slice(row)}`),
      gzipped.subarray(0, gzipped.length - 8)
    ]) {
      const dir = mkdtempSync(join(scratch, 'bad-'));
      writeFileSync(join(dir, 'site.sql'), bytes);
      const e = await readSite(join(dir, 'site.sql'), pages).then(
        () => null,
        (err: Error) => err
      );
      expect(e).toBeInstanceOf(Error);
      errors.push(e!.message);
    }
    expect(errors.every((m) => m.startsWith('site.sql is not a WordPress database that can be read: '))).toBe(true);
    // Each says where the dump went wrong: in the users' table, or past all of its compressed bytes.
    expect([errors[0], errors[1]].every((m) => m.includes('wp_users'))).toBe(true);
    expect(errors[2]).toMatch(/cut off or damaged/);
    expect(errors.flatMap(leaks)).toEqual([]);
  });

  it('says why a dump is not one WordPress site, naming the sites it holds', async () => {
    const two = Buffer.concat([dumpOf(SITES[0], 'wp_'), dumpOf(SITES[0], 'blog_')]);
    const e = await readDumpSite(chunks(two)).catch((err: Error) => err);
    expect(e).toBeInstanceOf(DumpPrefixError);
    expect((e as DumpPrefixError).candidates.map((c) => c.prefix).sort()).toEqual(['blog_', 'wp_']);
    expect((await readDumpSite(chunks(two), { prefix: 'blog_' })).items).toHaveLength(11);
    // A dump whose second read holds an item its first never did has changed in between.
    const reads = [
      dumpOf(SITES[0]),
      dumpOf(SITES[0], 'wp_', [], [{ id: 90, type: 'page', status: 'publish', slug: 'new', title: 'New', date: '2019-09-01 00:00:00' }])
    ];
    await expect(readDumpSite(() => chunks(reads.shift()!)())).rejects.toThrow('it changed while it was being read.');
    const dir = mkdtempSync(join(scratch, 'not-'));
    writeFileSync(join(dir, 'other.sql'), 'CREATE TABLE `orders` (`id` int);\nINSERT INTO `orders` VALUES (1);\n');
    await expect(readSite(join(dir, 'other.sql'), pages)).rejects.toThrow(
      'other.sql is a database dump, but not of a WordPress site: it has no WordPress posts and options tables.'
    );
  });

  it('says plainly when a dump file is no WordPress site’s, or more than one’s, and reads a site alone whatever its prefix (#3701)', async () => {
    const dir = mkdtempSync(join(scratch, 'sites-'));
    const file = (name: string, bytes: Buffer) => {
      writeFileSync(join(dir, name), bytes);
      return join(dir, name);
    };
    const two = file('two.sql', Buffer.concat([dumpOf(SITES[0], 'wp_'), dumpOf(SITES[0], 'blog_')]));
    await expect(readSite(two, pages)).rejects.toThrow(
      'two.sql holds more than one WordPress site (“wp_” and “blog_”). Import reads one site at a time: make a dump of the one site’s tables, then import that.'
    );
    const three = file(
      'three.sql.gz',
      gzipSync(Buffer.concat([dumpOf(SITES[0], 'a_1_'), dumpOf(SITES[0], 'b_2_'), dumpOf(SITES[0], 'c_3_')]))
    );
    await expect(readSite(three, pages)).rejects.toThrow(
      'three.sql.gz holds more than one WordPress site (“a_1_”, “b_2_”, “c_3_”). Import reads one site at a time'
    );
    // A network's main site is read, its sites passed over; a numbered prefix that is no site of its network, or is in
    // another database, is a site of its own, whichever comes first.
    const network = file('network.sql', Buffer.concat([dumpOf(SITES[0], 'wp_'), dumpOf(SITES[0], 'wp_2_')]));
    expect((await readSite(network, pages, undefined, undefined, true, ['post'])).posts.map((p) => p.title)).toEqual([
      'Winter workshop & tasting',
      'Spring menu',
      'Café notes',
      'Draft idea'
    ]);
    // Its main site's tables named with their database and its sites' without are still one network.
    const qualified = file(
      'qualified.sql',
      Buffer.concat([Buffer.from(dumpOf(SITES[0], 'wp_').toString('utf8').replaceAll('`wp_', '`live`.`wp_')), dumpOf(SITES[0], 'wp_2_')])
    );
    expect((await readSite(qualified, pages, undefined, undefined, true, ['post'])).posts).toHaveLength(4);
    const beside = file('beside.sql', Buffer.concat([dumpOf(SITES[0], 'client_2024_'), dumpOf(SITES[0], 'wp_')]));
    await expect(readSite(beside, pages)).rejects.toThrow('beside.sql holds more than one WordPress site (“wp_” and “client_2024_”).');
    const databases = file(
      'databases.sql',
      Buffer.concat([Buffer.from('USE `live`;\n'), dumpOf(SITES[0], 'wp_'), Buffer.from('USE `partner`;\n'), dumpOf(SITES[0], 'wp_2_')])
    );
    await expect(readSite(databases, pages)).rejects.toThrow(
      'databases.sql holds more than one WordPress site (“live.wp_” and “partner.wp_2_”).'
    );
    // A site alone whose prefix looks like a network site's is read as the site it is, its progress only ever moving on.
    const read: number[] = [];
    const lone = file('lone.sql', dumpOf(SITES[0], 'client_2024_'));
    const source = await readSite(lone, pages, undefined, undefined, true, ['post'], (p) => p.phase === 'file' && read.push(p.done));
    expect(source).toMatchObject({ kind: 'wordpress', dump: true, siteKey: 'https://riverside.example' });
    expect(source.posts.map((p) => p.title)).toEqual(['Winter workshop & tasting', 'Spring menu', 'Café notes', 'Draft idea']);
    expect(read.every((n, i) => !i || n >= read[i - 1])).toBe(true);
    expect(read.at(-1)).toBe(readFileSync(lone).length * 3);
    // Tables of WordPress's shape without its options, or a site with no posts at all.
    const noOptions = mysqldump(
      'wp_',
      database(SITES[0]).filter((t) => t.name !== 'options')
    );
    await expect(readSite(file('no-options.sql', Buffer.from(noOptions)), pages)).rejects.toThrow(
      'no-options.sql is a database dump, but not of a WordPress site: it has no WordPress posts and options tables.'
    );
    const noPosts = mysqldump(
      'wp_',
      database(SITES[0]).map((t) => (t.name === 'posts' ? { ...t, rows: [] } : t))
    );
    await expect(readSite(file('no-posts.sql', Buffer.from(noPosts)), pages)).rejects.toThrow(
      'no-posts.sql is not a WordPress database that can be read: its WordPress site holds no posts or pages.'
    );
  });
});

// ---------------------------------------------------------------------------

describe('a WordPress site’s own settings, from its database (#3705)', () => {
  /** The dump of the site with `options` in place of its own, converted with its uploads beside it (or none). */
  const sourceOf = async (options: Array<[string, string]> = [], uploads = true) => {
    const dir = uploads ? uploadsFolder() : mkdtempSync(join(scratch, 'bare-'));
    return wordpressSource(await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', options))), {
      label: 'site.sql',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages,
      withPages: true,
      postTypes: ['post'],
      readFrom: 'dump'
    });
  };
  /** `into` with plan `plan` imported, each picture a library image by its key, as checkPlan stands them in. */
  const applied = (into: ProjectState, plan: PostImportPlan): ProjectState => {
    const s = structuredClone(into);
    for (const m of plan.media)
      s.assets.assets[m.key] = {
        id: m.key,
        name: m.key,
        file: `static/assets/${m.key}.png`,
        mime: 'image/png',
        bytes: 1,
        hash: m.key,
        kind: 'image',
        createdAt: ''
      } as AssetRecord;
    return applyOperations(s, planOperations(plan, new Map(plan.media.map((m) => [m.key, m.key])), [], { site: s.site })).state;
  };
  const ALL: PostImportSettingKey[] = ['name', 'tagline', 'language', 'icon', 'logo'];

  it('lists each setting beside what the project has now, and brings those chosen with the posts, leaving out any not chosen', async () => {
    const source = await sourceOf();
    const icon = source.settings!.icon!;
    const plan = planPostImport(state, structuredClone(source));
    expect(plan.problems).toEqual([]);
    expect(plan.settings).toEqual([
      { key: 'name', value: 'Riverside & Co', now: 'Riverside Bakery', chosen: true },
      { key: 'tagline', value: 'Bread and cakes', now: state.site.description ?? '', chosen: true },
      { key: 'language', value: 'en-GB', now: state.site.language, chosen: true },
      { key: 'icon', value: 'loaf.jpg', now: '', chosen: true, picture: icon },
      { key: 'logo', value: 'loaf.jpg', now: '', chosen: true, picture: icon }
    ]);
    // The review shows them without the keys their pictures have here, and whether the posts and pages come too.
    const preview = postImportPreview('r', plan);
    expect(preview.settings?.map((x) => Object.keys(x).sort().join())).toEqual(Array(5).fill('chosen,key,now,value'));
    expect(preview.content).toBe(true);
    const done = applied(state, selectPlan(plan, 'skip'));
    expect([done.site.name, done.site.description, done.site.language, done.site.favicon, done.site.identity?.logo]).toEqual([
      'Riverside & Co',
      'Bread and cakes',
      'en-GB',
      icon,
      icon
    ]);
    expect(done.collections.posts.entries).not.toEqual({});

    // Each one left out keeps the project's own.
    const was = {
      name: state.site.name,
      tagline: state.site.description,
      language: state.site.language,
      icon: state.site.favicon,
      logo: state.site.identity?.logo
    };
    for (const key of ALL) {
      const without = planPostImport(state, await sourceOf(), undefined, { settings: ALL.filter((k) => k !== key) });
      expect(without.settings!.find((x) => x.key === key)!.chosen).toBe(false);
      const site = applied(state, without).site;
      const now = { name: site.name, tagline: site.description, language: site.language, icon: site.favicon, logo: site.identity?.logo };
      expect(now[key]).toEqual(was[key]);
      for (const other of ALL.filter((k) => k !== key)) expect(now[other]).not.toEqual(was[other]);
    }
    // None chosen: the posts come, and the site stays as it is.
    const none = planPostImport(state, await sourceOf(), undefined, { settings: [] });
    expect(planOperations(none, new Map()).some((o) => o.type === 'site.update')).toBe(false);
    // An icon not chosen is no picture the import brings, unless the posts show it too.
    expect(planPostImport(state, await sourceOf(), undefined, { settings: ['name'], content: false }).media).toEqual([]);
  });

  it('shows a setting the project has already as the same, and one it can’t take with why, bringing neither', async () => {
    const here = applied(
      state,
      planPostImport(state, await sourceOf(), undefined, { settings: ['name', 'tagline', 'language'], content: false })
    );
    const plan = planPostImport(here, await sourceOf([['WPLANG', 'not a language']]));
    expect(plan.settings!.slice(0, 3)).toEqual([
      { key: 'name', value: 'Riverside & Co', now: 'Riverside & Co', chosen: false, same: true },
      { key: 'tagline', value: 'Bread and cakes', now: 'Bread and cakes', chosen: false, same: true },
      { key: 'language', value: 'not a language', now: 'en-GB', chosen: false, problem: 'Language must be a code such as "en" or "en-AU".' }
    ]);
    // Asked for anyway, neither comes.
    const asked = planPostImport(here, await sourceOf([['WPLANG', 'not a language']]), undefined, { settings: ALL });
    expect(asked.settings!.slice(0, 3).map((x) => x.chosen)).toEqual([true, true, false]);
    const op = planOperations(asked, new Map(asked.media.map((m) => [m.key, m.key]))).find((o) => o.type === 'site.update');
    expect(op).toEqual({ type: 'site.update', favicon: expect.any(String), identity: { logo: expect.any(String) } });
    checkPlan(here, asked);
    expect(asked.problems).toEqual([]);
    // A code longer than a site's language can be is refused on its row, not by the whole import.
    const long = planPostImport(here, await sourceOf([['WPLANG', 'ca_ES_valencia_formal']]), undefined, { settings: ALL });
    expect(long.settings!.find((x) => x.key === 'language')).toMatchObject({
      chosen: false,
      problem: 'Language must be a code of at most 20 characters.'
    });
    checkPlan(here, long);
    expect(long.problems).toEqual([]);
    expect(applied(here, long).site.language).toBe('en-GB');
  });

  it('brings the settings on their own, with the posts and pages left out, even into a project whose Posts can’t take posts', async () => {
    const plan = planPostImport(state, await sourceOf(), undefined, { content: false });
    expect([plan.posts.length, plan.pages.length, plan.collection.create, plan.taxonomies, plan.content]).toEqual([
      0,
      0,
      false,
      null,
      false
    ]);
    // Journal, its posts page, is the collection's index rather than a page (#4102).
    expect(plan.skipped[0]).toBe('4 posts and 3 pages: only the site’s settings are chosen for this import.');
    expect(planOperations(plan, new Map(plan.media.map((m) => [m.key, m.key]))).map((o) => o.type)).toEqual(['site.update']);
    checkPlan(state, plan);
    expect(plan.problems).toEqual([]);
    // Posts is a collection posts can't go into: the settings still come.
    const bodiless = applyOperations(state, [
      {
        type: 'collection.create',
        collectionId: 'posts',
        name: 'Posts',
        kind: 'editorial',
        route: '/blog/',
        hasBody: false,
        pages: { detail: true, archive: true }
      } as EditOperation
    ]).state;
    expect(planPostImport(bodiless, await sourceOf()).problems).not.toEqual([]);
    const alone = planPostImport(bodiless, await sourceOf(), undefined, { content: false });
    checkPlan(bodiless, alone);
    expect(alone.problems).toEqual([]);
    expect(applied(bodiless, alone).collections.posts).toEqual(bodiless.collections.posts);
    // A source that knows no settings (an export) never leaves its content out.
    const fromExport = await wordpressSource(readWxr(wxrOf(SITES[0]), 'export.xml'), {
      label: 'export.xml',
      pictures: folderLookup(scratch, realpathSync(scratch)),
      pages,
      withPages: true,
      postTypes: ['post'],
      readFrom: 'export'
    });
    const wxr = planPostImport(state, fromExport, undefined, { content: false });
    expect([wxr.posts.length > 0, wxr.settings, postImportPreview('w', wxr).settings, postImportPreview('w', wxr).content]).toEqual([
      true,
      undefined,
      undefined,
      undefined
    ]);
  });

  it('takes the front page the database names, and with its latest posts there shows them at the top of Home', async () => {
    // Named by its ID, wherever its address says it is: About us, rather than the page at the site's own address.
    const about = await sourceOf([['page_on_front', '20']]);
    expect(about.settings?.front).toBe('page');
    expect(about.pages?.filter((p) => p.frontPage).map((p) => p.title)).toEqual(['About us']);
    const fixed = planPostImport(state, structuredClone(about), undefined, { frontPage: 'home' });
    expect(fixed.frontPage).toMatchObject({ title: 'About us', into: true });
    expect(fixed.frontPage?.posts).toBeUndefined();

    // Its latest posts: no page was its front page, and Home can show the collection's newest above its sections.
    const blank = createStarterState('blank', 'Riverside Bakery', false);
    const latest = await sourceOf([['show_on_front', 'posts']]);
    expect(latest.settings?.front).toBe('posts');
    expect(latest.pages?.some((p) => p.frontPage)).toBe(false);
    const offered = planPostImport(blank, structuredClone(latest));
    const home = blank.pages[blank.site.homePageId];
    expect(offered.frontPage).toEqual({ title: 'Posts', into: false, sections: home.rootIds.length, posts: true });
    expect(planOperations(offered, new Map()).some((o) => o.type === 'node.insert' && o.owner.id === home.id)).toBe(false);
    const chosen = planPostImport(blank, structuredClone(latest), undefined, { frontPage: 'home' });
    expect(chosen.frontPage).toMatchObject({ into: true, posts: true });
    checkPlan(blank, chosen);
    expect(chosen.problems).toEqual([]);
    // Home's Posts section goes in once every page's sections are, so none placed by its index lands among them.
    const ops = planOperations(chosen, new Map(chosen.media.map((m) => [m.key, m.key])));
    const inserts = ops.flatMap((o, i) => (o.type === 'node.insert' ? [i] : []));
    expect(inserts.length).toBeGreaterThan(1);
    expect(ops[inserts.at(-1)!]).toMatchObject({ owner: { kind: 'page', id: home.id }, index: 0, componentId: 'blog.posts' });
    const done = applied(blank, chosen);
    const first = done.pages[home.id].nodes[done.pages[home.id].rootIds[0]];
    expect(first).toMatchObject({ kind: 'instance', props: { collection: 'posts' } });
    expect(done.components[(first as { definitionId: string }).definitionId].componentId).toBe('blog.posts');
    expect(done.pages[home.id].rootIds.slice(1)).toEqual(home.rootIds);
    // Home shows them already: imported again, it is not offered.
    expect(planPostImport(done, await sourceOf([['show_on_front', 'posts']])).frontPage).toBeUndefined();
    // A section kept to one category lists only some of them: Home is offered them all again.
    const filtered = applyOperations(done, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: home.id },
        nodeId: done.pages[home.id].rootIds[0],
        prop: 'category',
        value: 'news'
      } as EditOperation
    ]).state;
    expect(planPostImport(filtered, await sourceOf([['show_on_front', 'posts']])).frontPage).toMatchObject({ into: false, posts: true });
    const tagged = applyOperations(done, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: home.id },
        nodeId: done.pages[home.id].rootIds[0],
        prop: 'tag',
        value: 'bread'
      } as EditOperation
    ]).state;
    expect(planPostImport(tagged, await sourceOf([['show_on_front', 'posts']])).frontPage).toMatchObject({ into: false, posts: true });
    // With its posts left out and no Posts collection, there is nothing for Home to show.
    expect(planPostImport(blank, await sourceOf([['show_on_front', 'posts']]), undefined, { content: false }).frontPage).toBeUndefined();
  });

  it('names an icon the database has no picture for, and offers to download one that is not beside it', async () => {
    const lost = await sourceOf([['site_icon', '999']]);
    expect(lost.settings?.icon).toBeUndefined();
    expect(lost.skipped).toContain('The site icon: its picture is not in the database.');
    expect(planPostImport(state, lost).settings?.map((x) => x.key)).toEqual(['name', 'tagline', 'language', 'logo']);
    // An icon that is a PDF is no picture: it is named, and never comes to stand for the site.
    const site = await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', [['site_icon', '70']])));
    const loaf = site.items.find((i) => i.id === '5')!;
    (site.items as WordPressItem[]).push({
      ...loaf,
      id: '70',
      slug: 'menu',
      attachmentUrl: loaf.attachmentUrl!.replace('loaf.jpg', 'menu.pdf'),
      mimeType: 'application/pdf',
      meta: new Map()
    });
    const pdf = await wordpressSource(site, {
      label: 'site.sql',
      pictures: folderLookup(scratch, realpathSync(scratch)),
      pages,
      withPages: true,
      postTypes: ['post'],
      readFrom: 'dump'
    });
    expect([pdf.settings?.icon, pdf.settings?.logo]).toEqual([undefined, expect.any(String)]);
    expect(pdf.skipped).toContain('The site icon: its file is not a picture.');

    const away = await sourceOf([], false);
    const plan = planPostImport(state, structuredClone(away), undefined, { settings: ['icon'], content: false });
    expect(plan.settings!.find((x) => x.key === 'icon')).toMatchObject({ chosen: true, problem: expect.any(String) });
    expect(plan.settings!.find((x) => x.key === 'icon')!.picture).toBeUndefined();
    expect(plan.missing).toEqual([
      expect.objectContaining({
        post: 'Site icon',
        ref: expect.stringContaining('loaf.jpg'),
        download: 'https://riverside.example/wp-content/uploads/2019/03/loaf.jpg'
      })
    ]);
    expect(selectPlan(plan, 'skip').missing).toEqual(plan.missing);
    // Nothing to bring until it is downloaded: the icon is left as it is.
    expect(planOperations(plan, new Map()).some((o) => o.type === 'site.update')).toBe(false);
  });
});

describe('a database dump of a whole WordPress network (#4438)', () => {
  const dir = mkdtempSync(join(scratch, 'network-'));
  const at: SiteAt = SITES[0];
  const kitchen = 'https://riverside.example/kitchen';
  /** A network's list of its sites (`wp_blogs`): each by its blog ID, path, and whether it is spam or deleted. */
  const blogs = (rows: Array<[number, string, number, number]>): Table => ({
    name: 'blogs',
    columns: cols('#blog_id #site_id domain path registered last_updated #public #archived #mature #spam #deleted #lang_id'),
    rows: rows.map(([id, path, spam, deleted]) => [
      id,
      1,
      'riverside.example',
      path,
      '2019-01-01 00:00:00',
      '2019-01-01 00:00:00',
      1,
      0,
      0,
      spam,
      deleted,
      0
    ])
  });
  /** A site of the network past its main one: its own options and posts, and none of the users, which are the network's. */
  const subsite = (prefix: string, name: string, home: string, title: string) =>
    Buffer.from(
      mysqldump(
        prefix,
        database(
          { ...at, home, siteurl: home },
          [['blogname', name]],
          [{ id: 70, type: 'post', status: 'publish', slug: 'soup', title, date: '2019-09-01 00:00:00' }]
        )
          .filter((t) => t.name !== 'users' && t.name !== 'usermeta')
          // Its own post alone, by the network's first user.
          .map((t) => (t.name === 'posts' ? { ...t, rows: t.rows.filter((r) => r[0] === 70) } : t))
      ),
      'utf8'
    );
  /** As `wp db export` writes a network: every table in alphabetical order, its sites' (`wp_2_…`) before the main site's. */
  const network = (roster: Table, ...sites: Buffer[]) =>
    Buffer.concat([...sites, Buffer.from(mysqldump('wp_', [...database(at), roster]), 'utf8')]);
  const file = (name: string, bytes: Buffer) => {
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
  };
  const stampOf = (path: string) => archiveStamp(statSync(path, { bigint: true }));

  it('offers the sites its wp_blogs lists that have tables of their own, by name and address, from one more read', async () => {
    const path = file(
      'network.sql',
      network(
        blogs([
          [1, '/', 0, 0],
          [2, '/kitchen/', 0, 0],
          [3, '/spam/', 1, 0],
          [4, '/deleted/', 0, 1],
          [5, '/no-tables/', 0, 0]
        ]),
        subsite('wp_2_', 'Kitchen &amp; Notes', kitchen, 'Soup of the day'),
        subsite('wp_3_', 'Spam', 'https://riverside.example/spam', 'Spam'),
        subsite('wp_4_', 'Deleted', 'https://riverside.example/deleted', 'Deleted'),
        // Tables of a site the network doesn't list.
        subsite('wp_6_', 'Unlisted', 'https://riverside.example/unlisted', 'Unlisted')
      )
    );
    const read: number[] = [];
    const sites = await readWordPressDump(
      path,
      pages,
      undefined,
      undefined,
      true,
      undefined,
      (p) => p.phase === 'file' && read.push(p.done)
    );
    expect(sites).toEqual({
      sites: [
        { id: '1', name: 'Riverside & Co', address: 'https://riverside.example', main: true },
        { id: '2', name: 'Kitchen & Notes', address: kitchen }
      ],
      dump: { base: 'wp_', schema: null, stamp: stampOf(path) }
    });
    expect(read.every((n, i) => !i || n >= read[i - 1])).toBe(true);
    expect(read.at(-1)).toBe(readFileSync(path).length * 2);
    // Gzipped, the same.
    const gz = file('network.sql.gz', gzipSync(readFileSync(path)));
    expect(await readWordPressDump(gz, pages)).toMatchObject({ sites: [{ id: '1' }, { id: '2' }], dump: { base: 'wp_', schema: null } });
  });

  it('reads the site chosen as a dump of it alone would be, with the network’s users, and only from that very file', async () => {
    const path = file(
      'chosen.sql',
      network(
        blogs([
          [1, '/', 0, 0],
          [2, '/kitchen/', 0, 0]
        ]),
        subsite('wp_2_', 'Kitchen Notes', kitchen, 'Soup of the day')
      )
    );
    const offered = await readWordPressDump(path, pages);
    if (!('sites' in offered) || !offered.dump) throw new Error('no sites');
    const site = await readWordPressDump(path, pages, undefined, undefined, true, ['post'], undefined, undefined, undefined, {
      ...offered.dump,
      site: '2'
    });
    if ('sites' in site) throw new Error('sites again');
    expect(site).toMatchObject({ kind: 'wordpress', dump: true, siteKey: kitchen });
    expect(site.posts.map((p) => [p.title, p.author])).toEqual([['Soup of the day', 'Sam Baker']]);
    // The main site, chosen, is the main site.
    const main = await readSite(path, pages, undefined, undefined, true, ['post'], undefined, undefined, undefined, {
      ...offered.dump,
      site: '1'
    });
    expect(main.posts.map((p) => p.title)).not.toContain('Soup of the day');
    expect(main.siteKey).toBe('https://riverside.example');
    // Written to since its sites were offered, though as long as it was: not the file they were offered from.
    const now = readFileSync(path, 'utf8');
    writeFileSync(path, now.replace('Soup of the day', 'Soup of the dog'));
    expect(readFileSync(path).length).toBe(Buffer.byteLength(now));
    await expect(
      readWordPressDump(path, pages, undefined, undefined, true, ['post'], undefined, undefined, undefined, { ...offered.dump, site: '2' })
    ).rejects.toThrow('chosen.sql changed after it was read. Choose Import… again.');
  });

  it('reads the main site as before when wp_blogs lists no other site with tables of its own, or there is none', async () => {
    const titles = ['Winter workshop & tasting', 'Spring menu', 'Café notes', 'Draft idea'];
    const alone = file('alone.sql', network(blogs([[1, '/', 0, 0]])));
    expect((await readSite(alone, pages, undefined, undefined, true, ['post'])).posts.map((p) => p.title)).toEqual(titles);
    // Its second site deleted, though its tables are still there.
    const deleted = file(
      'deleted.sql',
      network(
        blogs([
          [1, '/', 0, 0],
          [2, '/kitchen/', 0, 1]
        ]),
        subsite('wp_2_', 'Kitchen Notes', kitchen, 'Soup of the day')
      )
    );
    expect((await readSite(deleted, pages, undefined, undefined, true, ['post'])).posts.map((p) => p.title)).toEqual(titles);
    // Its second site's tables in another database than its list of sites: no site of it.
    const elsewhere = file(
      'elsewhere.sql',
      network(
        blogs([
          [1, '/', 0, 0],
          [2, '/kitchen/', 0, 0]
        ]),
        Buffer.from(subsite('wp_2_', 'Kitchen Notes', kitchen, 'Soup of the day').toString('utf8').replaceAll('`wp_2_', '`other`.`wp_2_'))
      )
    );
    expect((await readSite(elsewhere, pages, undefined, undefined, true, ['post'])).posts.map((p) => p.title)).toEqual(titles);
    // Its options here and its posts there: no site of it either.
    const split = file(
      'split.sql',
      network(
        blogs([
          [1, '/', 0, 0],
          [2, '/kitchen/', 0, 0]
        ]),
        Buffer.from(
          subsite('wp_2_', 'Kitchen Notes', kitchen, 'Soup of the day').toString('utf8').replaceAll('`wp_2_posts`', '`other`.`wp_2_posts`')
        )
      )
    );
    expect((await readSite(split, pages, undefined, undefined, true, ['post'])).posts.map((p) => p.title)).toEqual(titles);
  });

  it('says a network of more sites than Import offers is one, and how to bring one of them', async () => {
    const many = Array.from({ length: MAX_NETWORK_SITES }, (_, i) => i + 2);
    const tables = many.flatMap((id) =>
      ['options', 'posts'].map((t) => `CREATE TABLE \`wp_${id}_${t}\` (\`${t === 'posts' ? 'ID' : 'option_id'}\` int);\n`)
    );
    const path = file('many.sql', Buffer.concat([Buffer.from(tables.join('')), network(blogs([[1, '/', 0, 0]]))]));
    await expect(readWordPressDump(path, pages)).rejects.toThrow(
      `many.sql is a database dump of a WordPress network of more than 1,000 sites, more than Import can offer to choose from. Make a dump of the one site’s tables, then import that.`
    );
  });
});

describe('a WordPress site installed in a folder of its own (#4102)', () => {
  // The café: installed at /cafe, its front page Home and its posts page Journal, as the dump's settings name them.
  const CAFE: SiteAt = { home: 'https://example.com/cafe', siteurl: 'https://example.com/cafe', structure: '/%postname%/' };
  const sourceOf = async (options: Array<[string, string]> = [], posts: Post[] = [], withPages = true, into = pages) => {
    const dir = uploadsFolder();
    return wordpressSource(await readDumpSite(chunks(dumpOf(CAFE, 'wp_', options, posts))), {
      label: 'cafe.sql',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages: into,
      withPages,
      postTypes: ['post'],
      readFrom: 'dump'
    });
  };
  const blank = createStarterState('blank', 'Café', false);
  const homeId = blank.site.homePageId;
  const rows = (plan: PostImportPlan) =>
    plan.pages.map((p) => [p.title, p.pageId === homeId, p.route, p.redirectFrom ?? null, p.lostAddress ?? null]);

  it('gives its pages their addresses without the folder, sending the old ones on, and offers its front page for Home', async () => {
    const source = await sourceOf();
    // The posts page is the collection's index here: never a page of its own, its old address kept for the index.
    expect(source.pages?.map((p) => [p.title, p.oldPath, p.frontPage ?? false])).toEqual([
      ['About us', '/cafe/about/', false],
      ['Team', '/cafe/about/team/', false],
      ['Home', '/cafe/', true]
    ]);
    expect(source.postsPage).toEqual({ id: '23', oldPath: '/cafe/journal/' });
    expect(source.skipped).toContain('The page “Journal”: it listed the site’s latest posts, which the collection’s index lists here.');

    const offered = planPostImport(blank, structuredClone(source), '2026-12-07');
    expect(offered.frontPage).toMatchObject({ title: 'Home', into: false });
    expect(rows(offered)).toEqual([
      ['About us', false, '/about/', '/cafe/about/', null],
      ['Team', false, '/about/team/', '/cafe/about/team/', null],
      ['Home', false, '/home/', '/cafe/', null]
    ]);

    const plan = planPostImport(blank, structuredClone(source), '2026-12-07', { frontPage: 'home' });
    expect(plan.frontPage).toMatchObject({ title: 'Home', into: true });
    expect(rows(plan)).toEqual([
      ['About us', false, '/about/', '/cafe/about/', null],
      ['Team', false, '/about/team/', '/cafe/about/team/', null],
      ['Home', true, '/', '/cafe/', null]
    ]);
    // The posts are where the collection puts them, their old addresses sent on, and the posts page's to its index.
    expect(plan.collection.route).toBe('/blog/');
    expect(plan.posts.slice(0, 2).map((p) => [p.route, p.redirectFrom])).toEqual([
      ['/blog/winter-workshop/', '/cafe/winter-workshop/'],
      ['/blog/spring-menu/', '/cafe/spring-menu/']
    ]);
    expect(plan.archiveRedirects).toContainEqual({ from: '/cafe/journal/', to: '/blog/' });
    expect(postImportPreview('r', plan).site).toBe('https://example.com/cafe');
    expect(postImportPreview('r', plan).pageAddresses).toMatchObject({ kept: 3, lost: 0 });

    const chosen = selectPlan(plan, 'skip');
    checkPlan(blank, chosen);
    expect(chosen.problems).toEqual([]);
    const after = applyOperations(blank, planOperations(chosen, new Map())).state;
    expect(
      Object.values(after.pages)
        .map((p) => p.route)
        .sort()
    ).toEqual(['/', '/about/', '/about/team/']);
    expect(after.pages[homeId].title).toBe('Home');
    const sent = Object.fromEntries((after.site.redirects ?? []).map((r) => [r.from, 'pageId' in r && r.pageId ? r.pageId : r.to]));
    const byRoute = Object.fromEntries(Object.values(after.pages).map((p) => [p.route, p.id]));
    expect(sent).toMatchObject({
      '/cafe/': homeId,
      '/cafe/about/': byRoute['/about/'],
      '/cafe/about/team/': byRoute['/about/team/'],
      '/cafe/journal/': '/blog/'
    });
  });

  it('keeps every old address as it is on a website published in that very folder', async () => {
    const mounted = applyOperations(blank, [{ type: 'site.update', baseUrl: 'https://example.com/cafe' }]).state;
    const plan = planPostImport(mounted, await sourceOf(), '2026-12-07', { frontPage: 'home' });
    expect(rows(plan)).toEqual([
      ['About us', false, '/about/', null, null],
      ['Team', false, '/about/team/', null, null],
      ['Home', true, '/', null, null]
    ]);
    // The posts page's old address is the website's /journal/ there, sent on to the index.
    expect(plan.archiveRedirects).toContainEqual({ from: '/journal/', to: '/blog/' });
  });

  it('sends links and menu items to the posts page to the collection’s index, by its address or its ID', async () => {
    const linking: Post = {
      id: 90,
      type: 'post',
      status: 'publish',
      slug: 'all-the-news',
      title: 'All the news',
      date: '2019-08-01 00:00:00',
      content:
        '<p><a href="https://example.com/cafe/journal/">Every post</a> and <a href="https://example.com/cafe/?page_id=23">by its ID</a>.</p>',
      terms: [2]
    };
    const menuItem: Post = {
      id: 41,
      type: 'nav_menu_item',
      status: 'publish',
      slug: '41',
      title: '',
      date: '2019-01-05 00:00:00',
      order: 2,
      terms: [5],
      meta: [
        ['_menu_item_type', 'post_type'],
        ['_menu_item_object', 'page'],
        ['_menu_item_object_id', '23'],
        ['_menu_item_menu_item_parent', '0']
      ]
    };
    const source = await sourceOf([], [linking, menuItem]);
    expect(source.menus?.[0].items.map((it) => [it.label, it.target])).toEqual([
      ['About us', expect.objectContaining({ kind: 'page' })],
      ['Journal', { kind: 'index', postType: 'post' }]
    ]);
    const plan = planPostImport(blank, source, '2026-12-07');
    const post = plan.posts.find((p) => p.title === 'All the news')!;
    const links = JSON.stringify(post.body).match(/"link":\{[^}]*\}/g);
    expect(links).toEqual(['"link":{"type":"collection","target":"posts"}', '"link":{"type":"collection","target":"posts"}']);
    expect(plan.oldSiteLinks.some((l) => l.url.includes('journal') || l.url.includes('page_id'))).toBe(false);
  });

  it('keeps the posts page’s old address for the index when the posts already here are skipped', async () => {
    // The posts alone first: no pages, so no posts page either.
    const first = await sourceOf([], [], false);
    expect(first.postsPage).toBeUndefined();
    const before = applyOperations(blank, planOperations(planPostImport(blank, first, '2026-12-07'), new Map())).state;
    const again = planPostImport(
      before,
      await sourceOf([], [], true, Object.fromEntries(Object.values(before.pages).map((p) => [p.id, { id: p.id, route: p.route }]))),
      '2026-12-07'
    );
    expect(again.posts.every((p) => p.existing)).toBe(true);
    expect(selectPlan(again, 'skip').archiveRedirects).toContainEqual({ from: '/cafe/journal/', to: '/blog/' });
    expect(selectPlan(again, 'update').archiveRedirects).toContainEqual({ from: '/cafe/journal/', to: '/blog/' });
  });

  it('keeps a posts page an earlier import brought as a page that page, its links and address with it', async () => {
    // Imported before from what didn't name it as the posts page: Journal is a page of the project.
    const first = await sourceOf([['page_for_posts', '0']]);
    expect(first.pages?.map((p) => p.title)).toContain('Journal');
    const before = applyOperations(blank, planOperations(planPostImport(blank, first, '2026-12-07'), new Map())).state;
    const here = Object.fromEntries(Object.values(before.pages).flatMap((p) => [[p.id, { id: p.id, route: p.route }]]));
    for (const p of Object.values(before.pages)) if (p.importedFrom) here[p.importedFrom] = { id: p.id, route: p.route };
    const again = await sourceOf([], [], true, here);
    expect(again.postsPage).toBeUndefined();
    expect(again.pages?.map((p) => p.title)).toContain('Journal');
    const plan = planPostImport(before, again, '2026-12-07');
    expect(plan.pages.find((p) => p.title === 'Journal')?.existing).toBeTruthy();
    expect(plan.archiveRedirects.some((r) => r.from === '/cafe/journal/')).toBe(false);
  });

  it('imports a draft named as the posts page as the draft it is, its text kept', async () => {
    const draft: Post = {
      id: 95,
      type: 'page',
      status: 'draft',
      slug: 'news-soon',
      title: 'News soon',
      date: '2019-02-01 00:00:00',
      content: '<p>Coming.</p>'
    };
    const source = await sourceOf([['page_for_posts', '95']], [draft]);
    expect(source.postsPage).toBeUndefined();
    const page = source.pages?.find((p) => p.title === 'News soon');
    expect([page?.draft, JSON.stringify(page?.body).includes('Coming.')]).toEqual([true, true]);
  });

  it('sends a link or a custom menu link to the posts page by its ID, with more in its query, to the index', async () => {
    const linking: Post = {
      id: 91,
      type: 'post',
      status: 'publish',
      slug: 'by-id',
      title: 'By ID',
      date: '2019-08-02 00:00:00',
      content: '<p><a href="https://example.com/cafe/?page_id=23&amp;utm_source=nav">News</a>.</p>',
      terms: [2]
    };
    const custom: Post = {
      id: 42,
      type: 'nav_menu_item',
      status: 'publish',
      slug: '42',
      title: 'News',
      date: '2019-01-05 00:00:00',
      order: 3,
      terms: [5],
      meta: [
        ['_menu_item_type', 'custom'],
        ['_menu_item_object', 'custom'],
        ['_menu_item_url', 'https://example.com/cafe/?page_id=23'],
        ['_menu_item_menu_item_parent', '0']
      ]
    };
    const source = await sourceOf([], [linking, custom]);
    expect(source.menus?.[0].items.find((it) => it.label === 'News')?.target).toEqual({ kind: 'index', postType: 'post' });
    const post = planPostImport(blank, source, '2026-12-07').posts.find((p) => p.title === 'By ID')!;
    expect(JSON.stringify(post.body)).toContain('"link":{"type":"collection","target":"posts"}');
  });

  it('leaves the posts page out when the site was set to a static front page with none chosen', async () => {
    const source = await sourceOf([['page_on_front', '0']]);
    expect(source.settings?.front).toBe('posts');
    expect(source.postsPage).toEqual({ id: '23', oldPath: '/cafe/journal/' });
    expect(source.pages?.map((p) => p.title)).toEqual(['About us', 'Team', 'Home']);
  });

  it('imports the posts page as a page when the site showed its latest posts on its front page', async () => {
    const source = await sourceOf([['show_on_front', 'posts']]);
    expect(source.postsPage).toBeUndefined();
    expect(source.pages?.map((p) => p.title)).toEqual(['About us', 'Team', 'Home', 'Journal']);
    expect(rows(planPostImport(blank, source, '2026-12-07')).map((r) => r[2])).toEqual(['/about/', '/about/team/', '/home/', '/journal/']);
  });
});
