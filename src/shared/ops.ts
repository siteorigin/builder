import { ARCHIVE_IMAGE_SHAPES, ARCHIVE_LAYOUTS, ARCHIVE_SHOWN, type ArchiveShown } from './archive-presets';
import { z } from 'zod';
import { providerList } from './payment-links';
import { SCROLL_MOTION_DISTANCE, STILL_SCROLL_MOTIONS, TRAVELLING_SCROLL_MOTIONS } from './scroll-motion';
import { FONT_DISPLAYS, FONT_FAMILY_RE, FONT_WEIGHT_RE, isUnicodeRange } from './fonts';
import { DOCUMENT_EXTENSIONS, DOCUMENT_FORMATS } from './document-files';
import { VIDEO_EXTENSIONS, VIDEO_FORMATS } from './video-files';
import { AUDIO_EXTENSIONS, AUDIO_FORMATS } from './audio-files';
import { sha256Hex } from './sha256';
import { instantMs } from './dates';
import {
  APPEAR_PRESETS,
  COMPONENT_CATEGORIES,
  DIVIDER_SHAPES,
  ELEMENT_DEFAULT_TAGS,
  LINK_RELS,
  LINK_UNDERLINES,
  MOTION_SPEEDS,
  OVERLAY_MODES,
  STATE_ENTERS,
  PAGE_TRANSITIONS,
  SLOT_PRIMITIVES,
  STYLE_SCOPES,
  STYLE_STATES,
  isImportedFile,
  WEBFLOW_ID_RE,
  type AppearPreset,
  type ElementDefaultTag,
  type FontDisplay,
  type LinkUnderline,
  type MotionSpeed,
  type OwnerRef,
  type PageTransition
} from './types';
import { CONTAINER_SCOPE_HELP } from './styles';
import { HOVER_PRESETS } from './hover-presets';
import { MAX_COMPONENT_SOURCE } from './code-workspace';
import { TEXT_LIMITS, TERM_ID_UNITS, tooLongMessage } from './text-limits';
import { GROUP_NAME_LIMIT, GROUPS_PER_IMAGE } from './asset-groups';
import { LINK_EVENT_MAX } from './link-count';
import { QUERY_OPERATORS } from './collection-query';
import { CANONICAL_URL_MAX } from './seo';
import { oldUrlPath } from './redirects';
import { HOLDING_MESSAGE_MAX, HOLDING_TITLE_MAX, SITE_VISIBILITY_MODES, type SiteVisibilityMode } from './site-visibility';
import { NOT_FOUND_LIMITS, VISITOR_TEXT_KEYS, VISITOR_TEXT_LIMIT, VISITOR_TEXT_MAX, visitorTextLimit } from './visitor-text';
import { ENTITY_KIND_UNSET_LABEL, IDENTITY_LIMITS } from './site-identity';
import { SEARCH_ENDPOINT_MAX, SEARCH_PATH_PREFIX_MAX } from './site-search';
import { NOT_FOUND_LINK_LABEL_MAX, NOT_FOUND_LINKS_MAX } from './not-found';
import { PAGE_STRUCTURED_TYPES, PRODUCT_AVAILABILITY, STRUCTURED_LIMITS } from './page-structured-data';
import {
  checkCrawlerPath,
  checkCrawlerToken,
  CRAWLER_LIMITS,
  CRAWLER_PRESETS,
  FIXED_CRAWLER_PRESETS,
  type CrawlerKind
} from './crawler-policy';

/** A kind of crawler let in or kept out as a whole, or null to follow the base preset again. */
const CRAWLER_GROUP_ACTION = z.enum(['allow', 'disallow']).nullable().optional();
import { MAX_BROWSE_KEYS } from './collection-browse';
import { RECORD_CARD_FACTS } from './entry-feed';
import { ENTRY_STRUCTURED_TYPES, ENTRY_TYPE_FACTS, MAPPED_TYPES } from './entry-structured-data';
import { GLOBAL_CSS_MAX, HEAD_CODE_MAX } from './site-code';
import { integration, type IntegrationId } from './integrations';
import { checkCollectionComments } from './comments';
import { VERIFICATION_INPUT_MAX, VERIFICATION_SERVICES } from './site-verification';
import { MAX_CACHE_SECONDS } from './storefront/cache';
import { TASK_ID, TASK_NOTE, TASK_SOURCE_NOTE, TASK_SOURCE_NOTE_TEXT, TASK_TARGET, TASK_TITLE } from './task-schemas';
import {
  AUTHOR_AVATAR,
  AUTHOR_BIO,
  AUTHOR_ID,
  AUTHOR_IMPORTED,
  AUTHOR_NAME,
  AUTHOR_ROLE,
  AUTHOR_SAME_AS,
  AUTHOR_SLUG,
  AUTHOR_URL,
  ENTRY_AUTHORS
} from './author-schemas';
import { MIGRATION_CLEANUPS, WORDPRESS_MIGRATION_BATCH } from './wordpress-migration';

/**
 * An integration's settings in site.update (shared/integrations.ts): each field it asks for, at most as long as it
 * keeps (one of its values, for a choice), every one optional here, as only the fields given change; adding it needs its
 * required ones (apply checks).
 */
function integrationOp(id: IntegrationId, describe: Record<string, string>) {
  return z
    .object(
      Object.fromEntries(
        integration(id).fields.map((f) => [
          f.key,
          (f.options ? z.enum(f.options.map((o) => o.value) as [string, ...string[]]) : z.string().max(f.max))
            .optional()
            .describe(describe[f.key])
        ])
      )
    )
    .strict()
    .nullable()
    .optional();
}

/**
 * The single, versioned operation union used by manual editing and by the AI agent.
 * Tool schemas and runtime validators are both derived from these definitions.
 */
/** What rich text accepts, for models writing a value. */
const RICH_TEXT_VALUE =
  'For richtext: a string or string[] with **bold**, *italic*, [label](/route/ or URL; entry:<entryId> for a collection entry page, collection:<collectionId>/<grouping>/<termId> for a category or tag archive, /rss.xml for the site\'s RSS feed) (a URL may end with "new tab", "rel=nofollow,sponsored,ugc", and "count" to record each click in the site\'s analytics under the link\'s words or "count=Event name" under that name, in that order: [label](https://… "new tab rel=sponsored count=Book a call")), and line prefixes "- ", "1. ", "- [x] ", "### ", "#### ", "> ". Each line is a block; a line ending in \\ continues the same block after a line break (an address).';
/** What a table property accepts, for models writing a whole table. */
const TABLE_VALUE =
  'For table: { "columns": ["Day", "Workshop"], "rows": [["Monday", "Clay basics"]] }, a row { "heading": "North" } heading the rows below it; to change one cell, row or column use instance.editTable.';
/**
 * How a code component takes a table property (#3453), for models writing its source: the site runtime's Table, the
 * stored and the resolved value, the published mark (TableProp.published) and edits by ID. Said in the instructions as
 * well as the createCode schema, since the runtime's source is not one read_source can read.
 */
export const TABLE_CODE_CONTRACT =
  'Tables: draw a table property with <Table table={schedule} /> from "../runtime/Table.svelte" (optional: caption, label, rowHeaders, class). Stored, as its default: { "columns": [{ "id", "label", "align"?: "center" | "end" }], "rows": [{ "id", "cells": { columnId: [spans] }, "groupColumnId"? }] }, ids unique, col_ or row_ then up to 32 lowercase letters or digits (or leave them out, or write the short form { "columns": ["Day"], "rows": [["Monday"]] }, { "heading": "North" } for a group heading), groupColumnId marking a group heading with its words in the cell under that column, spans { text, strong?, em?, link? } with links { type, target }. The prop arrives resolved, each link { href, newTab?, rel?, download? } or dropped: pass it, never the default. Set published: true on a table property by default (its cells are page content); omit it when the component filters rows, hides columns or puts the table behind a toggle. Placed tables are edited by row and column ID (instance.editTable): key loops by id.';
/** What `data-so-text` is for, so a model never relies on it for anything else (#3453). */
export const CODE_TEXT_NOTE =
  "data-so-text={so_text?.('heading')} (so_text from $props()) on the element showing a string property only lets an author type over that text on the canvas; it makes nothing searchable.";

/** One step of a table edit by row and column ID (engine/table.ts `TableEdit`): a placement's table, or a design's default. */
const TABLE_EDIT_FIELDS = {
  action: z.enum([
    'setCell',
    'renameColumn',
    'alignColumn',
    'insertRow',
    'duplicateRow',
    'removeRow',
    'moveRow',
    'insertColumn',
    'removeColumn',
    'moveColumn',
    'importRows',
    'pasteCells',
    'setRowKind'
  ]),
  rowId: z
    .string()
    .optional()
    .describe(
      'The row to change (setCell, duplicateRow, removeRow, moveRow, setRowKind), or where pasteCells starts. duplicateRow puts the copy right after it.'
    ),
  columnId: z
    .string()
    .optional()
    .describe('The column to change (setCell, renameColumn, alignColumn, removeColumn, moveColumn), or where pasteCells starts.'),
  index: z.number().int().min(0).optional().describe('Position for insert or move. Inserts default to the end.'),
  value: z
    .union([z.string(), z.array(z.unknown())])
    .optional()
    .describe(
      "setCell: the cell's text, one line with **bold**, *italic* and [label](/route/) links (or its spans). renameColumn and insertColumn: the column's name. alignColumn: start, center or end (end for prices, times and other figures). setRowKind: heading (a group heading over the rows below it; words in one cell at most) or row."
    ),
  cells: z.array(z.string()).optional().describe("insertRow: the new row's cells in column order."),
  rows: z
    .array(z.array(z.string()).max(64))
    .max(60)
    .optional()
    .describe(
      "importRows: each new row's cells in column order. pasteCells: the cells written from rowId and columnId rightwards and downwards, adding the rows and columns they reach past the end. Plain words (no formatting)."
    ),
  headers: z
    .array(z.string())
    .max(64)
    .optional()
    .describe(
      "importRows: the names the rows came with, one per column. With replace they become the columns; with append they must match the table's."
    ),
  mode: z.enum(['append', 'replace']).optional().describe("importRows: add after the table's rows (default) or replace them."),
  seen: z
    .string()
    .max(40)
    .optional()
    .describe(
      "importRows and pasteCells, from the editor: a mark of the table as it was shown. Leave it out (pasteCells is the editor's own)."
    )
};

/** A property's new default, as `component.setPropDefault` takes it whole (a model always sends it). */
export const PROP_DEFAULT_VALUE = z
  .unknown()
  .describe('The new default: what placements without a value of their own show, and what new placements start with.');

export const OPS_VERSION = 1;

/** Text up to one of TEXT_LIMITS, refused over it with its length and the limit (issue #226). */
const limited = (limit: number) =>
  z.string().max(limit, { error: (iss) => tooLongMessage(typeof iss.input === 'string' ? iss.input.length : limit + 1, limit) });

/** The identity of a definition's property schema, which a whole-schema save names to prove it saw the latest one. */
export function propertiesHash(properties: Record<string, unknown> | undefined): string {
  return `sha256:${sha256Hex(JSON.stringify(properties ?? {}))}`;
}

/**
 * Internal: the prices a write makes up as placeholders (#3961, shared/sample-prices.ts), each a place within the props
 * ("plans[0].price", by the item's position), in place of the placement's own for the properties it writes. Not offered
 * to the model: the page tool sets it from its call's samplePrices.
 */
const SAMPLE_PRICES_ARG = z
  .array(z.string().max(200))
  .max(100)
  .optional()
  .describe('Internal: the prices this write makes up as placeholders. Not offered to the model.');

const owner = z
  .object({
    kind: z.enum(['page', 'shell', 'component', 'template', 'archive']),
    id: z.string().describe('Page ID, shell "header" or "footer", definition ID, or collection ID for template or archive.')
  })
  .describe('Owner document of the node.');

/** A product or collection of a Shopify store, as a component keeps it (shared/shopify/connection.ts, checked as it lands). */
const SHOPIFY_BINDING = z
  .object({
    kind: z.enum(['product', 'collection']),
    connectionId: z.string().max(40),
    id: z.string().max(300),
    handle: z.string().max(255)
  })
  .strict();

/** One use of a library image (ImageUseTarget): list items are reached by their ID, never by position. */
const USE_PATH = z.array(z.string().min(1)).min(1).max(64);
const IMAGE_USE = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('node'), owner, nodeId: z.string(), path: USE_PATH }),
  z.object({ kind: z.literal('default'), definitionId: z.string(), path: USE_PATH }),
  z.object({ kind: z.literal('pageSharing'), pageId: z.string() }),
  z.object({ kind: z.literal('site'), field: z.enum(['favicon', 'socialImage', 'logo']) }),
  z.object({ kind: z.literal('authorAvatar'), authorId: AUTHOR_ID })
]);

const scope = z
  .enum(STYLE_SCOPES)
  .describe(
    `Responsive scope. "base" applies at all sizes; "phone", "tablet", "desktop" and "wide" at one screen size; wide (1440px up) falls back to desktop. ${CONTAINER_SCOPE_HELP}`
  );
const styleState = z
  .enum(STYLE_STATES)
  .describe(
    '"hover", "focus" (keyboard) or "active" (pressed); omit for the resting style. A state sets only color, background, border, radius, shadow and opacity; hover and focus may also shift and scale it. "groupHover" and "groupFocus" follow the nearest interaction group around the element (a card marked with interactionGroup): hovered, or holding focus anywhere inside; they can also shift, scale and rotate it.'
  );
/** A web font's face. The family becomes a CSS font-family name, so only plain characters are allowed. */
const FONT_FACE = z.object({
  family: z.string().regex(FONT_FAMILY_RE),
  weight: z.string().regex(FONT_WEIGHT_RE),
  style: z.enum(['normal', 'italic']),
  category: z.enum(['serif', 'sans-serif', 'monospace']).optional()
});
/** Where a library font's file came from (types.ts FontSource). */
const FONT_SOURCE = z.object({
  package: z.string().min(1).max(200),
  license: z.string().min(1).max(60),
  notice: z.string().min(1).max(64_000),
  unicodeRange: z.string().max(4000).refine(isUnicodeRange, 'Not a CSS unicode-range.').optional()
});
/** An https address a stock photo's credit links to (#5205). */
const STOCK_LINK = z
  .string()
  .max(2048)
  .refine((v) => URL.canParse(v) && new URL(v).protocol === 'https:', 'Not an https address.');
/** Where a stock photo came from (#5205, AssetRecord.stockSource). */
const STOCK_SOURCE = z
  .object({
    provider: z.literal('openverse'),
    id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    title: z.string().max(300).optional(),
    creator: z.string().max(200).optional(),
    creatorUrl: STOCK_LINK.optional(),
    license: z.enum(['cc0', 'pdm']),
    licenseVersion: z.string().max(10).optional(),
    licenseUrl: STOCK_LINK,
    landingUrl: STOCK_LINK,
    source: z.string().min(1).max(60)
  })
  .strict();
/** A style's token link: `{ token }`, or a colour token at part strength, `{ token, alpha }` (checked by validateStyleValue). */
export const STYLE_TOKEN_REF = z.object({ token: z.string(), alpha: z.number().optional() }).strict();
const layerBox = z.enum(['border-box', 'padding-box', 'content-box']).optional();
/**
 * backgroundImage's value: its layers, the top one first, each a library image by asset ID (how it fills the box, its
 * focus, repeat and attachment), a gradient or a colour, each placed and cut in a box (checked by validateStyleValue).
 */
export const BACKGROUND_IMAGE = z
  .object({
    layers: z.array(
      z.discriminatedUnion('type', [
        z
          .object({
            type: z.literal('image'),
            assetId: z.string(),
            size: z.enum(['cover', 'contain', 'tile']).optional(),
            tileSize: z.number().optional(),
            position: z.string().optional(),
            repeat: z.enum(['repeat', 'repeat-x', 'repeat-y', 'no-repeat']).optional(),
            attachment: z.enum(['scroll', 'fixed']).optional(),
            origin: layerBox,
            clip: layerBox
          })
          .strict(),
        z.object({ type: z.literal('gradient'), gradient: z.string(), origin: layerBox, clip: layerBox }).strict(),
        z.object({ type: z.literal('color'), color: z.string(), origin: layerBox, clip: layerBox }).strict()
      ])
    )
  })
  .strict();
const hidden = z.boolean().optional();
/** filter's value: its layers in order (ranges and colours are checked by validateStyleValue). */
export const FILTER_VALUE = z
  .object({
    layers: z.array(
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('blur'), amount: z.string(), hidden }).strict(),
        z
          .object({
            kind: z.enum(['brightness', 'contrast', 'grayscale', 'saturate', 'sepia', 'hue-rotate']),
            amount: z.number(),
            hidden
          })
          .strict(),
        z.object({ kind: z.literal('drop-shadow'), x: z.string(), y: z.string(), blur: z.string(), color: z.string(), hidden }).strict()
      ])
    )
  })
  .strict();
/** transform's value: its layers in order after an optional self perspective (grammar checked by validateStyleValue). */
const axis = z.string().max(200);
export const TRANSFORM_VALUE = z
  .object({
    transforms: z.array(
      z.discriminatedUnion('kind', [
        z.object({ kind: z.enum(['move', 'scale', 'rotate']), x: axis, y: axis, z: axis, hidden }).strict(),
        z.object({ kind: z.literal('skew'), x: axis, y: axis, hidden }).strict()
      ])
    ),
    perspective: axis.optional()
  })
  .strict();
/** textShadow's value: its shadows, the first on top (lengths and colours are checked by validateStyleValue). */
export const TEXT_SHADOW_VALUE = z
  .object({ shadows: z.array(z.object({ x: z.string(), y: z.string(), blur: z.string(), color: z.string(), hidden }).strict()) })
  .strict();
/** transition's value as a list: each transition's property and timing (grammar checked by validateStyleValue). */
export const TRANSITION_VALUE = z
  .object({
    transitions: z.array(
      z.object({ property: z.string(), duration: z.string(), delay: z.string().optional(), easing: z.string().optional(), hidden }).strict()
    )
  })
  .strict();
/** A managed design's rule following one of its component's site style properties (checked by styleBindingProblem). */
export const STYLE_PROP_REF = z.object({ $prop: z.string() }).strict();
/** Any style property's value: a literal, a token link, (backgroundImage only) background layers, (filter only) a filter list, (textShadow only) a list of shadows, (transform only) a transform stack, (transition only) a transition list, or (a design's elements) a site style property. */
export const STYLE_VALUE = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  STYLE_TOKEN_REF,
  BACKGROUND_IMAGE,
  FILTER_VALUE,
  TRANSFORM_VALUE,
  TEXT_SHADOW_VALUE,
  TRANSITION_VALUE,
  STYLE_PROP_REF
]);
const styleValue = STYLE_VALUE;
/** A style preset's value (#5388): what a preset may hold takes no background layers, transforms, transitions or design properties. */
const presetStyleValue = z.union([z.string(), z.number(), z.boolean(), STYLE_TOKEN_REF, FILTER_VALUE, TEXT_SHADOW_VALUE]);
const presetId = z.string().describe('A style preset ID; read_project sections ["tokens"] lists them.');
// Strict, so a value naming two sources ({ $prop, $state }) is refused rather than read as whichever comes first.
const contentBinding = [
  z.object({ $prop: z.string(), field: z.string().optional() }).strict(),
  z.object({ $item: z.string() }).strict()
] as const;
/** A read of the entry a layout is shown for; a list property reading a list field may name the cell filling each item field. */
const entryBinding = z.object({ $entry: z.string().max(80), fields: z.record(z.string().max(80), z.string().max(80)).optional() }).strict();
const binding = z.union([...contentBinding, z.object({ $state: z.string() }).strict(), entryBinding]);
/** node.setBinding's binding as the assistant is offered it: a property, an item field or UI state, never a collection entry's field. */
export const MODEL_BINDING = z
  .union([...contentBinding, z.object({ $state: z.string() }).strict()])
  .nullable()
  .describe(
    '{"$prop": name}, {"$prop": name, "field": objectField} for one field of an object property, or {"$item": field}; {"$state": name} (when, unless and variant only) reads the component\'s UI state. null unbinds, keeping the current default.'
  );
/**
 * node.setBinding's binding as a run limited to a collection's entry layout is offered it (#679): an element there may
 * also show the entry its page is for, by field.
 */
export const LAYOUT_BINDING = z
  .union([...contentBinding, z.object({ $state: z.string() }).strict(), entryBinding])
  .nullable()
  .describe(
    '{"$entry": field} shows the entry the page is for: "title", "slug", "externalId" (a synced entry\'s record ID in its source, empty for a local one), "excerpt", "publishedAt", "featuredImage", "categories", "terms.<grouping>" or "terms.<grouping>.links" (rich text: each term a link to its archive page) or "field.<name>" (a custom field, from read_project collections fields). A placed section\'s list showing a list field\'s rows may add "fields": { itemField: cell } naming the cell that fills each item field (left out: the cell of the same name). {"$item": field} inside a collection loop shows its row\'s entry; {"$prop": name} a placement\'s property; {"$state": name} (when, unless and variant only) UI state. null unbinds, keeping the current default.'
  );
/** What a button does when clicked in place of going somewhere (see `ButtonClickAction` in shared/types, #5392). */
export const CLICK_ACTION = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('copy'),
        text: z.string().max(2000).describe('The text it copies to the visitor’s clipboard, as written.')
      })
      .strict(),
    z
      .object({
        kind: z.literal('api'),
        route: z
          .string()
          .max(400)
          .describe(
            'One of the site’s own API endpoints it calls with a GET: a path under /api/ with no parameters, whose file exports GET, such as "/api/status".'
          )
      })
      .strict()
  ])
  .describe(
    'What clicking the button does in place of going somewhere: copy text, or call one of the site’s API endpoints (which needs the site built with its server). The button must have no link and no stateAction.'
  );
/** What a button does to its component's UI state (see `StateAction` in shared/types). */
const stateAction = z.discriminatedUnion('op', [
  z
    .object({
      state: z.string(),
      op: z.literal('set'),
      value: z.union([z.boolean(), z.string()]).describe('true or false for a yes/no state; one of the options of a choice.')
    })
    .strict(),
  z.object({ state: z.string(), op: z.literal('toggle') }).strict(),
  z
    .object({
      state: z.string(),
      op: z.literal('next'),
      wrap: z.boolean().optional().describe('After the last option, go back to the first.')
    })
    .strict(),
  z
    .object({
      state: z.string(),
      op: z.literal('prev'),
      wrap: z.boolean().optional().describe('Before the first option, go round to the last.')
    })
    .strict(),
  z
    .object({ state: z.string(), op: z.literal('select') })
    .strict()
    .describe("An item state only, on a button inside a repeat of its list: makes the button's own item the active one.")
]);
const conditionValue = z.union([z.string(), z.number(), z.boolean()]);
/** A UI state variable as a person or the AI declares it (component.setState, component.upsert); see normalizeUiState. */
const uiStateDecl = z.object({
  type: z.enum(['boolean', 'enum', 'item']),
  label: z.string().max(80).optional(),
  options: z
    .array(z.union([z.string(), z.object({ value: z.string(), label: z.string().optional() })]))
    .optional()
    .describe('enum only: 2 to 50 options, in the order next and prev step through.'),
  list: z.string().optional().describe('item only: the list property whose active item it holds.'),
  initial: z
    .union([z.boolean(), z.string(), z.number()])
    .optional()
    .describe(
      'What every placement starts with: true or false, one of the options, or (item) the position of the item, counting from 0. Defaults to false, the first option or the first item.'
    )
});
/** How a divider's shape is offered: the same words wherever one can be set. */
export const DIVIDER_SHAPE_TEXT =
  'How the divider is drawn: "line" (default) is a plain rule, which screen readers announce as a separator. The others are decorative rules inside content, drawn in the divider\'s text color (its "color" style) and hidden from screen readers: "wave" a fine wavy line, "angle" a fine zigzag line, "icon" a hairline either side of an icon. None is a full-width edge between two sections.';
