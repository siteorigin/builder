/** The editor's destinations, views and openings. Part of `@shared/api`. */
import type { ElementDefaultTag, ElementRef, OwnerRef, StyleScope, StyleState } from '../types';
import type { SourceSettingsDraft } from './sources';

/**
 * Where the author fixes something an export note, Project health or an SEO finding names: a placed contact form's
 * settings (the setting is found when it is opened, since the form's service may have changed since), a field of Site
 * details, a field of a page's Search & sharing settings, a field of a post (its text, at a picture when `picture`
 * numbers one as the writer does, from 1), or an element of a page, the shared header or footer, or a collection's
 * layout (shown on `entryId`'s page).
 */
export type EditorDestination =
  | {
      kind: 'form';
      owner: OwnerRef;
      nodeId: string;
      setting: 'connection' | 'service' | 'turnstile' | 'fieldKeys' | 'fieldChoices' | 'formName';
      itemId?: string;
    }
  // `notFound` is the Not-found page's settings. `from` goes with `redirects`: the old address that needs a redirect.
  | {
      kind: 'site';
      field:
        | 'name'
        | 'description'
        | 'baseUrl'
        | 'favicon'
        | 'socialImage'
        | 'identity'
        | 'language'
        | 'privacyConsent'
        | 'publisherUrl'
        | 'logo'
        | 'sameAs'
        | 'llmsTxt'
        | 'webmcp'
        | 'crawlerPolicy'
        | 'redirects'
        | 'search'
        | 'headCode'
        | 'verification'
        | 'noindex'
        | 'visibility'
        | 'notFound';
      from?: string;
    }
  /**
   * A section of Site settings that shows only with Developer mode (or, for Deployment, a site built as a Node.js server):
   * reached by turning Developer mode on first when it is off (#2141). Or the Shopify store the site sells from (#4224).
   */
  | { kind: 'siteSection'; section: 'site-deployment' | 'site-endpoints' | 'site-shopify' }
  /** An author of the site's directory (#4332), in Content's Authors, at their name, role or bio. */
  | { kind: 'author'; authorId: string; field?: 'name' | 'role' | 'bio' }
  /** A page's own setting, shown when the page itself is selected: Search & sharing, Structured data, Page, Header & footer, or its Translation review. */
  | {
      kind: 'pageSeo';
      pageId: string;
      field:
        | 'title'
        | 'description'
        | 'socialTitle'
        | 'socialDescription'
        | 'noindex'
        | 'canonical'
        | 'socialImage'
        | 'structuredData'
        | 'pageTitle'
        | 'route'
        | 'draft'
        | 'showHeader'
        | 'showFooter'
        | 'translationReview';
    }
  | {
      kind: 'entry';
      collectionId: string;
      entryId: string;
      field:
        | 'title'
        | 'excerpt'
        | 'featuredImage'
        | 'seoTitle'
        | 'seoDescription'
        | 'socialTitle'
        | 'socialDescription'
        | 'socialImage'
        | 'canonical'
        | 'structuredType'
        | 'body';
      picture?: number;
      /** Words of its text (`body`), found again there: the paragraph, list item or table cell that holds them. */
      text?: { block: number; item?: number; words: string };
      /** One of the collection's own fields, by name, in place of `field`. */
      value?: string;
      /** In a list or a gallery (`value`): the row to open, and the cell of it. */
      row?: { id: string; cell: string };
      /** A picture's alt text, or the button that changes the picture, rather than its first box to type in. */
      control?: 'alt' | 'replace';
    }
  /**
   * A collection, listed in Content with its entries, whose options hold its settings (the switch for its index page
   * among them): where an index with nothing on it is put right, by publishing an entry or turning the index off (#4213).
   */
  | { kind: 'collection'; collectionId: string }
  | { kind: 'element'; owner: OwnerRef; nodeId: string; entryId?: string }
  /**
   * Colors in Site styles, showing one of the site's palettes, with a colour's row (`token`) focused when there is one;
   * or, for a colour one of the site's element defaults chose (`element`, #5386), that element's row in Elements.
   */
  | { kind: 'colors'; scheme: 'light' | 'dark'; token?: string; element?: ElementDefaultTag }
  /**
   * One field of a placement's content: a property, one field of an object (`field`), of a list item (`itemId` and
   * `field`), or a table's row (`itemId`), column (`field`) or cell (both); or a basic element's own image, link or
   * text. `control` lands on an image's description (`alt`) rather than its picker, or on rich text's words (`text`) rather
   * than its formatting buttons.
   */
  | { kind: 'prop'; owner: OwnerRef; nodeId: string; prop: string; itemId?: string; field?: string; control?: 'alt' | 'text' | 'replace' }
  /**
   * An element's Style: a placement's part (`partId`, 'root' for the placement itself) or a basic element's own, at
   * the size (`scope`) and interactive state (`state`) a value was set for, with that property's row focused when one
   * is named (its group opened when it is one of the rows shown only on asking).
   */
  | {
      kind: 'style';
      owner: OwnerRef;
      nodeId: string;
      partId?: string;
      /** One item of the list the part repeats over, styled on its own (#4083): its Style opens on that item alone. */
      itemId?: string;
      prop?: string;
      /** A screen size, or a container width, as the value was set for. */
      scope?: StyleScope;
      state?: StyleState;
    };

