/**
 * Where a site or its content can come from (#5458): each platform an author may be moving from, and the ways what is
 * there comes into a project. Welcome's guide to other platforms and the Import dialog both show this one list, so they
 * never say different things, and the command menu finds Import by its platforms' names.
 *
 * A platform is listed only for a route the app has. One with no export the app reads (Framer) is listed for the closest
 * route there is and says so in its summary, never that it is supported. A way in either copies what it brings once (`copy`: later
 * changes there don't follow) or keeps a collection in step with its source (`sync`: a connected source).
 */
import type { ImportSourceId } from './source-marks';
import { WORDPRESS_SOURCE_PICTURES, WORDPRESS_SOURCE_WHERE } from './wordpress-sources';

/** A copy made once, or a collection kept in step with where it came from. */
export type RouteKeeps = 'copy' | 'sync';

/**
 * What a way in is, and so what it needs where it is offered:
 * - `wordpress-file`: a WordPress export, database dump or backup, which Import reads;
 * - `markdown-folder`: a folder of Markdown posts, which Import reads into the blog;
 * - `site-folder`: a website's folder or ZIP file, whose pages Import reads into the site's;
 * - `page-address`: one published page, fetched by its address into a new draft page;
 * - `records-file`: a spreadsheet (.csv) or JSON file, read into a collection of records;
 * - `connect`: an empty collection connected to a source (`adapter`; none: the author chooses);
 * - `webflow-paste`: a section copied in Webflow's Designer, pasted with Insert.
 */
export type RouteWay = 'wordpress-file' | 'markdown-folder' | 'site-folder' | 'page-address' | 'records-file' | 'connect' | 'webflow-paste';

export interface ImportRoute {
  way: RouteWay;
  keeps: RouteKeeps;
  /** The kind of source a connection is made with (SOURCE_ADAPTERS). */
  adapter?: string;
  /** A connection whose entries are articles (posts or pages, with a body): only a collection of articles takes it. */
  articles?: true;
  /** For a file a chooser picks: a file (an export, a ZIP file, a spreadsheet) or a folder. */
  chooses?: 'file' | 'folder';
  /** What comes across, as the route's name. */
  title: string;
  /** How to get it from the platform, and what comes across and what doesn't: a sentence each. */
  how: readonly string[];
}

export type ImportPlatformId = 'wordpress' | 'squarespace' | 'webflow' | 'ghost' | 'framer' | 'notion' | 'markdown' | 'website' | 'cms';

export interface ImportPlatform {
  id: ImportPlatformId;
  name: string;
  /** Its mark (source-marks.ts); none for the rows that are no one platform. */
  mark: ImportSourceId | null;
  /** Its routes in a few words, as its row says them before it is opened. */
  summary: string;
  /** Other words it is found by in the command menu: its tools, and the kinds of source it stands for. */
  keywords: string;
  routes: readonly ImportRoute[];
}

const SYNC_NOTE = 'Changes made there come across each time the collection syncs.';