const link = z.object({
  type: z.enum(['none', 'page', 'url', 'email', 'tel', 'anchor', 'document', 'collection', 'entry', 'feed', 'storefront', 'payment']),
  target: z
    .string()
    .describe(
      `Page ID for page links, https URL, email address, phone number, anchor ID, a document asset ID, a collection ID for a link to that collection's index (such as the blog's list of posts), an entry ID, "/rss.xml" for a feed link to the site's RSS feed, or, on a site connected to a Shopify store, "shop", "search", "cart", "products/<handle>" or "collections/<handle>" for a storefront link, or for a payment link the https:// checkout link from ${providerList()}.`
    ),
  anchor: z.string().optional(),
  query: z.string().optional(),
  fragment: z.string().optional(),
  open: z.literal(true).optional(),
  newTab: z.boolean().optional(),
  rel: z.array(z.enum(LINK_RELS)).optional().describe('url only: what the link says about the site it goes to (a paid link is sponsored).'),
  count: z
    .object({ event: z.string().max(LINK_EVENT_MAX).optional() })
    .strict()
    .optional()
    .describe(
      "url and document only: each click records one event in the site's analytics, named event, or the link's own words when event is left out. Leave count out to stop counting."
    ),
  price: z
    .string()
    .max(40)
    .optional()
    .describe(
      'payment only: what checkout costs, shown after the button\'s words ("USD 50", "From €120"). The provider decides what is charged.'
    )
});

/**
 * The nodes of a design built in one go (component.upsert): each has an ID of its own, which the design keeps, so
 * nodes can name each other (children, parts, variant rules) before any of them exists. A flat list, never nested:
 * a design of any depth fits the same shape.
 */
const DESIGN_NODE_ID = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
/** A literal value of a design node's field, or the property or list item field it shows. */
const bindable = <T extends z.ZodType>(literal: T) => z.union([...contentBinding, literal]);
/** What a design's condition reads: a property, a list item field, or the component's own UI state. */
const conditionRefs = [...contentBinding, z.object({ $state: z.string() }).strict()] as const;
const designCondition = z
  .union([
    ...conditionRefs,
    z.object({ ref: z.union(conditionRefs), eq: conditionValue }).strict(),
    z.object({ ref: z.union(conditionRefs), ne: conditionValue }).strict()
  ])
  .describe(
    'Shown only while the property, item field or UI state ({"$state": name}) is set (a yes/no state on), or compared with "eq" / "ne".'
  );
const designStyles = z
  .record(z.string(), z.unknown())
  .describe(
    'Style rules: { "paddingBlock": { "token": "space.lg" } } for every size, or by size and state: { "base": {...}, "desktop": {...}, "base:hover": {...} }.'
  );
/** How content a UI state shows comes into view (`stateEnter`, see engine/schema stateEnterProblem). */
export const STATE_ENTER_DESCRIPTION =
  'Content whose own condition reads a UI state (a tab’s panel, a disclosure’s content), below the root: "fade" fades it in, "lift" also lifts it a short way into place, each time a visitor’s click shows it; never on the first draw, in print or for a visitor who asks for reduced motion, and hiding it is at once.';
const STATE_ENTER_FIELD = z
  .enum(STATE_ENTERS as unknown as [string, ...string[]])
  .optional()
  .describe(STATE_ENTER_DESCRIPTION);
/** A native design node's own data-* attributes (#5390): only elements, text, images, buttons, icons and dividers. */
const DESIGN_DATA_ATTRIBUTES = z
  .record(z.string(), z.string())
  .optional()
  .describe('Literal data-* attributes, name to value ("" renders bare); see node.setContent dataAttributes.');
const DESIGN_NODE_BASE = {
  id: DESIGN_NODE_ID.describe(
    'The node\'s ID in the design, such as "title" or "card". Kept as it is, so a rebuild that names a node again keeps it.'
  ),
  name: z.string().max(60).optional().describe('Layer name.'),
  styles: designStyles.optional(),
  when: designCondition.optional(),
  unless: designCondition.optional().describe('Hidden while the property or item field is set, or while the comparison holds.'),
  anchor: z.string().max(62).optional()
};
/** A list or a slot renders no element of its own, so it takes no styles: the container around it lays it out. */
const { styles: _unstyled, ...DESIGN_STRUCTURAL_BASE } = DESIGN_NODE_BASE;
const DESIGN_CHILDREN = z.array(DESIGN_NODE_ID).max(200).optional().describe('IDs of the nodes inside it, in order.');
const DESIGN_NODE = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('element'),
      ...DESIGN_NODE_BASE,
      dataAttributes: DESIGN_DATA_ATTRIBUTES,
      tag: bindable(z.string())
        .optional()
        .describe('Element tag such as "section", "article", "ul" or "li", or a choice of them. Defaults to "div".'),
      children: DESIGN_CHILDREN,
      link: bindable(link).optional().describe('Makes the whole container one link (a card): nothing inside may be interactive.'),
      action: bindable(z.string()).optional(),
      ariaLabel: bindable(z.string()).optional(),
      collapseEmpty: z.boolean().optional().describe('Hidden when everything inside it is hidden.'),
      carousel: z.literal(true).optional(),
      interactionGroup: z
        .literal(true)
        .optional()
        .describe(
          'An interaction group (a card): hovering it, or focus inside it, shows the groupHover and groupFocus styles of the elements inside whose nearest group it is.'
        ),
      appear: z.string().optional(),
      appearFrom: z.string().optional().describe('A lift only: "below" (the default) rises into place, "above" comes down into it.'),
      appearDelay: z
        .number()
        .optional()
        .describe(
          'Its entrance waits 1 to 3 short steps before it starts, so a design brings its parts in one after another; 0 or left out: none.'
        ),
      overlay: z
        .enum(OVERLAY_MODES as unknown as [string, ...string[]])
        .optional()
        .describe(
          "A plain div whose one condition reads a yes/no UI state: shown over the page as a dialog or drawer while it holds, opened and closed by the state's buttons."
        ),
      stateEnter: STATE_ENTER_FIELD
    })
    .strict(),
  z
    .object({
      kind: z.literal('text'),
      ...DESIGN_NODE_BASE,
      dataAttributes: DESIGN_DATA_ATTRIBUTES,
      tag: bindable(z.string())
        .optional()
        .describe('Text tag such as "h2" or "p", or a choice of them. Defaults to "p"; rich text is always "div".'),
      text: bindable(z.union([z.string(), z.array(z.unknown())])),
      rich: z.boolean().optional().describe(`Rich text: paragraphs, lists and links. ${RICH_TEXT_VALUE}`),
      datetime: bindable(z.string()).optional(),
      link: bindable(link)
        .optional()
        .describe(
          'Plain text only: makes its words one link inside its own tag, so a heading stays a heading (`<h2><a>…</a></h2>`), as an entry title linked to its page.'
        ),
      appear: z
        .string()
        .optional()
        .describe(
          'A plain-text heading only, as it first scrolls into view: "words" brings its words in one after another; "lines" brings its lines up one after another, each rising out of its own line.'
        ),
      appearDelay: z
        .number()
        .optional()
        .describe(
          'Its entrance waits 1 to 3 short steps before it starts, so a design brings its parts in one after another; 0 or left out: none.'
        ),
      stateEnter: STATE_ENTER_FIELD
    })
    .strict(),
  z
    .object({
      kind: z.literal('image'),
      ...DESIGN_NODE_BASE,
      dataAttributes: DESIGN_DATA_ATTRIBUTES,
      image: bindable(z.record(z.string(), z.unknown())),
      fallbackAlt: bindable(z.string()).optional(),
      appear: z.string().optional(),
      appearDelay: z
        .number()
        .optional()
        .describe(
          'Its entrance waits 1 to 3 short steps before it starts, so a design brings its parts in one after another; 0 or left out: none.'
        )
    })
    .strict(),
  z
    .object({
      kind: z.literal('link'),
      ...DESIGN_NODE_BASE,
      dataAttributes: DESIGN_DATA_ATTRIBUTES,
      link: bindable(link),
      label: bindable(z.string()),
      appearance: bindable(z.string()).optional().describe('primary, secondary, text, light, link or plain. Defaults to primary.'),
      icon: bindable(z.string()).optional(),
      iconPosition: bindable(z.string()).optional(),
      ariaLabel: bindable(z.string()).optional(),
      stateAction: stateAction
        .optional()
        .describe("What clicking it does to the component's UI state; with no link it is a button that only does that."),
      clickAction: CLICK_ACTION.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('icon'),
      ...DESIGN_NODE_BASE,
      icon: bindable(z.string()),
      ariaLabel: bindable(z.string()).optional(),
      dataAttributes: DESIGN_DATA_ATTRIBUTES
    })
    .strict(),
  z
    .object({
      kind: z.literal('divider'),
      ...DESIGN_NODE_BASE,
      dataAttributes: DESIGN_DATA_ATTRIBUTES,
      shape: z.enum(DIVIDER_SHAPES).optional().describe(DIVIDER_SHAPE_TEXT),
      icon: z.string().optional().describe('Shape "icon" only: the icon between the hairlines.')
    })
    .strict(),
  z
    .object({
      kind: z.literal('repeat'),
      ...DESIGN_STRUCTURAL_BASE,
      list: z.string().describe('The list property shown once per item; nodes inside show item fields with {"$item": field}.'),
      children: DESIGN_CHILDREN,
      appearStagger: z.boolean().optional(),
      filter: z
        .object({ field: z.string(), when: z.string().optional() })
        .strict()
        .optional()
        .describe('Category pills above the items: field, a text or choice item field; when, the yes/no property turning them on.')
    })
    .strict(),
  z
    .object({
      kind: z.literal('slot'),
      ...DESIGN_STRUCTURAL_BASE,
      slot: z.string().describe('The declared slot whose content shows here.'),
      children: DESIGN_CHILDREN.describe('IDs of the nodes shown here instead while a placement leaves the slot empty, in order.')
    })
    .strict(),
  z
    .object({
      kind: z.literal('instance'),
      ...DESIGN_NODE_BASE,
      definitionId: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe('An installed component to place in the design, such as a project component of the site.'),
      componentId: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe('Or a theme component by componentId, installed with it as node.insert installs one.'),
      props: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Its property values by name, each a literal or the property ({"$prop"}) or list item field ({"$item"}) of this design it shows. Left out, a property starts at its default (or, on a rebuild, keeps what the placement holds).'
        ),
      variants: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'The option it shows on each of its variant axes, by axis. An axis left out uses its default (or, on a rebuild, keeps the option the placement shows).'
        ),
      overrides: z
        .record(z.string(), designStyles)
        .optional()
        .describe('Styles of its parts by part ID, as node.setStyle with partId sets them; a rebuild sets them over what it holds.')
    })
    .strict()
]);

/** Only files written by the importer, inside static/assets/. */
const ASSET_FILE = z
  .string()
  .regex(
    new RegExp(
      `^static/assets/[a-z0-9][a-z0-9-]*\\.(jpg|png|webp|gif|avif|svg|woff2?|${[...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS].join('|')})$`
    )
  );
/** A library file's new type: a picture, one of the document formats, a video format or an audio format. */
const RELINK_MIME = z
  .string()
  .regex(
    new RegExp(
      `^(image/[a-z0-9.+-]+|${[...Object.values(DOCUMENT_FORMATS), ...Object.values(VIDEO_FORMATS), ...Object.values(AUDIO_FORMATS)].map((f) => f.mime.replace(/[.+]/g, '\\$&')).join('|')})$`
    )
  );
/** How long a recording plays, in seconds (#1945). */
const AUDIO_DURATION = z.number().positive().finite();
/** A picture's responsive copies: each a width and an importer-named file, whose extension says its format. */
const ASSET_VARIANTS = z.array(
  z.object({ width: z.number().int().positive(), file: z.string().regex(/^static\/assets\/[a-z0-9][a-z0-9-]*\.(jpg|png|webp|avif)$/) })
);
/** A crop and turn of a library image (shared/image-edit.ts): a quarter turn clockwise, then a crop of whole pixels. */
const IMAGE_EDIT = z.object({
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  crop: z
    .object({
      x: z.number().int().nonnegative(),
      y: z.number().int().nonnegative(),
      width: z.number().int().positive(),
      height: z.number().int().positive()
    })
    .optional()
});

/** A collection's settings, as collection.create and collection.update take them (see shared/collections.ts). */
/** How a collection query is described to callers (see shared/collection-query.ts). */
const COLLECTION_QUERY_TEXT =
  '{ collectionId, where?, sort?, limit?, offset?, excludeCurrent? }: collectionId names the collection ("$current" in a collection\'s layout or archive layout is its own); where is a list of { field, op, value } clauses all entries must pass (op eq, ne, in, contains, gt, gte, lt, lte or exists; fields as bindings name them: title, publishedAt, terms.<grouping>, field.<name>...); sort a list of { field, direction? } ("entryOrder" is the editorial order); drafts are always left out.';

/** A form question's collection query as a closed shape: a misspelt key is refused rather than dropped (see shared/form-choice-sources.ts). */
const QUERY_SCALAR = z.union([z.string(), z.number(), z.boolean()]);
const CHOICE_QUERY = z
  .object({
    collectionId: z.string().min(1).describe('The collection whose entries become choices.'),
    where: z
      .array(
        z
          .object({
            field: z.string().min(1).describe('title, slug, publishedAt, terms.<grouping> (a term by name or ID), field.<name>...'),
            op: z.enum(QUERY_OPERATORS),
            value: z
              .union([QUERY_SCALAR, z.array(QUERY_SCALAR)])
              .optional()
              .describe('A list for in; true or false for exists (default true); one value for the rest. A date is YYYY-MM-DD.')
          })
          .strict()
      )
      .optional()
      .describe('Filters every entry must pass, such as { "field": "field.availability", "op": "eq", "value": "Open" }.'),
    sort: z
      .array(
        z
          .object({
            field: z.string().min(1).describe('A field, or "entryOrder" for the collection\'s own order.'),
            direction: z.enum(['asc', 'desc']).optional()
          })
          .strict()
      )
      .optional(),
    limit: z.number().int().min(0).optional(),
    offset: z.number().int().min(0).optional()
  })
  .strict();

/** A collection list's visitor browsing (see ListConnection.browse), beside its query and never part of it. */
const BROWSE_LIST = z
  .literal(true)
  .optional()
  .describe(
    "true lets visitors search, filter and sort the entries the list shows, with the controls the collection's browse setting offers (collection.update browse); left out, they cannot. It never changes which entries show."
  );

/** A collection list's empty-state message (see ListConnection.empty), beside its query and never part of it. */
const EMPTY_LIST = limited(TEXT_LIMITS.listEmpty)
  .optional()
  .describe(
    'Plain text visitors read in the list\'s place while its query finds no published entry, in the page\'s own language ("No tours match these filters."). Left out or blank, the list shows nothing then.'
  );

/** What a collection's entries are for search engines, as collection.create and collection.update (and define_collection) take it. */
export const COLLECTION_STRUCTURED_DATA = z
  .object({
    type: z.enum(ENTRY_STRUCTURED_TYPES).optional(),
    currency: z.string().max(8).optional(),
    byPublisher: z.boolean().optional(),
    fields: z
      .object(
        Object.fromEntries(
          MAPPED_TYPES.map((t) => [
            t,
            z
              .object(Object.fromEntries(ENTRY_TYPE_FACTS[t].map((f) => [f, z.string().max(80).optional()])))
              .strict()
              .optional()
          ])
        )
      )
      .strict()
      .optional()
  })
  .strict()
  .nullable()
  .optional()
  .describe(
    `What each entry's page is about for search engines and AI answer engines (JSON-LD): type is one of ${ENTRY_STRUCTURED_TYPES.join(', ')} (default: BlogPosting for posts, Article for another editorial collection, WebPage for a structured one, which claims no entity; CreativeWork suits portfolio works and case studies, and takes no fields or publisher role). The entity is named by the entry's title. fields names, for each type, the custom field (by name) each of its facts is read from: ${MAPPED_TYPES.map((t) => `${t} ${ENTRY_TYPE_FACTS[t].join('/')}`).join('; ')}. A price is a number or text field, availability an enum or text field holding a Schema.org availability (InStock, OutOfStock, PreOrder...), offerUrl a link or text field, startDate/endDate date or text fields, the rest text fields. currency is the three-letter code every price is in. byPublisher true says the entries are the site's publisher's own: it sells the products, provides the services and courses and organizes the events; only when the author says so, since a collection may list other people's. A Product needs a price and currency, a Service its service type, an Event its start and a venue or address, a LocalBusiness its address; until then only the web page is described. Replaces the whole setting; null removes it.`
  );

/** The facts a collection chooses for its records' cards, as collection.create and collection.update (and define_collection) take it. */
export const COLLECTION_CARD_FIELDS = z
  .array(z.string().min(1).max(40))
  .max(RECORD_CARD_FACTS)
  .nullable()
  .optional()
  .describe(
    `Records only: the single-line text, number, enum, date or reference fields its ready-made index cards show, in field order; a missing one is not replaced. [] shows none; null goes back to automatic (the first ${RECORD_CARD_FACTS} each record has), the default. Left out of an update, the choice stays.`
  );

/**
 * A collection's comments under its entries' pages (shared/comments.ts), as collection.create and collection.update take
 * them: checked whole against the provider's own settings, so a host of the author's own is an https origin and
 * nothing else.
 */
export const COLLECTION_COMMENTS = z
  .object({
    provider: z.string().min(1).max(40),
    enabled: z.boolean(),
    clickToLoad: z.boolean(),
    settings: z.record(z.string().max(40), z.string().max(2000))
  })
  .strict()
  .superRefine((v, ctx) => {
    const c = checkCollectionComments(v);
    if (!c.ok) ctx.addIssue({ code: 'custom', message: c.message, path: c.field ? c.field.split('.') : [] });
  })
  .nullable()
  .optional()
  .describe(
    "Comments under each entry's page: provider (a comment provider's ID), enabled, clickToLoad (visitors click to load them, so nothing of the provider loads before) and settings (the provider's settings by key; the address of the author's own copy of a provider is its https:// origin alone). Replaces the whole setting; null removes it."
  );

/** How the ready-made index layouts are described to callers (see shared/archive-presets.ts). */
export const ARCHIVE_PRESET_TEXT =
  "How its index and term archives lay out entries, in the site's styles. layout: standard (one column, wide picture on top), image-left, image-right, alternating (picture side switches), grid, masonry (uncropped pictures), featured (first entry large on the first page, then a grid; the default), full (whole posts; standard without entry text) or text (no pictures). columns: grid, masonry, featured. imageShape: layouts that crop pictures. show: what each entry shows. Replaces the whole choice; null goes back to the default.";

/** The ready-made layout of a collection's index, as collection.create and collection.update (and define_collection) take it. */
export const COLLECTION_ARCHIVE_PRESET = z
  .object({
    layout: z.enum(ARCHIVE_LAYOUTS),
    columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
    imageShape: z.enum(ARCHIVE_IMAGE_SHAPES).optional(),
    show: z
      .object(
        Object.fromEntries(ARCHIVE_SHOWN.map((part) => [part, z.boolean().optional()])) as Record<ArchiveShown, z.ZodOptional<z.ZodBoolean>>
      )
      .strict()
      .optional()
  })
  .strict()
  .nullable()
  .optional()
  .describe(
    `${ARCHIVE_PRESET_TEXT} Choosing a layout for an index with a layout of its own needs archiveTemplate: null in the same change.`
  );

/** How a collection's index and term archives order its entries (shared/archive-sort.ts), as collection changes take it. */
export const COLLECTION_ARCHIVE_SORT = z
  .object({ field: z.string().max(80), direction: z.enum(['asc', 'desc']) })
  .strict()
  .nullable()
  .optional()
  .describe(
    'The field its index and category and tag archives list its published entries by, whichever layout the index shows: title, publishedAt, or field.<name> of a string, number or date field, with direction "asc" (A to Z, smallest or earliest first) or "desc". Entries without a value go last; ties keep the collection\'s own order. A new or edited entry takes its place by its value. null goes back to the collection\'s own order (its manual order, else newest first).'
  );

/** Which entries a collection's index and archives list by a date field (shared/archive-sort.ts, #4227), as collection changes take it. */
export const COLLECTION_ARCHIVE_DATES = z
  .object({ field: z.string().max(80), show: z.enum(['upcoming', 'past']) })
  .strict()
  .nullable()
  .optional()
  .describe(
    'Which of its published entries its index, its later pages and its category, tag and author archives list, whichever layout the index shows: field.<name> of one of its date fields, with show "upcoming" (only entries dated today or later) or "past" (only entries dated before today); an entry with no date there is listed by neither, and a date with a time counts by its day. Page counts and which term archives exist follow it. Worked out on the day the website is generated: a published website keeps that day\'s lists until it is published again. Entries left out keep their own pages. null lists every published entry again.'
  );

