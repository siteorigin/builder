/**
 * A theme's content: the page layouts, patterns, site kits, style variations, collection layouts and sample media it
 * ships beside its components. A theme is a coherent set of starting points: each of these is copied into a project
 * as ordinary editable content (engine/theme-content.ts), with no link back to the theme once placed.
 *
 * Content names a component by its `componentId` within the theme that ships it, never by a project's definition ID.
 * A placement stores only the values the content gives it: the component's own defaults fill in the rest when it is
 * placed, so the theme's sample copy stays the component's and is known as sample content.
 *
 * Content refers to things that only exist once it is placed through placeholder strings, resolved when it is placed:
 *
 * - `@page:<key>`: a page. In a site kit, the kit page with that key; anywhere else, the project's page whose address
 *   is `/<key>/` (`@page:home` is the Home page). A link to a page that cannot be found becomes no link, and the label
 *   paired with it (`actionLink` → `actionLabel`, `link` → `label` / `linkLabel`) is cleared, so no button is left
 *   going nowhere.
 * - `@media:<id>`: one of the theme's sample pictures (`ThemePack.media`), imported into the project's library when
 *   the person asks for sample pictures, otherwise left empty. Its description comes from the theme unless the content
 *   gives one.
 * - `@collection:<key>`: a collection a site kit makes.
 * - `{siteName}` and `{pageTitle}` inside any text: the site's name and the title of the page being made.
 */
import type { CollectionKind, GraphNode, InstanceNode, NodeTree, SiteMotion, TokenDef } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { sha256Hex } from '@shared/sha256';
import type { ShopSamples } from '@shared/shop-samples';

/** A placement in theme content: a component of the theme, by its ID there, with only the values the content sets. */
export type PackInstanceNode = Omit<InstanceNode, 'definitionId'> & { componentId: string };
/** Any node theme content holds: elements and text as a page holds them, and placements of the theme's components. */
export type PackNode = Exclude<GraphNode, InstanceNode> | PackInstanceNode;
/** A tree of theme content, laid out as a page's: top-level nodes in order, every node by ID. */
export interface PackTree {
  rootIds: string[];
  nodes: Record<string, PackNode>;
}

/** What every kind of theme content says of itself, for pickers. */
export interface ContentCard {
  /** Unique among the theme's content of the same kind: lowercase letters, numbers and hyphens. */
  id: string;
  name: string;
  description: string;
  /** Words people may search for it by. */
  tags?: string[];
  /** Its thumbnail inside the release (`previews/layout.<id>.webp`, …), drawn when the theme is built. */
  preview?: string;
}

/** The kinds of page a layout is for, so a picker can group them and the assistant can choose one. */
export const PAGE_LAYOUT_CATEGORIES = [
  'home',
  'about',
  'services',
  'contact',
  'pricing',
  'faq',
  'portfolio',
  'team',
  'landing',
  'legal',
  'blog',
  'other'
] as const;
export type PageLayoutCategory = (typeof PAGE_LAYOUT_CATEGORIES)[number];

/** A whole page of sections, offered when a page is added. */
export interface PageLayout extends ContentCard {
  category: PageLayoutCategory;
  tree: PackTree;
  /** Whether the page shows the shared header and footer. Absent: it does. */
  showHeader?: boolean;
  showFooter?: boolean;
}

/** One or a few sections arranged and filled for a purpose, offered in Insert beside the theme's components. */
export interface Pattern extends ContentCard {
  /** The Insert group it is offered in: one of the component categories (`hero`, `content`, `conversion`, …). */
  category: string;
  tree: PackTree;
}

/** A partial set of the theme's token values: another look for the same design, chosen in Site styles. */
export interface StyleVariation extends ContentCard {
  /** Token ID → value, for tokens the theme defines. Tokens it leaves out keep the theme's values. */
  tokens: Record<string, TokenDef['value']>;
}