/** A field of an entry, and where in it, as the editor opens it. */
export type EntryFieldPlace = Omit<Extract<EditorDestination, { kind: 'entry' }>, 'kind' | 'collectionId' | 'entryId'>;

/** A field of a starter's entry that still holds what the starter gave it (SampleNaming.fields). */
export interface SampleEntryField {
  label: string;
  at: EntryFieldPlace;
}

/**
 * The editor's views the assistant can open when the author asks it to, each needing nothing named (open_in_editor,
 * #1406, #1937): the sidebar's panels, Site styles, Site settings and its Redirects, and the dialogs. The code workspace, and Site settings'
 * API endpoints with their environment variables (#3062), only with Developer mode on.
 */
export const EDITOR_VIEWS = [
  'site_styles',
  'site_settings',
  'seo',
  'content',
  'pages',
  'layers',
  'insert',
  'assets',
  'settings',
  'project_health',
  'history',
  'versions',
  'project_brief',
  'export',
  'client_review',
  'share',
  'redirects',
  'api_endpoints',
  'code_workspace'
] as const;

export type EditorView = (typeof EDITOR_VIEWS)[number];

/**
 * What the assistant opens in the editor for the author (#1406, #1937): an entry in Content's writer, a placed section
 * on a page (selected and brought into view), a page's outline (Layers, Headings; the page on screen when none is
 * named), Find and replace (with what to look for, when the author said), one of the project's components in Component
 * Studio, a collection's entry or index layout on the canvas, a page's own settings or its Search & sharing in the
 * Inspector, a collection's Connect external source (with the settings connect_external_source drafted, for the
 * author to enter a secret it names, #1964), the import of posts from a WordPress export or a Markdown folder, or one of
 * the editor's views. Opening one changes nothing in the site.
 */
export type EditorOpening =
  | { kind: 'entry'; collectionId: string; entryId: string }
  | { kind: 'section'; pageId: string; ref: ElementRef }
  | { kind: 'outline'; pageId?: string }
  | { kind: 'find'; query?: string }
  | { kind: 'component'; definitionId: string }
  | { kind: 'layout'; collectionId: string; archive: boolean }
  | { kind: 'pageSettings'; pageId: string; section: 'settings' | 'seo' }
  | { kind: 'sourceSettings'; collectionId: string; draft?: SourceSettingsDraft }
  /** Import (#3695), for the collection named (none: Posts, which an import makes when the project has none). */
  | { kind: 'import'; collectionId?: string }
  | { kind: 'view'; view: EditorView };

/** What became of a canvas preview frame that stopped answering (BuilderApi app.endPreviewFrame). */
export type PreviewFrameEnd = 'ended' | 'none' | 'debugging';