const COLLECTION_SETTINGS = {
  name: z.string().min(1).max(80).optional(),
  kind: z
    .enum(['editorial', 'structured'])
    .optional()
    .describe(
      'What it holds: "editorial", dated articles such as blog posts (the default), or "structured", records such as team members, projects or events.'
    ),
  singularName: z
    .string()
    .max(80)
    .nullable()
    .optional()
    .describe('What one entry is called ("Team member" of "Team"). "" or null removes it.'),
  defaultAuthorId: AUTHOR_ID.nullable()
    .optional()
    .describe(
      "The ID of an author of the site's directory that each new entry made in the editor is credited to, unless it is given credits of its own. Entries it already has keep theirs. null removes it."
    ),
  hasBody: z
    .boolean()
    .optional()
    .describe(
      "Whether entries have text of their own. Default true. Turning it off needs every entry's text, and the layout's showing it, cleared first."
    ),
  pages: z
    .object({ detail: z.boolean(), archive: z.boolean() })
    .strict()
    .optional()
    .describe(
      'The pages the website has for it: one per entry (detail) and an index with category archives at its address (archive, which needs detail). Default both. Neither makes it data only: records other pages show, with no address of their own.'
    ),
  route: z
    .string()
    .max(1100)
    .optional()
    .describe(
      'Address prefix every entry\'s address starts with, such as "/blog/" or "/お知らせ/". At most three levels deep. With an archive, the collection owns this address too. A data-only collection needs none.'
    ),
  language: z
    .string()
    .max(20)
    .optional()
    .describe(
      'Language code such as "ar" its index, archives and entries are written in. "" (the default) uses the language of the translated Home its address is under (a collection at /ar/news/ under an Arabic Home at /ar/), else the site language.'
    ),
  linkTranslationTo: z
    .string()
    .nullable()
    .optional()
    .describe(
      'ID of this collection in another language: links them, joining any versions the other has, so each index names the others for search engines and the language switcher. Each version must be in its own language. null unlinks.'
    ),
  taxonomies: z
    .record(
      z.string(),
      z.object({
        label: z.string().min(1).max(60),
        terms: z
          .record(
            z.string(),
            z.object({
              label: z.string().min(1).max(80),
              seoTitle: limited(TEXT_LIMITS.seoTitle).optional(),
              description: limited(TEXT_LIMITS.pageDescription).optional(),
              noindex: z.boolean().optional(),
              wordpressSlug: z.string().min(1).max(700).optional()
            })
          )
          .optional(),
        wordpressTaxonomy: z
          .string()
          .regex(/^[a-z0-9_-]{1,32}$/)
          .optional()
          .describe('Key of the WordPress taxonomy an import filled it from. Left out, a grouping keeps the one it has.')
      })
    )
    .optional()
    .describe(
      'Every grouping, by stable ID ("categories", "tags"), each with its terms by stable ID. Replaces the whole set: a grouping or term left out is removed from every entry. A category\'s description is what its archive page tells search engines and link previews; a term given without one, or without seoTitle (its archive\'s search title), keeps the one it has, and without noindex keeps whether its archive may be listed (true asks search engines not to list a term\'s archive).'
    ),
  fields: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional()
    .describe(
      'Every custom field, by camelCase name: { type, label, default?, ... } with type string, number, boolean, enum (options), image, link, richtext, date (YYYY-MM-DD), reference (collection: the ID of the collection whose entries it names; multiple: true for a list of them), gallery (an ordered list of library photos, default []) or audio (an entry\'s recording, which the RSS feed carries as its enclosure; default { url: "" }). Replaces the whole set: a field left out is removed from every entry.'
    ),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "How many entries each page of the collection's index and category archives lists, in the collection's order (later pages at page/2/, page/3/...). Default 10."
    ),
  rss: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Whether its published entries are listed in the website's RSS feed (rss.xml). Default: as its kind says, editorial yes and structured no. null goes back to that default."
    ),
  rssContent: z
    .enum(['summary', 'full'])
    .nullable()
    .optional()
    .describe(
      'What each entry\'s item in the RSS feeds carries: "summary" (its one-line summary, the default) or "full" (the whole article as HTML in <content:encoded>, with full addresses for its links and pictures, besides the summary). null goes back to the default.'
    ),
  termArchives: z
    .boolean()
    .optional()
    .describe(
      "Whether each category and tag with a published entry gets an archive page under the collection's address, at category/<term ID>/ or tag/<term ID>/. Default true."
    ),
  authorArchives: z
    .boolean()
    .optional()
    .describe(
      "Whether each author of the site's directory credited on a published entry gets an archive page under the collection's address, at author/<author slug>/. Default: true for an editorial collection, false for a structured one."
    ),
  archiveTemplate: z
    .union([z.object({ rootIds: z.array(z.string()), nodes: z.record(z.string(), z.unknown()) }), z.literal('start'), z.null()])
    .optional()
    .describe(
      'The layout of its archive pages, in place of the ready-made cards: a tree of sections and elements whose collection loop over { "$archive": true } shows the page\'s entries. "start" begins one (a list of linked titles and excerpts); null goes back to the ready-made cards.'
    ),
  archivePreset: COLLECTION_ARCHIVE_PRESET,
  seoTitle: limited(TEXT_LIMITS.seoTitle)
    .optional()
    .describe('The search title of the collection\'s index, used as written. "" restores the default.'),
  description: limited(TEXT_LIMITS.pageDescription)
    .optional()
    .describe(
      'What the collection\'s index tells search engines and link previews. "" removes it: the index then uses the site\'s description, else a sentence naming the collection.'
    ),
  browse: z
    .object({
      search: z.boolean().optional(),
      filters: z.array(z.string().max(80)).max(MAX_BROWSE_KEYS).optional(),
      sort: z.array(z.string().max(80)).max(MAX_BROWSE_KEYS).optional()
    })
    .strict()
    .nullable()
    .optional()
    .describe(
      "Controls every page of its index gives visitors, working in their browser over every published entry (with the ready-made cards, or in its own design's loops over the page's entries): search (its titles and excerpts, the facts a record's ready-made card shows, and the options of its choice filters), filters (terms.<grouping> or field.<name> of an enum, reference, boolean or number field: pick terms, options or the entries named, yes or no, or a number range) and sort (title, publishedAt, or field.<name> of a string, number or date field: both directions each). Replaces the whole setting; null removes it."
    ),
  archiveSort: COLLECTION_ARCHIVE_SORT,
  archiveDates: COLLECTION_ARCHIVE_DATES,
  structuredData: COLLECTION_STRUCTURED_DATA,
  cardFields: COLLECTION_CARD_FIELDS,
  layoutFields: z
    .array(z.string().min(1).max(80))
    .max(30)
    .optional()
    .describe(
      "Records only: the custom fields its entry pages' starting layout shows, by name, in place of every field; the rest are kept for the editor alone, off its pages. On an update, only while its layout is still the starting one nobody has edited, which it then makes again; a layout made so no longer follows later field changes. Set cardFields too so its index cards leave the rest out."
    ),
  comments: COLLECTION_COMMENTS
};

/**
 * A change to what a page is for search engines (shared/page-structured-data.ts), as page.update takes it. The bounds
 * here only keep the text sane: each fact's own check (its length counted in characters, after spaces are closed up)
 * decides what is saved, so nothing it takes is refused first.
 */
const loose = (limit: number) => z.string().max(limit * 2 + 40);
const structuredDataPatch = (described: boolean) => {
  /** The fact's own words are left out where the tool's description already lists the facts. */
  const note = <T extends z.ZodType>(schema: T, text: string): T => (described ? schema.describe(text) : schema);
  return z
    .object({
      type: note(
        z.enum(PAGE_STRUCTURED_TYPES),
        'What the page is. "WebPage" removes the type and its facts; another type drops the facts of the one before.'
      ).optional(),
      serviceType: note(loose(STRUCTURED_LIMITS.text), 'Service: what kind of service, e.g. "Pottery classes".').optional(),
      areaServed: note(loose(STRUCTURED_LIMITS.text), 'Service: where it is offered, e.g. "Cape Town".').optional(),
      price: note(loose(STRUCTURED_LIMITS.price), 'Product or Event tickets: a number, e.g. "129.50" ("0" is free).').optional(),
      currency: note(loose(3), 'Product or Event tickets: ISO 4217 code, e.g. "ZAR".').optional(),
      availability: note(z.enum(['', ...PRODUCT_AVAILABILITY] as const), 'Product or Event tickets.').optional(),
      offerUrl: note(loose(STRUCTURED_LIMITS.url), 'Product or Event tickets: where to buy it (https://…).').optional(),
      startDate: note(loose(25), 'Event: YYYY-MM-DD, or YYYY-MM-DDThh:mm with an optional +hh:mm offset.').optional(),
      endDate: note(loose(25), 'Event: as startDate.').optional(),
      venue: note(loose(STRUCTURED_LIMITS.text), "Event: the venue's name.").optional(),
      address: note(loose(STRUCTURED_LIMITS.address), "Event: the venue's address on one line.").optional()
    })
    .strict();
};
export const STRUCTURED_DATA_PATCH = structuredDataPatch(true);
/** The same patch without a description for each fact, for tools whose description lists them. */
export const STRUCTURED_DATA_PATCH_BRIEF = structuredDataPatch(false);

const CANONICAL_DESCRIPTION =
  'The full address (https://…) search engines are told is the original, when it is published elsewhere first. "" uses its own public URL.';

/** One entry's own type for search engines, as entry.create and entry.update (and upsert_collection_entry) take it. */
export const ENTRY_STRUCTURED_TYPE = z
  .enum(ENTRY_STRUCTURED_TYPES)
  .nullable()
  .optional()
  .describe(
    "What this entry's page is about for search engines, where it differs from its collection's type (one service among products); a type's facts, where it has any, are read from that type's fields in the collection's structuredData. null goes back to the collection's type."
  );

/** An entry's details, as entry.create and entry.update take them. */
const ENTRY_FIELDS = {
  slug: z
    .string()
    .max(400)
    .optional()
    .describe(
      'The last part of its address: lowercase letters, numbers and hyphens, in any script ("spring-sale", "春のセール"). Defaults to a slug of the title, numbered when taken.'
    ),
  publishedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Publication date, YYYY-MM-DD; a past date backdates it. Defaults to today.'),
  updatedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .describe('When it was last revised, YYYY-MM-DD. null removes it.'),
  draft: z
    .boolean()
    .optional()
    .describe('true keeps it out of the website while it stays in the project; false publishes it. New entries are drafts.'),
  publishAt: z
    .string()
    .refine((v) => instantMs(v) !== undefined, 'An ISO 8601 time with its offset, such as 2027-03-01T09:00:00+10:00.')
    .nullable()
    .optional()
    .describe(
      'Schedules it: when it goes on the website, an ISO 8601 time with its offset from UTC ("2027-03-01T09:00:00+10:00"). Until then an entry out of drafts is left out of the website as a draft is, and the next publish after it includes it. A draft keeps it for when it comes out of drafts. null: as soon as it is out of drafts. Apart from publishedAt, the date it shows.'
    ),
  authors: ENTRY_AUTHORS.nullable()
    .optional()
    .describe(
      "Who it is credited to, in order: each an author of the site's directory ({ authorId }) or a name written out for this entry alone ({ credit }, one line). null credits no one; a new entry given none is credited to its collection's default author, if it has one."
    ),
  excerpt: z.string().max(320).nullable().optional(),
  featuredImage: z.string().nullable().optional().describe("A library image's asset ID; null removes it."),
  featuredImageAlt: limited(TEXT_LIMITS.imageAlt)
    .nullable()
    .optional()
    .describe(
      'What the featured image shows, for people who cannot see it, on one line. null or "" goes back to the library\'s suggested alt text for the picture. A different featured image given without it starts with none.'
    ),
  featuredImageDecorative: z
    .boolean()
    .optional()
    .describe(
      'true: the featured image says nothing a visitor needs, so it is published with an empty description (alt="") rather than the library\'s; its own description is kept for when it is turned off. false turns it off. A different featured image starts without it.'
    ),
  terms: z
    .record(z.string(), z.array(z.string()).max(50))
    .optional()
    .describe("Term IDs by taxonomy ID. Each taxonomy given replaces that taxonomy's terms; others stay."),
  values: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Custom field values by field name. Each field given is set; null goes back to the field\'s default; others stay. A date is "YYYY-MM-DD" or ""; a reference is an entry ID ("" for none), or a list of them; a gallery is every photo in order, each { id?, image: assetId or { assetId, alt }, caption? } (a photo sent with its id keeps it; [] for none); a recording is { assetId } of a library recording or { url } of an https:// one ({ url: "" } for none).'
    ),
  body: z
    .unknown()
    .optional()
    .describe(`The entry's text. ${RICH_TEXT_VALUE} Links may also go to another entry: [label](entry:en_…) or its address.`),
  seoTitle: limited(TEXT_LIMITS.seoTitle)
    .optional()
    .describe('The browser title and link-preview title, used as written. "" goes back to the entry\'s title and the site name.'),
  description: limited(TEXT_LIMITS.pageDescription)
    .optional()
    .describe('What search engines and link previews show. "" goes back to the excerpt, else the site description.'),
  socialTitle: limited(TEXT_LIMITS.seoTitle)
    .optional()
    .describe('The title link previews show, when it should differ from the search title. "" goes back to that.'),
  socialDescription: limited(TEXT_LIMITS.pageDescription)
    .optional()
    .describe('The description link previews show, when it should differ from the search description. "" goes back to that.'),
  socialImage: z
    .string()
    .nullable()
    .optional()
    .describe(
      "A library image's asset ID to share it with; null goes back to its card picture (its featured image, else a record's first filled image field), else the site's sharing image."
    ),
  canonical: z.string().max(CANONICAL_URL_MAX).optional().describe(CANONICAL_DESCRIPTION),
  noindex: z.boolean().optional().describe('true asks search engines not to list it and leaves it out of the sitemap; it stays published.'),
  nofollow: z.boolean().optional().describe("true asks search engines not to follow its page's links. Independent of noindex."),
  searchHidden: z.boolean().optional().describe("Leave it out of the site's own Site search results. Independent of noindex."),
  structuredType: ENTRY_STRUCTURED_TYPE,
  linkTranslationTo: z
    .string()
    .nullable()
    .optional()
    .describe(
      'ID of this entry in another language (an entry of a collection in that language): links them, joining any versions the other has, so each page names the others for search engines and the language switcher. Each version must be in its own language. null unlinks.'
    )
};

/** The address the source had a post at on the website, its own there or one kept working for it (EntryImport.address). */
const ENTRY_IMPORTED_ADDRESS = z
  .string()
  .min(2)
  .max(2000)
  .regex(/^\/[^A-Z]*\/$/, 'a lowercased address')
  .optional();

/** Where an import made an entry from (see EntryImport). */
const ENTRY_IMPORTED = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('wordpress'),
      site: z.string().min(1).max(400),
      postId: z.string().regex(/^\d{1,20}$/),
      address: ENTRY_IMPORTED_ADDRESS
    }),
    z.object({
      kind: z.literal('markdown'),
      folder: z.string().regex(/^[0-9a-f]{24}$/),
      file: z.string().min(1).max(1000).refine(isImportedFile, 'a relative path in the folder'),
      address: ENTRY_IMPORTED_ADDRESS
    }),
    z.object({
      kind: z.literal('webflow'),
      collection: z.string().regex(WEBFLOW_ID_RE),
      item: z.string().regex(WEBFLOW_ID_RE),
      locale: z.string().regex(WEBFLOW_ID_RE).optional(),
      address: ENTRY_IMPORTED_ADDRESS
    })
  ])
  .optional()
  .describe('Internal: the WordPress post, Markdown file or Webflow CMS item an import made it from.');

/** The longest address a redirect takes: a route four levels deep, every byte of it percent-encoded as a browser copies it. */
export const REDIRECT_PATH_MAX = 2000;

/** Where a redirect sends visitors: exactly one of these. */
const REDIRECT_TARGET = {
  pageId: z.string().optional().describe('A page, by ID: the redirect follows it to wherever it moves.'),
  entryId: z.string().optional().describe('A collection entry (a post), by ID: the redirect follows it to wherever it moves.'),
  assetId: z
    .string()
    .optional()
    .describe(
      'A document in Assets (a PDF, say), by ID: visitors get its file, whichever one it has then, and the website ships it. Always sent as temporary (302).'
    ),
  to: z
    .string()
    .max(REDIRECT_PATH_MAX)
    .optional()
    .describe(
      'Another address of the site, as a route ("/services/", or "/" for Home): whatever has it then. Or "/rss.xml", the site\u2019s RSS feed, while the site has it (a public URL and a published post in its feed). Or the address of a document in Assets now ("/assets/fees-1a2b3c4d.pdf"), kept as that document. It may end in a query and a section ("/pricing/?term=annual", "/docs/#sign-in"). Or another site\u2019s full https:// address ("https://shop.example.com/"), for a store or booking page that moved elsewhere.'
    )
};

/**
 * The search engine verification codes a site.update sets or removes (shared/site-verification.ts): the code, or the
 * whole <meta> tag the service gives, of which only the code is kept.
 */
const SITE_VERIFICATION_PATCH = z
  .object(
    Object.fromEntries(VERIFICATION_SERVICES.map((s) => [s.id, z.string().max(VERIFICATION_INPUT_MAX).optional()])) as Record<
      (typeof VERIFICATION_SERVICES)[number]['id'],
      z.ZodOptional<z.ZodString>
    >
  )
  .strict()
  .describe('Google and Bing verification: the code or its <meta> tag. No Developer mode; "" removes one.');

/** What component.createCode's properties take, and how each type reaches the code. */
export const CODE_PROPERTIES_HELP =
  'Property schema: { propName: { type, label, default } }. Types: string, richtext, number, boolean, enum (options), link, image, video, icon, choices, list (itemLabel, fields), table (default { columns, rows }). required: true marks a value the component cannot render without: neither its default nor any placement may leave it empty. A richtext property or list field reaches the code as one string per paragraph or list item with **bold** and *italic*, unless it declares codeForm: "blocks", which passes structured blocks to render with <RichText value={...} /> imported from "../runtime/RichText.svelte" (links, lists and headings included). A property may have rules: [{ effect: "show" | "hide" | "required", when: { prop, equals } or { axis, equals } }], which show its Content field only while one show rule holds, hide it while a hide rule holds, or require it while a required rule holds, testing a choice or yes/no property’s value or a variant axis’s option; and a boolean, enum or number property conditionalDefaults: [{ when, value }], the first that holds being the default a placement without its own value shows.';
/** How code draws a table property (#3444, #3453): left out of a focused run's component.createCode, which has no room for it. */
export const CODE_TABLE_HELP = ` ${TABLE_CODE_CONTRACT}`;

/** The variant options a part variable or a handle belongs to (VariantMatch). */
const VARIANT_MATCH = z
  .record(z.string(), z.array(z.string()).min(1))
  .optional()
  .describe('The variant options it belongs to, by axis. Left out: every one.');
/** A part variable as component.setPartVariable declares it; what it may hold is shared/part-variables.ts's to say. */
const PART_VARIABLE = z
  .object({
    css: z.string().max(60).describe('The CSS custom property its <style> sets and reads: --copy-share.'),
    kind: z.literal('number'),
    label: z.string().min(1).max(60),
    description: z.string().max(300).optional(),
    min: z.number(),
    max: z.number(),
    step: z.number().optional().describe('1 when left out.'),
    default: z.number().describe('What its <style> sets.'),
    presets: z
      .array(z.object({ value: z.number(), label: z.string().min(1).max(60) }).strict())
      .max(12)
      .optional(),
    variants: VARIANT_MATCH
  })
  .strict();
/** The canvas handle bound to that variable: its part and variable are the operation's own. */
const VARIABLE_HANDLE = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('split'),
      label: z.string().min(1).max(60),
      between: z.array(z.string()).length(2).describe('The two parts side by side; the value is the first one’s shares.'),
      of: z.number().int().describe('How many shares they divide, 2 to 24.'),
      sizing: z
        .enum(['tracks', 'space'])
        .describe(
          'tracks: the part is a grid and the first covers round(tracks × value / of) tracks. space: they share the row after its gap.'
        ),
      variants: VARIANT_MATCH
    })
    .strict(),
  z
    .object({
      kind: z.literal('edge'),
      label: z.string().min(1).max(60),
      edgePart: z.string().optional().describe('The part whose side is dragged, when not partId.'),
      edge: z.enum(['top', 'bottom', 'left', 'right']),
      grows: z.enum(['up', 'down', 'left', 'right']).describe('The way a drag across that side makes the value larger.'),
      variants: VARIANT_MATCH
    })
    .strict()
]);
const CLEAR_VALUES = z
  .boolean()
  .optional()
  .describe(
    'true drops the values placements set that the change leaves no place for. Without it such a change is refused, naming them: ask the user first.'
  );

/**
 * Most edits use just one or two operations. Enumerate their names without constructing the schemas,
 * then keep each one on its first use. A caller asking for the whole union still gets every schema.
 */
function operationSchemas<T extends Record<string, () => z.ZodObject>>(factories: T) {
  const schemas = {} as { readonly [K in keyof T]: ReturnType<T[K]> };
  for (const [key, make] of Object.entries(factories)) {
    Object.defineProperty(schemas, key, {
      enumerable: true,
      configurable: true,
      get() {
        const value = make();
        Object.defineProperty(schemas, key, { value, enumerable: true, configurable: false });
        return value;
      }
    });
  }
  return schemas;
}