/** A layout for a collection's entries (`entry`) or for its index and archives (`archive`). */
export interface CollectionLayout extends ContentCard {
  target: 'entry' | 'archive';
  /** The kind of collection it is written for. Absent: any. */
  kind?: CollectionKind;
  /**
   * Elements and text, and placements of the theme's components, reading the entry through `{ $entry: field }`
   * bindings (an archive layout repeats over `{ $archive: true }`). It names no project definitions.
   */
  tree: PackTree;
}

/**
 * The licence of every sample picture a bundled theme ships: they are original, fictional, AI-generated pictures in the
 * public domain, which the one notice exported sites carry for them says (#3803). The loader refuses any other.
 */
export const BUNDLED_SAMPLE_LICENSE = 'CC0-1.0';

/** A sample picture a theme ships for its kits, layouts and patterns. */
export interface PackMedia {
  id: string;
  /** The file inside the release: `media/<id>.webp`. */
  file: string;
  /** Its name in the project's library. */
  name: string;
  /** What it shows, as alternative text. */
  alt: string;
  width: number;
  height: number;
  /** SPDX identifier, or `LicenseRef-…`, of the picture's license, which must allow publishing it in websites. */
  license: string;
  /** Who made it, where the license asks for credit. */
  attribution?: string;
}

/** A page of a site kit. */
export interface KitPage {
  /** How other content in the kit links to it (`@page:<key>`). */
  key: string;
  title: string;
  /** Its address, such as `/about/`. The kit's first page with `/` is Home. */
  route: string;
  /** Its search description. */
  description?: string;
  /** One of the theme's page layouts, by ID. */
  layout?: string;
  /** Or its own sections. */
  tree?: PackTree;
  showHeader?: boolean;
  showFooter?: boolean;
  /** Whether it is linked from the shared menus the kit's header and footer build. Absent: it is. */
  inMenu?: boolean;
}

type CollectionCreate = Extract<EditOperation, { type: 'collection.create' }>;
type EntryCreate = Extract<EditOperation, { type: 'entry.create' }>;

/** A collection a site kit makes, and its sample entries, written as the operations that make them. */
export interface KitCollection {
  /** How the kit links to it (`@collection:<key>`); also its ID in the project. */
  key: string;
  settings: Omit<CollectionCreate, 'type' | 'collectionId' | 'addToNavigation'>;
  /** Its entry and archive layouts, from the theme's collection layouts. Absent: the theme's defaults. */
  entryLayout?: string;
  archiveLayout?: string;
  /** Sample entries; a featured image may be `@media:<id>`. */
  entries: Array<Omit<EntryCreate, 'type' | 'collectionId' | 'entryId' | 'imported' | 'redirectFrom'>>;
  /** Whether the collection's index is linked from the shared menus. Absent: it is not. */
  inMenu?: boolean;
}

/**
 * The kinds of site a kit is for, one list across every theme, so New project and the catalogue can show kits from any
 * theme by the kind of site someone is making. A kit's `tags` are its author's own words for search; these are not.
 * Each one's label is the editor message `welcome.siteType.<id>` (shared/i18n/catalogs), translated with the editor.
 */
export const SITE_TYPES = [
  'business',
  'portfolio',
  'publication',
  'hospitality',
  'shop',
  'community',
  'personal',
  'product',
  'other'
] as const;
export type SiteType = (typeof SITE_TYPES)[number];

/** A complete starting website: its pages, shared header and footer, collections and look. */
export interface SiteKit extends ContentCard {
  /**
   * The kinds of site it is for, one or more, each once. A theme SiteOrigin Studio offers names at least one for every kit
   * (packKitProblems, which `npm run build:packs` and studio-themes hold); the pack format refuses an ID outside
   * SITE_TYPES.
   */
  siteTypes?: SiteType[];
  /** One of the theme's style variations, applied when the site is made. */
  variation?: string;
  /** The site's description; `{siteName}` is replaced. */
  siteDescription?: string;
  /**
   * What the kit's sample business is called in pictures of the kit (its covers and full-length captures), wherever the
   * kit uses `{siteName}` (#5570). A kit that names none is drawn as "Studio". It is never part of a site made from the
   * kit, which takes the name its author types.
   */
  sampleSiteName?: string;
  /**
   * The shared header and footer. A menu list named `links` in either is filled with the kit's pages (and collections)
   * in order unless the kit gives it links of its own.
   */
  header: PackTree;
  footer: PackTree;
  pages: KitPage[];
  collections?: KitCollection[];
  /**
   * The covers a release carries of its kit (the committed Foundation 0.1.0 does), which the loader checks and an
   * installed kit is pictured by first (installedKitCovers, #5301), with no catalogue needed. The pack build writes a
   * release's covers beside it (writeCovers), and the catalogue publishes them for every theme it lists.
   */
  covers?: Omit<KitCover, 'kit' | 'sizes'>[];
  /**
   * The collections and products the shop components show while the new site has no store (#5045), its pictures the
   * theme's (`@media:<id>`): the site's `shopSamples`.
   */
  shopSamples?: ShopSamples;
}