export const IMPORT_PLATFORMS: readonly ImportPlatform[] = [
  {
    id: 'wordpress',
    name: 'WordPress',
    mark: 'wordpress',
    summary: 'Copy its export or backup, or sync it',
    keywords: 'wxr xml export sql dump backup duplicator wpress all-in-one migration rest',
    routes: [
      {
        way: 'wordpress-file',
        keeps: 'copy',
        chooses: 'file',
        title: 'Its export, database dump or backup',
        how: [WORDPRESS_SOURCE_WHERE, WORDPRESS_SOURCE_PICTURES]
      },
      {
        way: 'connect',
        keeps: 'sync',
        adapter: 'wordpress',
        articles: true,
        title: 'A collection connected to the site',
        how: ['Its posts or pages are read from the site’s address, with their pictures.', SYNC_NOTE]
      }
    ]
  },
  {
    id: 'squarespace',
    name: 'Squarespace',
    mark: 'squarespace',
    summary: 'Copy its export, a WordPress file',
    keywords: 'export xml',
    routes: [
      {
        way: 'wordpress-file',
        keeps: 'copy',
        chooses: 'file',
        title: 'Its export, in WordPress’s format',
        how: [
          'In Squarespace’s Import & export content panel, choose Export, then WordPress.',
          'Its pages and one blog come across. Store, events and portfolio pages stay behind.'
        ]
      }
    ]
  },
  {
    id: 'webflow',
    name: 'Webflow',
    mark: 'webflow',
    summary: 'Copy its code export, CMS or a section',
    keywords: 'code export zip cms csv designer section paste',
    routes: [
      {
        way: 'site-folder',
        keeps: 'copy',
        chooses: 'file',
        title: 'Its pages, from a ZIP of its code',
        how: [
          'In Webflow, Export code (on a paid Workspace plan) saves a ZIP file of the site’s pages, pictures and styles. Import the ZIP file as it is: its CMS items come separately, as CSV files.'
        ]
      },
      {
        way: 'records-file',
        keeps: 'copy',
        chooses: 'file',
        title: 'Its CMS items, from a CSV file each',
        how: [
          'Export each CMS collection as a CSV file, and import it into a collection of records here. Its rich text and pictures come too.'
        ]
      },
      {
        way: 'webflow-paste',
        keeps: 'copy',
        title: 'One section, from the Designer',
        how: ['Copy a section in Webflow’s Designer, then paste it into the page you’re editing.']
      }
    ]
  },
  {
    id: 'ghost',
    name: 'Ghost',
    mark: 'ghost',
    summary: 'Sync its posts or pages',
    keywords: 'content api key blog newsletter',
    routes: [
      {
        way: 'connect',
        keeps: 'sync',
        adapter: 'ghost',
        articles: true,
        title: 'A collection connected to the site',
        how: [
          'Its posts or pages sync in, with their authors and tags. You need a Content API key: in Ghost, Settings › Integrations › Add\u00a0custom\u00a0integration.',
          `${SYNC_NOTE} To keep a copy that no longer follows Ghost, detach the collection after its first sync.`
        ]
      }
    ]
  },
  {
    id: 'framer',
    name: 'Framer',
    mark: 'framer',
    summary: 'Closest route: each page by its address',
    keywords: 'page address url published',
    routes: [
      {
        way: 'page-address',
        keeps: 'copy',
        title: 'Each published page, by its address',
        how: [
          'Each published page’s text, links and pictures come in as a new draft page, one address at a time. Its layout and interactions stay in Framer.'
        ]
      }
    ]
  },
  {
    id: 'notion',
    name: 'Notion',
    mark: 'notion',
    summary: 'Sync a database, or copy its CSV',
    keywords: 'database integration token csv',
    routes: [
      {
        way: 'connect',
        keeps: 'sync',
        adapter: 'notion',
        title: 'A collection connected to a database',
        how: [
          'Each page in the database becomes an entry, with its text and pictures. You need an integration’s token, with the database shared with it.',
          SYNC_NOTE
        ]
      },
      {
        way: 'records-file',
        keeps: 'copy',
        chooses: 'file',
        title: 'A database, from its CSV file',
        how: [
          'In Notion, Export with Markdown & CSV saves a ZIP file: unzip it, and import the database’s CSV file into a collection of records.'
        ]
      }
    ]
  },
  {
    id: 'markdown',
    name: 'Markdown',
    mark: 'markdown',
    summary: 'Copy a folder of posts',
    keywords: 'md mdx jekyll hugo eleventy 11ty astro posts blog folder',
    routes: [
      {
        way: 'markdown-folder',
        keeps: 'copy',
        chooses: 'folder',
        title: 'A folder of posts, with their pictures',
        how: ['Posts from Jekyll, Hugo, Eleventy or Astro come in as the blog’s posts, with the details written at the top of each.']
      }
    ]
  },
  {
    id: 'website',
    name: 'Another website',
    mark: null,
    summary: 'Copy its folder, ZIP file or a page',
    keywords: 'html static site folder zip page address url wix',
    routes: [
      {
        way: 'site-folder',
        keeps: 'copy',
        title: 'Its pages, from its folder or ZIP file',
        how: ['Plain HTML pages (its index.html and the pages beside it), with their pictures, come in as pages of the site.']
      },
      {
        way: 'page-address',
        keeps: 'copy',
        title: 'One published page, by its address',
        how: ['For a site with no export of its own: its text, links and pictures come in as a new draft page.']
      }
    ]
  },
  {
    id: 'cms',
    name: 'Another CMS, sheet or feed',
    mark: null,
    summary: 'Sync it, or copy its file',
    keywords:
      'contentful sanity strapi directus storyblok airtable google sheet sheets rss atom feed rest graphql api json csv spreadsheet records',
    routes: [
      {
        way: 'connect',
        keeps: 'sync',
        title: 'A collection connected to its source',
        how: [
          'Contentful, Sanity, Strapi, Directus, Storyblok, Airtable, a Google Sheet, an RSS or Atom feed, or a REST or GraphQL API.',
          SYNC_NOTE
        ]
      },
      {
        way: 'records-file',
        keeps: 'copy',
        chooses: 'file',
        title: 'Its records, from a CSV or JSON file',
        how: ['A row for each entry, into a collection of records: new ones are added, and those already here skipped or updated.']
      }
    ]
  }
];

/** The platform `id` names, if any. */
export const importPlatform = (id: string | null | undefined): ImportPlatform | undefined => IMPORT_PLATFORMS.find((p) => p.id === id);