export const OPERATION_SCHEMAS = operationSchemas({
  'page.create': () =>
    z
      .object({
        type: z.literal('page.create'),
        pageId: z
          .string()
          .regex(/^pg_[a-z0-9]{4,32}$/)
          .optional()
          .describe('Internal: lets one batch create a page and fill it. Not offered to the model.'),
        title: z.string().min(1).max(80),
        route: z
          .string()
          .optional()
          .describe(
            'Static route such as "/services/" or "/お問い合わせ/": lowercase letters, numbers and hyphens, in any script. Defaults to a slug of the title. "/services/design/" is a child page of "/services/".'
          ),
        afterPageId: z.string().optional(),
        layoutId: z
          .string()
          .max(80)
          .optional()
          .describe(
            "One of the theme's page layouts (read_project section pageLayouts), placed on the new page: its sections with the theme's sample text to replace. Omitted: an empty page."
          ),
        layoutTheme: z.string().max(40).optional().describe("The installed theme the layout comes from, when not the site's own."),
        addToNavigation: z
          .boolean()
          .optional()
          .describe(
            "Also add a link to the new page to the shared header navigation (a child page's link goes under its parent's) and, for a page at the top level, to the end of the shared footer's links, unless addToFooter says otherwise. A menu with no links yet takes Home's link first. Each menu takes it while it has room; the result says which did (addedToNavigation, addedToFooter)."
          ),
        addToFooter: z
          .boolean()
          .optional()
          .describe(
            "Whether the new page's link joins the shared footer's links, apart from the header menu: true without addToNavigation for a footer-only page (a privacy policy, terms), false with it to keep the page out of the footer. Omitted: as addToNavigation. A page inside another never joins the footer."
          ),
        footerColumn: z
          .string()
          .max(40)
          .optional()
          .describe(
            'The footer column the new page\'s link goes in: a value of the "column" field of the footer\'s links ("2"). Omitted: the first. Only for a link that joins the footer.'
          ),
        draft: z
          .boolean()
          .optional()
          .describe(
            'true makes the new page a draft: editable and previewed, but left out of the exported website. An old address kept working at its route keeps sending visitors on until it is published.'
          ),
        language: z
          .string()
          .max(20)
          .optional()
          .describe(
            'The language the page is written in ("es"), as page.update language; its menu links go to that language\'s own header and footer. Omitted: the site\'s.'
          ),
        liveAddress: z
          .literal(true)
          .optional()
          .describe(
            'Internal: a posts import brought the page from a website where its route was already live, so the route keeps working once the page moves. Not offered to the model.'
          )
      })
      .strict(),
  'page.update': () =>
    z
      .object({
        type: z.literal('page.update'),
        pageId: z.string(),
        title: limited(TEXT_LIMITS.pageTitle).min(1).optional(),
        route: z
          .string()
          .optional()
          .describe('Child pages move with it. Old addresses the website was exported with keep working; others are not kept.'),
        navLabel: limited(TEXT_LIMITS.navLabel).optional(),
        seoTitle: limited(TEXT_LIMITS.seoTitle).optional(),
        description: limited(TEXT_LIMITS.pageDescription).optional(),
        socialTitle: limited(TEXT_LIMITS.seoTitle)
          .optional()
          .describe('The title link previews show, when it should differ from the search title. "" goes back to that.'),
        socialDescription: limited(TEXT_LIMITS.pageDescription)
          .optional()
          .describe('The description link previews show, when it should differ from the search description. "" goes back to that.'),
        noindex: z.boolean().optional(),
        nofollow: z.boolean().optional().describe("true asks search engines not to follow the page's links. Independent of noindex."),
        searchHidden: z.boolean().optional().describe("Leave the page out of the site's own Site search results. Independent of noindex."),
        draft: z
          .boolean()
          .optional()
          .describe(
            'true keeps the page as a draft: still editable and previewed, but left out of the exported website. false publishes it. The Home page cannot be a draft.'
          ),
        linksTo: z
          .string()
          .optional()
          .describe(
            'Internal, with draft: true: the published page that links to this one now open instead, apart from those on drafts and in synced entries (#6928). A section is kept only where that page has it. Editor-only, not offered to the model.'
          ),
        dropMenuItems: z
          .literal(true)
          .optional()
          .describe(
            "Internal, with draft: true: the page's own header and footer menu items are taken out, as deleting it takes them out. Editor-only, not offered to the model."
          ),
        showHeader: z
          .boolean()
          .optional()
          .describe("Whether this page shows the site's shared header. Only this page changes; the footer setting is separate."),
        showFooter: z
          .boolean()
          .optional()
          .describe("Whether this page shows the site's shared footer. Only this page changes; the header setting is separate."),
        passwordProtected: z
          .boolean()
          .optional()
          .describe(
            "true: visitors must give the site's password to see this page (not Home), and it is left out of search engines, the sitemap, feeds and site search. Only a Node.js server export checks it. The author sets the password in Site visibility. false: public."
          ),
        preferStaticHtml: z
          .union([z.boolean(), z.literal('auto')])
          .optional()
          .describe(
            "By default ('auto') the website loads SvelteKit's scripts only when needed, keeping the site's entrance effects. true also skips site-wide entrances when possible. false always loads the scripts. The site's own head code loads either way."
          ),
        socialImage: z.string().nullable().optional().describe('Asset ID of the social sharing image; null uses the site image.'),
        canonical: z.string().max(CANONICAL_URL_MAX).optional().describe(CANONICAL_DESCRIPTION),
        updatedAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional()
          .describe('When its content was last revised, YYYY-MM-DD, for the sitemap. null removes it.'),
        language: z
          .string()
          .max(20)
          .optional()
          .describe('Language code such as "fr", when not the site language. "" uses the site language.'),
        linkTranslationTo: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Page ID of this page in another language: links them, joining any versions the other has. Each version needs its own language. null unlinks.'
          ),
        translationUpToDate: z
          .literal(true)
          .optional()
          .describe(
            'Only once the author has checked this page against the newer changes of its versions in other languages: marks it up to date, clearing its translation review.'
          ),
        structuredData: STRUCTURED_DATA_PATCH.optional().describe(
          'What the page is for search engines: one of the publisher\'s own services, products or events, with its facts. Only from facts the author gave or the page shows, never invented. Only the fields given change; "" clears one.'
        ),
        importedFrom: z
          .string()
          .regex(/^pg_wp[0-9a-f]{24}$/)
          .optional()
          .describe('Internal: the WordPress page, or plain website page, a posts import filled this page with.'),
        liveAddress: z
          .literal(true)
          .optional()
          .describe(
            'Internal: a posts import filled the page from a website where its route was already live, so the route keeps working once the page moves. Not offered to the model.'
          )
      })
      .strict(),
  'page.duplicate': () =>
    z.object({
      type: z.literal('page.duplicate'),
      pageId: z.string(),
      title: z.string().optional(),
      draft: z.boolean().optional(),
      translation: z
        .object({
          language: z.string().describe('The language code the copy is in, such as "es" or "fr-CA".'),
          route: z
            .string()
            .optional()
            .describe('The copy’s address. Defaults to the page’s place in that language’s part of the site (translationAddress).')
        })
        .strict()
        .optional()
        .describe(
          'Internal: the copy is the page’s version in another language (#4164), linked to it as a translation, at its own address, in one step. Editor-only, not offered to the model.'
        )
    }),
  'page.reorder': () => z.object({ type: z.literal('page.reorder'), pageIds: z.array(z.string()) }),
  'page.remove': () =>
    z.object({
      type: z.literal('page.remove'),
      pageId: z.string(),
      replacementPageId: z
        .string()
        .optional()
        .describe(
          'Links to the removed page are pointed here, and old addresses that send visitors to it. Required when other content links to it. Cards for the page in page lists are removed with it, not pointed here.'
        ),
      sectionReplacements: z
        .array(
          z.object({
            from: z.string().describe('A section ID on the removed page that links jump to.'),
            to: z.string().describe('The section ID on the replacement page they jump to instead, or "" for the top of the page.')
          })
        )
        .optional()
        .describe(
          'Where links to sections of the removed page go when the replacement page has no section with that ID. A section the replacement page also has is always kept; any other goes to the top of the replacement page unless chosen here.'
        ),
      newHome: z
        .literal(true)
        .optional()
        .describe(
          'Home page only, instead of replacementPageId: leaves a new, empty, published Home page at "/" in its place. Every link and kept old address of the removed page opens the top of the new Home; no other page moves.'
        ),
      sectionsToTop: z
        .literal(true)
        .optional()
        .describe(
          'With replacementPageId: every link to a section of the removed page opens the top of the replacement page, even where the replacement has a section with the same ID. Used when several pages are removed in one batch, where later removals can change the sections the replacement shows. Not with sectionReplacements.'
        ),
      retireOldAddresses: z
        .literal(true)
        .optional()
        .describe(
          'Stop keeping the old addresses that send visitors to the removed page (redirects to it, and those leading to them): they show the not-found page. Without it they go to replacementPageId or the new Home, and the removal is refused while it has any and neither is given.'
        ),
      keepAddress: z
        .literal(true)
        .optional()
        .describe(
          'With replacementPageId, for a page other than Home: the removed page’s own address, which the website was exported with, sends visitors to the replacement page instead of showing the not-found page.'
        )
    }),
  'page.setHeaderMenu': () =>
    z
      .object({
        type: z.literal('page.setHeaderMenu'),
        pageId: z.string(),
        inMenu: z
          .boolean()
          .describe(
            "true adds a link to the page to the header menu its language shows, where a new page's link goes (at the end, under its parent's link, or in page order when the menu follows it); false takes the page's link out of it. Links under it stay in the menu. The footer and other languages' menus are not changed."
          )
      })
      .describe('Add a page to the header menu, or take it out. The page is never deleted.'),
  'page.setHome': () =>
    z.object({
      type: z.literal('page.setHome'),
      pageId: z.string(),
      keepOldAddress: z
        .boolean()
        .optional()
        .describe(
          'The page moves to "/". Unless false, its old address keeps working (once the website was exported with it) and sends visitors there, so old links and bookmarks still reach it. The previous Home page moves to a new address of its own.'
        )
    }),

  'node.insert': () =>
    z.object({
      type: z.literal('node.insert'),
      newNodeId: z
        .string()
        .regex(/^n_[a-z0-9]{4,32}$/)
        .optional()
        .describe('Internal: lets one batch insert a node and fill it. Not offered to the model.'),
      startStyles: z
        .record(z.string(), z.record(z.string(), STYLE_VALUE))
        .optional()
        .describe(
          "Internal: a basic element's styles beyond its own as Insert makes it (a column layout's grid and cells), by size and state, part of how it starts rather than changes. Not offered to the model."
        ),
      samplePrices: SAMPLE_PRICES_ARG,
      owner,
      parentId: z
        .string()
        .nullable()
        .optional()
        .describe(
          'Parent element or instance node. Omit or null to insert a top-level section on a page; a component definition has one top-level element, so insert inside it.'
        ),
      slot: z.string().optional().describe('Slot name when inserting into a component instance slot (e.g. "content").'),
      index: z.number().int().min(0).optional().describe('Position among siblings. Defaults to the end.'),
      componentId: z
        .string()
        .optional()
        .describe('Catalog component ID such as "features.grid": the site theme\'s, unless packId names another installed theme.'),
      packId: z
        .string()
        .min(1)
        .max(40)
        .optional()
        .describe(
          "With componentId only: the installed theme whose component to place, when not the site's own. Installed into the project on first use and reused after; it renders with the site's tokens and fonts."
        ),
      definitionId: z.string().optional().describe('An installed project component definition ID.'),
      primitive: z
        .enum([
          'container',
          'stack',
          'row',
          'grid',
          'heading',
          'paragraph',
          'richtext',
          'image',
          'button',
          'icon',
          'divider',
          'badge',
          'figure',
          'carousel',
          'expandable',
          'slot',
          'repeat'
        ])
        .optional()
        .describe(
          '"badge" is a compact pill label (an eyebrow) with an optional leading icon; "figure" is an image with a caption beneath it; "carousel" a list of three empty slides; "expandable" a disclosure: a title and an empty body.'
        ),
      bind: z
        .string()
        .optional()
        .describe('Component definitions only: the list property a "repeat" repeats, or the declared slot a "slot" renders.'),
      query: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          `A "repeat" anywhere: the collection loop's query, which it repeats once for each entry it finds. ${COLLECTION_QUERY_TEXT}`
        ),
      archive: z
        .literal(true)
        .optional()
        .describe('A "repeat" in a collection\'s archive layout: repeat once for each entry the archive page shown lists.'),
      entryList: z
        .string()
        .optional()
        .describe(
          'A "repeat" in a collection\'s layout: the list field of the entry shown ("field.<name>") whose rows it repeats, or "authors" for each author it credits (rows of name, role, bio, avatar and url); its elements show each row\'s fields with { "$item": field }.'
        ),
      props: z.record(z.string(), z.unknown()).optional().describe('Initial property values for a component.'),
      variant: z.string().optional().describe('One variant option, found on whichever axis has it.'),
      variants: z
        .record(z.string(), z.string())
        .optional()
        .describe('Options by axis, e.g. { "tone": "inverse", "layout": "two-columns" }.'),
      text: z
        .string()
        .optional()
        .describe(
          'Initial text for heading, paragraph, button or badge primitives, a figure\'s caption ("" leaves the caption out), or an expandable\'s title.'
        ),
      shape: z.enum(DIVIDER_SHAPES).optional().describe(`Divider only. ${DIVIDER_SHAPE_TEXT}`),
      icon: z.string().optional().describe('A badge\'s leading icon, or the icon of a divider of shape "icon", by name.')
    }),
  'pattern.insert': () =>
    z
      .object({
        type: z.literal('pattern.insert'),
        owner,
        parentId: z
          .string()
          .nullable()
          .optional()
          .describe('Parent element or instance node. Omit or null for top-level sections of a page.'),
        slot: z.string().optional(),
        index: z.number().int().min(0).optional().describe('Position among siblings. Defaults to the end.'),
        patternId: z
          .string()
          .max(80)
          .describe("One of the theme's patterns: ready-arranged, filled sections (read_project section patterns)."),
        packId: z.string().max(40).optional().describe("The installed theme the pattern comes from, when not the site's own.")
      })
      .describe("Insert one of a theme's patterns: one or more sections arranged and filled for a purpose, as ordinary editable content."),
  'theme.applyVariation': () =>
    z
      .object({
        type: z.literal('theme.applyVariation'),
        variationId: z
          .string()
          .max(80)
          .nullable()
          .describe(
            "One of the theme's style variations (read_project section styleVariations): a ready-made set of colors, fonts and spacing for the same design. null: the theme's own look."
          )
      })
      .describe(
        "Apply one of the theme's style variations to the site's styles, or (variationId null) go back to the theme's own look. The site's own overrides of the tokens any variation sets are replaced; its other overrides are kept."
      ),
  'node.remove': () => z.object({ type: z.literal('node.remove'), owner, nodeId: z.string() }),
  'node.removeKeepContent': () =>
    z
      .object({
        type: z.literal('node.removeKeepContent'),
        owner,
        nodeId: z.string().describe('A container, or a placed component with slots, that holds content.')
      })
      .describe(
        "Delete a container or a placed component (a two-column layout, say) but keep what it holds: its children, or the content of its slots in the order its component declares them, take its place with their IDs, styles and anchors. The node goes with its own styles, properties, anchor and link. A slot that held it must take that content. On a page's top level, sections stay sections and each run of other content goes into a new Section. Not for a component's own root, a list repeat, or the shared header or footer."
      ),
  'node.move': () =>
    z.object({
      type: z.literal('node.move'),
      owner,
      nodeId: z.string(),
      parentId: z.string().nullable().optional(),
      slot: z.string().optional(),
      index: z.number().int().min(0)
    }),
  'node.wrap': () =>
    z
      .object({
        type: z.literal('node.wrap'),
        owner,
        nodeIds: z
          .array(z.string())
          .min(1)
          .max(200)
          .describe(
            'The elements to wrap: side by side in one list (the same parent, or the same slot of a component), with nothing between them.'
          ),
        primitive: z
          .enum(['stack', 'row', 'grid'])
          .describe('The new container: "stack" (one above another), "row" (side by side) or "grid".')
      })
      .describe(
        "Wrap elements where they are in a new Stack, Row or Grid: it takes their place and holds them, in their order. Not for sections at the top of a page, or a component's own root."
      ),
  'node.unwrap': () =>
    z
      .object({
        type: z.literal('node.unwrap'),
        owner,
        nodeIds: z
          .array(z.string())
          .min(1)
          .max(200)
          .describe('Plain containers (a Stack, Row, Grid or Container) side by side in one list.')
      })
      .describe(
        'Ungroup containers: what each one holds takes its place, in order, and the container goes with its own layout and styles. Not for a container that links, shows under a condition, carries an anchor, an accessible name or data attributes, or has a tag other than div.'
      ),
  'node.duplicate': () =>
    z.object({
      type: z.literal('node.duplicate'),
      owner,
      nodeId: z.string(),
      newNodeId: z
        .string()
        .regex(/^n_[a-z0-9]{4,32}$/)
        .optional()
        .describe(
          'Internal: names the copy, so the editor can show it on the canvas and select it before the save lands. Not offered to the model.'
        ),
      index: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          'Internal: where in the same list the copy goes (by default right after the original), so the editor can duplicate several layers as one group. Not offered to the model.'
        )
    }),
  'node.copy': () =>
    z
      .object({
        type: z.literal('node.copy'),
        owner,
        nodeId: z.string().describe('The node to copy, in `owner`.'),
        toOwner: owner.describe('Document the copy goes into: another page, or the same one.'),
        parentId: z
          .string()
          .nullable()
          .optional()
          .describe('Parent element or instance in `toOwner`. Omit or null for a top-level section of a page.'),
        slot: z.string().optional(),
        index: z.number().int().min(0).optional().describe('Position among siblings. Defaults to the end.')
      })
      .describe('Copy a section or element (with everything inside it) to a position in any page. The copy gets new IDs.'),
  // The editor's Paste: places what Copy captured in the open session, even if the original has since changed.
  'node.paste': () =>
    z.object({
      type: z.literal('node.paste'),
      clipboardId: z.string(),
      toOwner: owner,
      parentId: z.string().nullable().optional(),
      slot: z.string().optional(),
      index: z.number().int().min(0).optional()
    }),
  'node.rename': () => z.object({ type: z.literal('node.rename'), owner, nodeId: z.string(), name: z.string().max(60) }),
  // Editor only (#2404): lock a section or element of a page or the shared header or footer against every other change,
  // or unlock it. The one change a locked node, or one inside it, takes.
  'node.setLocked': () => z.object({ type: z.literal('node.setLocked'), owner, nodeId: z.string(), locked: z.boolean() }),
  'node.setStyle': () =>
    z.object({
      type: z.literal('node.setStyle'),
      owner,
      nodeId: z
        .string()
        .describe(
          'The node to style. A list (repeat) or a slot renders no element of its own and takes no styles: style the container around it, or an element inside it.'
        ),
      partId: z.string().optional().describe('For component instances: the public part to style. Defaults to "root".'),
      itemId: z
        .string()
        .optional()
        .describe(
          'For a repeated part (one card of a grid, one plan, one testimonial): style only the list item with this stable ID, leaving its siblings on the shared style. Needs partId. Omit to style every item.'
        ),
      variant: z.string().optional().describe('Component definitions only: set the rule for this variant option.'),
      axis: z.string().optional().describe('The variant axis, when the option ID is on several.'),
      scope,
      state: styleState.optional(),
      property: z
        .string()
        .describe(
          'Style property ID, e.g. paddingBlock, background, textStyle, gap, columns, or a variable the part declares (var:<id>, a number).'
        ),
      value: styleValue
        .nullable()
        .describe(
          'Literal value or {"token": "space.lg"}. color and background also take a color token at part strength, {"token": "color.surface", "alpha": 0.7} for 70%, for a see-through surface (with backdropBlur, frosted glass); a plain {"token"} sets it back to full strength. filter takes {"layers": [...]} applied in order, each {"kind", "amount"}: blur a length ("4px"); brightness, contrast, saturate, grayscale and sepia a number where 1 is 100%; hue-rotate degrees; or {"kind": "drop-shadow", "x", "y", "blur", "color"}, whose color may be a site color\'s variable such as "var(--so-color-text)". "hidden": true keeps a layer without applying it, and {"layers": []} turns off a filter set elsewhere; a state\'s list replaces the resting one. transform takes {"transforms": [...]} applied in order, each {"kind": "move", "scale", "rotate" or "skew", "x", "y", "z" (not skew)} as CSS text (lengths, factors, angles, or a calc() or var()), with an optional "perspective" written first; "hidden": true keeps a layer unapplied. transformOrigin and perspectiveOrigin take "X% Y%". mixBlendMode takes a CSS blend mode. Text and links take textShadow {"shadows": [{"x", "y", "blur", "color"}]}, the first on top; textDecorationLine ("underline", "overline", "line-through", several space-separated, or "none") with textDecorationStyle, textDecorationThickness, textDecorationColor and textDecorationSkipInk; whiteSpace, wordBreak and overflowWrap; and truncate "ellipsis" to cut one line off with "…". clipPath (images and boxes, at rest) masks it to a shape in percentages, such as "circle(closest-side at 50% 50%)", "inset(0% round 50% 50% 0% 0%)" or "polygon(0% 0%, 100% 0%, 100% 85%, 0% 100%)"; "none" turns off one set elsewhere. top, right, bottom and left each take one length or "auto", which frees a side set elsewhere: pinning sets the other sides to auto. cursor takes a CSS cursor keyword; pointerEvents "none" lets clicks and hovers pass through it. An outline is outlineStyle, outlineWidth, outlineOffset and outlineColor; it draws once it has a style. objectPosition also takes a focal point "X% Y%" (each 0 to 100). backgroundImage (containers and sections) takes background layers, the top one first: {"layers": [{"type": "color", "color": "rgba(0, 0, 0, 0.55)"}, {"type": "image", "assetId": "..."}]}. An image layer names a library image, with optional "size" ("cover", "contain" or "tile": its own size, for a pattern or grain), "tileSize" (one tile\'s width in whole CSS pixels, only used by "tile"), "position" ("50% 30%", the focus a crop keeps), "repeat" ("repeat", "repeat-x", "repeat-y" or "no-repeat"; a tile repeats and a cropped or whole picture doesn\'t unless told) and "attachment" ("fixed" stays put as the page scrolls). A gradient layer is {"type": "gradient", "gradient": "linear-gradient(to bottom, transparent, rgba(0, 0, 0, 0.6))"} (linear, radial or conic, repeating- too) and a color layer {"type": "color", "color": "..."}; either may follow a site color, such as "color-mix(in srgb, var(--so-color-background) 75%, transparent)", and a color or gradient over a picture keeps text on it readable. Any layer may take "origin" and "clip" ("border-box", "padding-box" or "content-box"). {"layers": []} turns off layers set elsewhere. backgroundClip cuts the background to "border-box", "padding-box", "content-box" or "text": with a gradient background, "text" makes a gradient headline. gridTemplate takes a preset or column sizes such as "16rem 1fr 14rem" or "repeat(auto-fit, minmax(18rem, 1fr))"; rowSpan 1 to 6. gridTemplateAreas names a grid\'s regions (\'"a a" "b c"\', "." empty); a child takes one with gridArea. columnCount ("auto" or "1" to "12") and columnWidth flow a layout "block" box\'s content down text columns, with columnGap between and a line from columnRuleStyle, columnRuleWidth and columnRuleColor; multicolSpan "all" runs a heading inside across them. On a grid, gridAutoFlow "dense" fills holes with later items, and gridAutoRows takes row sizes used in turn such as "minmax(12rem, auto)" or "1fr"; gridTemplateRows sizes its first rows ("auto 1fr auto") and gridAutoColumns the columns past gridTemplate. In a managed component\'s design (owner kind "component"), an element\'s own or option rule may follow one of the component\'s site style properties (type "token") instead: {"$prop": name}, where the property picks a group the style takes (color for color and background, space for padding, margins and gaps, radius, shadow, border, font), so each placement\'s choice paints it. null removes the override.'
        )
    }),
  'node.setStylePresets': () =>
    z
      .object({
        type: z.literal('node.setStylePresets'),
        owner,
        nodeId: z.string(),
        presetIds: z.array(presetId).max(8).describe('The whole list, weakest first; [] unlinks all.')
      })
      .describe(
        "Link style presets to an element of a page, the shared header or footer, or a layout. A later preset wins over an earlier one, and the element's own styles over all."
      ),
  'node.resetStyles': () =>
    z.object({
      type: z.literal('node.resetStyles'),
      owner,
      nodeId: z
        .string()
        .describe(
          'The element to reset. An element (not a component placement) goes back to the styles it started with: a basic element as inserted, starter content as it came; anything set since goes.'
        ),
      partId: z.string().optional(),
      itemId: z
        .string()
        .optional()
        .describe(
          "Reset only this repeated item's own styles for the part, so it shows the shared style again. Needs partId. Without it the shared part styles are reset and item styles stay."
        ),
      variant: z.string().optional(),
      axis: z.string().optional(),
      scope: scope.optional().describe('Reset only this size, its states included.'),
      state: styleState.optional().describe('Reset only this state, at scope or every size.')
    }),
  'node.setHoverPreset': () =>
    z.object({
      type: z.literal('node.setHoverPreset'),
      owner,
      nodeId: z.string(),
      partId: z.string().optional(),
      itemId: z.string().optional(),
      scope: scope.optional().describe('Defaults to "base".'),
      preset: z.enum(HOVER_PRESETS),
      on: z.boolean()
    }),
  'node.setScrollMotion': () =>
    z
      .object({
        type: z.literal('node.setScrollMotion'),
        owner: z
          .object({ kind: z.enum(['page', 'component']), id: z.string().describe('Page ID, or component definition ID.') })
          .strict()
          .describe('The page, or the component design, the container is in.'),
        nodeId: z.string(),
        motion: z
          .union([
            z
              .object({
                preset: z.enum(TRAVELLING_SCROLL_MOTIONS),
                distance: z
                  .number()
                  .int()
                  .min(SCROLL_MOTION_DISTANCE.min)
                  .max(SCROLL_MOTION_DISTANCE.max)
                  .describe(
                    `How far from its place it starts, in pixels (${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}): below it for rise; to the right for slide-left and to the left for slide-right (mirrored on a right-to-left page).`
                  ),
                start: z.number().int().min(0).max(100).describe('Where in its entry into view the motion starts, as a percentage.'),
                end: z
                  .number()
                  .int()
                  .min(0)
                  .max(100)
                  .describe('Where in its entry it has moved into place, as a percentage, more than start.')
              })
              .strict(),
            z
              .object({
                preset: z
                  .enum(STILL_SCROLL_MOTIONS)
                  .describe('fade: in from transparent. scale: grows from 92% of its size. Neither takes a distance.'),
                start: z.number().int().min(0).max(100).describe('Where in its entry into view the motion starts, as a percentage.'),
                end: z.number().int().min(0).max(100).describe('Where in its entry it has finished, as a percentage, more than start.')
              })
              .strict()
          ])
          .refine((m) => m.start < m.end, { message: 'A scroll motion starts before it ends: start must be less than end.', path: ['end'] })
          .nullable()
          .describe('null clears it.')
      })
      .strict()
      .describe(
        "Make a container move into place as it scrolls into view, following the scroll both ways: rise (up from below), slide-left or slide-right (sideways), fade (in from transparent) or scale (grows gently), or clear it with null. Any preset on a container reached from a page's top level through containers; only rise, fade or scale on one inside a list, a slot's content or a component's design (never the design's outer root). Never on one with an entrance (appear)."
      ),
  'node.setContent': () =>
    z.object({
      type: z.literal('node.setContent'),
      owner,
      nodeId: z.string(),
      field: z
        .enum([
          'text',
          'image',
          'link',
          'label',
          'appearance',
          'icon',
          'iconPosition',
          'ariaLabel',
          'tag',
          'action',
          'anchor',
          'collapseEmpty',
          'appear',
          'appearFrom',
          'appearDelay',
          'appearStagger',
          'overlay',
          'stateEnter',
          'webmcpToolName',
          'webmcpToolDescription',
          'shape',
          'interactionGroup',
          'carousel',
          'clickAction',
          'dataAttributes'
        ])
        .describe(
          '"dataAttributes" (any element but lists, slots and placements): its data-* attributes as {name: value}, replacing all; "" renders bare, null clears. Lower-case names, one line each; data-so-*, data-appear* and other names the site uses are refused. "shape" (dividers): "line", "angle", "wave" or "icon"; "icon" on a divider of shape "icon" picks its icon. "webmcpToolName" / "webmcpToolDescription" (contact and signup form placements): the name and description AI agents in visitors\' browsers know the form by while the site has WebMCP on; "" or null goes back to the default. "interactionGroup" (containers): true makes it an interaction group (a card), whose hover or inner focus shows the groupHover and groupFocus styles of the elements inside it; false turns it off. "carousel" (a container whose tag is "ul" and that is not itself a link): true makes the list a carousel, which scrolls sideways a slide at a time with Previous and Next buttons; false turns it off. "clickAction" (buttons, on a page or in a component\'s design): what clicking it does in place of going somewhere: {"kind":"copy","text":"..."} copies the text, as written (at most 2000 characters), to the visitor\'s clipboard; {"kind":"api","route":"/api/..."} calls one of the site\'s own API endpoints (a path under /api/ with no parameters, whose file exports GET) with a GET and says whether it answered. The button must go nowhere (its link set to type "none", not bound) and change no UI state; null clears it. An API action works only on a site published with its server. "collapseEmpty" (containers in a component design, in an archive, in an entry layout outside a collection loop, or on a page inside or holding a collection list): true hides it when all children are hidden. "overlay" (a plain div in a definition whose one condition reads a yes/no UI state): "dialog", "drawer-start", "drawer-end" or "drawer-bottom" shows it over the page while that condition holds, opened and closed by the state\'s buttons; null shows it in its place again. "stateEnter" (a container or text in a definition whose own condition reads a UI state, such as a tab\'s panel or a disclosure\'s content): "fade" or "lift", how it comes into view each time a visitor\'s click shows it (never on the first draw or for reduced motion); null shows it at once again. "tag" must fit where the node sits: li in ul/ol, dt/dd in dl, figcaption in figure, summary in details, only inline content in a p or span. "appear": a section or container enters as "fade", "lift" or "scale-subtle", and a plain-text heading (h1 to h6) as "words" (its words rise in one after another) or "lines" (its lines rise one after another, each out of its own line); null clears, "none" turns a design\'s off. An image enters as "settle" (fades in, easing to its size in its frame) or "reveal" (uncovers from its bottom edge; "reveal-top", "reveal-left", "reveal-right" from that edge; append "-settle" to any reveal to also ease), or null. "appearFrom" (sections and containers): "below" or "above", which way a lift travels; null follows the design\'s (else below). "appearDelay" (anything with an entrance): 0 to 3 short steps its entrance waits, added to a staggered item\'s own step, so a design brings its parts in one after another; null follows the design\'s (else none). "appearStagger" (repeats): true staggers item entrances.'
        ),
      value: z.unknown().describe(RICH_TEXT_VALUE)
    }),
  'node.setBinding': () =>
    z.object({
      type: z.literal('node.setBinding'),
      owner,
      nodeId: z.string(),
      field: z
        .enum([
          'text',
          'image',
          'fallbackAlt',
          'link',
          'label',
          'appearance',
          'icon',
          'iconPosition',
          'ariaLabel',
          'datetime',
          'tag',
          'action',
          'when',
          'unless',
          'list',
          'prop',
          'variant'
        ])
        .describe(
          '"datetime" (plain text only): a YYYY-MM-DD date (or YYYY-MM-DDTHH:MM date and time) text property the text states, rendered as a <time> element.'
        ),
      prop: z.string().optional().describe('For field "prop": the nested instance property to bind.'),
      axis: z.string().optional().describe('For field "variant": the nested instance variant axis to bind to an enum property.'),
      binding: binding
        .nullable()
        .describe(
          '{"$prop": name}, {"$prop": name, "field": objectField} for one field of an object property, or {"$item": field}; {"$state": name} (when, unless and variant only) reads the component\'s UI state; {"$entry": field} (a collection\'s layout template only) reads the entry it is shown for, with "fields": { itemField: cell } on a list property showing a list field\'s rows. null unbinds, keeping the current default.'
        ),
      eq: conditionValue
        .optional()
        .describe('For "when"/"unless": render when the bound value equals this (or, for unless, when it does not).'),
      ne: conditionValue
        .optional()
        .describe('For "when"/"unless": render when the bound value differs from this (or, for unless, when it does not).')
    }),
  'node.setRepeatSource': () =>
    z
      .object({
        type: z.literal('node.setRepeatSource'),
        owner,
        nodeId: z
          .string()
          .describe(
            "A collection loop (a repeat over a query or over an archive page's entries), or a repeat over a list field of the entry a collection's layout shows."
          ),
        source: z
          .union([
            z
              .object({ $query: z.record(z.string(), z.unknown()).describe(COLLECTION_QUERY_TEXT), browse: BROWSE_LIST, empty: EMPTY_LIST })
              .strict(),
            z.object({ $archive: z.literal(true) }).strict(),
            z.object({ $entry: z.string().describe('"field.<name>": a list field of the collection.') }).strict()
          ])
          .describe(
            "What it repeats: a query's entries, (in a collection's archive layout) the entries of the archive page shown, or (in a collection's layout) the rows of a list field of the entry shown."
          )
      })
      .describe('Change what a collection loop or a repeated list field repeats, keeping what each row shows.'),
  'node.setStateAction': () =>
    z
      .object({
        type: z.literal('node.setStateAction'),
        owner,
        nodeId: z.string().describe('A button in a component definition.'),
        action: stateAction
          .nullable()
          .describe('What clicking the button does to the UI state; null removes it. The button keeps its link.')
      })
      .describe(
        "Make a button in a component's design change the component's UI state: set it, toggle it, or step to the next or previous option."
      ),
  'instance.setProp': () =>
    z.object({
      type: z.literal('instance.setProp'),
      owner,
      nodeId: z.string().describe('Instance node ID.'),
      prop: z.string(),
      itemId: z.string().optional().describe('For list properties: the stable item ID to edit.'),
      field: z
        .string()
        .optional()
        .describe('For list properties: the item field to set. For object properties: the one field to set, keeping the others.'),
      value: z
        .unknown()
        .describe(
          `${RICH_TEXT_VALUE} For choices: the whole set in order, { label } for a new choice and the saved { id, label, value } for one kept or renamed. ${TABLE_VALUE}`
        ),
      samplePrices: SAMPLE_PRICES_ARG
    }),
  'instance.resetProp': () =>
    z
      .object({
        type: z.literal('instance.resetProp'),
        owner,
        nodeId: z.string().describe('Instance node ID.'),
        prop: z.string().describe('A property the placement set a value of its own for. Not a list: a placement keeps its own items.')
      })
      .describe(
        "Drop a placement's own value for one property, so it shows the component's default again and follows that default when it changes."
      ),
  'instance.setListSource': () =>
    z
      .object({
        type: z.literal('instance.setListSource'),
        owner,
        nodeId: z.string().describe('Instance node ID.'),
        prop: z.string().describe('The list property to connect.'),
        source: z
          .object({
            query: z.record(z.string(), z.unknown()).describe(COLLECTION_QUERY_TEXT),
            fields: z
              .record(z.string(), z.string())
              .describe(
                'Which entry field fills each item field, by item field name: "title", "excerpt", "publishedAt", "featuredImage", "categories", "terms.<grouping>", "field.<name>", "id", "slug" or "entryLink" (a link to the entry\'s page). Every field an item needs must be filled; others left out show their default.'
              ),
            browse: BROWSE_LIST,
            empty: EMPTY_LIST
          })
          .strict()
          .nullable()
          .describe('null disconnects it: the placement shows its own items again, as it kept them.')
      })
      .describe(
        "Show a collection's entries in a placed section's list (a Team grid's people from a Team collection), each entry one item, instead of the items it holds itself."
      ),
  'instance.setChoiceSource': () =>
    z
      .object({
        type: z.literal('instance.setChoiceSource'),
        owner,
        nodeId: z.string().describe('Contact form instance node ID.'),
        itemId: z
          .string()
          .describe(
            'The ID of the question (an item of its "fields" list) whose choices to set: a dropdown ("select") or single choice ("choice").'
          ),
        source: z
          .object({
            query: CHOICE_QUERY.optional().describe(
              "Which entries become choices, in the collection's order unless it sorts them. Drafts are always left out. Needed to connect a question; left out, a connected one keeps its query."
            ),
            labelField: z
              .string()
              .optional()
              .describe(
                'The entry field each choice shows and is sent as: "title" (the default), "slug" or "field.<name>" of a text, choice, number or date field. Left out, a connected question keeps its own.'
              ),
            extras: z
              .array(
                z.union([z.string(), z.object({ id: z.string().optional(), label: z.string(), value: z.string().optional() }).strict()])
              )
              .optional()
              .describe(
                'The question\'s own choices, offered after the entries, such as ["Help me choose"]. Send the saved ones with their ids, so earlier answers keep their values. Left out: the ones it has stay.'
              )
          })
          .strict()
          .nullable()
          .describe('null disconnects it: the question offers its own choices again, as it kept them.')
      })
      .describe(
        "Make one contact form question offer a collection's entries as its choices (a Workshop dropdown listing the Workshops collection's open entries), worked out each time the site is generated, so adding, renaming or filtering out an entry changes the form with it."
      ),
  'instance.listInsert': () =>
    z.object({
      type: z.literal('instance.listInsert'),
      owner,
      nodeId: z.string(),
      prop: z.string(),
      index: z.number().int().min(0).optional(),
      item: z.record(z.string(), z.unknown()).optional()
    }),
  'instance.listRemove': () =>
    z.object({
      type: z.literal('instance.listRemove'),
      owner,
      nodeId: z.string(),
      prop: z.string(),
      itemId: z.string()
    }),
  'instance.listMove': () =>
    z.object({
      type: z.literal('instance.listMove'),
      owner,
      nodeId: z.string(),
      prop: z.string(),
      itemId: z.string(),
      index: z.number().int().min(0)
    }),
  'instance.editTable': () =>
    z
      .object({
        type: z.literal('instance.editTable'),
        owner,
        nodeId: z.string().describe('Instance node ID.'),
        prop: z.string().describe('The table property.'),
        ...TABLE_EDIT_FIELDS
      })
      .describe(
        'Change one cell, row or column of a table property by its ID, or add many rows at once (importRows). Other cells stay where they are. Replace a whole table with instance.setProp.'
      ),
  'instance.setVariant': () =>
    z.object({
      type: z.literal('instance.setVariant'),
      owner,
      nodeId: z.string(),
      variant: z.string().describe('The option to show. Other axes keep their current choice.'),
      axis: z.string().optional().describe('The variant axis (e.g. "tone", "layout"), when the option ID is on several.')
    }),
  'instance.swapComponent': () =>
    z
      .object({
        type: z.literal('instance.swapComponent'),
        owner,
        nodeId: z.string().describe('The placed component to change.'),
        componentId: z.string().optional().describe('The catalog component to change it to, such as "hero.split".'),
        definitionId: z.string().optional().describe('Or the project component definition ID to change it to.'),
        allowDrops: z
          .boolean()
          .optional()
          .describe(
            'Let go of content the new design has no place for, as the Inspector does once the author confirms its preview. Without it, such a change is refused and the refusal names that content.'
          )
      })
      .describe(
        'Change a placed component to another design where it is, keeping its content: text, links, images and list items carry over to properties of the same name or meaning (heading/title, lead/body, items/cards/plans), and its anchor, styles and options the new design also has (such as tone) stay.'
      ),

  'token.set': () =>
    z.object({
      type: z.literal('token.set'),
      tokenId: z.string(),
      value: z
        .unknown()
        .nullable()
        .describe(
          'New value; { "token": "group.name" } to follow another style of the same kind (not for text styles); or null to go back to the theme default (theme styles only). A text style takes any of its metrics to change, the rest kept: family, size, lineHeight, weight, tracking, transform, and features (OpenType features as a font-feature-settings value such as \'"tnum" 1, "smcp" 1, "liga" 0\') and variations (variable font axes beside weight as a font-variation-settings value such as \'"opsz" 32, "wdth" 90\'), each null for the font\'s own.'
        ),
      scheme: z
        .literal('dark')
        .optional()
        .describe(
          'Colors only, on a site with a dark palette (token.setColorScheme): sets the color in the dark palette instead of the light one. null there makes it show its light color again.'
        )
    }),
  'token.setColorScheme': () =>
    z
      .object({
        type: z.literal('token.setColorScheme'),
        mode: z
          .enum(['single', 'system', 'toggle'])
          .describe(
            '"single": one palette. "system": a dark palette beside it, shown when the visitor\'s device asks for dark. "toggle": that, plus a Light/Dark switch in the shared header that the browser remembers.'
          ),
        regenerate: z
          .boolean()
          .optional()
          .describe(
            'Make the dark palette afresh from the light one, replacing its colors. It is made automatically the first time it is turned on.'
          ),
        lightFromDark: z
          .boolean()
          .optional()
          .describe(
            'For a site whose colors are dark (its page background is): keep its colors as they are as the dark palette, and make a light palette from them to take their place as the light colors, replacing the theme colors\' light values. Not with regenerate or "single".'
          )
      })
      .describe('Choose whether the website has a dark palette for visitors. Edit its colors with token.set and scheme "dark".'),
  'token.setMotion': () =>
    z
      .object({
        type: z.literal('token.setMotion'),
        motion: z
          .object({
            entrance: z
              .enum(['none', ...APPEAR_PRESETS] as ['none', ...AppearPreset[]])
              .describe(
                'The entrance the top-level sections of every page and collection layout take when neither the section nor its design chooses one. "none": no entrance. The shared header and footer, and anything nested, never take it.'
              ),
            speed: z
              .enum(MOTION_SPEEDS as [MotionSpeed, ...MotionSpeed[]])
              .describe('How quickly entrances play: "brisk", "standard" (the presets\' own timing) or "leisurely".'),
            pageTransition: z
              .enum(PAGE_TRANSITIONS as [PageTransition, ...PageTransition[]])
              .optional()
              .describe(
                'How one page gives way to the next as a visitor follows a link: "none" (at once, the default) or "cross-fade" (a short fade). Back and Forward, links within a page and visitors who ask for reduced motion always change at once.'
              )
          })
          .strict()
          .nullable()
          .describe(
            "The site's own motion style, or null to remove it, so the site follows its theme's default motion style again (none when the theme declares none)."
          )
      })
      .describe(
        'Set or remove the site\'s motion style: one entrance for the top-level sections of its pages and collection layouts, and one speed for every entrance. A section\'s own entrance (node.setContent field "appear", "none" included) and its design\'s come first.'
      ),
  'token.setFontDisplay': () =>
    z
      .object({
        type: z.literal('token.setFontDisplay'),
        family: z
          .string()
          .min(1)
          .max(80)
          .describe(
            "A web font family the site has: one of its theme's fonts or a font imported into the project, by its CSS family name."
          ),
        display: z
          .enum(FONT_DISPLAYS as [FontDisplay, ...FontDisplay[]])
          .nullable()
          .describe(
            'How its text shows while its file loads (CSS font-display): "swap" (the default; fallback text at once, then the font), "optional" (the font only if it is ready almost at once), "fallback" (a brief wait, then the fallback unless the font comes soon), "block" (hidden for up to about three seconds) or "auto" (the browser decides). null: back to swap.'
          )
      })
      .describe(
        "Choose how one of the site's web font families loads for visitors: the CSS font-display of every @font-face rule of that family."
      ),
  'token.setElementDefault': () =>
    z
      .object({
        type: z.literal('token.setElementDefault'),
        tag: z
          .enum(ELEMENT_DEFAULT_TAGS as [ElementDefaultTag, ...ElementDefaultTag[]])
          .describe('The element: a heading level (h1 to h6), paragraphs (p), text links (a) or buttons (button).'),
        patch: z
          .object({
            textStyle: z
              .object({ token: z.string().min(1).max(120) })
              .strict()
              .nullable()
              .optional()
              .describe(
                "Headings and paragraphs: the text style their words are set in, a link to one of the site's text styles. null: the theme's own."
              ),
            color: z
              .object({ token: z.string().min(1).max(120) })
              .strict()
              .nullable()
              .optional()
              .describe("Headings, paragraphs and links: their color, a link to one of the site's colors. null: the theme's own."),
            underline: z
              .enum(LINK_UNDERLINES as [LinkUnderline, ...LinkUnderline[]])
              .nullable()
              .optional()
              .describe('Links: "always" underlined, or only under the pointer and keyboard focus ("hover"). null: the theme\'s own.'),
            focus: z
              .literal('strong')
              .nullable()
              .optional()
              .describe('Links and buttons: a stronger keyboard focus ring ("strong"). null: the theme\'s own.')
          })
          .strict()
          .nullable()
          .describe(
            "The fields to change, each a new value or null for the theme's own; null instead of an object: every field back to the theme's own."
          )
      })
      .describe(
        "Change the site's default style for one kind of element: what its headings, paragraphs, text links and buttons look like wherever an element's own styles say nothing else."
      ),
  'token.resetAll': () =>
    z
      .object({ type: z.literal('token.resetAll') })
      .describe(
        "Put every theme style back to its theme value in one step, leaving any style variation applied before. A dark palette that has been made is made afresh from the restored light colors, replacing all of its colors. Your own styles keep their light values. The site's own motion style is removed, so it follows its theme's again, and so are its default styles for headings, paragraphs, links and buttons."
      ),
  'token.create': () =>
    z.object({
      type: z.literal('token.create'),
      group: z.enum(['color', 'font', 'text', 'space', 'container', 'radius', 'shadow', 'border']),
      label: z.string().min(1).max(60),
      value: z.unknown(),
      description: z.string().max(200).optional()
    }),
  'token.rename': () =>
    z.object({
      type: z.literal('token.rename'),
      tokenId: z.string(),
      label: z.string().min(1).max(60),
      description: z.string().max(200).optional()
    }),
  'token.remove': () =>
    z.object({
      type: z.literal('token.remove'),
      tokenId: z.string(),
      replacementTokenId: z.string().optional().describe('Uses are pointed here.'),
      detach: z.boolean().optional().describe('Uses keep the current value as a literal.')
    }),
  'token.replace': () => z.object({ type: z.literal('token.replace'), tokenId: z.string(), withTokenId: z.string() }),
  'token.applyPreset': () =>
    z
      .object({
        type: z.literal('token.applyPreset'),
        styles: z
          .unknown()
          .describe('Site styles saved to the personal library, or read from a design tokens file (shared/style-preset.ts PresetStyles).'),
        update: z
          .record(z.string().max(120), z.string().max(120))
          .optional()
          .describe(
            "The site's own styles to update in place, by the ID `styles` has for each: only one an earlier design tokens file brought from the same place in it. The rest are added."
          )
      })
      .describe(
        "Lay site styles saved to the author's personal library, or imported from a design tokens file, over the site's in one step: theme styles this theme has take their saved values, the author's own styles are added (under a new ID where the site already uses theirs for another style), and a dark palette, motion style and font loading come with them. Entries the site can't take are left out."
      ),
  'token.applyColorScheme': () =>
    z
      .object({
        type: z.literal('token.applyColorScheme'),
        schemeId: z.string().max(40).describe("The color scheme's ID in the author's personal style library (ss_…)."),
        name: z.string().min(1).max(60).describe("The color scheme's name, as Site styles shows it."),
        colors: z.unknown().describe("Every color of the site's theme, by its ID: a value, or { token } linking another of its colors.")
      })
      .describe(
        "Choose one of the author's own color schemes from Site styles' Style variations: each of the theme's colors takes the scheme's, and the site's styles start from it as from a style variation. The site's other styles are kept."
      ),
  'stylePreset.create': () =>
    z
      .object({
        type: z.literal('stylePreset.create'),
        name: z.string().min(1).max(60).describe('Unique among the site\'s presets, e.g. "Card surface" or "Pill badge".'),
        presetId: z
          .string()
          .optional()
          .describe('Its ID (sp_ and 8 lowercase letters or digits), to link it in the same batch. Omit for a new one.'),
        styles: z
          .record(z.string(), presetStyleValue)
          .optional()
          .describe('Resting styles for all sizes, by property, as node.setStyle takes them.')
      })
      .describe(
        'Create a named style preset: resting spacing, type and appearance (colors, background color, borders, corners, shadows) that elements link to with node.setStylePresets, so editing it restyles every linked element. Layout, size, position, visibility, motion, background images and custom CSS stay on the element.'
      ),
  'stylePreset.setStyle': () =>
    z
      .object({
        type: z.literal('stylePreset.setStyle'),
        presetId,
        property: z.string(),
        value: presetStyleValue.nullable().describe('As node.setStyle takes it; null removes it from the preset.')
      })
      .describe("Change one style of a preset: every element linked to it changes, except where an element's own style sets it."),
  'stylePreset.rename': () => z.object({ type: z.literal('stylePreset.rename'), presetId, name: z.string().min(1).max(60) }),
  'stylePreset.remove': () =>
    z
      .object({
        type: z.literal('stylePreset.remove'),
        presetId,
        detach: z
          .boolean()
          .optional()
          .describe('Unlink it from every element linked to it first. Without it, a preset in use is not removed.')
      })
      .describe('Remove a style preset. Elements linked to it keep their own styles and their other presets.'),
  'site.update': () =>
    z.object({
      type: z.literal('site.update'),
      name: z.string().min(1).max(80).optional(),
      language: z.string().max(20).optional(),
      direction: z
        .enum(['auto', 'ltr', 'rtl'])
        .optional()
        .describe(
          'Which way the site\'s text runs. "auto" (the default) follows the language: right to left for Arabic, Hebrew, Persian or Urdu, left to right otherwise.'
        ),
      description: limited(TEXT_LIMITS.siteDescription)
        .optional()
        .describe(
          "The site's default search description. The shared footer's tagline that says the old description says the new one; a tagline of the author's own stays."
        ),
      baseUrl: z.string().max(200).optional(),
      favicon: z.string().nullable().optional(),
      socialImage: z.string().nullable().optional(),
      notFoundSearch: z
        .boolean()
        .optional()
        .describe("Not-found page: a search box opening the site's search page (one showing Site search). Default false."),
      notFoundLinks: z
        .array(
          z
            .object({
              label: z.string().max(NOT_FOUND_LINK_LABEL_MAX),
              link: z.object({ type: z.enum(['page', 'collection']), target: z.string().max(200) }).strict()
            })
            .strict()
        )
        .max(NOT_FOUND_LINKS_MAX)
        .optional()
        .describe('Not-found page: links after Home to published pages or collection indexes. Replaces the list.'),
      notFoundLinkText: z
        .object({
          link: z.object({ type: z.enum(['page', 'collection']), target: z.string().max(200) }).strict(),
          label: z.string().max(NOT_FOUND_LINK_LABEL_MAX)
        })
        .strict()
        .optional()
        .describe('Relabel one of those links.'),
      noindex: z
        .boolean()
        .optional()
        .describe(
          "Hide the whole site from search engines, as for a staging site or an intranet: every page, entry and archive asks not to be listed, and the sitemap, llms.txt, llms-full.txt and Markdown copies are left out. Each page's own setting is kept. It never keeps visitors out. Applies to the mode the site is left in: Public's defaults to false, and Coming soon and Maintenance share one that defaults to true; each is kept while the other applies."
        ),
      visibility: z
        .enum(SITE_VISIBILITY_MODES as [SiteVisibilityMode, ...SiteVisibilityMode[]])
        .optional()
        .describe(
          'Who can see the site. "public" (default): the whole website. "coming-soon" or "maintenance": the exported and published website holds only the holding page (holdingTitle, holdingMessage), at Home and every missing address, while the project keeps every page; returning to "public" gives the whole website back. "password": the whole website, behind a password checked where it is delivered (a Node.js server, Cloudflare Pages or a Cloudflare Worker); visitors without it see a lock page (holdingTitle, holdingMessage). Only the author sets the password, in Site visibility.'
        ),
      holdingTitle: z
        .string()
        .max(HOLDING_TITLE_MAX)
        .optional()
        .describe(
          "The holding page's title, shared by Coming soon and Maintenance, and the lock page's while Password protected. \"\" restores the mode's default."
        ),
      holdingMessage: z
        .string()
        .max(HOLDING_MESSAGE_MAX)
        .optional()
        .describe(
          "The holding page's (or lock page's) message under its title; a blank line starts a new paragraph. \"\" restores the mode's default."
        ),
      password: z
        .object({ iterations: z.number().int(), salt: z.string().max(64), hash: z.string().max(64) })
        .strict()
        .nullable()
        .optional()
        .describe(
          'The password a Password protected site asks for, as its salted PBKDF2-SHA256 hash. Set from Site visibility only; null forgets it.'
        ),
      llmsTxt: z
        .boolean()
        .optional()
        .describe(
          'llms.txt, the index of listed pages for AI agents. Default true; false while crawlerPolicy keeps AI search and AI assistant crawlers out.'
        ),
      llmsFull: z.boolean().optional().describe('llms-full.txt, every listed page in one file. Default false.'),
      markdownMirrors: z.boolean().optional().describe('A Markdown copy beside each listed page. Default false.'),
      llmsSummary: limited(TEXT_LIMITS.siteDescription).optional().describe('llms.txt summary; "" uses the description.'),
      headerMenuOrder: z
        .enum(['own', 'follow'])
        .optional()
        .describe(
          'The header menu\'s order. "own" (default): its links keep the order the author gave them, whatever the page order. "follow": its links to pages stay in the page order through every edit (a page.reorder, a page added to the menu), a deleted page\'s menu links are removed rather than pointed at its replacement, and its links cannot be moved by hand. Other links and submenus keep their places.'
        ),
      languageSwitcher: z
        .boolean()
        .optional()
        .describe(
          "Language switcher: the shared header's menu ends with a link to each of the site's other languages, from each page to its translation (page.update linkTranslationTo), else to that language's Home. Shown only while the site has pages in more than one language. Default false."
        ),
      languageSelector: z
        .boolean()
        .optional()
        .describe("A bar above the header leading to each page's linked translations. Default false."),
      webmcp: z
        .boolean()
        .optional()
        .describe(
          "WebMCP: declare each contact and signup form, and site search, as tools AI agents in visitors' browsers can use. Default false."
        ),
      search: z
        .object({
          provider: z
            .enum(['builtin', 'searchsocket'])
            .optional()
            .describe(
              '"builtin" (default): Site search finds pages in an index written with the site. "searchsocket": Upstash search (SearchSocket): it asks the author\'s SearchSocket deployment at endpoint, which holds the Upstash Vector keys (never the site). Setup: console.upstash.com/vector, github.com/gregpriday/searchsocket#quickstart.'
            ),
          endpoint: z
            .string()
            .max(SEARCH_ENDPOINT_MAX)
            .optional()
            .describe('The public search address of the author\'s SearchSocket deployment (https://…/api/search). "" removes it.'),
          pathPrefix: z
            .string()
            .max(SEARCH_PATH_PREFIX_MAX)
            .optional()
            .describe('Only results whose address starts with this ("/docs/"). "" is the whole site.'),
          scrollToText: z.boolean().optional().describe('A result opens its page scrolled to the passage found. Default true.')
        })
        .strict()
        .nullable()
        .optional()
        .describe("Which search Site search runs. Only the fields given change; null restores the site's own index and forgets the rest."),
      headCode: z
        .string()
        .max(HEAD_CODE_MAX)
        .optional()
        .describe(
          'Developer mode only. The author\'s own markup for the <head> of every page of the published website (<link> hints and stylesheets, analytics <script>s): only <meta>, <link>, <script>, <style> and <noscript> elements and comments, each closed. A <noscript> holds only <meta>, <link> and <style> elements, or only <img> and <iframe> elements (a tracking snippet’s fallback), which are written at the start of each page’s body; while the site asks for consent, every <noscript> with more than <meta> in it is left out. Never run in the editor\'s preview. Replaces it whole, kept as written; "" removes it.'
        ),
      globalCss: z
        .string()
        .max(GLOBAL_CSS_MAX)
        .optional()
        .describe(
          'Developer mode only. The site\'s own stylesheet, loaded after every other on every page (preview too): rules, @media and the like, no @import; url() must be https:, data: or a path from the site root. Replaces it whole, kept as written; "" removes it.'
        ),
      integrations: z
        .object({
          fathom: integrationOp('fathom', { siteId: 'Fathom site ID, e.g. "ABCDEFGH".' }).describe('Fathom Analytics (no cookies).'),
          plausible: integrationOp('plausible', {
            site: 'Domain as added in Plausible ("example.com") or its snippet\'s script ID ("pa-…").',
            host: 'https:// origin of a self-hosted or proxied Plausible; "" for plausible.io.',
            script:
              'Its script\'s full address for a proxy or renamed script: https://… or a path on the site\'s own domain ("/stats/js/script.js"); "" for the host\'s /js/script.js.',
            collector:
              'Where it sends visits, for a proxy: https://… or a site path ("/stats/api/event"); "" for the host\'s /api/event, or beside the script.'
          }).describe('Plausible Analytics (no cookies).'),
          simpleAnalytics: integrationOp('simpleAnalytics', {
            hostname:
              'Domain to count visits under in Simple Analytics, e.g. a staging copy as "example.com"; "" counts each visit under its own hostname.'
          }).describe('Simple Analytics (no cookies). {} adds it with no settings.'),
          pirsch: integrationOp('pirsch', { code: 'Pirsch identification code (32 letters and digits).' }).describe('Pirsch (no cookies).'),
          umami: integrationOp('umami', {
            websiteId: 'Umami website ID (a UUID).',
            host: 'https:// origin of a self-hosted Umami; "" for Umami Cloud.',
            script:
              'Its script\'s full address for a proxy or renamed script: https://… or a site path ("/stats/script.js"); "" for the host\'s /script.js.',
            collector:
              'Where it sends visits, ending /api/send: https://… or a site path ("/stats/api/send"); "" for the host\'s, or beside the script.'
          }).describe('Umami (no cookies).'),
          rybbit: integrationOp('rybbit', {
            siteId: "Rybbit site ID (12 hex digits, or an older site's number).",
            host: 'https:// origin of a self-hosted Rybbit; "" for Rybbit Cloud.'
          }).describe('Rybbit (no cookies).'),
          goatcounter: integrationOp('goatcounter', { site: 'Code, or a self-hosted https://…/count.' }).describe(
            'GoatCounter (no cookies).'
          ),
          cloudflare: integrationOp('cloudflare', { token: 'Token from its JS snippet (32 hex digits).' }).describe(
            'Cloudflare Web Analytics (no cookies).'
          ),
          clarity: integrationOp('clarity', { projectId: 'Clarity project ID, e.g. "abcde12345".' }).describe(
            'Microsoft Clarity: heatmaps and session recordings (sets cookies).'
          ),
          googleAnalytics: integrationOp('googleAnalytics', { measurementId: 'e.g. "G-XXXXXXXXXX".' }).describe(
            'Google Analytics 4 (sets cookies).'
          ),
          googleAds: integrationOp('googleAds', {
            conversionId:
              'Google Ads conversion ID alone, "AW-" and digits ("AW-123456789"), from the Google tag or the event snippet\'s send_to before the slash.',
            label:
              'Conversion label, after the slash in the event snippet\'s send_to; each form sent is recorded as that conversion. "" records none.'
          }).describe('Google Ads tag and conversion tracking (sets cookies for advertising).'),
          posthog: integrationOp('posthog', {
            apiKey: 'Project API key ("phc_…"), never a personal one.',
            region: 'PostHog Cloud region; default "us".',
            host: 'https:// address of the author\'s own reverse proxy, may have a path ("https://www.example.com/ingest"); "" sends to PostHog Cloud.',
            storage: '"memory" (default): no visitor ID kept in the browser; "cookies": an ID in a cookie and local storage.',
            recordings: '"off" (default), or "on": sessions recorded where the project allows.',
            autocapture: '"off" (default): pageviews and page leaves only; "on": clicks, form changes and heatmaps too.'
          }).describe('PostHog product analytics (cookies only with storage "cookies").'),
          matomo: integrationOp('matomo', {
            siteId: 'Matomo site ID, a number ("1").',
            host: 'https:// address of its Matomo Cloud ("https://example.matomo.cloud") or self-hosted Matomo, with its path if it has one ("https://example.com/matomo").',
            cookies: '"off" (default): no cookies; "on": cookies, so returning visitors are recognized.'
          }).describe('Matomo (cookies only with cookies "on").'),
          ahrefs: integrationOp('ahrefs', { dataKey: 'data-key from its snippet, or the whole snippet.' }).describe(
            'Ahrefs Web Analytics (no cookies).'
          ),
          datafast: integrationOp('datafast', {
            websiteId: 'DataFast website ID ("dfid_…"), or its whole snippet, which gives the domain too.',
            domain: 'The website’s domain as added in DataFast ("example.com").'
          }).describe('DataFast (no cookies).'),
          cabin: integrationOp('cabin', {}).describe('Cabin Analytics (no cookies). {} adds it: it has no settings.'),
          openpanel: integrationOp('openpanel', {
            clientId: 'OpenPanel client ID, never a client secret ("sec_…").',
            apiUrl:
              'https:// address of the author\'s own OpenPanel API ("https://openpanel.example.com/api"); "" sends to OpenPanel Cloud.',
            script: 'Its script\'s own https:// address or path on the site ("/stats/op1.js"); "" loads it from openpanel.dev.'
          }).describe('OpenPanel (no cookies).'),
          swetrix: integrationOp('swetrix', {
            projectId: 'Swetrix Project ID, 12 characters ("WvZCYTrOPzSK").',
            script: 'Only for a self-hosted or proxied Swetrix: the script’s full address. "" for Swetrix’s own.',
            collector: 'Only for a self-hosted or proxied Swetrix: its log endpoint (apiURL). "" for Swetrix’s cloud.'
          }).describe('Swetrix (no cookies), in its cloud or self-hosted.'),
          vemetric: integrationOp('vemetric', {
            token: 'Vemetric project token (data-token), or its whole snippet.'
          }).describe('Vemetric (no cookies).'),
          seline: integrationOp('seline', { token: 'Seline project token (data-token), or its whole snippet.' }).describe(
            'Seline (no cookies).'
          ),
          clicky: integrationOp('clicky', { siteId: 'Clicky site ID, a number ("101234567"), or its whole tracking code.' }).describe(
            'Clicky: real-time visits, with forms sent as goals (sets cookies unless visitor privacy is on in Clicky).'
          ),
          pinterestTag: integrationOp('pinterestTag', {
            tagId: 'Pinterest Tag ID, 13 digits ("2612345678901"), or its whole base code from Pinterest Ads Manager.'
          }).describe('Pinterest Tag: page visits and each form sent as a lead (sets cookies for advertising).'),
          tiktokPixel: integrationOp('tiktokPixel', {
            pixelId:
              'TikTok pixel ID, 20 capital letters and digits ("C4A1B2C3D4E5F6G7H8I9"), or its whole base code from TikTok Events Manager.'
          }).describe('TikTok Pixel: page visits and each form sent (sets cookies for advertising).'),
          linkedinInsight: integrationOp('linkedinInsight', {
            partnerId: 'LinkedIn partner ID, a number ("1234567"), or its whole Insight Tag code from Campaign Manager.',
            conversionId: 'Conversion ID each form sent counts as, a number ("12345678"), or its event-specific code.'
          }).describe('LinkedIn Insight Tag: page visits, clicks and, with conversionId, each form sent (sets cookies for advertising).'),
          metaPixel: integrationOp('metaPixel', {
            pixelId: 'Meta (Facebook) pixel ID, a number ("1234567890123456"), or its whole base code from Meta Events Manager.'
          }).describe('Meta Pixel: page visits and each form sent as a lead (sets cookies for advertising).')
        })
        .strict()
        .optional()
        .describe(
          'Analytics services. Only those given change, and of one only the fields given; adding one needs its required field; null removes it.'
        ),
      privacyConsent: z
        .boolean()
        .optional()
        .describe(
          'Ask visitors first: every integration, and the head code’s scripts, preconnects and cross-server stylesheet/font links, wait for a yes in the published site’s banner (shown only if one waits): Marketing for googleAds, pinterestTag, tiktokPixel, linkedinInsight and metaPixel, else Analytics. Its words are visitor text consent*. Default false.'
        ),
      verification: SITE_VERIFICATION_PATCH.optional(),
      deployTarget: z
        .enum(['static', 'node'])
        .nullable()
        .optional()
        .describe(
          'How the website is built and deployed: "static" prerenders every page into plain files for any static host, and fails on an API endpoint that needs a server; "node" builds a Node.js server that answers the project\'s own API endpoints (src/routes/**/+server.js or .ts) while its pages stay prerendered. null (the default) lets Publish to web pick it from the site\'s own server code, building a static site until then.'
        ),
      storefront: z
        .object({
          cacheSeconds: z
            .number()
            .int()
            .min(0)
            .max(MAX_CACHE_SECONDS)
            .nullable()
            .optional()
            .describe(
              'Site with server only: how long the server keeps a catalog answer before asking Shopify again. 0 asks every time. null is the default, 30.'
            ),
          prerender: z
            .boolean()
            .optional()
            .describe(
              'Static site only: build the pages of the products and collections the store has when the site is built. Default true.'
            )
        })
        .strict()
        .optional()
        .describe('How the website makes the pages of the Shopify store it is connected to. Only the fields given change.'),
      crawlerPolicy: z
        .object({
          preset: z
            .enum(CRAWLER_PRESETS)
            .optional()
            .describe(
              '"allow-all" (default): every crawler. "block-ai-training": AI training crawlers kept out. "search-engines-only": AI search, assistant and training crawlers kept out. "custom": a base preset changed by the fields below. Leaving custom drops its rules.'
            ),
          base: z
            .enum(FIXED_CRAWLER_PRESETS)
            .nullable()
            .optional()
            .describe('Custom only: the preset it starts from. Defaults to the preset it was switched from; null is allow-all.'),
          groups: z
            .object({
              search: CRAWLER_GROUP_ACTION,
              'ai-search': CRAWLER_GROUP_ACTION,
              'ai-assistant': CRAWLER_GROUP_ACTION,
              'ai-training': CRAWLER_GROUP_ACTION
            } satisfies Record<CrawlerKind, unknown>)
            .strict()
            .optional()
            .describe(
              'Custom only: each kind of listed crawler ("search", "ai-search", "ai-assistant", "ai-training") let in or kept out as a whole, over the base; a crawler named in overrides still has its own say. null follows the base again. Only the kinds given change.'
            ),
          overrides: z
            .record(z.string().max(CRAWLER_LIMITS.token), z.enum(['allow', 'disallow']).nullable())
            .optional()
            .describe(
              'Custom only: crawlers by robots.txt product token (e.g. "GPTBot"), let in or kept out of the whole site whatever the base does; null drops one. Only the tokens given change.'
            ),
          alsoBlock: z
            .array(z.string().max(CRAWLER_LIMITS.token))
            .max(CRAWLER_LIMITS.overrides)
            .optional()
            .describe('Custom only: every crawler not listed in a preset to keep out (replaces those); applied before overrides.'),
          disallowPaths: z
            .array(z.string().max(CRAWLER_LIMITS.path))
            .max(CRAWLER_LIMITS.paths)
            .optional()
            .describe('Custom only: paths no crawler may fetch, from the site root ("/private/", "/*.pdf$"). Replaces the list.'),
          noAiMeta: z
            .boolean()
            .nullable()
            .optional()
            .describe(
              'Pages carry <meta name="robots" content="noai, noimageai">. Kept through presets; null: on while the (base) preset blocks AI training.'
            )
        })
        .strict()
        .superRefine((policy, ctx) => {
          for (const token of Object.keys(policy.overrides ?? {})) {
            const c = checkCrawlerToken(token);
            if (!c.ok) ctx.addIssue({ code: 'custom', path: ['overrides', token], message: c.message });
          }
          (policy.alsoBlock ?? []).forEach((token, i) => {
            const c = checkCrawlerToken(token);
            if (!c.ok) ctx.addIssue({ code: 'custom', path: ['alsoBlock', i], message: c.message });
          });
          (policy.disallowPaths ?? []).forEach((path, i) => {
            const c = checkCrawlerPath(path);
            if (!c.ok) ctx.addIssue({ code: 'custom', path: ['disallowPaths', i], message: c.message });
          });
        })
        .nullable()
        .optional()
        .describe(
          'robots.txt crawler policy (projectSummary.site.crawlerPolicy shows it once set). Only the fields given change; null restores the default.'
        ),
      visitorText: z
        .object({
          language: z.string().max(20).describe('Language code, e.g. "ar": pages in it use this wording.'),
          text: z
            .record(z.string(), z.string().max(VISITOR_TEXT_MAX))
            .superRefine((text, ctx) => {
              for (const [key, value] of Object.entries(text))
                if (value.length > visitorTextLimit(key))
                  ctx.addIssue({ code: 'custom', path: [key], message: `${key} can be at most ${visitorTextLimit(key)} characters.` });
            })
            .describe(
              `Wording by key (${VISITOR_TEXT_KEYS.join(', ')}). At most ${VISITOR_TEXT_LIMIT} characters each, except notFoundHeading ${NOT_FOUND_LIMITS.notFoundHeading}, notFoundMessage ${NOT_FOUND_LIMITS.notFoundMessage} and notFoundLinkLabel ${NOT_FOUND_LIMITS.notFoundLinkLabel}. "" goes back to the wording used without it. {braced} names are filled in.`
            )
        })
        .optional()
        .describe(
          'What the site says on its own (skip link, menu button, form progress, search, image viewer, and the not-found page\'s notFoundHeading, notFoundMessage and notFoundLinkLabel) in one language. Built in for en, ar, he, es, fr, de, pt, it, nl, ja, zh (Simplified and Traditional) and ko; read_project sections ["visitorText"] shows the wording now. The not-found page reads in the language of the translated Home a missing address is under, and in the site\'s language anywhere else.'
        ),
      siteText: z
        .object({
          language: z
            .string()
            .max(20)
            .describe(
              'Language code, e.g. "ar": pages in it use this name and description. Not the site\'s own language, which uses name and description.'
            ),
          name: limited(TEXT_LIMITS.siteName)
            .optional()
            .describe(
              'The site\'s name in this language, ending its pages\' default titles. "" falls back to its primary language\'s ("ar" for "ar-EG"), else the site\'s name.'
            ),
          description: limited(TEXT_LIMITS.siteDescription)
            .optional()
            .describe(
              'The default search description for pages in this language. "" falls back to its primary language\'s, else the site\'s description.'
            )
        })
        .strict()
        .optional()
        .describe(
          "The site's name and default search description in one of its other languages (projectSummary.site.siteText shows them). Only the pieces given change."
        ),
      identity: z
        .object({
          kind: z
            .enum(['Organization', 'LocalBusiness', 'Person'])
            .nullable()
            .optional()
            .describe(`Who publishes the site. Unset (“${ENTITY_KIND_UNSET_LABEL}”): described as an organization named after the site.`),
          name: z.string().max(IDENTITY_LIMITS.name).nullable().optional().describe('Legal or brand name, when it is not the site name.'),
          url: z
            .string()
            .max(IDENTITY_LIMITS.url)
            .nullable()
            .optional()
            .describe("The publisher's own home page, when it is not this site (https://…)."),
          logo: z.string().nullable().optional().describe("Asset ID of an image: the logo, or a person's photo."),
          sameAs: z
            .array(z.string().max(IDENTITY_LIMITS.url))
            .max(IDENTITY_LIMITS.profiles)
            .nullable()
            .optional()
            .describe(
              'Every https:// address of a profile that says who the publisher is (Wikidata, LinkedIn, GitHub, X, YouTube). Replaces the list.'
            ),
          twitterSite: z.string().max(IDENTITY_LIMITS.twitterSite).nullable().optional().describe('X (Twitter) handle, e.g. "@riverside".'),
          address: z
            .string()
            .max(IDENTITY_LIMITS.address)
            .nullable()
            .optional()
            .describe('Postal address on one line, as the site shows it (footer, contact details).'),
          telephone: z.string().max(IDENTITY_LIMITS.telephone).nullable().optional(),
          email: z.string().max(IDENTITY_LIMITS.email).nullable().optional(),
          streetAddress: z
            .string()
            .max(IDENTITY_LIMITS.streetAddress)
            .nullable()
            .optional()
            .describe(
              'Local business only: the street part of its postal address, for search engines only (with addressLocality, addressRegion, postalCode and addressCountry). The site still shows address.'
            ),
          addressLocality: z
            .string()
            .max(IDENTITY_LIMITS.addressLocality)
            .nullable()
            .optional()
            .describe('Local business only: the city or town.'),
          addressRegion: z
            .string()
            .max(IDENTITY_LIMITS.addressRegion)
            .nullable()
            .optional()
            .describe('Local business only: the state or province.'),
          postalCode: z.string().max(IDENTITY_LIMITS.postalCode).nullable().optional().describe('Local business only.'),
          addressCountry: z
            .string()
            .max(IDENTITY_LIMITS.addressCountry)
            .nullable()
            .optional()
            .describe('Local business only: the two-letter country code, e.g. "US".'),
          areaServed: z
            .array(z.string().max(IDENTITY_LIMITS.areaLine))
            .max(IDENTITY_LIMITS.areas)
            .nullable()
            .optional()
            .describe(
              'Local business only: the places it works, such as "Cape Town Southern Suburbs", for one with no street address to give. Replaces the list.'
            ),
          openingHours: z
            .array(z.string().max(IDENTITY_LIMITS.hoursTyped))
            .max(IDENTITY_LIMITS.hours)
            .nullable()
            .optional()
            .describe(
              'Local business only: periods such as "Mo-Fr 09:00-17:00" or "Mon-Fri 9am-5pm", kept as Schema.org writes them. Replaces the list.'
            ),
          hoursNote: z
            .string()
            .max(IDENTITY_LIMITS.hoursNote)
            .nullable()
            .optional()
            .describe(
              'Local business only: how its hours are said beyond the periods, such as "By appointment only" or "Closed public holidays". Shown with the hours, never in structured data.'
            ),
          priceRange: z.string().max(IDENTITY_LIMITS.priceRange).nullable().optional().describe('Local business only, e.g. "$$".'),
          geo: z
            .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
            .nullable()
            .optional()
            .describe('Local business only: its map position.'),
          businessType: z.string().max(40).nullable().optional().describe('Local business Schema.org subtype, e.g. Restaurant.'),
          servesCuisine: z.array(z.string().max(IDENTITY_LIMITS.cuisineLine)).max(IDENTITY_LIMITS.cuisines).nullable().optional(),
          hasMenu: z.string().max(IDENTITY_LIMITS.url).nullable().optional(),
          acceptsReservations: z.boolean().nullable().optional()
        })
        .nullable()
        .optional()
        .describe(
          'Who publishes the site, for search engines and AI answer engines. Only the fields given change; null clears one (so does "" for text, or [] for a list), and identity: null clears all of it. The address parts, service areas, opening hours, hoursNote, price range and geo belong to a LocalBusiness: another kind clears them.'
        ),
      reconnectDetails: z
        .array(z.enum(['email', 'telephone', 'address', 'openingHours']))
        .max(4)
        .optional()
        .describe(
          'Clearing one of these identity details leaves it on the pages, and a later value does not replace it there. Naming the detail gives the places still showing the cleared one the value identity has now (or is given in this operation), and they follow it again. Text and links of their own stay.'
        ),
      adoptDetail: z
        .object({
          detail: z.enum(['email', 'telephone']),
          places: z.array(z.object({ owner, nodeId: z.string().max(200), key: z.string().max(400) })).max(1000)
        })
        .optional()
        .describe(
          'Internal: the places that already show the new email address or number and follow Site details from now on, rather than being kept as the author’s own. Editor-only, not offered to the model.'
        )
    }),
  'redirect.add': () =>
    z
      .object({
        type: z.literal('redirect.add'),
        from: z
          .string()
          .max(REDIRECT_PATH_MAX)
          .describe(
            'The old address exactly as visitors have it, accents, spaces and capitals included: a page\'s ("/été-au-port/") or an old file\'s ("/about.html").'
          ),
        ...REDIRECT_TARGET,
        temporary: z
          .boolean()
          .optional()
          .describe(
            'true for one that is only for now (HTTP 302), which browsers and search engines do not remember; otherwise it is permanent (HTTP 301).'
          ),
        archiveOf: z
          .string()
          .max(60)
          .optional()
          .describe(
            "With `to`, a collection (by ID) whose archive page `to` is (its index, a later page, or a category's or tag's archive): the redirect then follows the collection when it moves, even while that page has nothing to list yet."
          ),
        oldUrl: z
          .string()
          .max(REDIRECT_PATH_MAX)
          .refine((url) => oldUrlPath(url) !== null, 'a whole http(s) address with a path, and no query or section')
          .optional()
          .describe('Internal: the whole address an imported site had it at, which `from` follows when the Public URL changes.')
      })
      .describe(
        'Keep an old address working: visitors and search engines are sent on with a permanent redirect (HTTP 301), or a temporary one (302). Give exactly one of pageId, entryId, assetId or to.'
      ),
  'redirect.update': () =>
    z
      .object({
        type: z.literal('redirect.update'),
        from: z.string().max(REDIRECT_PATH_MAX).describe('The old address of a redirect the site keeps.'),
        ...REDIRECT_TARGET,
        temporary: z
          .boolean()
          .optional()
          .describe('true makes it temporary (HTTP 302), false permanent (301); omitted, it stays as it was.')
      })
      .describe('Send an old address somewhere else. Give exactly one of pageId, entryId, assetId or to; it replaces where it went.'),
  'shell.localize': () =>
    z
      .object({
        type: z.literal('shell.localize'),
        part: z.enum(['header', 'footer']).describe('The shared part.'),
        language: z.string().max(20).describe('A language some pages are in, as a code ("es", "ar"), not the site\'s own.'),
        newNodeIds: z
          .array(z.string().regex(/^n_[a-z0-9]{4,32}$/))
          .max(100)
          .optional()
          .describe(
            'Internal: names the copy of each top-level node, in order, so one batch can copy the part and fill its menu. Not offered to the model.'
          )
      })
      .describe(
        "Give the shared header or footer a version of its own for one language: a copy of the one that language's pages show now (anchors kept), shown on those pages instead of it, so its menu, action and words can be translated while every other language keeps its own. In the copy, a link it holds to a page with a published linked version in the language (page.update linkTranslationTo) leads to that version, and a label that was the page's title takes the version's. Edit the copy like any other part of the shell (owner {kind:'shell', id:part}, the node IDs this returns as nodeIds): its top-level nodes say the language (language). Every page in that language, \"es-MX\" for \"es\" too unless it has one of its own, shows it; Pages > Menu adds a new page in it to its menu."
      ),
  'shell.unlocalize': () =>
    z
      .object({
        type: z.literal('shell.unlocalize'),
        part: z.enum(['header', 'footer']).describe('The shared part.'),
        language: z.string().max(20).describe('The language whose own version goes, as its top-level nodes say it.')
      })
      .describe(
        "Remove the shared header's or footer's own version for one language (shell.localize): that language's pages show the one every other language without its own shows again."
      ),
  'redirect.remove': () =>
    z
      .object({
        type: z.literal('redirect.remove'),
        from: z.string().max(REDIRECT_PATH_MAX).describe('The old address of a redirect the site keeps.')
      })
      .describe('Stop keeping an old address working: it then shows the not-found page.'),
  // Editor only: the project's private brief (#518), which never reaches the website. Only the fields given change;
  // "" clears one.
  'brief.update': () =>
    z.object({
      type: z.literal('brief.update'),
      description: limited(TEXT_LIMITS.projectDescription).optional(),
      notes: limited(TEXT_LIMITS.projectNotes).optional()
    }),
  // Editor only: the client handover note (#2406), which travels with the project but never reaches the website. "" or
  // only spaces removes it.
  'handover.update': () => z.object({ type: z.literal('handover.update'), note: limited(TEXT_LIMITS.handoverNote) }),
  // Editor only: one of Project health's rules for this project (#4553, shared/health-rules.ts), kept in the manifest.
  // `null` puts the check back as it reports itself.
  'health.setRule': () =>
    z.object({
      type: z.literal('health.setRule'),
      code: z.string().max(80),
      level: z.enum(['off', 'error', 'warning', 'info']).nullable()
    }),
  // The project's private to-do list (#1927), which never reaches the website. Tasks are named by their IDs, which the
  // editor, or the assistant's update_project_tasks (#1928), makes when it adds one; never offered to a run as operations.
  'task.add': () =>
    z.object({
      type: z.literal('task.add'),
      taskId: TASK_ID,
      title: TASK_TITLE,
      note: TASK_NOTE.optional(),
      target: TASK_TARGET.optional(),
      queued: z.boolean().optional().describe('Internal: added lined up for the AI. Not offered to the model.'),
      sourceNoteId: TASK_SOURCE_NOTE.optional().describe(
        'Internal: the pinned note the task is made from (#4040). Not offered to the model.'
      ),
      sourceNoteText: TASK_SOURCE_NOTE_TEXT.optional().describe(
        'Internal: what that note says as the task is made from it (#5749), given with sourceNoteId. Not offered to the model.'
      ),
      beforeId: TASK_ID.optional().describe('The task the new one goes before; the end of the list without one.')
    }),
  'task.update': () =>
    z.object({
      type: z.literal('task.update'),
      taskId: TASK_ID,
      title: TASK_TITLE.optional(),
      note: TASK_NOTE.nullable().optional().describe('null or "" takes the note away.'),
      target: TASK_TARGET.nullable().optional().describe('null takes the link away.'),
      queued: z.boolean().optional().describe('Internal: lines the task up for the AI, or takes it off. Not offered to the model.')
    }),
  'task.setDone': () => z.object({ type: z.literal('task.setDone'), taskId: TASK_ID, done: z.boolean() }),
  'task.move': () => z.object({ type: z.literal('task.move'), taskId: TASK_ID, anchorId: TASK_ID, side: z.enum(['before', 'after']) }),
  'task.remove': () => z.object({ type: z.literal('task.remove'), taskId: TASK_ID }),
  'task.clearCompleted': () => z.object({ type: z.literal('task.clearCompleted') }),
  // Editor only: the site's public author directory (#4325), which a live session's guests never change. A profile
  // credits a writer; it grants no editing.
  'author.create': () =>
    z.object({
      type: z.literal('author.create'),
      authorId: AUTHOR_ID.optional().describe('Internal: lets one batch create an author and name it. Not offered to the model.'),
      name: AUTHOR_NAME,
      slug: AUTHOR_SLUG.optional().describe('Its part of an address; one made from the name, unused by any other author, without it.'),
      role: AUTHOR_ROLE.optional(),
      bio: AUTHOR_BIO.optional(),
      avatar: AUTHOR_AVATAR.optional().describe('A library image, by ID.'),
      url: AUTHOR_URL.optional(),
      sameAs: AUTHOR_SAME_AS.optional(),
      retired: z.boolean().optional(),
      imported: AUTHOR_IMPORTED.optional().describe('Internal: the WordPress user an import made it from.')
    }),
  'author.update': () =>
    z.object({
      type: z.literal('author.update'),
      authorId: AUTHOR_ID,
      name: AUTHOR_NAME.optional(),
      slug: AUTHOR_SLUG.optional(),
      role: AUTHOR_ROLE.nullable().optional().describe('null or "" takes it away.'),
      bio: AUTHOR_BIO.nullable().optional().describe('null or "" takes it away.'),
      avatar: AUTHOR_AVATAR.nullable().optional().describe('A library image, by ID; null or "" takes it away.'),
      url: AUTHOR_URL.nullable().optional().describe('null or "" takes it away.'),
      sameAs: AUTHOR_SAME_AS.nullable().optional().describe('The whole list; null or [] takes them all away.'),
      retired: z.boolean().optional(),
      imported: AUTHOR_IMPORTED.nullable().optional().describe('Internal: null takes the record of an import away.')
    }),
  'author.remove': () => z.object({ type: z.literal('author.remove'), authorId: AUTHOR_ID }),
  // Editor only: what a WordPress import committed here found and kept (#5770, shared/wordpress-migration), which never
  // reaches the website. An import records its batch in its own transaction; the author dismisses the scorecard (the
  // evidence stays), restores it, or clears the record, and marks what an item lost as resolved or not (#5797). Never
  // offered to a run.
  'wordpressMigration.record': () =>
    z
      .object({ type: z.literal('wordpressMigration.record'), batch: WORDPRESS_MIGRATION_BATCH })
      .describe('Internal: a WordPress import records what it found and kept. Not offered to the model.'),
  'wordpressMigration.manage': () =>
    z.object({
      type: z.literal('wordpressMigration.manage'),
      action: z.enum(['dismiss', 'restore', 'clear'])
    }),
  'wordpressMigration.resolve': () =>
    z.object({
      type: z.literal('wordpressMigration.resolve'),
      batchId: z.string().min(1).max(200),
      key: z.string().min(1).max(200),
      what: z.enum(MIGRATION_CLEANUPS),
      resolved: z.boolean()
    }),

  'storefront.customize': () =>
    z
      .object({ type: z.literal('storefront.customize'), kind: z.enum(['product', 'collection']) })
      .describe(
        'On a site connected to a Shopify store: make the one design every product page (or every collection page) shows a managed project component, so it can be edited as any other. The result names its definitionId; asked again, it names the same one. Removing that component goes back to the default design.'
      ),

  'component.create': () =>
    z
      .object({
        type: z.literal('component.create'),
        definitionId: z.string().optional().describe('Internal: lets one batch create a component and place it. Not offered to the model.'),
        name: z.string().min(1).max(60),
        description: z.string().max(300).optional().describe('What the component is for, as the Insert panel shows it.')
      })
      .describe(
        'Create a new, empty managed project component: one container element, its root, which the result names (rootNodeId) beside its definitionId. Build its design with node.insert and the other node operations under owner { kind: "component", id: definitionId }, give it properties with component.setPropSchema and node.setBinding, and place it on a page with node.insert { definitionId }.'
      ),
  'component.upsert': () =>
    z
      .object({
        type: z.literal('component.upsert'),
        definitionId: z.string().optional().describe('A managed project component to rebuild. Omit to create a new one.'),
        newDefinitionId: z
          .string()
          .optional()
          .describe('Internal: lets one batch create a component and place it. Not offered to the model.'),
        rebuiltFrom: z
          .string()
          .optional()
          .describe(
            "Internal: the theme code component a new design is the author's own rebuild of (Make it my own, #3478), recorded as where it came from. Not offered to the model."
          ),
        name: z.string().min(1).max(60),
        description: z.string().max(300).optional(),
        category: z.enum(COMPONENT_CATEGORIES.filter((c) => c !== 'shell') as unknown as [string, ...string[]]).optional(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        icon: z
          .string()
          .regex(/^[a-z0-9-]{1,40}$/)
          .optional(),
        insertAs: z
          .enum(['section', 'element'])
          .nullable()
          .optional()
          .describe('Where Insert puts a new placement; null lets the editor tell from the design.'),
        properties: z
          .record(z.string(), z.unknown())
          .describe('The whole property schema, in order: { propName: { type, label, default, ... } } as in component.createCode.'),
        nodes: z
          .array(DESIGN_NODE)
          .min(1)
          .max(300)
          .describe('Every node of the design. Exactly one is inside no other: the root, an element that carries the component.'),
        parts: z
          .record(
            z.string(),
            z
              .object({ nodeId: DESIGN_NODE_ID, label: z.string().min(1).max(60), styleControls: z.array(z.string()).max(80).optional() })
              .strict()
          )
          .optional()
          .describe('Parts placements can style, by ID. "root" is always the root node.'),
        slots: z
          .record(
            z.string(),
            z
              .object({
                label: z.string().min(1).max(60),
                description: z.string().max(300).optional(),
                categories: z
                  .array(z.enum(COMPONENT_CATEGORIES as unknown as [string, ...string[]]))
                  .max(20)
                  .optional(),
                componentIds: z.array(z.string().min(1).max(120)).max(50).optional(),
                primitives: z
                  .array(z.enum(SLOT_PRIMITIVES as unknown as [string, ...string[]]))
                  .max(6)
                  .optional(),
                max: z.number().int().min(0).max(1000).optional()
              })
              .strict()
          )
          .optional()
          .describe('Slots each placement fills with content of its own; each is shown by one slot node.'),
        variantAxes: z
          .record(
            z.string(),
            z
              .object({
                label: z.string().min(1).max(40),
                default: z.string().optional().describe('The option placements show until they choose. Defaults to the first.'),
                options: z
                  .record(
                    z.string(),
                    z
                      .object({
                        label: z.string().min(1).max(60),
                        styles: z.record(DESIGN_NODE_ID, designStyles).optional().describe('Style rules by node ID.')
                      })
                      .strict()
                  )
                  .refine((o) => Object.keys(o).length > 0, 'An axis needs at least one option.')
              })
              .strict()
          )
          .optional()
          .describe('Independent design choices (tone, layout), each with its options.'),
        state: z
          .record(z.string(), uiStateDecl)
          .optional()
          .describe(
            'UI state the design reads in conditions ({"$state": name}) and its buttons change (stateAction), by camelCase name: { "open": { "type": "boolean" } }, { "plan": { "type": "enum", "options": ["monthly", "annual"] } }. Placements never set it.'
          )
      })
      .describe(
        'Create a managed project component, or rebuild one, from one description of its properties, design, parts, slots, variants and UI state. A rebuild replaces the whole design and its UI state; placements keep the values, list items, style changes and slot content the new contract still takes, or nothing changes.'
      ),
  'component.createFromNode': () =>
    z.object({
      type: z.literal('component.createFromNode'),
      owner,
      nodeId: z.string(),
      name: z.string().min(1).max(60)
    }),
  'component.makeUnique': () =>
    z.object({
      type: z.literal('component.makeUnique'),
      owner,
      nodeId: z.string(),
      name: z.string().max(60).optional()
    }),
  'component.detachInstance': () =>
    z
      .object({
        type: z.literal('component.detachInstance'),
        owner,
        nodeId: z.string().describe('A managed component placement on a page.')
      })
      .describe(
        "Replace one placement with ordinary page elements that look the same: its properties' current values, one copy per list item, the branches its settings show, its variant and style changes, and its slot content in place. The component and its other placements stay as they are."
      ),
  'component.duplicate': () =>
    z.object({ type: z.literal('component.duplicate'), definitionId: z.string(), name: z.string().min(1).max(60) }),
  'component.rename': () =>
    z.object({
      type: z.literal('component.rename'),
      definitionId: z.string(),
      name: z.string().min(1).max(60),
      description: z.string().max(300).optional()
    }),
  // Where Insert and quick-add put a new placement of a project component (#661), chosen in Component Studio or by a run on its design (#1980).
  'component.setInsertAs': () =>
    z
      .object({ type: z.literal('component.setInsertAs'), definitionId: z.string(), insertAs: z.enum(['section', 'element']).nullable() })
      .describe(
        "Where Insert puts a new placement: one of a page's sections, or an element inside a layout; null lets the editor tell from the design."
      ),
  // A project copy of a component that can be changed on its own: for every placement, or only some.
  'component.fork': () =>
    z.object({
      type: z.literal('component.fork'),
      definitionId: z.string(),
      placements: z
        .array(z.object({ owner, nodeId: z.string() }))
        .min(1)
        .max(60)
        .optional()
        .describe('Only these move to the copy, sharing it; the rest keep the original. Without it, every placement moves.')
    }),
  'component.convertToCode': () =>
    z.object({
      type: z.literal('component.convertToCode'),
      owner,
      nodeId: z.string(),
      name: z.string().max(60).optional()
    }),
  'component.createCode': () =>
    z.object({
      type: z.literal('component.createCode'),
      name: z.string().min(1).max(60),
      description: z.string().max(300).optional(),
      source: z.string().max(MAX_COMPONENT_SOURCE),
      properties: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(CODE_PROPERTIES_HELP + CODE_TABLE_HELP)
    }),
  'component.updateSource': () =>
    z.object({
      type: z.literal('component.updateSource'),
      definitionId: z.string(),
      source: z.string().max(MAX_COMPONENT_SOURCE),
      expectedHash: z.string().optional(),
      properties: z.record(z.string(), z.unknown()).optional().describe('Replaces the whole property schema.'),
      renames: z
        .array(z.object({ from: z.string(), to: z.string() }))
        .max(60)
        .optional()
        .describe(
          'With properties: stored properties that properties keeps under a new name (from the stored name, to its name in properties). Every placement keeps its value for them. All pairs apply at once, so two names can swap.'
        ),
      expectedPropertiesHash: z
        .string()
        .optional()
        .describe('propertiesHash() of the schema `properties` was edited from. Refused when the stored schema has changed since.')
    }),
  'component.remove': () => z.object({ type: z.literal('component.remove'), definitionId: z.string() }),
  // Editor only: lands a component package the editor read and checked. The package travels beside the batch, never
  // in it, so an operation alone can import nothing.
  'component.import': () => z.object({ type: z.literal('component.import'), importId: z.string().regex(/^imp_[A-Za-z0-9]{8}$/) }),
  'component.setPropSchema': () =>
    z.object({
      type: z.literal('component.setPropSchema'),
      definitionId: z.string(),
      prop: z.string(),
      schema: z.record(z.string(), z.unknown()).describe('{ type, label, default, ... } as in component.createCode.')
    }),
  'component.removePropSchema': () =>
    z.object({ type: z.literal('component.removePropSchema'), definitionId: z.string(), prop: z.string() }),
  // The editor's property list in Edit everywhere, or a run on the component's design (#1980).
  'component.orderProperties': () =>
    z.object({
      type: z.literal('component.orderProperties'),
      definitionId: z.string(),
      order: z
        .array(z.string())
        .describe(
          'Every property name of the component, each once, in the order placements list them. Only the order changes: every binding and placement value stays, so never remove and re-add a property to move it.'
        )
    }),
  'component.setPropDefault': () =>
    z.object({
      type: z.literal('component.setPropDefault'),
      definitionId: z.string(),
      prop: z.string(),
      value: PROP_DEFAULT_VALUE.optional(),
      // The editor's table grid changes a table default one step at a time by row and column ID, in place of `value`, so
      // a step taken right after typing in a cell never puts back what the cell held before. Never offered to a model.
      tableEdit: z.object(TABLE_EDIT_FIELDS).strict().optional()
    }),
  'component.setState': () =>
    z
      .object({
        type: z.literal('component.setState'),
        definitionId: z.string(),
        state: z
          .string()
          .describe('The UI state variable to add or change: a camelCase name such as "open" or "billing", not one of the properties.'),
        schema: uiStateDecl
      })
      .describe(
        "Declare UI state a managed component's design reads in conditions and variants and its buttons change. Placements never set it."
      ),
  'component.removeState': () => z.object({ type: z.literal('component.removeState'), definitionId: z.string(), state: z.string() }),
  'component.setPart': () =>
    z.object({
      type: z.literal('component.setPart'),
      definitionId: z.string(),
      partId: z.string(),
      nodeId: z.string(),
      label: z.string().min(1).max(60),
      styleControls: z.array(z.string()).optional()
    }),
  'component.removePart': () => z.object({ type: z.literal('component.removePart'), definitionId: z.string(), partId: z.string() }),
  // A code component's own layout controls (#6333): the variables its stylesheet reads and the canvas handles bound to
  // them, as a theme's release declares them (docs/themes.md).
  'component.setPartVariable': () =>
    z
      .object({
        type: z.literal('component.setPartVariable'),
        definitionId: z.string(),
        partId: z.string().describe('The part whose class sets the CSS property; a handle needs a named part, never "root".'),
        variable: z.string().describe('Its ID, named for what it means: copyShare. Placements set it as var:copyShare.'),
        declaration: PART_VARIABLE,
        handle: VARIABLE_HANDLE.nullable()
          .optional()
          .describe('The canvas handle that drags it. Left out keeps the one it has; null removes it.'),
        clearValues: CLEAR_VALUES
      })
      .describe(
        "Declare or change a layout control of a project code component: a bounded number its CSS reads, which each placement sets in the Inspector or by dragging a handle. Its <style> must already set the property to the default on the part's class and read it with var()."
      ),
  'component.removePartVariable': () =>
    z.object({
      type: z.literal('component.removePartVariable'),
      definitionId: z.string(),
      variable: z.string(),
      clearValues: CLEAR_VALUES
    }),
  'component.setVariant': () =>
    z.object({
      type: z.literal('component.setVariant'),
      definitionId: z.string(),
      axis: z
        .string()
        .optional()
        .describe(
          'The variant axis to add to. A new name creates the axis, with a plain "default" option that placements keep unless makeDefault is set. Defaults to the only axis, or "style".'
        ),
      axisLabel: z.string().min(1).max(40).optional(),
      prop: z
        .string()
        .max(60)
        .optional()
        .describe(
          'Code components only: the property the code takes this axis’s option through, from $props(). Left out, a new axis arrives in a property named as the axis, and an existing one keeps its own.'
        ),
      variant: z.string(),
      label: z.string().min(1).max(60),
      makeDefault: z.boolean().optional()
    }),
  'component.removeVariant': () =>
    z.object({
      type: z.literal('component.removeVariant'),
      definitionId: z.string(),
      variant: z.string(),
      axis: z.string().optional()
    }),
  'component.setSlot': () =>
    z.object({
      type: z.literal('component.setSlot'),
      definitionId: z.string(),
      slot: z.string(),
      label: z.string().min(1).max(60),
      description: z.string().max(300).nullable().optional().describe('What belongs in the slot. Left out keeps it; null removes it.'),
      categories: z
        .array(z.enum(COMPONENT_CATEGORIES as unknown as [string, ...string[]]))
        .max(20)
        .nullable()
        .optional()
        .describe(
          'Component categories the slot takes. With componentIds or primitives, the slot takes only what one of them lists; with none, anything. Left out keeps it; null removes the restriction.'
        ),
      componentIds: z
        .array(z.string().min(1).max(120))
        .max(50)
        .nullable()
        .optional()
        .describe(
          'Components the slot takes by ID, whatever their category: a catalog contract ID (such as "features.grid") or a project component definition ID. Left out keeps it; null removes the restriction.'
        ),
      primitives: z
        .array(z.enum(SLOT_PRIMITIVES as unknown as [string, ...string[]]))
        .max(6)
        .nullable()
        .optional()
        .describe(
          'Element kinds the slot takes: element (containers), text, image, link (buttons), icon, divider. Left out keeps it; null removes the restriction.'
        ),
      max: z
        .number()
        .int()
        .min(0)
        .max(1000)
        .nullable()
        .optional()
        .describe('The most children the slot holds; 0 closes it. Left out keeps it; null removes the limit.')
    }),
  'component.removeSlot': () => z.object({ type: z.literal('component.removeSlot'), definitionId: z.string(), slot: z.string() }),
  'component.containerToSlot': () =>
    z
      .object({
        type: z.literal('component.containerToSlot'),
        definitionId: z.string(),
        nodeId: z
          .string()
          .describe('A container (element) of the design. It stays, with its tag and styles; its children give way to the new slot.'),
        slot: z.string().describe("The new slot's name: a camelCase identifier no slot, property or placement of the component uses yet."),
        label: z.string().min(1).max(60),
        keep: z
          .enum(['placements', 'fallback', 'none'])
          .describe(
            "placements: each placement gets its own copy of the children, as it shows them now, in its new slot. fallback: the children stay in the design as the slot's fallback content, shown wherever a placement leaves the slot empty. none: the children are removed, and the slot starts empty everywhere."
          )
      })
      .describe(
        "Turn a container of a project component into a slot that takes anything, in one change: its children become each placement's content there, the slot's fallback content, or go."
      ),

  'theme.apply': () => z.object({ type: z.literal('theme.apply'), themeId: z.string() }),
  'theme.refresh': () =>
    z
      .object({
        type: z.literal('theme.refresh'),
        definitionIds: z.array(z.string()).optional().describe('Only these definitions. Defaults to every one that can be updated.'),
        expected: z
          .record(z.string(), z.object({ from: z.string(), to: z.string() }))
          .optional()
          .describe(
            'By definition ID, the hashes of the installed version and the newer one each update was shown with: an update that has become another since is refused, and so is one not named here.'
          ),
        release: z
          .object({
            from: z.object({ version: z.string().max(100), digest: z.string().max(100) }).strict(),
            to: z.object({ version: z.string().max(100), digest: z.string().max(100) }).strict()
          })
          .strict()
          .optional()
          .describe(
            "Move the site from the release of its own theme it uses (from) onto the newer one installed here (to), each by version and digest: its base stylesheet, style defaults, fonts and motion defaults, and every one of the theme's components that can safely take that release's version, which expected names, as each was shown ({} when none can). Components held back stay on their version. Refused when either release is another now, or the components that can update have changed."
          )
      })
      .describe(
        'Update installed theme components to the current theme version, or with release, the whole site to a newer release of its theme. Forked, project and hand-edited components are never changed.'
      ),

  'collection.create': () =>
    z
      .object({
        type: z.literal('collection.create'),
        collectionId: z
          .string()
          .max(60)
          .describe(
            'Stable lowercase ID and folder name, such as "posts" or "case-studies". "posts" is the ready-made blog: Posts at /blog/, with categories and tags.'
          ),
        ...COLLECTION_SETTINGS,
        addToNavigation: z
          .boolean()
          .optional()
          .describe(
            "Also add a link to the collection's index (its list of entries) to the shared header navigation and the shared footer's links, each while it has room (one with no links yet takes Home's link first); the result says which did (addedToNavigation, addedToFooter)."
          )
      })
      .describe('Add a collection of entries kept apart from the pages, such as blog posts or projects.'),
  'collection.update': () =>
    z.object({
      type: z.literal('collection.update'),
      collectionId: z.string(),
      ...COLLECTION_SETTINGS,
      passwordProtected: z
        .boolean()
        .optional()
        .describe(
          "true: visitors must give the site's password to see this collection's entries, index and archives, which are left out of search engines, the sitemap, feeds, site search and public pages' lists. Only a Node.js server export checks it. The author sets the password in Site visibility. false: public."
        ),
      indexLinks: z
        .object({
          pageId: z.string().optional().describe('The published page they open instead, at its top.'),
          removeMenuItems: z
            .literal(true)
            .optional()
            .describe('Takes the header and footer menu items for the index out, where the menu can do without them.')
        })
        .strict()
        .optional()
        .describe(
          'Only with `pages` turning its index off: what becomes of the links to the index, its own layouts and entries included. Links to its terms, authors and entries stay as they are.'
        ),
      termSearch: z
        .object({
          taxonomyId: z.string().max(60),
          termId: z.string().max(TERM_ID_UNITS),
          seoTitle: limited(TEXT_LIMITS.seoTitle).optional(),
          description: limited(TEXT_LIMITS.pageDescription).optional(),
          noindex: z.boolean().optional()
        })
        .strict()
        .optional()
        .describe(
          'What one term\'s archive page tells search engines, by grouping ID ("categories", "tags" or its own) and term ID: `seoTitle`, used as written ("" restores the default), `description` for search results and link previews ("" removes it: the archive then uses a sentence naming the term), and `noindex` true to ask search engines not to list it (it stays on the website and leaves the sitemap), false to allow it. Send only what changes.'
        ),
      sourceId: z
        .null()
        .optional()
        .describe(
          'null detaches it from the external source its entries are synced from, so they can be edited here. Attaching is done by a sync.'
        ),
      bringLinksHome: z
        .literal(true)
        .optional()
        .describe(
          'With sourceId null: links between its articles that still go to the source\u2019s own site become links to their entries here, where the entry and the place in its text they go to are known.'
        )
    }),
  'collection.remove': () =>
    z
      .object({ type: z.literal('collection.remove'), collectionId: z.string() })
      .describe('Delete a collection and every entry in it. Refused while anything outside it links to one of its entries.'),
  'collection.createTerm': () =>
    z
      .object({
        type: z.literal('collection.createTerm'),
        collectionId: z.string(),
        taxonomyId: z
          .string()
          .max(60)
          .describe('The grouping: "categories" or "tags" (added to a collection that has none), or another grouping the collection has.'),
        label: z
          .string()
          .min(1)
          .max(80)
          .describe("The term's name as readers see it; no other term of the grouping may have it, ignoring case."),
        termId: z
          .string()
          .max(TERM_ID_UNITS)
          .optional()
          .describe(
            'Its stable ID, also its archive address (category/<ID>/): lowercase letters, numbers and hyphens, or a name in another script as an address spells it ("京都"). Defaults to the name as an address spells it, numbered when taken.'
          )
      })
      .describe("Add a category, a tag or another term to one of a collection's groupings."),
  'collection.renameTerm': () =>
    z
      .object({
        type: z.literal('collection.renameTerm'),
        collectionId: z.string(),
        taxonomyId: z.string().max(60),
        termId: z.string().max(TERM_ID_UNITS),
        label: z.string().min(1).max(80).describe('Its new name.'),
        newTermId: z
          .string()
          .max(TERM_ID_UNITS)
          .optional()
          .describe('Its new ID and archive address. Defaults to a slug of the new name (the ID it has, when that slug is the same).')
      })
      .describe(
        'Rename a term. Its name and ID change together: every entry filed under it stays filed under it, and every list of entries that chooses it, by name or ID, goes on listing the same entries.'
      ),
  'collection.removeTerm': () =>
    z
      .object({
        type: z.literal('collection.removeTerm'),
        collectionId: z.string(),
        taxonomyId: z.string().max(60),
        termId: z.string().max(TERM_ID_UNITS)
      })
      .describe(
        'Delete a term from its grouping and from every entry filed under it. Refused while a list of entries chooses entries by it.'
      ),
  'entry.create': () =>
    z.object({
      type: z.literal('entry.create'),
      collectionId: z.string(),
      entryId: z
        .string()
        .regex(/^en_[a-z0-9]{4,32}$/)
        .optional()
        .describe('Internal: lets one batch create an entry and link to it.'),
      title: z.string().min(1).max(200),
      ...ENTRY_FIELDS,
      redirectFrom: z
        .string()
        .max(1100)
        .optional()
        .describe(
          'An address the post had on an earlier site, such as "/2019/03/winter-workshop/", kept working by sending visitors to the new entry. Nothing else may use it.'
        ),
      imported: ENTRY_IMPORTED
    }),
  'entry.update': () =>
    z.object({
      type: z.literal('entry.update'),
      collectionId: z.string(),
      entryId: z.string(),
      title: z.string().min(1).max(200).optional(),
      ...ENTRY_FIELDS,
      imported: ENTRY_IMPORTED,
      bodyPicture: z
        .object({
          block: z.number().int().min(0).describe("The picture's index among the blocks of the entry's text."),
          alt: z.string().optional().describe('Its description, on one line.'),
          caption: z.string().optional().describe('The caption shown under it; "" removes it.'),
          decorative: z
            .boolean()
            .optional()
            .describe('true: screen readers pass it over (alt=""), its description kept; false: it is described again.')
        })
        .strict()
        .optional()
        .describe(
          "Change one picture in the entry's text alone, every other block exactly as it is: its description, caption or whether it is decorative. Not with body."
        )
    }),
  'entry.reorder': () =>
    z.object({
      type: z.literal('entry.reorder'),
      collectionId: z.string(),
      entryIds: z
        .array(z.string())
        .nullable()
        .describe('Every entry of the collection exactly once, in the order chosen; null goes back to newest first.')
    }),
  'entry.remove': () =>
    z.object({
      type: z.literal('entry.remove'),
      collectionId: z.string(),
      entryId: z.string(),
      replacementEntryId: z
        .string()
        .optional()
        .describe(
          'Links to the removed entry, and its old addresses, are pointed to this entry, which needs a page of its own to take them (reference fields move only to another entry of the same collection). One of the replacements is required while anything links to it.'
        ),
      replacementPageId: z.string().optional().describe('Links to the removed entry are pointed to this page instead.')
    }),

  // Editor only: an external source's settings (#676). A credential is only ever named, by the secret the user keeps
  // outside the project.
  'source.upsert': () =>
    z
      .object({
        type: z.literal('source.upsert'),
        sourceId: z.string().max(60).describe('Stable lowercase ID and folder name, such as "team-cms".'),
        name: z.string().min(1).max(120),
        adapter: z.string().max(40).describe('The kind of source it is, which says how its records are read.'),
        collectionId: z.string().max(60).describe('The collection its records are synced into.'),
        config: z
          .record(z.string().max(40), z.unknown())
          .describe(
            'Its kind of source’s settings (an address, headers, a query…). Credentials only as { "credentials": { "<slot>": { "$secret": "<name>" } } } or ${secret:NAME} in a header or query value, never the value.'
          ),
        mapping: z
          .record(z.string().max(40), z.unknown())
          .optional()
          .describe(
            'Where each detail of an entry is read from in a record, by path ("fields.title"). Left out: the kind of source’s own reading.'
          ),
        converter: z
          .string()
          .max(60_000)
          .optional()
          .describe('The text of its converter.mjs, which puts its records in shape instead of a mapping. Left out: none.'),
        removal: z
          .enum(['unpublish', 'remove', 'keep'])
          .optional()
          .describe(
            'What a sync does with an entry the source no longer has. unpublish (the default) keeps it in the project as a draft: saved links and references remain, website exports leave it out, and a link to it on a published page stops the website export. remove deletes it, and stops the whole sync while a link, reference field or author-added redirect elsewhere still names the entry itself. keep leaves its content and draft status as they are.'
          )
      })
      .describe('Add an external source, or replace its settings whole.'),
  'source.remove': () =>
    z
      .object({ type: z.literal('source.remove'), sourceId: z.string() })
      .describe('Delete an external source. Refused while a collection is synced from it.'),

  // Editor only (#3218): the site's Shopify connection, saved from Site settings > Shopify once a test of the store
  // passed there (controller.shopifySave), never from anywhere else. The connection is checked whole as it lands, so
  // one holding anything but its own settings (a private token above all) is refused in fixed words.
  'shopify.connect': () => z.object({ type: z.literal('shopify.connect'), connection: z.record(z.string().max(40), z.unknown()) }),
  'shopify.disconnect': () => z.object({ type: z.literal('shopify.disconnect') }),
  // Editor only: a product or collection a component shows chosen again from the connected store, in place of one
  // chosen from another store (engine/shopify-bindings.ts), while the value there is still `from`.
  'shopify.remapBinding': () =>
    z.object({
      type: z.literal('shopify.remapBinding'),
      place: z.union([
        z
          .object({
            owner,
            nodeId: z.string(),
            path: z
              .array(z.union([z.string(), z.number().int().min(0)]))
              .min(1)
              .max(64)
          })
          .strict(),
        z
          .object({
            definitionId: z.string(),
            path: z
              .array(z.union([z.string(), z.number().int().min(0)]))
              .min(1)
              .max(64)
          })
          .strict()
      ]),
      from: SHOPIFY_BINDING,
      to: SHOPIFY_BINDING
    }),

  'asset.add': () =>
    z.object({
      type: z.literal('asset.add'),
      asset: z.object({
        id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/),
        name: z.string().max(200),
        file: ASSET_FILE,
        mime: z.string(),
        bytes: z.number(),
        width: z.number().optional(),
        height: z.number().optional(),
        hash: z.string(),
        kind: z.enum(['image', 'font', 'document', 'video', 'audio']),
        createdAt: z.string(),
        variants: ASSET_VARIANTS.optional(),
        copiesPending: z.literal(true).optional(),
        description: z.string().optional(),
        altSuggestion: z.string().optional(),
        altSuggestionUnchecked: z.literal(true).optional(),
        altPending: z.literal(true).optional(),
        font: FONT_FACE.optional(),
        fontSource: FONT_SOURCE.optional(),
        // Editor only (#5061): a first-party theme's sample picture, under the licence its theme gave it.
        sampleLicense: z.literal('CC0-1.0').optional(),
        // Editor only (#5205): a stock photo's credit, as the stock photo search recorded it.
        stockSource: STOCK_SOURCE.optional(),
        originalName: z.string().max(255).optional(),
        duration: AUDIO_DURATION.optional(),
        animated: z.literal(true).optional()
      })
    }),
  'asset.update': () =>
    z.object({
      type: z.literal('asset.update'),
      assetId: z.string(),
      name: z.string().max(120).optional(),
      description: limited(TEXT_LIMITS.assetDescription).optional(),
      altSuggestion: limited(TEXT_LIMITS.altSuggestion).optional(),
      // Editor only (#4263): true with altSuggestion, AI wrote those words and no one has checked them yet; false, the
      // author checked the suggestion as it is. Different words without it are the author's, and clear it.
      altSuggestionUnchecked: z.boolean().optional(),
      font: FONT_FACE.optional(),
      // Editor only: the font library's record of where a font file it already holds came from (#1916).
      fontSource: FONT_SOURCE.optional(),
      groups: z
        .array(z.string().max(GROUP_NAME_LIMIT * 4))
        .max(GROUPS_PER_IMAGE)
        .optional()
        .describe(
          `For an image: every group of the author's it is in, by name (at most ${GROUP_NAME_LIMIT} characters each), replacing its list; [] takes it out of every group. Groups only sort the library in Assets and never reach the website. Read an image's groups with search_assets and keep the ones it should stay in.`
        )
    }),
  'asset.remove': () =>
    z.object({
      type: z.literal('asset.remove'),
      assetId: z.string(),
      fontUses: z
        .union([z.literal('keep'), z.literal('fallback'), z.object({ replaceWith: z.string().min(1).max(200) })])
        .optional()
        .describe(
          'Editor only, for a font file whose family the site uses, after the author has seen what changes: keep the family on its other files; fall back, taking the family out of every style (each falls back to its next font); or put another font stack in place of the family.'
        )
    }),
  'asset.replace': () =>
    z.object({
      type: z.literal('asset.replace'),
      assetId: z.string(),
      withAssetId: z.string(),
      keepAlt: z
        .boolean()
        .optional()
        .describe(
          'Keep every use’s alt text as it is, for a copy of the same picture. Otherwise a use with the old image’s suggested alt text takes the new image’s.'
        ),
      // Editor only: the uses the author chose. Every one must still show the image, or nothing is replaced.
      uses: z.array(IMAGE_USE).min(1).optional().describe('Replace only these uses of the image. Without it, every use is replaced.')
    }),
  // Editor only: the file an existing library image or document has, after the author located or chose it. Its uses
  // and descriptions stay, as does a name the author chose (one still the old file's own follows the new file); the
  // file details are replaced as a whole. An image's crop and turn (#1932) carried over to its new file (#4640) comes
  // as `edit`, with the new file as its source: the file details are then the edited picture, its copies to be made.
  'asset.relink': () =>
    z.object({
      type: z.literal('asset.relink'),
      assetId: z.string(),
      file: ASSET_FILE,
      mime: RELINK_MIME,
      bytes: z.number(),
      hash: z.string(),
      width: z.number().optional(),
      height: z.number().optional(),
      variants: ASSET_VARIANTS.optional(),
      originalName: z.string().max(255).optional(),
      duration: AUDIO_DURATION.optional(),
      animated: z.literal(true).optional(),
      edit: IMAGE_EDIT.extend({
        source: z.object({
          file: ASSET_FILE,
          mime: RELINK_MIME,
          bytes: z.number().int().nonnegative(),
          hash: z.string().regex(/^[a-f0-9]{64}$/),
          width: z.number().int().positive(),
          height: z.number().int().positive()
        })
      }).optional(),
      copiesPending: z.literal(true).optional()
    }),
  // Editor only: a library image cropped and turned in Assets (#1932), or with `edit` null shown as it was before.
  // The file details are the picture now shown, already written, whose copies are made once it lands (copiesPending);
  // the picture it was made from is kept on the image. Its uses, name and descriptions stay.
  'asset.edit': () =>
    z.object({
      type: z.literal('asset.edit'),
      assetId: z.string(),
      edit: IMAGE_EDIT.nullable(),
      file: ASSET_FILE,
      mime: RELINK_MIME,
      bytes: z.number().int().nonnegative(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      copiesPending: z.literal(true).optional()
    }),
  // Editor only: a library image converted in place to AVIF or WebP in Assets (#4635). The file details are the same
  // picture in the new format, already written, whose copies are made once it lands (copiesPending). Its uses, name,
  // descriptions and alt text stay; a crop it had is now part of its picture.
  'asset.convert': () =>
    z.object({
      type: z.literal('asset.convert'),
      assetId: z.string(),
      file: ASSET_FILE,
      mime: z.enum(['image/avif', 'image/webp']),
      bytes: z.number().int().nonnegative(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      copiesPending: z.literal(true).optional()
    }),
  // Editor only (#4266): alt text written with AI for a library image and accepted in a bulk run's review. It becomes
  // the image's suggested alt text, checked, and fills each of its uses that has none of its own and isn't decorative.
  // An image removed, given a suggestion meanwhile, or whose file is no longer `hash`, is left as it is.
  // `pending` (#4269), the main process's own: alt text written automatically for a picture still waiting for it
  // (AssetRecord.altPending). It stays unchecked, and an image no longer waiting is left as it is; no text (a decorative
  // verdict, or a picture the assistant described) only ends the wait.
  'asset.fillAlt': () =>
    z.object({
      type: z.literal('asset.fillAlt'),
      assetId: z.string(),
      alt: limited(TEXT_LIMITS.altSuggestion),
      hash: z.string().optional(),
      pending: z.literal(true).optional()
    })
});