/**
 * The screens a site kit's covers show each page on, the first screen of it: their size in CSS pixels, and the most a
 * cover carried inside a release may weigh, which the loader holds each one to. A cover drawn beside a release, which
 * the catalogue publishes, is bounded only by what the app fetches for one picture (CATALOGUE_PICTURE_LIMITS).
 *
 * A cover is drawn at COVER_SCALE device pixels to each CSS pixel (#5210), so the Themes stage, which shows a desktop
 * cover up to its screen's width, never enlarges one on a 2× display. The budgets were set for covers drawn at 1×
 * and hold at 2×: Foundation's covers drawn at 2×, 55 on each screen across its kits' pages and style variations
 * (#5133), weigh at most 187 KB on a desktop and 87 KB on a phone (a median of 85 KB and 57 KB), a fraction of the
 * 4 MB the catalogue's picture fetcher takes for one picture.
 */
export const COVER_VIEWPORTS = {
  desktop: { width: 1280, height: 800, maxBytes: 256 * 1024 },
  phone: { width: 390, height: 844, maxBytes: 128 * 1024 }
} as const;

export type CoverViewport = keyof typeof COVER_VIEWPORTS;

/** How many device pixels a cover draws to each CSS pixel of its screen (#5210): a cover is its screen's size times this. */
export const COVER_SCALE = 2;

/**
 * The size in pixels a cover on `viewport` is drawn at `scale`: its screen's size times that. The pack build draws
 * every cover at COVER_SCALE; the loader takes a cover at any whole scale from 1 up to it, and the stage never draws
 * one wider than its pixels fill, so a cover's density decides only how sharp it can be shown.
 */
export function coverPixels(viewport: CoverViewport, scale: number = COVER_SCALE): { width: number; height: number } {
  const { width, height } = COVER_VIEWPORTS[viewport];
  return { width: width * scale, height: height * scale };
}

/**
 * The widths in pixels a kit page's pictures, its cover and its full-length capture, are made at beside their full size
 * (#5652), narrowest first, so a place that shows one small never fetches it whole. All are made from the one drawing:
 * - a desktop's at 640 pixels: a gallery card (228 to about 320 CSS pixels wide) and its hover swipe, on a 1× screen or
 *   a 2× one, and everything smaller (the strip of styles);
 * - a desktop's at 1,280: a page at its own width on a 1× screen, and a large showcase card on a 2× one;
 * - a phone's at 390: a page at its own width on a 1× screen.
 * The full size (2,560 and 780) fills a page at its own width on a 2× screen.
 */
export const PICTURE_WIDTHS: Readonly<Record<CoverViewport, readonly number[]>> = { desktop: [640, 1280], phone: [390] };

/** How tall a picture of `main`'s pixel size is `width` pixels wide: in proportion, to the nearest pixel, showing all it shows. */
export const heightAtWidth = (main: { width: number; height: number }, width: number) => Math.round((main.height * width) / main.width);

/** The smaller sizes a picture on `viewport` is made at (PICTURE_WIDTHS): each narrower than `main`, narrowest first. */
export function smallerSizes(viewport: CoverViewport, main: { width: number; height: number }): { width: number; height: number }[] {
  return PICTURE_WIDTHS[viewport].filter((width) => width < main.width).map((width) => ({ width, height: heightAtWidth(main, width) }));
}

