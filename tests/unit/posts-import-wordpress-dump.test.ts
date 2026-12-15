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
import { siteLanguages } from '../../src/main/posts-import/wordpress-languages';
import { archiveStamp } from '../../src/main/posts-import/files';
import { MAX_NETWORK_SITES, type SourcePost } from '../../src/main/posts-import/source';
import { DumpPrefixError } from '../../src/main/posts-import/sql-dump';
import { readWxr } from '../../src/main/posts-import/wxr';
import { keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { wordpressSiteKey, type WordPressItem, type WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { checkPlan, knownPosts, planOperations, planPostImport, selectPlan, type PostImportPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { suggestedParts } from '../../src/main/posts-import/menus';
import { applyOperations } from '@pipeline/apply';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { PostImportPreview, PostImportSettingKey } from '@shared/api';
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
  [6, 'project_type', 'bridges', 'Bridges', 0],
  [7, 'language', 'fr', 'Français', 0]
];
/** The terms' descriptions both hold: a Polylang language's settings (#6173), its locale among them. */
const DESCRIPTIONS: Record<number, string> = { 7: 'a:3:{s:6:"locale";s:5:"fr_FR";s:3:"rtl";i:0;s:9:"flag_code";s:2:"fr";}' };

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
      // The copy Page Builder writes of its layout, as both builders write theirs: every word it shows (#6319).
      content: '<h3>Our story</h3><p>Baking since 1990.</p>',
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
      order: 2,
      terms: [7]
    },
    {
      id: 22,
      type: 'page',
      status: 'publish',
      slug: 'home',
      title: 'Home',
      date: '2019-01-03 00:00:00',
      content: '<h2>Fresh every day</h2><p>Come and see us.</p>',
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
/** The rewrite rule WordPress compiles for a custom type's items (`type` at `base`), as its `rewrite_rules` option keeps it. */
const typeRule = (base: string, type: string, nested = false): Record<string, string> => ({
  [`${base}/${nested ? '(.+?)' : '([^/]+)'}(?:/([0-9]+))?/?$`]: `index.php?${type}=$matches[1]&page=$matches[2]`
});
/** The site's rewrite rules with structure `structure`: its `project` type's under the structure's front, among others. */
const projectRules = (structure: string) => {
  const front = structure.slice(0, structure.indexOf('%')).replace(/^\/+/, '');
  return ser({
    [`${front}project/[^/]+/attachment/([^/]+)/?$`]: 'index.php?attachment=$matches[1]',
    ...typeRule(`${front}project`, 'project'),
    '([^/]+)(?:/([0-9]+))?/?$': 'index.php?name=$matches[1]&page=$matches[2]'
  });
};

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
    // The rules WordPress compiled for them (#6154): the `project` type at its name, under the structure's front.
    ['rewrite_rules', at.structure ? projectRules(at.structure) : ''],
    ['category_base', 'topics'],
    ['tag_base', ''],
    ['default_category', '1'],
    [
      'active_plugins',
      ser(['wordpress-seo/wp-seo.php', 'woocommerce/woocommerce.php', 'elementor/elementor.php', 'siteorigin-panels/siteorigin-panels.php'])
    ],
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
      rows: TERMS.map(([id, taxonomy, , , parent]) => [id + 100, id, taxonomy, DESCRIPTIONS[id] ?? '', parent, 0])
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
      columns: cols('#comment_ID #comment_post_ID comment_author comment_author_email comment_content comment_approved comment_type'),
      rows: [[1, 10, 'A reader', PRIVATE.comment, 'Lovely!', '0', 'comment']]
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
    return `\t<wp:term><wp:term_id>${id}</wp:term_id><wp:term_taxonomy>${cdata(taxonomy)}</wp:term_taxonomy><wp:term_slug>${cdata(slug)}</wp:term_slug><wp:term_name>${cdata(name)}</wp:term_name>${DESCRIPTIONS[id] ? `<wp:term_description>${cdata(DESCRIPTIONS[id])}</wp:term_description>` : ''}</wp:term>`;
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
    // The database knows all the site's own settings (#3705): its icon and logo are the picture its posts show. An
    // export gives its tagline and language alone, only offered (#5966).
    expect(fromExport.settings).toEqual({ offered: true, tagline: 'Bread and cakes', language: 'en-GB' });
    // And which folders its archives are in (#4103): its own category base, and WordPress's for its tags.
    expect(fromExport.wordpressFolders).toBeUndefined();
    expect(wordpressFolders).toEqual({ category: 'topics', tag: 'tag', author: 'author', date: '' });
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
    // A blank tagline is the site's too (#6130): a new project's starter description is none of its.
    const blank = await wordpressSource(await readDumpSite(chunks(dumpOf(at, 'wp_', [['blogdescription', '']]))), opts);
    expect(blank.settings).toMatchObject({ name: 'Riverside & Co', tagline: '' });
    // Only a database says which of the theme's locations a menu fills (#3706): the primary one suggests the header.
    expect(fromDump.menus?.map((m) => m.locations)).toEqual([['primary']]);
    expect(fromExport.menus?.map((m) => m.locations)).toEqual([[]]);
    expect(suggestedParts(fromDump.menus!)).toEqual(new Map([[fromDump.menus![0].id, 'header']]));
    // Only a database names the page that listed the latest posts (#4102): the collection's index is that page here, so
    // it is left out of the pages, its old address kept and the report saying so.
    const journal = 'The page “Journal”: it listed the site’s latest posts, which the collection’s index lists here.';
    const { postsPage, skipped, postsPerPage, ...dumped } = fromDump;
    // Only a database says how many posts a page the posts page and archives listed (#6286): WordPress's own 10 here.
    expect([postsPerPage, fromExport.postsPerPage]).toEqual([10, undefined]);
    expect([postsPage, skipped]).toEqual([{ id: '23', oldPath: `${new URL(at.home).pathname.replace(/\/$/, '')}/journal/` }, [journal]]);
    // An export offers its pages to name it from in the review instead (#6127), and takes none unasked.
    const { postsPageOffer, ...exported } = fromExport;
    expect(postsPageOffer?.pages.map((p) => p.title)).toContain('Journal');
    expect(postsPageOffer?.chosen).toBeUndefined();
    expect(fromDump.postsPageOffer).toBeUndefined();
    // Only a database's rewrite rules can hint that the site kept a taxonomy registered in code private (#6209): none
    // of them names `project_type`, where an export can't tell at all.
    expect([fromDump, fromExport].map((s) => s.taxonomies?.map((t) => [t.key, t.unsure]))).toEqual([
      [['project_type', 'the site’s address settings never name it, so the old site may have kept them private']],
      [['project_type', 'the export doesn’t say whether the old site made them public']]
    ]);
    expect({ ...dumped, menus: fromDump.menus!.map((m) => ({ ...m, locations: [] })), taxonomies: undefined }).toEqual({
      ...exported,
      pages: fromExport.pages!.filter((p) => p.title !== 'Journal'),
      settings: undefined,
      skipped: undefined,
      taxonomies: undefined
    });
    expect(fromExport.pages!.map((p) => p.title)).toContain('Journal');
    // Named, the export's Journal is what the database's is: left out of the pages, its menu links to the index.
    const named = await wordpressSource(readWxr(wxrOf(at), 'export.xml'), { ...opts, chosenPostsPage: '23' });
    expect([named.postsPage, named.postsPageOffer?.chosen]).toEqual([postsPage, '23']);
    expect(named.skipped).toContain(journal);
    expect(named.pages).toEqual(dumped.pages);
    expect(named.menus).toEqual(fromDump.menus!.map((m) => ({ ...m, locations: [] })));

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
    // A page Polylang files under a language is in its locale, read from the language's description in both (#6173).
    expect(fromDump.pages?.map((p) => p.language)).toEqual([undefined, 'fr-FR', undefined]);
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
    // A base no page here could have is kept as the old site spelled it (#5965), never at another spelling.
    const spaced = await redirectsOf('/%postname%/', [['category_base', '/les%20thèmes']]);
    expect(spaced.lost).toEqual([]);
    expect(spaced.kept.map(([from]) => from)).toEqual([
      '/les thèmes/news/events/',
      '/les thèmes/events/',
      '/les thèmes/news/',
      '/tag/bread/',
      '/author/sam/'
    ]);
    // One no host could be given is said to be lost; the rest are kept.
    const unfit = await redirectsOf('/%postname%/', [['category_base', '/les(themes)']]);
    expect(unfit.lost).toEqual(['/les(themes)/news/events/', '/les(themes)/events/', '/les(themes)/news/']);
    expect(unfit.kept.map(([from]) => from)).toEqual(['/tag/bread/', '/author/sam/']);
    // Nor one with a "%" of its own (`%25`), which is never read as the escape it looks like.
    const percent = await redirectsOf('/%postname%/', [['category_base', '/les%2520themes']]);
    expect(percent.lost).toEqual(['/les%20themes/news/events/', '/les%20themes/events/', '/les%20themes/news/']);
    expect(percent.kept.map(([from]) => from)).toEqual(['/tag/bread/', '/author/sam/']);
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

  it('names the one SEO plugin the site runs, and none when its active plugins say too little (#6161)', async () => {
    const seoPlugin = async (plugins: unknown, options: Parameters<typeof readDumpSite>[1] = {}) =>
      (await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', ser(plugins)]])), options)).seoPlugin;
    expect(await seoPlugin(['akismet/akismet.php', 'wp-seopress/seopress.php', 'wp-seopress-pro/seopress-pro.php'])).toBe('seopress');
    expect(await seoPlugin(['wordpress-seo/wp-seo.php', 'wordpress-seo-premium/wp-seo-premium.php'])).toBe('yoast');
    expect(await seoPlugin(['seo-by-rank-math/rank-math.php'])).toBe('rank-math');
    expect(await seoPlugin(['wordpress-seo/bootstrap.php'])).toBe('yoast');
    // Yoast SEO Premium without Yoast SEO ran on its own before its version 16, and runs nothing since: it says too little.
    expect(await seoPlugin(['wordpress-seo-premium/wp-seo-premium.php'])).toBeUndefined();
    expect(await seoPlugin(['wordpress-seo-premium/wp-seo-premium.php', 'wp-seopress/seopress.php'])).toBeUndefined();
    // None, an add-on without the plugin it runs beside, a folder that only ends like one, or two at once: the backup doesn't say which.
    expect(await seoPlugin(['akismet/akismet.php'])).toBeUndefined();
    expect(await seoPlugin(['wp-seopress-pro/seopress-pro.php'])).toBeUndefined();
    expect(await seoPlugin(['not-wordpress-seo/wp-seo.php'])).toBeUndefined();
    expect(await seoPlugin(['wordpress-seo/wp-seo.php', 'wp-seopress/seopress.php'])).toBeUndefined();
    // What holds the dump names it when the dump's own list is blank or missing (#4104), never past one that names plugins.
    const record = { active: { plugins: ['wp-seopress/seopress.php'] } };
    expect(await seoPlugin([], record)).toBe('seopress');
    expect(await seoPlugin(['akismet/akismet.php'], record)).toBeUndefined();
    // A record that agrees on the SEO plugin changes nothing; one that names another, or a list that can't be read, leaves it unknown.
    expect(await seoPlugin(['akismet/akismet.php', 'wp-seopress/seopress.php'], record)).toBe('seopress');
    expect(await seoPlugin(['wp-seopress/seopress.php'], { active: { plugins: ['wordpress-seo/wp-seo.php'] } })).toBeUndefined();
    const broken = dumpOf(SITES[4], 'wp_', [['active_plugins', 'a:1:{i:0;s:99:"wp-seopress/seopress.php";}']]);
    expect((await readDumpSite(chunks(broken), record)).seoPlugin).toBeUndefined();
    for (const list of ['b:0;', 'a:2:{i:0;s:24:"wp-seopress/seopress.php";i:1;b:1;}'])
      expect((await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', list]])), record)).seoPlugin).toBeUndefined();
    expect(await seoPlugin(['wp-seopress/seopress.php'], { active: { plugins: [] } })).toBeUndefined();
    expect(
      await seoPlugin(['wp-seopress/seopress.php'], {
        active: { plugins: ['wp-seopress/seopress.php', 'wordpress-seo-premium/wp-seo-premium.php'] }
      })
    ).toBeUndefined();
    const unlisted = database(SITES[4]).map((t) =>
      t.name === 'options' ? { ...t, rows: t.rows.filter((r) => r[1] !== 'active_plugins') } : t
    );
    expect((await readDumpSite(chunks(Buffer.from(mysqldump('wp_', unlisted), 'utf8')), record)).seoPlugin).toBe('seopress');
    // A network's site may run a plugin the network activates for all its sites, which its own list never names.
    expect(await seoPlugin(['wp-seopress/seopress.php'], { prefix: 'wp_', network: { id: '1', main: true, base: 'wp_' } })).toBeUndefined();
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

  it('addresses a custom type at the base its rewrite rules give, not at its name (#6154)', async () => {
    const at = { home: 'https://quay.example', siteurl: 'https://quay.example', structure: '/blog/%postname%/' };
    const extra: Post[] = [
      { id: 70, type: 'tribe_events', status: 'publish', slug: 'wheel-school', title: 'Wheel school', date: '2026-11-01 00:00:00' },
      { id: 71, type: 'tribe_venue', status: 'publish', slug: 'clay-rooms', title: 'Clay rooms', date: '2026-11-01 00:00:00' },
      {
        id: 72,
        type: 'tribe_organizer',
        status: 'publish',
        slug: 'harbour-clay-club',
        title: 'Harbour clay club',
        date: '2026-11-01 00:00:00'
      },
      // A type registered with the structure's front and its own base (an ACF post type's `rewrite.slug`).
      { id: 73, type: 'studio_work', status: 'publish', slug: 'tall-jug', title: 'Tall jug', date: '2026-11-01 00:00:00' },
      // A type whose only rule is not the one WordPress compiles for a type (a taxonomy's, by the same name): no base.
      { id: 74, type: 'clay_body', status: 'publish', slug: 'stoneware', title: 'Stoneware', date: '2026-11-01 00:00:00' }
    ];
    // As The Events Calendar's site keeps them: its own rules first, then the ones WordPress makes for each type.
    const rules = ser({
      '(?:events)/(?:page)/(\\d+)/?$': 'index.php?post_type=tribe_events&eventDisplay=list&paged=$matches[1]',
      '(?:event)/([^/]+)/ical/?$': 'index.php?tribe_events=$matches[1]&ical=1',
      // A plugin's own rule for the same address, anchored as add_rewrite_rule's examples write them.
      '^event/([^/]+)/?$': 'index.php?tribe_events=$matches[1]',
      // One matching a page number it never asks for.
      '(?:event)/([^/]+)(?:/([0-9]+))?/?$': 'index.php?tribe_events=$matches[1]',
      // A taxonomy's term, by a query variable no type here has, at a base of its own: it says nothing of a type.
      'clay/([^/]+)/?$': 'index.php?clay_body=$matches[1]',
      'event/[^/]+/attachment/([^/]+)/?$': 'index.php?attachment=$matches[1]',
      'event/([^/]+)/embed/?$': 'index.php?tribe_events=$matches[1]&embed=true',
      'event/([^/]+)(?:/([0-9]+))?/?$': 'index.php?tribe_events=$matches[1]&page=$matches[2]',
      'venue/([^/]+)(?:/([0-9]+))?/?$': 'index.php?tribe_venue=$matches[1]&page=$matches[2]',
      'organizer/([^/]+)(?:/([0-9]+))?/?$': 'index.php?tribe_organizer=$matches[1]&page=$matches[2]',
      'blog/work/([^/]+)(?:/([0-9]+))?/?$': 'index.php?studio_work=$matches[1]&page=$matches[2]',
      'blog/([^/]+)(?:/([0-9]+))?/?$': 'index.php?name=$matches[1]&page=$matches[2]'
    });
    const site = await readDumpSite(chunks(dumpOf(at, 'wp_', [['rewrite_rules', rules]], extra)));
    const link = (id: string) => site.items.find((i) => i.id === id)!.link;
    expect(['70', '71', '72', '73'].map(link)).toEqual([
      'https://quay.example/event/wheel-school/',
      'https://quay.example/venue/clay-rooms/',
      'https://quay.example/organizer/harbour-clay-club/',
      'https://quay.example/blog/work/tall-jug/'
    ]);
    expect(site.items.find((i) => i.id === '74')).toMatchObject({ link: '', guessed: { base: 'blog/clay_body' } });
  });

  describe('a product addressed by its category, when the shop’s base names `%product_cat%` (#6180)', () => {
    const at = { home: 'https://riverside.example', siteurl: 'https://riverside.example', structure: '/journal/%postname%/' };
    type Cat = [id: number, slug: string, name: string, parent: number];
    const CATS: Cat[] = [
      [50, 'tableware', 'Tableware', 0],
      [51, 'plates', 'Plates', 50],
      [52, 'sale', 'Sale', 0],
      // Under one the backup doesn't hold.
      [53, 'orphans', 'Orphans', 99],
      // Deeper, under a parent with a lower ID than Plates'.
      [44, 'cups', 'Cups', 52],
      [45, 'mugs', 'Mugs', 44],
      [46, 'deep', 'Deep', 45],
      // Named past plain ASCII.
      [57, 'ol', 'Öl', 0],
      // Each under the other.
      [58, 'loop-a', 'Loop A', 59],
      [59, 'loop-b', 'Loop B', 58]
    ];
    const product = (id: number, slug: string, terms: number[], meta?: Array<[string, string]>): Post => ({
      id,
      type: 'product',
      status: 'publish',
      slug,
      title: slug,
      date: '2019-08-01 00:00:00',
      terms,
      ...(meta ? { meta } : {})
    });
    const PRODUCTS = [
      // One child category, Plates under Tableware.
      product(70, 'dinner-plate', [51]),
      // In none: WooCommerce's own.
      product(71, 'vase', []),
      // Under a top category and a child one: the deeper.
      product(72, 'bowl', [52, 51]),
      // Under two top categories.
      product(73, 'jug', [52, 50]),
      // Marked primary under another by Rank Math.
      product(74, 'cup', [51, 52], [['rank_math_primary_product_cat', '52']]),
      // Under one whose parent is missing.
      {
        ...product(75, 'stray', [53]),
        content:
          '<p><a href="shipping/">Shipping</a> and <a href="https://riverside.example/shop/tableware/plates/dinner-plate/">a plate</a></p>'
      },
      // Deeper under Mugs, though Plates' parent has the higher ID: the two rules disagree.
      product(76, 'espresso', [51, 46]),
      // Under two top categories, Rank Math marking the one later by name.
      product(77, 'saucer', [52, 50], [['rank_math_primary_product_cat', '50']]),
      product(78, 'teapot', [52, 57]),
      product(79, 'loopy', [58])
    ];
    const GIFT_GUIDE: Post = {
      id: 80,
      type: 'page',
      status: 'publish',
      slug: 'gift-guide',
      title: 'Gift guide',
      date: '2019-08-01 00:00:00',
      content: '<p><a href="https://riverside.example/shop/tableware/plates/dinner-plate/">A plate</a></p>'
    };
    const siteOf = async (options: Array<[string, string]>, plugins = ['woocommerce/woocommerce.php']) => {
      const tables = database(
        at,
        [['active_plugins', ser(plugins)], ['woocommerce_version', '11.3.2'], ...options],
        [...PRODUCTS, GIFT_GUIDE]
      );
      for (const [id, slug, name, parent] of CATS) {
        tables.find((t) => t.name === 'terms')!.rows.push([id, name, slug, 0]);
        tables.find((t) => t.name === 'term_taxonomy')!.rows.push([id + 100, id, 'product_cat', '', parent, 0]);
      }
      return readDumpSite(chunks(Buffer.from(mysqldump('wp_', tables), 'utf8')));
    };
    const linksOf = (site: WordPressSite) =>
      Object.fromEntries(
        PRODUCTS.map((p) => {
          const item = site.items.find((i) => i.id === String(p.id))!;
          return [p.slug, item.linkUnsure ? `unsure: ${item.linkUnsure}` : item.link.slice(at.home.length)];
        })
      );
    const base = (product_base: string): [string, string] => ['woocommerce_permalinks', ser({ product_base })];

    it('names its deepest category with those above it, as WooCommerce 11 does, and leaves one it can’t tell unsure', async () => {
      expect(linksOf(await siteOf([base('/shop/%product_cat%/')]))).toEqual({
        'dinner-plate': '/shop/tableware/plates/dinner-plate/',
        vase: '/shop/uncategorized/vase/',
        bowl: '/shop/tableware/plates/bowl/',
        // Two alike in depth: WordPress lists them in the shop's order or by name, which the backup can't tell.
        jug: 'unsure: two of its categories are equally deep, and the backup doesn’t say which comes first',
        cup: '/shop/tableware/plates/cup/',
        stray: 'unsure: the backup is missing a parent of one of its categories',
        espresso: '/shop/sale/cups/mugs/deep/espresso/',
        // Rank Math isn't active: its mark is nothing.
        saucer: 'unsure: two of its categories are equally deep, and the backup doesn’t say which comes first',
        teapot: 'unsure: two of its categories are equally deep, and the backup doesn’t say which comes first',
        loopy: 'unsure: its categories are each filed under the other'
      });
      // Before 10.5, the one under the parent with the highest ID, then the lowest ID: names and depth decide nothing.
      for (const version of ['9.8.1', '10.4.0']) {
        const older = linksOf(await siteOf([base('/shop/%product_cat%'), ['woocommerce_version', version]]));
        expect([older.jug, older.espresso, older.teapot]).toEqual([
          '/shop/tableware/jug/',
          '/shop/tableware/plates/espresso/',
          '/shop/sale/teapot/'
        ]);
      }
      // From 10.5, the deepest.
      expect(linksOf(await siteOf([base('/shop/%product_cat%'), ['woocommerce_version', '10.5.0']])).espresso).toBe(
        '/shop/sale/cups/mugs/deep/espresso/'
      );
      // A version that doesn't say which rule: the address only when both rules agree.
      for (const version of ['10.4broken', '10.4.0-.', '']) {
        const unknown = linksOf(await siteOf([base('/shop/%product_cat%'), ['woocommerce_version', version]]));
        expect([unknown['dinner-plate'], unknown.bowl, unknown.espresso, unknown.jug]).toEqual([
          '/shop/tableware/plates/dinner-plate/',
          '/shop/tableware/plates/bowl/',
          'unsure: the backup doesn’t say which version of WooCommerce chose among its categories',
          'unsure: the backup doesn’t say which version of WooCommerce chose among its categories'
        ]);
      }
      // The plain base stays the control, and the base's other tags are filled in.
      expect(linksOf(await siteOf([base('/shop/')])).bowl).toBe('/shop/bowl/');
      expect(linksOf(await siteOf([base('/shop/')])).stray).toBe('/shop/stray/');
      expect(linksOf(await siteOf([base('/shop/%year%/%monthnum%/%post_id%/%category%/')])).bowl).toBe(
        '/shop/2019/08/72/tableware/plates/bowl/'
      );
      // A letter the base spells escaped is no tag.
      expect(linksOf(await siteOf([base('/%e5%ae%b6/%product_cat%/')])).bowl).toBe('/%e5%ae%b6/tableware/plates/bowl/');
      expect(linksOf(await siteOf([base('/shop/%c3%bcbergr%c3%b6%c3%9fen/%product_cat%/')])).bowl).toBe(
        '/shop/%c3%bcbergr%c3%b6%c3%9fen/tableware/plates/bowl/'
      );
      for (const unfilled of [
        '/shop/%brand%/',
        '/shop/%product_cat%/%brand%/',
        '/shop/%product_cat%/%feed%/',
        '/shop/%product_brand%-%product_cat%/'
      ])
        expect(linksOf(await siteOf([base(unfilled)])).bowl).toBe('unsure: the shop’s product base names a tag WooCommerce doesn’t fill');
    });

    it('names the category Rank Math marks primary while its products’ primary taxonomy is set', async () => {
      const rankMath = ['woocommerce/woocommerce.php', 'seo-by-rank-math/rank-math.php'];
      const titles = (taxonomy: string): [string, string] => ['rank-math-options-titles', ser({ pt_product_primary_taxonomy: taxonomy })];
      expect(linksOf(await siteOf([base('/shop/%product_cat%'), titles('product_cat')], rankMath)).cup).toBe('/shop/sale/cup/');
      // Unset, it only lists the marked one first: that decides between two alike, never against a deeper one.
      const unset = linksOf(await siteOf([base('/shop/%product_cat%'), titles('')], rankMath));
      expect([unset.cup, unset.saucer]).toEqual(['/shop/tableware/plates/cup/', '/shop/tableware/saucer/']);
      // Taking the shop's base out of its products' addresses, it leaves none of them certain.
      const removed = await siteOf(
        [base('/shop/%product_cat%'), titles('product_cat'), ['rank-math-options-general', ser({ wc_remove_product_base: 'on' })]],
        rankMath
      );
      expect(linksOf(removed).cup).toBe('unsure: Rank Math takes the shop’s base out of product addresses');
      const kept = await siteOf(
        [base('/shop/%product_cat%'), titles('product_cat'), ['rank-math-options-general', ser({ wc_remove_product_base: 'off' })]],
        rankMath
      );
      expect(linksOf(kept).cup).toBe('/shop/sale/cup/');
      // Its settings missing: the mark may or may not be what the address names, unless the address names it anyway.
      const missing = linksOf(await siteOf([base('/shop/%product_cat%')], rankMath));
      expect([missing.cup, missing.saucer]).toEqual([
        'unsure: Rank Math marks another of its categories primary, and the backup doesn’t say whether that counts',
        '/shop/tableware/saucer/'
      ]);
    });

    it('keeps the product’s old address and its links, and counts one it can’t tell as lost, with a note', async () => {
      const dir = uploadsFolder();
      const source = await wordpressSource(await siteOf([base('/shop/%product_cat%/')]), {
        label: 'site.sql.gz',
        pictures: folderLookup(dir, realpathSync(dir)),
        pages,
        withPages: true,
        postTypes: ['product'],
        readFrom: 'dump'
      });
      const post = (slug: string) => source.posts.find((p) => p.slug === slug)!;
      expect(post('dinner-plate').oldPath).toBe('/shop/tableware/plates/dinner-plate/');
      expect(post('dinner-plate').unfitAddresses).toBeUndefined();
      expect(post('stray')).toMatchObject({ unfitAddresses: 1 });
      expect(post('stray').oldPath).toBeUndefined();
      expect(post('stray').notes).toContain(
        'Its old address couldn’t be worked out, because the backup is missing a parent of one of its categories. Check it on the old site; nothing redirects from it.'
      );
      // An address from where it was could be anywhere: its words alone are kept. Its whole addresses still go.
      const stray = JSON.stringify(post('stray').body);
      expect(stray).not.toContain('shipping');
      expect(post('stray').notes.some((n) => n.includes('shipping/'))).toBe(true);
      expect(stray).toContain(`"target":"post:${post('dinner-plate').key}"`);
      // The Gift guide's link goes to the imported product, not back to the old site.
      const guide = JSON.stringify(source.pages!.find((p) => p.title === 'Gift guide')!.body);
      expect(guide).toContain(`"target":"post:${post('dinner-plate').key}"`);
      expect(guide).not.toContain('riverside.example/shop');
      // The review counts the five it can't tell as lost, and keeps the rest working.
      const plan = planPostImport(state, structuredClone(source));
      const planned = (slug: string) => plan.posts.find((p) => p.slug === slug)!;
      expect(['stray', 'jug', 'saucer', 'teapot', 'loopy'].map((slug) => planned(slug).lostAddresses)).toEqual([1, 1, 1, 1, 1]);
      expect(planned('dinner-plate').lostAddresses).toBeUndefined();
      const preview = postImportPreview('r', plan);
      expect(preview.redirectsLost).toBe(5);
      expect(preview.redirects).toBe(PRODUCTS.length - 5);
    });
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
    // A source that offers no settings (an export read for one collection) never leaves its content out.
    const fromExport = await wordpressSource(readWxr(wxrOf(SITES[0]), 'export.xml'), {
      label: 'export.xml',
      pictures: folderLookup(scratch, realpathSync(scratch)),
      pages,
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

  it('names no SEO plugin for a network’s site, which the network may run plugins for that its own list never names (#6161)', async () => {
    const seopress: Array<[string, string]> = [['active_plugins', ser(['wp-seopress/seopress.php'])]];
    expect((await readDumpSite(chunks(dumpOf(at, 'wp_', seopress)))).seoPlugin).toBe('seopress');
    // A network of its main site alone is read as that site, and is still a network's.
    const alone = Buffer.from(mysqldump('wp_', [...database(at, seopress), blogs([[1, '/', 0, 0]])]), 'utf8');
    expect((await readDumpSite(chunks(alone))).seoPlugin).toBeUndefined();
    // A network's own settings tell it too, with its list of sites left out of the dump.
    const settings: Table = {
      name: 'sitemeta',
      columns: cols('#meta_id #site_id meta_key meta_value'),
      rows: [[1, 1, 'active_sitewide_plugins', ser({ 'wordpress-seo/wp-seo.php': 1700000000 })]]
    };
    expect(
      (await readDumpSite(chunks(Buffer.from(mysqldump('wp_', [...database(at, seopress), settings]), 'utf8')))).seoPlugin
    ).toBeUndefined();
    // Or its own sites' tables, or its record of itself (`wp_site`).
    const others = Buffer.from(
      mysqldump(
        'wp_2_',
        database(at).filter((t) => t.name === 'posts' || t.name === 'options')
      ),
      'utf8'
    );
    const withOthers = Buffer.concat([Buffer.from(mysqldump('wp_', database(at, seopress)), 'utf8'), others]);
    expect((await readDumpSite(chunks(withOthers), { prefix: 'wp_' })).seoPlugin).toBeUndefined();
    const site: Table = { name: 'site', columns: cols('#id domain path'), rows: [[1, 'riverside.example', '/']] };
    expect(
      (await readDumpSite(chunks(Buffer.from(mysqldump('wp_', [...database(at, seopress), site]), 'utf8')))).seoPlugin
    ).toBeUndefined();
    // Another database's list of sites is another network's.
    const elsewhere = Buffer.from(
      mysqldump('wp_', [...database(at, seopress), blogs([[1, '/', 0, 0]])]).replaceAll('`wp_blogs`', '`other`.`wp_blogs`'),
      'utf8'
    );
    expect((await readDumpSite(chunks(elsewhere))).seoPlugin).toBe('seopress');
    // A site past its main one, whose blank list the backup's record fills.
    const second = Buffer.from(
      mysqldump(
        'wp_2_',
        database({ ...at, home: kitchen, siteurl: kitchen }, [['active_plugins', ser([])]]).filter(
          (t) => t.name !== 'users' && t.name !== 'usermeta'
        )
      ),
      'utf8'
    );
    const roster = blogs([
      [1, '/', 0, 0],
      [2, '/kitchen/', 0, 0]
    ]);
    const read = (dump: Buffer, place?: { id: string; main: boolean; base: string }) =>
      readDumpSite(chunks(dump), {
        prefix: 'wp_2_',
        ...(place ? { network: place } : {}),
        active: { plugins: ['wp-seopress/seopress.php'] }
      });
    // Told it is a network's, read by its numbered prefix beside its network's tables, or dumped on its own.
    const beside = network(roster, second);
    expect((await read(beside, { id: '2', main: false, base: 'wp_' })).seoPlugin).toBeUndefined();
    expect((await read(beside)).seoPlugin).toBeUndefined();
    expect((await read(second)).seoPlugin).toBeUndefined();
  });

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
    // One that was a file's (a site whose pages end in .html) is kept without the slash the import reads addresses with.
    const asFile = { ...structuredClone(source), postsPage: { id: '23', oldPath: '/cafe/journal.html/' } };
    expect(planPostImport(blank, asFile, '2026-12-07').archiveRedirects).toContainEqual({ from: '/cafe/journal.html', to: '/blog/' });
    // Kept already only when the website itself goes on from it to the index: an old address in other capitals is another (#5965).
    const through = (bridge: string, index = '/blog/') =>
      planPostImport(
        {
          ...blank,
          site: {
            ...blank.site,
            redirects: [
              { from: '/cafe/journal/', to: '/bridge/' },
              { from: bridge, to: index }
            ]
          }
        },
        structuredClone(source),
        '2026-12-07'
      ).archiveRedirectsLost.filter((l) => l.from === '/cafe/journal/');
    expect(through('/bridge/')).toEqual([]);
    expect(through('/Bridge/')).toMatchObject([{ to: '/blog/' }]);
    expect(through('/bridge/', '/Blog/')).toMatchObject([{ to: '/blog/' }]);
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
      ['Journal', { kind: 'index', postType: 'post', postsPage: true }]
    ]);
    const plan = planPostImport(blank, source, '2026-12-07');
    const post = plan.posts.find((p) => p.title === 'All the news')!;
    const links = JSON.stringify(post.body).match(/"link":\{[^}]*\}/g);
    expect(links).toEqual(['"link":{"type":"collection","target":"posts"}', '"link":{"type":"collection","target":"posts"}']);
    expect(plan.oldSiteLinks.some((l) => l.url.includes('journal') || l.url.includes('page_id'))).toBe(false);
  });

  it('reads a block theme’s menu from the database before its classic one, its posts page the index here (#6220)', async () => {
    const navigation: Post = {
      id: 60,
      type: 'wp_navigation',
      status: 'publish',
      slug: 'navigation',
      title: 'Navigation',
      date: '2019-01-06 00:00:00',
      content: [
        '<!-- wp:navigation-link {"label":"Our notebook","type":"page","id":23,"kind":"post-type"} /-->',
        '<!-- wp:navigation-link {"label":"Workshop","type":"post","id":10,"kind":"post-type"} /-->'
      ].join('')
    };
    const source = await sourceOf([], [navigation]);
    expect(source.menus?.map((m) => m.id)).toEqual(['wp_navigation:60', expect.any(String)]);
    expect(source.menus?.[0].items.map((it) => [it.label, it.target])).toEqual([
      ['Our notebook', { kind: 'index', postType: 'post', postsPage: true }],
      ['Workshop', expect.objectContaining({ kind: 'post', postId: '10', key: expect.any(String) })]
    ]);
    expect(source.skipped.join(' ')).not.toContain('navigation menu');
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
    expect(source.menus?.[0].items.find((it) => it.label === 'News')?.target).toEqual({ kind: 'index', postType: 'post', postsPage: true });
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

describe('Elementor content hidden on every device, from a compressed database dump (#6166)', () => {
  it('leaves out what a layout hides on desktop, tablet and mobile, and says so', async () => {
    const hidden = { hide_desktop: 'hidden-desktop', hide_tablet: 'hidden-tablet', hide_mobile: 'hidden-mobile' };
    const offers: Post = {
      id: 900,
      type: 'page',
      status: 'publish',
      slug: 'offers',
      title: 'Offers',
      date: '2019-02-01 00:00:00',
      content: '<p>May offer.</p><p>Winter 2023 clearance, code SUNNY21.</p>',
      meta: [
        ['_elementor_edit_mode', 'builder'],
        [
          '_elementor_data',
          JSON.stringify([
            {
              id: 'b1',
              elType: 'container',
              settings: {},
              elements: [
                { id: 'b2', elType: 'widget', widgetType: 'heading', settings: { title: 'Layout-only May heading' }, elements: [] }
              ]
            },
            {
              id: 'b3',
              elType: 'container',
              settings: hidden,
              elements: [
                {
                  id: 'b4',
                  elType: 'widget',
                  widgetType: 'heading',
                  settings: { title: 'Winter 2023 clearance, code SUNNY21' },
                  elements: []
                }
              ]
            }
          ])
        ]
      ]
    };
    const dir = uploadsFolder();
    writeFileSync(join(dir, 'site.sql.gz'), gzipSync(dumpOf(SITES[0], 'wp_', undefined, [offers])));
    const source = await readSite(join(dir, 'site.sql.gz'), pages, undefined, knownPosts(state), true, ['post']);
    const page = source.pages!.find((p) => p.title === 'Offers')!;
    const shown = JSON.stringify([page.body, page.widgets ?? []]);
    expect(shown).toContain('Layout-only May heading');
    expect(shown).not.toContain('May offer.');
    expect(JSON.stringify(page)).not.toMatch(/SUNNY21|Winter/);
    expect(page.notes).toContain('Content its Elementor layout hides on every screen size was left out, as WordPress never shows it.');
  });

  it('takes the sizes from the active kit, keeping only those of its settings and only on the kit', async () => {
    const hidden = { hide_desktop: 'hidden-desktop', hide_tablet: 'hidden-tablet', hide_mobile: 'hidden-mobile' };
    const kitSettings =
      'a:2:{s:10:"custom_css";s:26:"a{background:url(secret)};";s:18:"active_breakpoints";a:1:{i:0;s:15:"viewport_laptop";}}';
    const posts: Post[] = [
      {
        id: 901,
        type: 'elementor_library',
        status: 'publish',
        slug: 'default-kit',
        title: 'Default Kit',
        date: '2019-02-01 00:00:00',
        meta: [
          ['_elementor_template_type', 'kit'],
          ['_elementor_page_settings', kitSettings]
        ]
      },
      {
        id: 902,
        type: 'page',
        status: 'publish',
        slug: 'laptops',
        title: 'Laptops',
        date: '2019-02-01 00:00:00',
        content: '<p>Copy.</p>',
        meta: [
          ['_elementor_edit_mode', 'builder'],
          ['_elementor_page_settings', kitSettings],
          [
            '_elementor_data',
            JSON.stringify([
              {
                id: 'c1',
                elType: 'container',
                settings: hidden,
                elements: [{ id: 'c2', elType: 'widget', widgetType: 'heading', settings: { title: 'Shown on laptops' }, elements: [] }]
              }
            ])
          ]
        ]
      }
    ];
    const site = await readDumpSite(chunks(dumpOf(SITES[0], 'wp_', [['elementor_active_kit', '901']], posts)));
    expect(site.items.find((i) => i.id === '901')!.meta.get('_elementor_page_settings')).toBe(
      'a:1:{s:18:"active_breakpoints";a:1:{i:0;s:15:"viewport_laptop";}}'
    );
    expect(site.items.find((i) => i.id === '902')!.meta.get('_elementor_page_settings')).toBeUndefined();
    expect(JSON.stringify(serialize(site).toString('latin1'))).not.toContain('secret');
    const dir = uploadsFolder();
    const source = await wordpressSource(site, {
      label: 'site',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages,
      withPages: true,
      readFrom: 'dump'
    });
    expect(JSON.stringify(source.pages!.find((p) => p.title === 'Laptops')!.body)).toContain('Shown on laptops');
  });
});

describe('a custom post type’s old addresses, from a dump that may not say where they were (#6154)', () => {
  const at = { home: 'https://quay.example', siteurl: 'https://quay.example', structure: '/blog/%postname%/' };
  const event: Post = {
    id: 70,
    type: 'tribe_events',
    status: 'publish',
    slug: 'wheel-school',
    title: 'Wheel school',
    date: '2026-11-01 00:00:00',
    // Written from its own address: `/event/programme/` on the old site, never the Programme page at `/programme/`.
    content:
      '<p>See <a href="../programme/">the rest of the programme</a>, <a href="?print=1">print it</a>, or <a href="https://quay.example/programme/">all events</a>.</p>' +
      // By ID, which WordPress reads at its home wherever the link is written: one this import brings, one it doesn't.
      '<p>Read <a href="?page_id=72">the programme</a> and <a href="?p=999">last year’s</a>.</p>'
  };
  const extra: Post[] = [
    event,
    { id: 71, type: 'attachment', status: 'inherit', slug: 'wheel', title: 'Wheel', date: '2026-11-01 00:00:00', parent: 70 },
    // A page linking to the event at its address on the old site.
    {
      id: 72,
      type: 'page',
      status: 'publish',
      slug: 'programme',
      title: 'Programme',
      date: '2026-11-01 00:00:00',
      content: '<p>Join the <a href="https://quay.example/event/wheel-school/">wheel school</a>.</p>'
    }
  ];
  const link = (site: WordPressSite, id: string) => site.items.find((i) => i.id === id)!;

  it('gives an item of a type its rewrite rules name no base for no address, and WordPress’s guess at one to confirm', async () => {
    const site = await readDumpSite(chunks(dumpOf(at, 'wp_', [['rewrite_rules', '']], extra)));
    expect(link(site, '70')).toMatchObject({ link: '', guessed: { base: 'blog/tribe_events', path: 'wheel-school/' } });
    // What is attached to it is addressed by its ID, never under a guess.
    expect(link(site, '71').link).toBe('https://quay.example/?attachment_id=71');
    // A type with no pretty addresses is addressed by its query, which needs no base.
    const plain = await readDumpSite(chunks(dumpOf({ ...at, structure: '' }, 'wp_', [], extra)));
    expect(link(plain, '70')).toMatchObject({ link: 'https://quay.example/?tribe_events=wheel-school' });
    expect(link(plain, '70').guessed).toBeUndefined();
  });

  it('reads the base of a type whose items nest, one with no query variable, one through index.php, and never one its rules disagree on', async () => {
    const nested: Post[] = [
      { id: 80, type: 'studio_work', status: 'publish', slug: 'jugs', title: 'Jugs', date: '2026-11-01 00:00:00' },
      { id: 81, type: 'studio_work', status: 'publish', slug: 'tall', title: 'Tall', date: '2026-11-01 00:00:00', parent: 80 },
      { id: 82, type: 'course', status: 'publish', slug: 'glazing', title: 'Glazing', date: '2026-11-01 00:00:00' },
      { id: 83, type: 'tribe_events', status: 'publish', slug: 'kiln-night', title: 'Kiln night', date: '2026-11-01 00:00:00' },
      { id: 84, type: 'pot', status: 'publish', slug: 'bowls', title: 'Bowls', date: '2026-11-01 00:00:00' },
      { id: 85, type: 'pot', status: 'publish', slug: 'deep', title: 'Deep', date: '2026-11-01 00:00:00', parent: 84 },
      { id: 86, type: 'glaze', status: 'publish', slug: 'celadon', title: 'Celadon', date: '2026-11-01 00:00:00' },
      { id: 87, type: 'kiln', status: 'publish', slug: 'anagama', title: 'Anagama', date: '2026-11-01 00:00:00' }
    ];
    const rules = ser({
      // Its query variable turned off: asked for by its type and the item's path.
      'work/(.+?)(?:/([0-9]+))?/?$': 'index.php?post_type=studio_work&pagename=$matches[1]&page=$matches[2]',
      // Before WordPress 4.4.
      'index.php/courses/([^/]+)(/[0-9]+)?/?$': 'index.php?course=$matches[1]&page=$matches[2]',
      // A translated base beside WordPress's own, in a plugin's rule before it: neither is sure.
      '(?:event|evenement)/([^/]+)/?$': 'index.php?post_type=tribe_events&name=$matches[1]',
      ...typeRule('event', 'tribe_events'),
      // A type whose items no longer nest, though they keep the parents they had: its rule spells the slug alone.
      ...typeRule('pots', 'pot'),
      // A plugin's own rule for one item, written as a group, naming the base WordPress's does.
      '(?:glazes)/([^/]+)/?$': 'index.php?glaze=$matches[1]',
      // A page number asked for from a match the pattern doesn't have.
      'kilns/([^/]+)(?:/([0-9]+))?/?$': 'index.php?kiln=$matches[1]&page=$matches[3]',
      ...typeRule('glazes', 'glaze')
    });
    const site = await readDumpSite(chunks(dumpOf(at, 'wp_', [['rewrite_rules', rules]], nested)));
    expect(['80', '81', '82', '85', '86'].map((id) => link(site, id).link)).toEqual([
      'https://quay.example/work/jugs/',
      'https://quay.example/work/jugs/tall/',
      'https://quay.example/index.php/courses/glazing/',
      'https://quay.example/pots/deep/',
      'https://quay.example/glazes/celadon/'
    ]);
    expect(link(site, '83')).toMatchObject({ link: '', guessed: { base: 'blog/tribe_events', path: 'kiln-night/' } });
    expect(link(site, '87')).toMatchObject({ link: '', guessed: { base: 'blog/kiln' } });
  });

  it('counts the old addresses unverified until a base is confirmed, then keeps them working and links to them (#6154)', async () => {
    const dir = uploadsFolder();
    const file = join(dir, 'quay.sql.gz');
    writeFileSync(file, gzipSync(dumpOf(at, 'wp_', [['rewrite_rules', '']], extra)));
    const keep = await siteFolder(mkdtempSync(join(scratch, 'reviews-')));
    const first = await readSite(file, pages, undefined, undefined, true, ['tribe_events'], undefined, { keep: keep.file });
    const eventOf = (source: { posts: SourcePost[] }) => source.posts.find((p) => p.postId === '70')!;
    expect(first.postTypes?.find((t) => t.type === 'tribe_events')).toMatchObject({
      address: { base: 'blog/tribe_events', confirmed: false }
    });
    expect([eventOf(first).oldPath, eventOf(first).migration?.unverifiedAddress]).toEqual([undefined, true]);
    // A link written from an address no one knows can't be placed: its words stay, and its note says so.
    // A link written with an address of its own goes where it went.
    expect(JSON.stringify(eventOf(first).body).match(/"type":"page"/g)).toHaveLength(2);
    expect(JSON.stringify(eventOf(first).body)).toContain('"https://quay.example/?p=999"');
    expect(eventOf(first).notes.filter((n) => n.includes('could not be kept'))).toEqual([
      expect.stringContaining('“../programme/”'),
      expect.stringContaining('“?print=1”')
    ]);
    const before = postImportPreview('r', planPostImport(state, structuredClone(first)));
    expect([before.redirectsUnverified, before.postTypes?.find((t) => t.type === 'tribe_events')?.address]).toEqual([
      1,
      { base: 'blog/tribe_events', confirmed: false }
    ]);
    const unresolved = (p: PostImportPreview) => p.oldSiteLinks.filter((l) => l.url.includes('/event/wheel-school/') && !l.to);
    expect(unresolved(before)).toHaveLength(1);
    // Programme's link to the event goes to the old site until its address is known, then to the imported event.
    const programme = (source: { pages?: unknown[] }) =>
      JSON.stringify(source.pages?.find((p) => (p as { title: string }).title === 'Programme'));
    expect([programme(first).includes('https://quay.example/event/wheel-school/'), programme(first).includes('post:wp:70')]).toEqual([
      true,
      false
    ]);

    // The author confirms where the old site put them.
    const again = await readSite(file, pages, undefined, undefined, true, ['tribe_events'], undefined, {
      from: { file: keep.file, ...first.kept! },
      bases: { tribe_events: 'event' }
    });
    expect(again.postTypes?.find((t) => t.type === 'tribe_events')?.address).toEqual({ base: 'event', confirmed: true });
    expect([eventOf(again).oldPath, eventOf(again).migration?.unverifiedAddress]).toEqual(['/event/wheel-school/', undefined]);
    const after = postImportPreview('r', planPostImport(state, structuredClone(again)));
    expect(after.redirectsUnverified).toBeUndefined();
    expect(after.redirects).toBeGreaterThan(before.redirects);
    // Its own address known, its links are read from it as any item's are.
    expect(unresolved(after).map((u) => u.url)).toEqual(['https://quay.example/event/wheel-school/?p=999']);
    expect(programme(again).includes('post:wp:70')).toBe(true);
    expect(after.posts.find((p) => p.title === 'Wheel school')?.redirectFrom).toBe('/event/wheel-school/');
    await dropPlan(keep);
  });
});

describe('a site translated with Polylang, from its database (#6172)', () => {
  const HOME = 'https://harbour.example';
  const ARABIC_HOME = encodeURIComponent('الرئيسية').toLowerCase();
  const ARABIC_VISIT = encodeURIComponent('زيارة').toLowerCase();
  /** Its languages: term ID, slug, locale. */
  const LANGUAGES: Array<[number, string, string]> = [
    [11, 'en', 'en_US'],
    [12, 'fr', 'fr_FR'],
    [13, 'ar', 'ar']
  ];
  /** Its items: post ID, type, slug, language, parent. */
  const ITEMS: Array<[number, string, string, string | null, number]> = [
    [20, 'page', 'home', 'en', 0],
    [21, 'page', 'accueil', 'fr', 0],
    [22, 'page', ARABIC_HOME, 'ar', 0],
    [23, 'page', 'bienvenue', 'fr', 0],
    [30, 'page', 'visit', 'en', 0],
    [31, 'page', 'visiter', 'fr', 0],
    [32, 'page', ARABIC_VISIT, 'ar', 0],
    [33, 'page', 'opening-hours', 'fr', 31],
    [34, 'page', 'contact', null, 0],
    [35, 'page', 'ziyara', 'ar', 31],
    [40, 'post', 'darner', 'en', 0],
    [41, 'post', 'ramendeuse', 'fr', 0],
    [42, 'post', 'brouillon', 'fr', 0],
    // Attached to a French post, filed under Arabic: under the post's address all the same.
    [50, 'attachment', 'nets', 'ar', 41],
    [51, 'attachment', 'map', 'fr', 0],
    [60, 'project', 'quay', 'fr', 0],
    [61, 'event', 'regatta', 'fr', 0],
    [62, 'wp_block', 'pattern', 'fr', 0]
  ];
  /**
   * The translation groups: term ID, and each language's post ID as the group's own record keeps it. Page 23 is filed
   * under the front page's group before the French front page, though the record names 21: the record is what counts.
   */
  const GROUPS: Array<[number, Record<string, number>, number[]]> = [
    [70, { en: 20, fr: 21, ar: 22 }, [20, 23, 21, 22]],
    [71, { en: 30, fr: 31, ar: 32 }, [30, 31, 32]],
    [72, { en: 40, fr: 41 }, [40, 41]]
  ];
  const POLYLANG = {
    browser: 0,
    rewrite: 1,
    hide_default: 1,
    force_lang: 1,
    redirect_lang: 1,
    media_support: 1,
    default_lang: 'en',
    domains: [],
    post_types: ['project'],
    taxonomies: [],
    version: '3.9.3'
  };

  interface DumpShape {
    structure?: string;
    /** The site's own active plugins. */
    plugins?: string[];
    /** The plugins its network activates for every site, and another network's in the same database. */
    network?: string[];
    otherNetwork?: string[];
    /** Read as the main site of a whole network's dump, rather than as the dump of one site. */
    asNetwork?: boolean;
    /** The French language's slug, in place of `fr`. */
    french?: string;
    /** The `polylang` option as written, in place of the settings. */
    raw?: string;
  }

  /** The site's database, Polylang's option `polylang` merged with `settings` (none at all when null). */
  function polylangDump(
    settings: Record<string, unknown> | null = {},
    { structure = '/%postname%/', plugins = ['polylang/polylang.php'], network, otherNetwork, french = 'fr', raw }: DumpShape = {}
  ): Buffer {
    const date = '2026-11-01 10:00:00';
    const languages = LANGUAGES.map(([id, slug, locale]): [number, string, string] => [id, slug === 'fr' ? french : slug, locale]);
    const languageOf = (slug: string) => LANGUAGES.find(([, s]) => s === slug)![0];
    const polylang = raw ?? (settings ? ser({ ...POLYLANG, ...settings }) : null);
    const options: Array<[string, string]> = [
      ['siteurl', HOME],
      ['home', HOME],
      ['blogname', 'Harbour'],
      ['permalink_structure', structure],
      ['show_on_front', 'page'],
      ['page_on_front', '20'],
      ['active_plugins', ser(plugins)],
      // The custom types' compiled rules (#6154): each type is at its own base.
      ['rewrite_rules', ser({ ...typeRule('project', 'project'), ...typeRule('event', 'event') })],
      ...(polylang !== null ? [['polylang', polylang] as [string, string]] : [])
    ];
    const tables: Table[] = [
      {
        name: 'posts',
        columns: cols(
          '#ID #post_author post_date post_date_gmt post_content post_title post_status post_name #post_parent post_type post_mime_type'
        ),
        rows: ITEMS.map(([id, type, slug, , parent]) => [
          id,
          1,
          date,
          date,
          id === 20 ? `<p><a href="${HOME}/fr/">Français</a> <a href="${HOME}/ar/">العربية</a></p>` : '<p>Text.</p>',
          slug,
          id === 42 ? 'draft' : type === 'attachment' ? 'inherit' : 'publish',
          slug,
          parent,
          type,
          type === 'attachment' ? 'image/jpeg' : ''
        ])
      },
      {
        name: 'terms',
        columns: cols('#term_id name slug #term_group'),
        rows: [
          ...languages.map(([id, slug], i) => [id, slug.toUpperCase(), slug, i]),
          ...GROUPS.map(([id]) => [id, `pll_${id}`, `pll_${id}`, 0])
        ]
      },
      {
        name: 'term_taxonomy',
        columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'),
        rows: [
          ...languages.map(([id, , locale]) => [
            id + 100,
            id,
            'language',
            ser({ locale, rtl: locale === 'ar' ? 1 : 0, flag_code: '' }),
            0,
            0
          ]),
          ...GROUPS.map(([id, group]) => [id + 100, id, 'post_translations', ser(group), 0, 0])
        ]
      },
      {
        name: 'term_relationships',
        columns: cols('#object_id #term_taxonomy_id #term_order'),
        rows: [
          ...GROUPS.flatMap(([group, , filed]) => filed.map((id) => [id, group + 100, 0])),
          ...ITEMS.flatMap(([id, , , language]) => (language ? [[id, languageOf(language) + 100, 0]] : []))
        ]
      },
      {
        name: 'options',
        columns: cols('#option_id option_name option_value autoload'),
        rows: options.map(([name, value], i) => [i + 1, name, value, 'yes'])
      },
      ...(network || otherNetwork
        ? [
            {
              name: 'sitemeta',
              columns: cols('#meta_id #site_id meta_key meta_value'),
              rows: [
                [1, 1, 'site_admins', ser(['admin'])],
                ...[network, otherNetwork].flatMap((active, i) =>
                  active ? [[i + 2, i + 1, 'active_sitewide_plugins', ser(Object.fromEntries(active.map((p) => [p, 1700000000])))]] : []
                )
              ]
            },
            {
              name: 'blogs',
              columns: cols('#blog_id #site_id domain path'),
              rows: [
                [1, 1, 'harbour.example', '/'],
                [2, 2, 'other.example', '/']
              ]
            }
          ]
        : [])
    ];
    return Buffer.from(mysqldump('wp_', tables), 'utf8');
  }
  const siteOf = (settings?: Record<string, unknown> | null, shape?: DumpShape) =>
    readDumpSite(
      chunks(polylangDump(settings, shape)),
      shape?.asNetwork ? { prefix: 'wp_', network: { id: '1', main: true, base: 'wp_' } } : {}
    );
  const linksOf = async (settings?: Record<string, unknown> | null, shape?: DumpShape) =>
    Object.fromEntries((await siteOf(settings, shape)).items.map((i) => [i.id, i.link.replace(HOME, '')]));

  it('puts each translation in its language’s folder, and each translated front page at its language’s home', async () => {
    expect(await linksOf()).toEqual({
      '20': '/',
      '21': '/fr/',
      '22': '/ar/',
      // In the front page's group, but not the one its record names for French.
      '23': '/fr/bienvenue/',
      '30': '/visit/',
      '31': '/fr/visiter/',
      '32': `/ar/${ARABIC_VISIT}/`,
      '33': '/fr/visiter/opening-hours/',
      '34': '/contact/',
      '35': '/ar/visiter/ziyara/',
      '40': '/darner/',
      '41': '/fr/ramendeuse/',
      '42': '/fr/?p=42',
      // Attached to a translated post, under its address whatever its own language; attached to nothing, in its own.
      '50': '/fr/ramendeuse/nets/',
      '51': '/fr/map/',
      // A custom type Polylang translates is in its language's folder; one it doesn't is where WordPress puts it.
      '60': '/fr/project/quay/',
      '61': '/event/regatta/',
      '62': '/fr/pattern/'
    });
  });

  it('follows the site’s own language settings: the folder’s base, the default language’s, subdomains and domains', async () => {
    const some = async (settings: Record<string, unknown>, shape?: DumpShape) => {
      const links = await linksOf(settings, shape);
      return ['20', '21', '30', '31', '51'].map((id) => links[id]);
    };
    // The translated front page at its own page's address in the folder, when its language's home isn't its address.
    expect(await some({ redirect_lang: 0 })).toEqual(['/', '/fr/accueil/', '/visit/', '/fr/visiter/', '/fr/map/']);
    expect(await some({ rewrite: 0 })).toEqual(['/', '/language/fr/', '/visit/', '/language/fr/visiter/', '/language/fr/map/']);
    expect(await some({ hide_default: 0 })).toEqual(['/en/', '/fr/', '/en/visit/', '/fr/visiter/', '/fr/map/']);
    expect(await some({ hide_default: 0, redirect_lang: 0 })).toEqual([
      '/en/home/',
      '/fr/accueil/',
      '/en/visit/',
      '/fr/visiter/',
      '/fr/map/'
    ]);
    expect(await some({}, { structure: '/index.php/%postname%/' })).toEqual([
      '/',
      '/index.php/fr/',
      '/index.php/visit/',
      '/index.php/fr/visiter/',
      // Attached to nothing, at the site's root, where the folder after index.php is not.
      '/map/'
    ]);
    // Set from the content: no folder, a translated front page at its language's home all the same.
    expect(await some({ force_lang: 0 })).toEqual(['/', '/fr/', '/visit/', '/visiter/', '/map/']);
    expect(await some({ force_lang: 0, redirect_lang: 0 })).toEqual(['/', '/accueil/', '/visit/', '/visiter/', '/map/']);
    // A subdomain's or a domain's front page is always at its home.
    for (const redirect_lang of [1, 0]) {
      expect(await some({ force_lang: 2, redirect_lang })).toEqual([
        '/',
        'https://fr.harbour.example/',
        '/visit/',
        'https://fr.harbour.example/visiter/',
        'https://fr.harbour.example/map/'
      ]);
      expect(await some({ force_lang: 3, redirect_lang, domains: { en: HOME, fr: 'https://harbour.fr:8443' } })).toEqual([
        '/',
        'https://harbour.fr:8443/',
        '/visit/',
        // Its domain's name alone, as Polylang swaps it in.
        'https://harbour.fr/visiter/',
        'https://harbour.fr/map/'
      ]);
    }
    // Translations on other hosts are said to be, since their old addresses can't be kept here; in folders they aren't.
    const note = async (settings: Record<string, unknown>) => (await siteOf(settings)).readNote;
    expect(await note({ force_lang: 2 })).toMatch(/subdomains or domains/);
    expect(await note({ force_lang: 3, domains: { en: HOME, fr: 'https://harbour.fr', ar: 'https://harbour.ar' } })).toMatch(
      /subdomains or domains/
    );
    expect(await note({ force_lang: 3, domains: { en: HOME, fr: HOME, ar: HOME } })).toBeUndefined();
    expect(await note({})).toBeUndefined();
    // Polylang turned off: WordPress addresses every item as it would any other site's.
    expect(await some({}, { plugins: [] })).toEqual(['/', '/accueil/', '/visit/', '/visiter/', '/map/']);
    // Turned on for the whole network the site is in, read from a dump of the network.
    expect(await some({}, { plugins: [], network: ['polylang-pro/polylang.php'], asNetwork: true })).toEqual([
      '/',
      '/fr/',
      '/visit/',
      '/fr/visiter/',
      '/fr/map/'
    ]);
    // Never for another network's sites.
    expect(
      await some({}, { plugins: [], network: ['akismet/akismet.php'], otherNetwork: ['polylang/polylang.php'], asNetwork: true })
    ).toEqual(['/', '/accueil/', '/visit/', '/visiter/', '/map/']);
    // An attachment attached to nothing is in its own language's folder whether or not media are translated.
    expect(await some({ media_support: 0 })).toEqual(['/', '/fr/', '/visit/', '/fr/visiter/', '/fr/map/']);
  });

  it('takes out a language an address names before putting in its own, as Polylang switches it', () => {
    const { languages } = siteLanguages({
      home: HOME,
      structure: '/%category%/%postname%/',
      option: ser(POLYLANG),
      active: true,
      used: new Set(['fr', 'en']),
      strange: false,
      slugs: ['en', 'fr', 'it'],
      languageOf: (id) => ({ '1': 'fr', '2': 'en' })[id],
      fronts: new Map()
    });
    // A post filed under a category whose slug is a language's.
    expect(languages!.translate('1', 'post', `${HOME}/it/guide/`)).toBe(`${HOME}/fr/guide/`);
    expect(languages!.translate('2', 'post', `${HOME}/it/guide/`)).toBe(`${HOME}/guide/`);
    expect(languages!.translate('3', 'post', `${HOME}/fr/guide/`)).toBe(`${HOME}/guide/`);
    expect(languages!.translate('1', 'page', `${HOME}/it?page_id=4`)).toBe(`${HOME}/fr/?page_id=4`);
    expect(languages!.translate('1', 'nav_menu_item', `${HOME}/it/guide/`)).toBe(`${HOME}/it/guide/`);
  });

  it('gives the review each language’s old addresses, keeps them, and links the language links to the pages', async () => {
    const dir = uploadsFolder();
    const source = await wordpressSource(await siteOf(), {
      label: 'harbour.sql.gz',
      pictures: folderLookup(dir, realpathSync(dir)),
      pages,
      withPages: true,
      postTypes: ['post'],
      readFrom: 'dump'
    });
    expect(source.readNote).toBeUndefined();
    expect(Object.fromEntries(source.pages!.map((p) => [p.title, p.oldPath]))).toMatchObject({
      home: '/',
      accueil: '/fr/',
      [ARABIC_HOME]: '/ar/',
      visiter: '/fr/visiter/',
      [ARABIC_VISIT]: '/ar/زيارة/'
    });
    expect(source.posts.find((p) => p.title === 'ramendeuse')?.oldPath).toBe('/fr/ramendeuse/');
    const blank = createStarterState('blank', 'Harbour', false);
    const plan = planPostImport(blank, source, '2026-12-14', { frontPage: 'home' });
    const byTitle = Object.fromEntries(plan.pages.map((p) => [p.title, p]));
    // Each page keeps its very address, its language's folder in it, the English one taking Home's.
    expect(Object.fromEntries(plan.pages.map((p) => [p.title, [p.route, p.redirectFrom ?? null]]))).toMatchObject({
      home: ['/', null],
      accueil: ['/fr/', null],
      [ARABIC_HOME]: ['/ar/', null],
      visiter: ['/fr/visiter/', null],
      [ARABIC_VISIT]: ['/ar/زيارة/', null],
      visit: ['/visit/', null]
    });
    expect(plan.pages.filter((p) => p.pageId === blank.site.homePageId).map((p) => p.title)).toEqual(['home']);
    // A post goes into the collection, sent on from its address in its language's folder.
    expect(plan.posts.find((p) => p.title === 'ramendeuse')?.redirectFrom).toBe('/fr/ramendeuse/');
    // The English home's language links go to the French and Arabic home pages, never to the old site.
    const spans = JSON.parse(JSON.stringify(byTitle.home.sections)) as unknown;
    const links: Array<[string, unknown]> = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.text === 'string' && o.link) links.push([o.text, o.link]);
        Object.values(o).forEach(walk);
      }
    };
    walk(spans);
    expect(links).toEqual([
      ['Français', { type: 'page', target: byTitle.accueil.pageId }],
      ['العربية', { type: 'page', target: byTitle[ARABIC_HOME].pageId }]
    ]);
  });

  it('says the language folders could not be worked out when the site’s Polylang settings can’t be read', async () => {
    const unreadable: Array<[Record<string, unknown> | null, DumpShape?]> = [
      [null],
      [{ force_lang: 7 }],
      [{ force_lang: { bad: 1 } }],
      [{ force_lang: '' }],
      [{ default_lang: '' }],
      [{}, { raw: 'a:1:{s:10:"force_lang";' }]
    ];
    for (const [settings, shape] of unreadable) {
      const site = await siteOf(settings, shape);
      expect(site.readNote).toMatch(/Polylang/);
      // An item in a language, or attached to one, has no old address, never one guessed without its folder; one in
      // none keeps its own.
      const link = (id: string) => site.items.find((i) => i.id === id)!.link;
      expect([link('20'), link('31'), link('41'), link('50'), link('34')]).toEqual(['', '', '', '', `${HOME}/contact/`]);
    }
    // Polylang's settings are read to make addresses, never kept with the site's.
    const read = await siteOf();
    expect(read.readNote).toBeUndefined();
    expect(read.options!.has('polylang')).toBe(false);
  });

  it('says so, and gives no address, for the items in a language whose slug can’t name one', async () => {
    const site = await siteOf({}, { french: 'Fr.CA' });
    expect(site.readNote).toMatch(/Polylang/);
    const link = (id: string) => site.items.find((i) => i.id === id)!.link.replace(HOME, '');
    // The French ones, and what is attached to them; the others in their languages' folders, a page under a French
    // one among them.
    expect(['21', '31', '41', '50', '22', '32', '30', '35'].map(link)).toEqual([
      '',
      '',
      '',
      '',
      '/ar/',
      `/ar/${ARABIC_VISIT}/`,
      '/visit/',
      '/ar/visiter/ziyara/'
    ]);
  });
});

describe('a page builder the site has turned off, from a compressed database dump (#6319)', () => {
  /** An Elementor layout of a heading and a line of text. */
  const elementorLayout = (title: string, words: string): Array<[string, string]> => [
    ['_elementor_edit_mode', 'builder'],
    [
      '_elementor_data',
      JSON.stringify([
        {
          id: 'c1',
          elType: 'container',
          settings: {},
          elements: [
            { id: 'c2', elType: 'widget', widgetType: 'heading', settings: { title }, elements: [] },
            { id: 'c3', elType: 'widget', widgetType: 'text-editor', settings: { editor: `<p>${words}</p>` }, elements: [] }
          ]
        }
      ])
    ]
  ];
  /** A Page Builder layout of one editor widget. */
  const panels = (title: string, words: string): Array<[string, string]> => [
    [
      'panels_data',
      ser({
        widgets: [
          {
            title,
            text: `<p>${words}</p>`,
            filter: true,
            panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0, id: 0, widget_index: 0 }
          }
        ],
        grids: [{ cells: 1 }],
        grid_cells: [{ grid: 0, weight: 1 }]
      })
    ]
  ];
  /** Text Beaver Builder wrote: its layout, in the block it keeps it in. */
  const beaver = (title: string, words: string) =>
    `<!-- wp:fl-builder/layout --><div class="fl-builder-content"><h2>${title}</h2><p>${words}</p></div><!-- /wp:fl-builder/layout -->`;
  const room = (id: number, slug: string, title: string, content: string, meta: Array<[string, string]>): Post => ({
    id,
    type: 'page',
    status: 'publish',
    slug,
    title,
    date: '2019-02-01 00:00:00',
    content,
    meta
  });
  // Four rooms that moved to another editor, each keeping the old builder's layout: two to Beaver Builder, one to
  // plain HTML and one to blocks.
  const ROOMS: Post[] = [
    room(
      901,
      'portrait',
      'Portrait studio',
      beaver('Portrait studio', '£135, by the garden entrance.'),
      elementorLayout('Portrait studio', '£45, by the old mill entrance.')
    ),
    room(902, 'supper', 'Supper', beaver('Supper', '£156 including plates.'), panels('Supper', '£81, bring crockery.')),
    room(903, 'kitchen', 'Kitchen', '<h2>Kitchen</h2><p>£96 a head.</p>', elementorLayout('Kitchen', '£34 a head.')),
    room(
      904,
      'library',
      'Library',
      '<!-- wp:paragraph --><p>Library £39 at 09:30.</p><!-- /wp:paragraph -->',
      panels('Library', '£12 at 06:00.')
    ),
    // Another block of Beaver Builder's, never its layout: blocks, which say nothing past a builder the site runs.
    room(905, 'preview', 'Preview', '<!-- wp:fl-builder/layout-preview /--><p>Preview £10.</p>', elementorLayout('Preview', '£20.'))
  ];
  const NOW: Array<[string, string, string]> = [
    ['Portrait studio', '£135', '£45'],
    ['Supper', '£156', '£81'],
    ['Kitchen', '£96', '£34'],
    ['Library', '£39', '£12']
  ];
  const readRooms = async (plugins: string) => {
    const dir = uploadsFolder();
    writeFileSync(join(dir, 'site.sql.gz'), gzipSync(dumpOf(SITES[0], 'wp_', [['active_plugins', plugins]], ROOMS)));
    return readSite(join(dir, 'site.sql.gz'), pages, undefined, knownPosts(state), true, ['post']);
  };
  const roomIn = (source: Awaited<ReturnType<typeof readRooms>>, title: string) => {
    const page = source.pages!.find((p) => p.title === title)!;
    return { page, words: JSON.stringify([page.body, page.widgets ?? []]) };
  };

  it('brings what WordPress shows of each room once the builder that made it is off, with nothing to check', async () => {
    const source = await readRooms(ser(['beaver-builder-lite-version/fl-builder.php', 'wordpress-seo/wp-seo.php']));
    for (const [title, now, then] of NOW) {
      const { page, words } = roomIn(source, title);
      expect([title, words.includes(now), words.includes(then)]).toEqual([title, true, false]);
      expect(page.draft).toBe(false);
      expect(page.notes.join(' ')).not.toMatch(/layout differ/);
    }
  });

  it('brings a layout while the site runs its builder, never past a layout written over it, and as an export does when the list can’t be read', async () => {
    const running = await readRooms(ser(['elementor/elementor.php', 'siteorigin-panels/siteorigin-panels.php']));
    // WordPress shows Elementor's and Page Builder's layouts in place of the text while they run: no differing text is news.
    for (const [title, shown] of [
      ['Kitchen', '£34'],
      ['Library', '£12'],
      ['Portrait studio', '£135'],
      ['Supper', '£156'],
      ['Preview', '£20']
    ]) {
      const { page, words } = roomIn(running, title);
      expect([title, words.includes(shown), page.draft]).toEqual([title, true, false]);
    }
    // A list that can't be read says nothing of what runs: the kitchen's layout is brought, held back to compare.
    const unread = await readRooms('a:1:{i:0;s:99:"elementor/elementor.php";}');
    const kitchen = roomIn(unread, 'Kitchen');
    expect(kitchen.words).toContain('£34');
    expect(kitchen.page).toMatchObject({ draft: true, draftReason: 'its text and its Elementor layout differ' });
    expect(kitchen.page.notes).toContain(
      'Its text and its Elementor layout differ, and the database doesn’t say whether the site still runs Elementor, which shows the layout in place of the text. The layout was brought: check which one the old site shows before publishing. The layout has “Kitchen £34 a head”, where its text has “Kitchen £96 a head”.'
    );
    for (const title of ['Portrait studio', 'Supper', 'Library', 'Preview']) expect(roomIn(unread, title).page.draft).toBe(false);
    expect(roomIn(unread, 'Preview').words).toContain('£10');
  });

  it('reads which builders the site runs only from a list that names what it runs, and keeps it for the review', async () => {
    const builders = async (list: string, options: Parameters<typeof readDumpSite>[1] = {}) =>
      (await readDumpSite(chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', list]])), options)).pageBuilders;
    expect(await builders(ser(['elementor/elementor.php', 'elementor-pro/elementor-pro.php']))).toEqual({
      elementor: true,
      pageBuilder: false
    });
    // By the plugin's own file, whatever folder it was installed in.
    expect(await builders(ser(['akismet/akismet.php', 'page-builder/siteorigin-panels.php']))).toEqual({
      elementor: false,
      pageBuilder: true
    });
    // A list left empty may be one a backup blanked; what holds the dump names them then (#4104).
    expect(await builders(ser([]))).toBeUndefined();
    expect(await builders(ser([]), { active: { plugins: ['elementor/elementor.php'] } })).toEqual({ elementor: true, pageBuilder: false });
    // One that can't be read, or a network's site whose network may run either for all its sites.
    expect(await builders('b:0;')).toBeUndefined();
    expect(await builders('a:1:{i:0;s:99:"elementor/elementor.php";}')).toBeUndefined();
    expect(
      await builders(ser(['elementor/elementor.php']), { prefix: 'wp_', network: { id: '1', main: true, base: 'wp_' } })
    ).toBeUndefined();
    // A network's list says what it runs for all its sites, an empty list of the site's own beside it; one that can't be
    // read says nothing.
    const network = async (local: string, sitewide: string, inNetwork: number | null = 1) =>
      (
        await readDumpSite(
          chunks(
            Buffer.from(
              mysqldump('wp_', [
                ...database(SITES[4], [['active_plugins', local]]),
                {
                  name: 'sitemeta',
                  columns: cols('#meta_id #site_id meta_key meta_value'),
                  rows: [[1, 1, 'active_sitewide_plugins', sitewide]]
                },
                ...(inNetwork === null
                  ? []
                  : [{ name: 'blogs', columns: cols('#blog_id #site_id domain path'), rows: [[1, inNetwork, 'riverside.example', '/']] }])
              ]),
              'utf8'
            )
          ),
          { prefix: 'wp_', network: { id: '1', main: true, base: 'wp_' } }
        )
      ).pageBuilders;
    const elementorFor = ser({ 'elementor/elementor.php': 1700000000 });
    expect(await network(ser([]), elementorFor)).toEqual({ elementor: true, pageBuilder: false });
    expect(await network(ser(['akismet/akismet.php']), ser({}))).toEqual({ elementor: false, pageBuilder: false });
    expect(await network(ser(['akismet/akismet.php']), ser(['elementor/elementor.php']))).toBeUndefined();
    // Never another network's list: the site's row must put it in the network whose list it is.
    expect(await network(ser([]), elementorFor, null)).toBeUndefined();
    expect(await network(ser([]), elementorFor, 2)).toBeUndefined();
    // Nor a network's list alone, with no list of the site's own.
    expect(await network('', ser({ 'akismet/akismet.php': 1700000000 }))).toBeUndefined();
    const site = await readDumpSite(
      chunks(dumpOf(SITES[4], 'wp_', [['active_plugins', ser(['siteorigin-panels/siteorigin-panels.php'])]]))
    );
    expect(keptSiteHeader(site).pageBuilders).toEqual({ elementor: false, pageBuilder: true });
  });
});