export type OperationType = keyof typeof OPERATION_SCHEMAS;
export const EditOperationSchema = z.lazy(() =>
  z.discriminatedUnion(
    'type',
    Object.values(OPERATION_SCHEMAS) as unknown as [
      z.ZodObject<{ type: z.ZodLiteral<string> }>,
      ...z.ZodObject<{ type: z.ZodLiteral<string> }>[]
    ]
  )
);

export type Op<T extends OperationType> = z.infer<(typeof OPERATION_SCHEMAS)[T]>;
export type EditOperation = { [K in OperationType]: Op<K> }[OperationType];

export interface EditScope {
  kind: 'selection' | 'page' | 'component' | 'site';
  targetIds: string[];
}

export interface EditBatch {
  expectedRevision?: number;
  scope?: EditScope;
  operations: EditOperation[];
  /** Human readable label for history. */
  label?: string;
}

/**
 * Every code a change or an AI tool result can fail with. BUSY: the project is held by another
 * writer for now. ONE_CHANGE_PER_TURN: a second change in one model step, skipped. UPDATE_HELD: a theme component update
 * this project cannot take yet. SAVE_FAILED: the editor's change could not be written to the project's folder (its
 * `details.save` says whether reopening the project finishes it); an AI run's save that fails ends the run instead.
 */