/** One of the smaller sizes of a kit page's picture (PICTURE_WIDTHS): its file, beside the full size's, and its size in pixels. */
export interface KitPictureSize {
  file: string;
  width: number;
  height: number;
}

/**
 * One of a site kit's covers: a page of the kit on one of COVER_VIEWPORTS, in the style the kit is made in or in another
 * of the theme's style variations (#5133), as a WebP file. Covers travel beside a release, never inside it, as captures
 * do (writeCovers): the catalogue publishes them, and the app shows them from there, installed theme or not.
 */
export interface KitCover {
  /** The kit's ID. */
  kit: string;
  /** The page's key in the kit. */
  page: string;
  viewport: CoverViewport;
  /**
   * The style variation it is drawn in, when it is not the one the kit is made in: one of the theme's, never the kit's
   * own `variation`. Absent for the kit's own style.
   */
  variation?: string;
  /** Its file (coverFile), in the folder the covers are written to beside the release (writeCovers). */
  file: string;
  width: number;
  height: number;
  /** The same picture smaller, narrowest first (smallerSizes). */
  sizes: KitPictureSize[];
  alt: string;
}

/**
 * The full-length captures of a site kit's pages (#5140): each page from top to bottom at the width of one of
 * COVER_VIEWPORTS, laid out on that screen (a section as tall as the screen is as tall here as in its cover), and drawn
 * at `deviceScaleFactor` pixels to a CSS pixel (#5211), so a stage showing the page at its own CSS width on a 2× screen
 * has a pixel of the picture for every pixel of the screen. `width`, `height` and `maxHeight` are CSS pixels; the
 * picture is `deviceScaleFactor` times that each way. A page taller than `maxHeight` is cut, at the end of a section
 * where one ends close enough above the cap, and a capture is never heavier than `maxBytes`, the most the app fetches
 * for one picture (CATALOGUE_PICTURE_LIMITS `bytes`, 4 MB), so like a cover it is drawn at full quality whatever it
 * weighs within that (#5652). `maxHeight` stays within what a WebP picture can be (16,383 pixels on a side,
 * CATALOGUE_PICTURE_LIMITS `renderHeight`), which caps a phone's page at 8,191 CSS pixels.
 *
 * Captures travel beside a release's signed archive, never inside it: only a person browsing themes before installing
 * one needs them, and they would weigh several times the release they show.
 */
export const CAPTURE_VIEWPORTS = {
  desktop: {
    width: COVER_VIEWPORTS.desktop.width,
    height: COVER_VIEWPORTS.desktop.height,
    deviceScaleFactor: 2,
    maxHeight: 8000,
    maxBytes: 4 * 1024 * 1024
  },
  phone: {
    width: COVER_VIEWPORTS.phone.width,
    height: COVER_VIEWPORTS.phone.height,
    deviceScaleFactor: 2,
    maxHeight: 8191,
    maxBytes: 4 * 1024 * 1024
  }
} as const;

/**
 * One of a site kit's full-length captures: a page of the kit on one of CAPTURE_VIEWPORTS, in the style the kit is made
 * in or in another of the theme's style variations (#5283), as a WebP file.
 */
export interface KitCapture {
  /** The kit's ID. */
  kit: string;
  /** The page's key in the kit. */
  page: string;
  viewport: CoverViewport;
  /** The style variation it is drawn in, as KitCover's: absent for the kit's own style. */
  variation?: string;
  /** Its file (captureFile), in the folder the captures are written to beside the release (writeCaptures). */
  file: string;
  /** The picture's size in pixels: its screen's `deviceScaleFactor` times the CSS pixels it shows (CAPTURE_VIEWPORTS). */
  width: number;
  height: number;
  /** The same picture smaller, narrowest first (smallerSizes), each showing as much of the page. */
  sizes: KitPictureSize[];
  /** Whether the page goes on below what it shows: it was taller than its screen's capture may be. */
  cut: boolean;
  alt: string;
}

/** The content a theme ships, all optional: a theme of components alone is still a theme. */
export interface ThemeContent {
  pageLayouts?: PageLayout[];
  patterns?: Pattern[];
  siteKits?: SiteKit[];
  styleVariations?: StyleVariation[];
  collectionLayouts?: CollectionLayout[];
  media?: PackMedia[];
  /** Which of its content a new project or collection starts with when nobody chooses. */
  defaults?: {
    /** The site kit New project selects first. */
    siteKit?: string;
    /** The entry layout a new editorial collection (a blog) starts with. */
    entryLayout?: string;
    /**
     * The motion style the theme was designed with: a site without one of its own (TokensDoc `motion`) takes this,
     * and Site styles shows it as the theme's default (shared/motion.ts effectiveMotion).
     */
    motion?: SiteMotion;
  };
  /**
   * Themes sharing this key implement the same component contracts, so a project can move between them in place
   * (Site styles → Theme). A theme without one is only reached by a redesign, which starts a new project from it.
   */
  switchFamily?: string;
}

/** A placeholder string: `@page:<key>`, `@media:<id>` or `@collection:<key>`. */
export const CONTENT_REF_RE = /^@(page|media|collection):([a-z0-9][a-z0-9-]{0,79})$/;

/** The kinds of content a theme ships, as Insert, Add page and New project name them. */
export type ContentKind = 'layout' | 'pattern' | 'kit' | 'variation' | 'collectionLayout';

/** The file a content thumbnail is written to inside the release. */
export function contentPreviewFile(kind: ContentKind, id: string): string {
  return `previews/${kind}.${id}.webp`;
}

/**
 * The file of a kit page's cover beside its release: `covers/<viewport>.<kit>.<page>.webp` in the kit's own style, and
 * `covers/<viewport>-style.<kit>.<page>.<variation>.webp` in another of the theme's style variations (#5133). No two
 * covers share one, since a kit's ID, a page's key and a variation's ID hold no dots and the two kinds start apart, and
 * none starts with a name a computer reserves (a kit named `con`). IDs too long for a file name are shortened,
 * and told apart by a hash of the whole of them. One of its smaller sizes (PICTURE_WIDTHS) has its `width` before the
 * extension: `covers/desktop.<kit>.<page>.640w.webp`.
 */
export function coverFile(kitId: string, pageKey: string, viewport: CoverViewport, variation?: string, width?: number): string {
  return `covers/${kitPictureName(kitId, pageKey, viewport, variation, width)}`;
}

/**
 * The file of a kit page's full-length capture, in the kit's own style or another of the theme's style variations
 * (#5283): `captures/…`, named as coverFile names its cover, its smaller sizes too.
 */
export function captureFile(kitId: string, pageKey: string, viewport: CoverViewport, variation?: string, width?: number): string {
  return `captures/${kitPictureName(kitId, pageKey, viewport, variation, width)}`;
}

/** A kit page's picture's name in its folder (coverFile). */
function kitPictureName(kitId: string, pageKey: string, viewport: CoverViewport, variation?: string, width?: number): string {
  const end = width === undefined ? '.webp' : `.${width}w.webp`;
  if (variation === undefined) {
    const stem = `${kitId}.${pageKey}`;
    return `${viewport}.${stem.length <= 96 ? stem : `${kitId.slice(0, 40)}.${pageKey.slice(0, 40)}.${sha256Hex(stem).slice(0, 24)}`}${end}`;
  }
  const stem = `${kitId}.${pageKey}.${variation}`;
  const short = `${kitId.slice(0, 28)}.${pageKey.slice(0, 28)}.${variation.slice(0, 16)}.${sha256Hex(stem).slice(0, 24)}`;
  return `${viewport}-style.${stem.length <= 96 ? stem : short}${end}`;
}

/** The release file of a sample picture. */
export function mediaFile(id: string): string {
  return `media/${id}.webp`;
}

/** A tree's nodes as a NodeTree, for code that walks either kind the same way (child lists, bindings). */
export const asNodeTree = (tree: PackTree): NodeTree => tree as unknown as NodeTree;