export const TOOL_ERROR_CODES = [
  'INVALID_ARGUMENT',
  'STALE_REVISION',
  'SCOPE_MISMATCH',
  'PATH_DENIED',
  'VALIDATION_FAILED',
  'CONFLICT',
  'CANCELLED',
  'BUSY',
  'ONE_CHANGE_PER_TURN',
  'UPDATE_HELD',
  'SAVE_FAILED'
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

/** Why a change or a tool call failed. `recoverable`: a corrected or later call can still succeed in this run. */
export interface ToolError {
  code: ToolErrorCode;
  /** What the model is told: what failed and what to do, in the tools' and operations' own names. */
  message: string;
  recoverable: boolean;
  details?: unknown;
  /**
   * What the author is shown for the failed step (#1416), where `message` speaks to the model. The model's copy of the
   * result never carries it (serializeResult).
   */
  author?: string;
}

/**
 * A contact detail of the site's that an author's edit of a placement's own text or link stopped showing (#6839): the
 * places the edit changed, which followed Site details until then. Read with the project as it is by detailOffer
 * (engine/business-details.ts).
 */
export interface DetailDeparture {
  detail: 'email' | 'telephone';
  /** The site's own value, which those places showed. */
  from: string;
  /** Each place, texts before links: its placement, and the field's name there. */
  spots: Array<{ owner: OwnerRef; nodeId: string; key: string }>;
}

export interface ApplyResult {
  ok: boolean;
  revision: number;
  /** Per-operation results such as new node or page IDs. */
  results?: Array<Record<string, unknown>>;
  changed?: string[];
  /** The history entry the change was recorded in, so an Undo offered for it reverses that entry and no other. */
  entryId?: string;
  /** An Undo or Redo of one History step: that step's label, as History names it. */
  label?: string;
  /** An Undo or Redo of presses sent together (HistoryExpectation.count, #5305): how many History steps it took. */
  historySteps?: number;
  /**
   * An Undo or Redo of AI steps (#1974): the API endpoint files it left as they were, saved outside the app in the moment
   * before they moved. The rest of the change was made.
   */
  kept?: string[];
  /**
   * Actionable warnings about motion or Svelte updates in a component the assistant just saved.
   */
  codeWarnings?: Array<{
    definitionId: string;
    code: 'MOTION_UNGUARDED' | 'MOTION_HIDDEN' | 'SVELTE_NON_REACTIVE';
    message: string;
    line?: number;
  }>;
  /**
   * A page layout or pattern placed without the sample pictures it shows (#4055): why they could not be added to the
   * library. The content was placed, its pictures empty.
   */
  samplePicturesProblem?: string;
  /** The site's contact details the author's edit stopped a place from showing, to offer the new value to the rest (#6839). */
  departed?: DetailDeparture[];
  error?: ToolError;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Fields whose string values are used as lookup keys. Content (text, labels) may contain any words. */
const KEY_FIELDS = /(^id$|Id$|^prop$|^field$|^property$|^variant$|^axis$|^slot$|^parentId$|^bind$|^\$prop$|^\$item$|^\$state$)/;
/**
 * An operation's own lists of IDs (`pageIds`, `nodeIds`): lookup keys too. Only the operation's top-level fields,
 * never the content it carries, where a property may be named anything and hold any words.
 */
const KEY_LIST_FIELDS = /Ids$/;
/** Whether a value under key `k` is read as a lookup key, so it may never be `__proto__`, `constructor` or `prototype`. */
export const isLookupKey = (k: string, v: unknown) => KEY_FIELDS.test(k) && typeof v === 'string' && FORBIDDEN_KEYS.has(v);
const forbiddenList = (k: string, x: unknown) =>
  KEY_LIST_FIELDS.test(k) && Array.isArray(x) && x.some((e) => typeof e === 'string' && FORBIDDEN_KEYS.has(e));
function hasForbidden(v: unknown, depth = 0): boolean {
  if (depth > 12) return true;
  if (Array.isArray(v)) return v.some((x) => hasForbidden(x, depth + 1));
  if (v && typeof v === 'object')
    return Object.entries(v).some(
      ([k, x]) =>
        FORBIDDEN_KEYS.has(k) ||
        (KEY_FIELDS.test(k) && typeof x === 'string' && FORBIDDEN_KEYS.has(x)) ||
        (depth === 0 && forbiddenList(k, x)) ||
        hasForbidden(x, depth + 1)
    );
  return false;
}

export function validateOperation(op: unknown): { ok: true; op: EditOperation } | { ok: false; message: string } {
  if (!op || typeof op !== 'object' || !('type' in op)) return { ok: false, message: 'Operation must be an object with a "type".' };
  // Object-prototype names are never valid IDs or keys; rejecting them keeps lookups safe.
  if (hasForbidden(op)) return { ok: false, message: 'Operation contains a reserved name.' };
  const type = String((op as { type: unknown }).type);
  const schema = Object.hasOwn(OPERATION_SCHEMAS, type) ? OPERATION_SCHEMAS[type as OperationType] : undefined;
  if (!schema)
    return {
      ok: false,
      message: `Unknown operation type "${(op as { type: string }).type}". Valid types: ${Object.keys(OPERATION_SCHEMAS).join(', ')}.`
    };
  const r = schema.safeParse(op);
  if (!r.success) return { ok: false, message: r.error.issues.map((i) => `${i.path.join('.') || 'operation'}: ${i.message}`).join('; ') };
  return { ok: true, op: r.data as EditOperation };
}
