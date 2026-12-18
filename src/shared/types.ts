/**
 * Canonical project document types.
 *
 * These are the authoritative, versioned authoring documents stored under `siteorigin/`.
 * Svelte routes, components and stylesheets are derived from them by the generator.
 */
import type { ScrollMotion } from './scroll-motion';
import type { RichListType, RichSpan, RichText } from './richtext';
import type { CrawlerPolicy } from './crawler-policy';
import type { CollectionQuery } from './collection-query';
import type { ImageEdit } from './image-edit';
import type { ArchivePreset } from './archive-presets';
import type { PaintNode } from './section-paint';
import type { HealthRules } from './health-rules';
import type { WordpressMigrationDoc } from './wordpress-migration';
import { RESPONSIVE_SCOPES, type ResponsiveScope } from './responsive-scopes';

export type { RichBlock, RichImageBlock, RichListBlock, RichListType, RichSpan, RichText, RichTextBlock } from './richtext';

/** The document format every canonical document carries. Any other is refused (see `./format`). */
export const SCHEMA_VERSION = 19;
export const GENERATOR_VERSION = '0.1.0';

/** The screen sizes and where their rules apply live in `./responsive-scopes`, which every consumer follows. */
export { RESPONSIVE_SCOPES, SCREEN_SIZES, type ResponsiveScope, type ScreenSize } from './responsive-scopes';

/**
 * Width ranges of the nearest query container around an element (an ancestor whose `containerType` is `inline-size`,
 * such as a column), rather than of the screen: a card in a narrow sidebar column stacks while the same card in the wide
 * main column beside it stays side by side, at one screen size. They never overlap (see shared/styles
 * `CONTAINER_QUERIES`), and without a query container around the element none of them applies. Written after every
 * screen-size rule of the same layer, so a container range wins over a screen size there.
 */
export const CONTAINER_SCOPES = ['cq-narrow', 'cq-medium', 'cq-wide'] as const;
export type ContainerScope = (typeof CONTAINER_SCOPES)[number];
export const isContainerScope = (scope: unknown): scope is ContainerScope => (CONTAINER_SCOPES as readonly unknown[]).includes(scope);
/** Where a bucket of styles applies: every size (`base`), one screen size, or one width range of the query container. */
export type StyleScope = ResponsiveScope | ContainerScope;
export const STYLE_SCOPES: readonly [StyleScope, ...StyleScope[]] = [...RESPONSIVE_SCOPES, ...CONTAINER_SCOPES];

/**
 * Interactive states a style rule can be limited to: `groupHover` (the pointer anywhere over the nearest interaction
 * group around it, on devices that hover) and `groupFocus` (focus anywhere inside that group, `:focus-within`), then
 * the element's own `hover` (pointer over it), `focus` (keyboard focus, as `:focus-visible` shows it) and `active`
 * (while pressed), then `selected` (its button is the chosen tab, an on toggle or an open disclosure: `aria-selected`,
 * `aria-pressed` or `aria-expanded` is "true"). Listed in the order the stylesheet writes them, so a later state wins
 * while several hold at once: an element's own state beats its group's, and a chosen button keeps its look under the
 * pointer, focus and press. A selected rule is also written heavier than every layer's other rules (see
 * SELECTED_STATE_BOOST).
 */
export const STYLE_STATES = ['groupHover', 'groupFocus', 'hover', 'focus', 'active', 'selected'] as const;
export type StyleState = (typeof STYLE_STATES)[number];
/** The states that follow the nearest interaction group around an element (see `ElementNode.interactionGroup`). */
export const GROUP_STYLE_STATES = ['groupHover', 'groupFocus'] as const;
export type GroupStyleState = (typeof GROUP_STYLE_STATES)[number];
export const isGroupStyleState = (state: StyleState | undefined | null): state is GroupStyleState =>
  state === 'groupHover' || state === 'groupFocus';
/**
 * Where one bucket of styles applies: a size range or container width range, or one of those in one interactive state
 * (`phone:hover`, `cq-narrow:hover`).
 */
export type StyleScopeKey = StyleScope | `${StyleScope}:${StyleState}`;

/** The key a size range's rules in one state (or, without one, its resting rules) are stored under. */
export const styleScopeKey = (scope: StyleScope, state?: StyleState): StyleScopeKey => (state ? `${scope}:${state}` : scope);

/** The size range and state a stored key names, or null for a key that names none (a hand-edited document). */
export function parseStyleScopeKey(key: string): { scope: StyleScope; state?: StyleState } | null {
  const [scope, state, ...rest] = key.split(':');
  if (rest.length || !(STYLE_SCOPES as readonly string[]).includes(scope)) return null;
  if (state === undefined) return { scope: scope as StyleScope };
  return (STYLE_STATES as readonly string[]).includes(state) ? { scope: scope as StyleScope, state: state as StyleState } : null;
}

/**
 * A style's link to a site token. A colour link can paint the token at part strength: `alpha` from 0 to 1 (0.7 is
 * 70%), mixed with transparent, for a see-through surface that still follows the token.
 */
export type StyleTokenRef = { token: string; alpha?: number };
/** The box a background layer is placed in (its origin) or cut to (its clip). */
export type BackgroundBox = 'border-box' | 'padding-box' | 'content-box';
export type BackgroundRepeat = 'repeat' | 'repeat-x' | 'repeat-y' | 'no-repeat';
/**
 * A library image as a background layer (a hero's photograph): how it fills the box (`cover`, the default, `contain`,
 * or `tile`, its own size or `tileSize` pixels wide), the point that stays in view when it is cropped ("X% Y%", centred
 * by default), how it repeats (by default a tile repeats and a picture sized to the box doesn't) and whether it stays put
 * as the page scrolls (`fixed`).
 */
export type BackgroundImageLayer = {
  type: 'image';
  assetId: string;
  size?: 'cover' | 'contain' | 'tile';
  tileSize?: number;
  position?: string;
  repeat?: BackgroundRepeat;
  attachment?: 'scroll' | 'fixed';
  origin?: BackgroundBox;
  clip?: BackgroundBox;
};
/**
 * One layer of a background stack: a library image, one gradient, or a flat colour (an overlay keeping text on a
 * picture readable). A gradient's or colour's text may follow a site colour by its variable. Each layer may be placed in
 * (`origin`) and cut to (`clip`) the border, padding or content box.
 */
export type BackgroundLayer =
  | BackgroundImageLayer
  | { type: 'gradient'; gradient: string; origin?: BackgroundBox; clip?: BackgroundBox }
  | { type: 'color'; color: string; origin?: BackgroundBox; clip?: BackgroundBox };
/**
 * The `backgroundImage` style value: an element's background layers, the top one first, over its `background` colour
 * (see shared/background-image.ts). An empty list turns off the layers set elsewhere. It never names a token.
 */
export type BackgroundImageValue = { layers: BackgroundLayer[]; token?: never };
/**
 * A rule in a managed design that follows one of its component's site style properties (`type: "token"`): each
 * placement's chosen token paints it. Only an element of the design's own tree holds one, in its own or an option's
 * rules, never a placement (see shared/styles.ts `stylePropBindingError`).
 */
export type StylePropRef = { $prop: string; token?: never };
/**
 * One CSS filter function in a `filter` list: `amount` is a length for blur, degrees for hue-rotate and a factor (1 is
 * 100%) for the rest. A drop shadow's colour may follow a site colour by its variable. A hidden layer is kept, unwritten.
 */
export type FilterLayer =
  | { kind: 'blur'; amount: string; hidden?: boolean }
  | { kind: 'brightness' | 'contrast' | 'grayscale' | 'saturate' | 'sepia' | 'hue-rotate'; amount: number; hidden?: boolean }
  | { kind: 'drop-shadow'; x: string; y: string; blur: string; color: string; hidden?: boolean };
/** The `filter` style value: its layers in the order they apply (see shared/filters.ts). Only `filter` holds one. */
export type FilterValue = { layers: FilterLayer[]; token?: never };
/** One text shadow. Its colour may follow a site colour by its variable. A hidden one is kept, unwritten. */
export type TextShadowLayer = { x: string; y: string; blur: string; color: string; hidden?: boolean };
/** The `textShadow` style value, the first on top (see shared/text-shadows.ts). Only `textShadow` holds one. */
export type TextShadowValue = { shadows: TextShadowLayer[]; token?: never };
/**
 * One function of a `transform` stack: each axis is CSS text (a length, an angle or a factor, or one calc(), var(),
 * min(), max() or clamp() expression), so units and expressions survive. A hidden layer is kept, unwritten.
 */
export type TransformLayer =
  | { kind: 'move' | 'scale' | 'rotate'; x: string; y: string; z: string; hidden?: boolean }
  | { kind: 'skew'; x: string; y: string; hidden?: boolean };
/**
 * The `transform` style value: its functions in the order they apply, after an optional self `perspective()`, which is
 * always written first (see shared/transforms.ts). Only `transform` holds one.
 */
export type TransformValue = { transforms: TransformLayer[]; perspective?: string; token?: never };
/**
 * One transition in a `transition` list: a CSS property (or a group of them, see shared/transitions.ts) with its own
 * timing. Times keep the unit they were written in (`200ms`, `1.2s`); an easing is a keyword or a cubic Bézier. A
 * hidden layer is kept, unwritten.
 */
export type TransitionLayer = { property: string; duration: string; delay?: string; easing?: string; hidden?: boolean };
/** The `transition` style value as a list (see shared/transitions.ts). Only `transition` holds one. */
export type TransitionValue = { transitions: TransitionLayer[]; token?: never };
/**
 * A literal style value, a reference to a site token, background layers (`backgroundImage` only), a filter list
 * (`filter` only), a list of text shadows (`textShadow` only), a transform stack (`transform` only), a transition
 * list (`transition` only), or (in a managed design) a component's site style property.
 */
export type StyleValue =
  | string
  | number
  | boolean
  | StyleTokenRef
  | BackgroundImageValue
  | FilterValue
  | TextShadowValue
  | TransformValue
  | TransitionValue
  | StylePropRef;
export type StyleProps = Record<string, StyleValue>;
/**
 * Style rules by where they apply: each size range's resting rules, and the rules for its interactive states, side by
 * side in one map (`{ base: {...}, "base:hover": {...}, "phone:focus": {...} }`). Every value is one set of style
 * properties, so whatever walks every rule (token use, copying) reads states without knowing of them.
 */
export type ResponsiveStyles = Partial<Record<StyleScopeKey, StyleProps>>;

export type LinkType =
  'none' | 'page' | 'url' | 'email' | 'tel' | 'anchor' | 'document' | 'entry' | 'collection' | 'feed' | 'storefront' | 'payment';
/** The relationships an author can declare on a link to another site, in the order they are stored and written. */
export const LINK_RELS = ['nofollow', 'sponsored', 'ugc'] as const;
export type LinkRel = (typeof LINK_RELS)[number];
export interface LinkValue {
  type: LinkType;
  /**
   * Page ID, URL, email address, telephone number, anchor ID, a document's asset ID, a collection entry's ID or (for
   * a link to a collection's index, the first page of its list) the collection's ID, depending on `type`. A `feed` link's target is the site's RSS feed's address, `/rss.xml`. A `storefront` link's is a page of the connected Shopify store's storefront: `shop`, `search`, `cart`, `products/{handle}` or `collections/{handle}`. Entry IDs are
   * unique across the project, so an entry link names no collection. A `payment` link's is the https:// checkout
   * address of a hosted payment provider (shared/payment-links.ts, #5508).
   */
  target: string;
  /** On a `page` or an `entry` link: the ID of the section, or the place in the entry's text (#6187), it goes to. */
  anchor?: string;
  /**
   * What follows an entry's, a page's or a library file's address, from its "?" on ("?mode=briefing"): kept on `entry`,
   * `page` and `document` links only, as the address spells it (see linkQuery), and left out when there is none. Rich
   * text keeps one on an entry's or a file's link alone; a link field keeps a page's too (#6136). A file's is never part
   * of which file it is: the file is the asset `target` names (#6192).
   */
  query?: string;
  /**
   * On a `document` link only: what follows the file's address after its "#", without it ("page=2"), as a PDF viewer
   * reads it (#6192). Kept as the address spelled it (see linkFragment), and left out when there is none.
   */
  fragment?: string;
  /**
   * On a `document` link only: the file opens in the visitor's browser, as a plain link to it does and as a WordPress
   * File block's title does (#6191, #6192), instead of being saved under its library name. Left out for a download,
   * which is what a document link picked in the editor does. Only a link that opens can take a new tab.
   */
  open?: true;
  /**
   * On a `collection` link: the archive of one term of the collection's groupings, in place of its index, in text or
   * a link field (#2278, #3140). It follows the term's renames, goes to the index when the term is removed, and shows
   * its words alone while the term has no archive.
   */
  term?: { taxonomy: string; id: string };
  /**
   * On a `collection` link: the archive of one author of the site's directory in the collection, in place of its index
   * (#4338). Only an entry's `authors.links` gives one, worked out when the site is generated and never stored: it shows
   * its words alone while the author has no archive there.
   */
  authorId?: string;
  newTab?: boolean;
  /**
   * What a web address link says about where it goes (a paid placement, an untrusted citation): kept on `url` links
   * only, each token once, in LINK_RELS order, and left out when there are none. The site adds `noopener noreferrer`
   * itself when the link opens a new tab; those are never stored.
   */
  rel?: LinkRel[];
  /**
   * Each click on the link records one event in the site's analytics (#3614, shared/link-count.ts): kept on `url` and
   * `document` links only, and left out when they are not counted. `event` names it; without one, the event is named
   * by the link's own words as a visitor sees them.
   */
  count?: LinkCount;
  /**
   * On a `payment` link only: what the checkout costs, as the author writes it (`USD 50`, `From €120`), shown after the
   * link's words. It is display copy: the provider decides what is charged. Left out when there is none.
   */
  price?: string;
}
/** How a link's clicks are counted (LinkValue.count). */
export interface LinkCount {
  /** The event's name, at most LINK_EVENT_MAX characters; left out for the link's own words. */
  event?: string;
}

export interface ImageValue {
  assetId: string | null;
  alt: string;
  decorative?: boolean;
}

/**
 * The video a video property plays (#1899): a library video, by its ID, or the address the author pasted (a YouTube or
 * Vimeo video, or an MP4 or WebM file on the web). Always exactly one of the two; `{ url: '' }` is no video.
 */
export type VideoValue = { assetId: string } | { url: string };

/**
 * The recording an audio property plays (#1945): a library recording, by its ID, or the https:// address the author
 * pasted. Always exactly one of the two; `{ url: '' }` is no recording.
 */
export type AudioValue = { assetId: string } | { url: string };

/**
 * Where a value is: in an element (`owner`, `nodeId`) or in a component property's starting value (`definitionId`);
 * `path` steps from there to it by key, and through list items by their ID (by position, for one without).
 */
export type ValuePlace = ({ owner: OwnerRef; nodeId: string } | { definitionId: string }) & { path: Array<string | number> };

/**
 * A use of a library image whose alternative text a replacement left for the author to check: one that keeps a
 * description of its own (`custom`), or one left with none (`missing`), such as an inherited description that went
 * because the new image suggests none. `alt` is the text it was left with. A picture in a post's text is in an entry
 * (EntryPlace).
 */
export type AltReview = (ValuePlace | EntryPlace) & { reason: 'custom' | 'missing'; alt: string };

/**
 * Where a value in a collection entry is: `path` steps from the entry to it as in ValuePlace. A picture in its text is
 * `['body', i]`, its block's position in the text, since a block has no ID.
 */
export type EntryPlace = { collectionId: string; entryId: string; path: Array<string | number> };

/**
 * One use of a library image, as a replacement in some places names it: an image value in an element (`node`) or in
 * a component property's starting value (`default`), reached by `path` as in ValuePlace but through list items only by
 * their ID; a page's sharing image; the site's browser tab icon or sharing image; or an author's portrait (#4325).
 */
export type ImageUseTarget =
  | { kind: 'node'; owner: OwnerRef; nodeId: string; path: string[] }
  | { kind: 'default'; definitionId: string; path: string[] }
  | { kind: 'pageSharing'; pageId: string }
  | { kind: 'site'; field: 'favicon' | 'socialImage' | 'logo' }
  | { kind: 'authorAvatar'; authorId: string };

/**
 * Binding to a property of the enclosing component, or a field of the current repeated item. `field` names one
 * field of an object property (`{ $prop: 'primary', field: 'label' }`); without it the whole value is bound.
 * Inside a collection's layout template (and only there), `{ $entry: field }` reads a field of the entry the template
 * is shown for (see shared/entry-fields.ts).
 */
export type Binding = { $prop: string; field?: string } | { $item: string } | EntryBinding;
export type Bindable<T> = T | Binding;
/**
 * A read of one field of the collection entry a layout template is shown for: `title`, `body`, `field.price`... A
 * placed section's list property reading a list field also names, in `fields`, the cell of each row that fills each of
 * its item fields (item field → cell, see shared/entry-list-binding.ts); without it, each is filled from the cell of
 * its own name.
 */
export type EntryBinding = { $entry: string; fields?: Record<string, string> };

export function isBinding(v: unknown): v is Binding {
  return !!v && typeof v === 'object' && ('$prop' in (v as object) || '$item' in (v as object) || '$entry' in (v as object));
}

/** A read of an entry field, and nothing else: a value that also names a property or an item field is neither. */
export function isEntryBinding(v: unknown): v is EntryBinding {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof (v as { $entry?: unknown }).$entry === 'string' &&
    !Object.hasOwn(v, '$prop') &&
    !Object.hasOwn(v, '$item') &&
    !Object.hasOwn(v, '$state')
  );
}

/**
 * A read of one of the definition's own UI state variables (`ComponentDefinition.state`). Only conditions and the
 * variant axes of nested components read state: content (text, links, images) always comes from properties.
 */
export type StateRef = { $state: string };
/** What a condition or a nested component's variant axis can read: a property, a list item field or UI state. */
export type BindingRef = Binding | StateRef;

/** A read of UI state, and nothing else: a value that also names a property or an item field is neither. */
export function isStateRef(v: unknown): v is StateRef {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, '$state') && !isBinding(v);
}

export function isBindingRef(v: unknown): v is BindingRef {
  return isBinding(v) || isStateRef(v);
}

/** A value a condition can compare a bound value with. */
export type ConditionValue = string | number | boolean;
/** A bound value compared with a literal: equal (`eq`) or not equal (`ne`). */
export type Comparison = { ref: BindingRef; eq: ConditionValue } | { ref: BindingRef; ne: ConditionValue };
/** What `when` and `unless` test: a bound value being present, or a bound value compared with a literal. */
export type Condition = BindingRef | Comparison;

export function isComparison(v: unknown): v is Comparison {
  if (!v || typeof v !== 'object' || !isBindingRef((v as { ref?: unknown }).ref)) return false;
  return Object.hasOwn(v, 'eq') !== Object.hasOwn(v, 'ne');
}

/** The binding a condition reads, or undefined for a value that is not a condition. */
export function conditionRef(c: unknown): BindingRef | undefined {
  if (isComparison(c)) return c.ref;
  return isBindingRef(c) ? c : undefined;
}

/**
 * Whether a condition holds for the value its binding resolves to. `present` judges a plain binding (the
 * generated site's `has`); a comparison is strict equality, so `true` never equals `"true"`.
 */
export function conditionHolds(c: Condition, value: unknown, present: (v: unknown) => boolean): boolean {
  if (!isComparison(c)) return present(value);
  return 'eq' in c ? value === c.eq : value !== c.ne;
}

/** Where a link node shows its icon, relative to its label. */
export type IconPosition = 'start' | 'end';
export const ICON_POSITIONS: IconPosition[] = ['start', 'end'];

/** What clicking a container does (`ElementNode.action`): nothing, open its image full size, or follow its link. */
export type ElementAction = 'none' | 'image' | 'link';
export const ELEMENT_ACTIONS: ElementAction[] = ['none', 'image', 'link'];
/**
 * How a container a component's yes/no UI state opens shows over the page (`ElementNode.overlay`): a dialog in the
 * middle, or a drawer sliding in from the start or end side (left or right, following the text's direction) or the
 * bottom.
 */
export type OverlayMode = 'dialog' | 'drawer-start' | 'drawer-end' | 'drawer-bottom';
export const OVERLAY_MODES: readonly OverlayMode[] = ['dialog', 'drawer-start', 'drawer-end', 'drawer-bottom'];

/**
 * How a section or container enters the first time it scrolls into view (`appear`). Content is always visible until
 * the site's runtime arms it, so a page without JavaScript, a printout and a visitor who asks for reduced motion see
 * everything at once.
 */
export type AppearPreset = 'fade' | 'lift' | 'scale-subtle';
export const APPEAR_PRESETS: AppearPreset[] = ['fade', 'lift', 'scale-subtle'];
export const isAppearPreset = (v: unknown): v is AppearPreset => typeof v === 'string' && (APPEAR_PRESETS as string[]).includes(v);
/**
 * How an image enters the first time it scrolls into view (`ImageNode.appear`), always inside its own frame, so its
 * box never moves and its crop holds: `settle` fades it in while it eases from slightly larger to its size; `reveal`
 * uncovers it from its bottom edge (`reveal-top`, `reveal-left`, `reveal-right`: from that edge instead), and a reveal
 * ending in `-settle` eases it to its size as it uncovers. Only images take them, and images take only them: a photo
 * that slides is what visitors most often want switched off.
 */
export const REVEAL_EDGES = ['bottom', 'top', 'left', 'right'] as const;
export type RevealEdge = (typeof REVEAL_EDGES)[number];
export const IMAGE_APPEAR_PRESETS = [
  'settle',
  'reveal',
  'reveal-top',
  'reveal-left',
  'reveal-right',
  'reveal-settle',
  'reveal-top-settle',
  'reveal-left-settle',
  'reveal-right-settle'
] as const;
export type ImageAppearPreset = (typeof IMAGE_APPEAR_PRESETS)[number];
export const isImageAppearPreset = (v: unknown): v is ImageAppearPreset =>
  typeof v === 'string' && (IMAGE_APPEAR_PRESETS as readonly string[]).includes(v);
/** A reveal's edge and whether it settles in as it uncovers, or nothing for an entrance that is not a reveal. */
export function revealParts(preset: unknown): { edge: RevealEdge; settle: boolean } | undefined {
  const m = isImageAppearPreset(preset) ? /^reveal(?:-(top|left|right))?(-settle)?$/.exec(preset) : null;
  return m ? { edge: (m[1] as RevealEdge | undefined) ?? 'bottom', settle: !!m[2] } : undefined;
}
/** The reveal preset for an edge, settling in or not. */
export const revealPreset = (edge: RevealEdge, settle: boolean): ImageAppearPreset =>
  `reveal${edge === 'bottom' ? '' : `-${edge}`}${settle ? '-settle' : ''}` as ImageAppearPreset;

/**
 * How a plain-text heading enters the first time it scrolls into view (`TextNode.appear`): `words` brings its words in
 * one after another, rising and fading, once; `lines` brings its lines up one after another, each rising out of its
 * own line box, once. Only headings take one, never body text. The site never changes how a heading wraps or reads:
 * one whose lines it cannot set apart that way brings its words in instead, and one it cannot split at all fades in
 * whole.
 */
export type TextAppear = 'words' | 'lines';
export const TEXT_APPEAR_PRESETS: TextAppear[] = ['words', 'lines'];
export const isTextAppearPreset = (v: unknown): v is TextAppear => typeof v === 'string' && (TEXT_APPEAR_PRESETS as string[]).includes(v);
/**
 * Which way a lift travels as it enters (`appearFrom`): up from below, the default, or down from above, for content
 * that sits low on the screen. Only a lift travels; the other entrances ignore it. Absent: what the design chooses for
 * its root (a placement's), else from below.
 */
export type AppearFrom = 'below' | 'above';
export const APPEAR_FROMS: AppearFrom[] = ['below', 'above'];
export const isAppearFrom = (v: unknown): v is AppearFrom => typeof v === 'string' && (APPEAR_FROMS as string[]).includes(v);
/**
 * How many short steps an entrance waits before it starts (`appearDelay`), so a design can bring its parts in one after
 * another (a hero's heading, then its text, then its button). It adds to a staggered item's own step, the total
 * capped. Absent: what the design chooses for its root (a placement's), else none.
 */
export type AppearDelay = 0 | 1 | 2 | 3;
export const APPEAR_DELAYS: AppearDelay[] = [0, 1, 2, 3];
export const isAppearDelay = (v: unknown): v is AppearDelay => typeof v === 'number' && (APPEAR_DELAYS as number[]).includes(v);
/**
 * How content a component's UI state shows comes into view each time a visitor's click shows it (`stateEnter`): it
 * fades in, or fades in while it lifts a short way into place. Never on the first draw, in print, without scripts or
 * for a visitor who asks for reduced motion, where it simply shows; hiding it is always at once.
 */
export type StateEnter = 'fade' | 'lift';
export const STATE_ENTERS: readonly StateEnter[] = ['fade', 'lift'];
export const isStateEnter = (v: unknown): v is StateEnter => typeof v === 'string' && (STATE_ENTERS as readonly string[]).includes(v);
/** Any entrance, on a section or container (`AppearPreset`) or on a heading (`TextAppear`). */
export type EntranceEffect = AppearPreset | TextAppear;
export const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
export const isHeadingTag = (v: unknown): boolean => typeof v === 'string' && (HEADING_TAGS as readonly string[]).includes(v);
/** Rich text that is one heading block (a heading with a link in it): it fades in whole, never split into words. */
export function isRichHeading(text: unknown): boolean {
  return (
    Array.isArray(text) &&
    text.length === 1 &&
    !!text[0] &&
    typeof text[0] === 'object' &&
    isHeadingTag((text[0] as { type?: unknown }).type)
  );
}
/**
 * Whether a text node asks to reveal its words or lines: plain text whose tag is a heading, or a choice of tags (which the
 * engine accepts only while every option is a heading, see engine/schema `wordsCapable`), or rich text that is one
 * heading, which fades in whole.
 */
export function revealsWords(node: { kind?: unknown; rich?: unknown; appear?: unknown; tag?: unknown; text?: unknown }): boolean {
  if (node.kind !== 'text' || !isTextAppearPreset(node.appear)) return false;
  return node.rich === true ? isRichHeading(node.text) : isHeadingTag(node.tag) || isBinding(node.tag);
}

// ---------------------------------------------------------------------------
// Property schema
// ---------------------------------------------------------------------------

interface PropBase {
  label: string;
  description?: string;
  group?: string;
  /**
   * The component cannot render without a value here: it can never be empty, whether it comes from the default, a
   * placement or a binding. What counts as empty for each type is set out in shared/required.ts.
   */
  required?: boolean;
  /**
   * The default is sample content (see shared/sample-defaults.ts), which an author is expected to replace or knowingly
   * keep before publishing, unlike a default ready to publish as it is ("Search", "Send message"). Only a text, rich
   * text, list (its starting items) or table property, or a text or rich text field of a list (what a new item holds)
   * or of an object, can be marked.
   */
  sampleDefault?: true;
  /**
   * When a placement's Content shows the field, and when it must be filled in (#4531, shared/prop-rules.ts): each rule
   * tests one other property's value or one variant axis's option. A field with `show` rules shows only while one of
   * them holds, and one whose `hide` rule holds is left out whatever its `show` rules say; a `required` rule that holds
   * makes a shown field required. A hidden field keeps its value, and the component is still given it. Only a
   * component's own properties have rules, never a list's or an object's fields.
   */
  rules?: PropRule[];
  /**
   * Defaults that follow another property's value or a variant axis's option (#4531), tried in order: the first whose
   * condition holds is what a placement without a value of its own shows, and `default` when none does. Only a yes/no,
   * a choice or a number property has them: settings, never content.
   */
  conditionalDefaults?: ConditionalDefault[];
}
/**
 * What a property rule or a conditional default tests: another property of the same component (a choice, by one of its
 * option values, or a yes/no, by true or false), or the option a variant axis shows. A placement's own value counts, or
 * the default it shows without one.
 */
export type PropCondition = { prop: string; equals: string | boolean } | { axis: string; equals: string };
/** What a property rule does while its condition holds. */
export type PropRuleEffect = 'show' | 'hide' | 'required';
export const PROP_RULE_EFFECTS: readonly PropRuleEffect[] = ['show', 'hide', 'required'];
export interface PropRule {
  effect: PropRuleEffect;
  when: PropCondition;
}
/** A default a placement shows while `when` holds (PropBase.conditionalDefaults). */
export interface ConditionalDefault {
  when: PropCondition;
  value: string | number | boolean;
}
export interface StringProp extends PropBase {
  type: 'string';
  default: string;
  multiline?: boolean;
  maxLength?: number;
  /**
   * `date`: a calendar day written YYYY-MM-DD, or '' for none, edited with a date picker (a notice's end date). Nothing
   * else is accepted for it.
   */
  format?: 'date';
  /**
   * The design offers this property to a live session's Copy Editor on the site's pages: a piece of copy or a picture,
   * never anything that shapes the layout. It is an offer the host's check still holds to (engine/copy-editor.ts
   * copyEditableLookup): only a top-level property of a managed design that shows it as what it is (or tests whether
   * it is set) and never decides where a form sends counts. A mark anywhere else grants nothing.
   */
  copyEditable?: true;
}
export interface RichTextProp extends PropBase {
  type: 'richtext';
  /** Structured blocks of inline spans (see shared/richtext.ts). */
  default: RichText;
  /** Plain lines given to this property become items of this kind of list. */
  plainAs?: RichListType;
  /**
   * How a code component receives the value. `blocks`: the structured blocks, for its RichText.svelte to render
   * with links, lists and headings. Otherwise, as code components always have: one string per paragraph or list
   * item, with **bold** and *italic*. Managed components always take blocks.
   */
  codeForm?: RichCodeForm;
  /**
   * The design offers this property to a live session's Copy Editor on the site's pages: a piece of copy or a picture,
   * never anything that shapes the layout. It is an offer the host's check still holds to (engine/copy-editor.ts
   * copyEditableLookup): only a top-level property of a managed design that shows it as what it is (or tests whether
   * it is set) and never decides where a form sends counts. A mark anywhere else grants nothing.
   */
  copyEditable?: true;
}
export type RichCodeForm = 'blocks' | 'paragraphs';
export const RICH_CODE_FORMS: readonly RichCodeForm[] = ['blocks', 'paragraphs'];
export interface NumberProp extends PropBase {
  type: 'number';
  default: number;
  min?: number;
  max?: number;
  step?: number;
}
export interface BooleanProp extends PropBase {
  type: 'boolean';
  default: boolean;
}
export interface EnumProp extends PropBase {
  type: 'enum';
  default: string;
  options: Array<{ value: string; label: string }>;
}
export interface LinkProp extends PropBase {
  type: 'link';
  default: LinkValue;
}
export interface ImageProp extends PropBase {
  type: 'image';
  default: ImageValue;
  /**
   * The design offers this property to a live session's Copy Editor on the site's pages: a piece of copy or a picture,
   * never anything that shapes the layout. It is an offer the host's check still holds to (engine/copy-editor.ts
   * copyEditableLookup): only a top-level property of a managed design that shows it as what it is (or tests whether
   * it is set) and never decides where a form sends counts. A mark anywhere else grants nothing.
   */
  copyEditable?: true;
}
/**
 * A video to play: a library video, or an address (see VideoValue). A code component receives the address its player
 * reads (src/generator/video.ts): a library video's file in the site, or the pasted address as it is.
 */
export interface VideoProp extends PropBase {
  type: 'video';
  default: VideoValue;
}
/**
 * A recording to play: a library recording, or an address (see AudioValue). A code component receives what its
 * player reads (shared/audio.ts ResolvedAudio): the file's address and, for a library recording, its download name.
 */
export interface AudioProp extends PropBase {
  type: 'audio';
  default: AudioValue;
}
export interface IconProp extends PropBase {
  type: 'icon';
  default: string;
}
/**
 * One answer a visitor can pick. `label` is what they read; `value` is what is sent, fixed when the choice is first
 * named so renaming or translating the label never moves earlier answers to another value.
 */
export interface ChoiceOption {
  id: string;
  label: string;
  value: string;
}
/** An ordered set of answers to pick from, such as the options of a single-choice form field. */
export interface ChoicesProp extends PropBase {
  type: 'choices';
  default: ChoiceOption[];
}
/**
 * One of the site's design tokens, chosen per placement (an accent color, a spacing step). The value is always a
 * reference to a token of `tokenGroup`, so it follows edits to that token and counts as one of its uses.
 */
export interface TokenProp extends PropBase {
  type: 'token';
  tokenGroup: TokenGroup;
  default: { token: string };
}
/**
 * A product or collection of the site's Shopify store, chosen per placement (#3220): its store, its ID and its handle
 * when it was chosen (shared/shopify/connection.ts), or null for none. A design never starts with one, since it would
 * name one store's catalogue. A value that names a store other than the site's stays until it is chosen again.
 */
export interface ShopifyBindingProp extends PropBase {
  type: 'shopify';
  bindingKind: import('./shopify/connection').ShopifyBinding['kind'];
  default: null;
}
/**
 * Whether two property types hold the same kind of value: the same type, and for a token the same group, for a Shopify
 * property both products or both collections. A list's or an object's fields are compared on their own.
 */
export const sameValueType = (a: PropSchema | ScalarPropSchema, b: PropSchema | ScalarPropSchema): boolean =>
  a.type === b.type &&
  (a.type !== 'token' || a.tokenGroup === (b as TokenProp).tokenGroup) &&
  (a.type !== 'shopify' || a.bindingKind === (b as ShopifyBindingProp).bindingKind);
export type ScalarPropSchema =
  | StringProp
  | RichTextProp
  | NumberProp
  | BooleanProp
  | EnumProp
  | LinkProp
  | ImageProp
  | VideoProp
  | AudioProp
  | IconProp
  | ChoicesProp
  | TokenProp
  | ShopifyBindingProp;
export interface ListProp extends PropBase {
  type: 'list';
  itemLabel: string;
  /** Item field used as the readable title of an item. */
  titleField?: string;
  fields: Record<string, ScalarPropSchema>;
  default: ListItem[];
  min?: number;
  max?: number;
  /**
   * For a menu whose items can show under the link above (a `sub` switch, see menuGroups in engine/tree.ts): the most
   * items shown at its top level, its bar. `max` still counts every item, submenu links included.
   */
  maxTopLevel?: number;
  /** Items are cards for pages of the site: fields left empty show the linked page's own values (see shared/page-teasers.ts). */
  pageTeaser?: PageTeaser;
  /**
   * Items are not stored: they are worked out from a collection's entries where the list is placed, each time the
   * site is generated (see shared/entry-feed.ts). Fields named like a row's (`pageLink`, `title`, `date`,
   * `dateLabel`, `byline`, `excerpt`, `image` and `category`) are filled from it; the stored value is ignored.
   */
  feed?: ListFeed;
}
/**
 * What a computed list holds: the published entries of a collection (in collection order when set, otherwise newest
 * first), chosen by the placement's own `collection`, `category`, `tag` and `count` properties, or the one entry its
 * `entry` property pins (see shared/entry-feed.ts).
 */
export type ListFeed = 'entries';
export const LIST_FEEDS: readonly ListFeed[] = ['entries'];
/**
 * Which item fields of a page list follow the linked page. `link` names the item's link field; `title` (a text
 * field) shows the page's title, `description` (a text field) its description and `image` (an image field) its
 * sharing image, each only while the item's own value is empty. Deleting a page removes the items that link to it.
 */
export interface PageTeaser {
  link: string;
  title: string;
  description?: string;
  image?: string;
}
/**
 * A table: named columns and rows whose cells are keyed by column ID, so moving or removing a column keeps every
 * other cell where it belongs. IDs are local to the table (`col_…`, `row_…`). A column's name is plain text; a cell
 * is one line of words that may be bold, italic or linked (a booking page, a PDF on another site).
 */
export interface TableColumn {
  id: string;
  label: string;
  /**
   * Where the column's header and cells sit across it. Absent: at the start, as text reads. `end` lines figures up
   * on their last digit (prices, times, capacities) with every digit the same width.
   */
  align?: TableAlign;
}
/** A column's alignment other than the start (the default, which is stored as no alignment at all). */
export type TableAlign = 'center' | 'end';
export const TABLE_ALIGNS: readonly TableAlign[] = ['center', 'end'];
export interface TableRow {
  id: string;
  /** One cell per column, keyed by column ID: its words as spans, as one paragraph of rich text holds them (`[]` when empty). */
  cells: Record<string, RichSpan[]>;
  /**
   * Present on a group heading (a region, a year): the row names the rows below it, up to the next heading, and is
   * shown as one heading across every column (`<th scope="rowgroup">` over its own `<tbody>`). Its words are its cell
   * under this column, which keeps them through a column move; every other cell of the row is empty.
   */
  groupColumnId?: string;
}
/** A table as it is stored in a document. A component receives it resolved (`ResolvedTableValue`). */
export interface TableValue {
  columns: TableColumn[];
  rows: TableRow[];
}
/** A link as a component receives it: where it goes now, never the stored `{ type, target }` (resolveLink). */
export interface ResolvedLink {
  href: string;
  newTab?: boolean;
  rel?: string;
  download?: string;
  /**
   * A library file's MIME type, on a `document` link that opens it rather than downloading it (LinkValue.open). A
   * component that draws its own anchor gives it as `type={link.mime}`, which is how the preview knows the link.
   */
  mime?: string;
  /**
   * Present when each click is counted in the site's analytics (LinkValue.count): the event's name, or "" for the
   * link's own words. A component that draws its own anchor gives it as `data-siteorigin-event={link.event}`.
   */
  event?: string;
  /** A payment link's price label (LinkValue.price), shown after the link's words. */
  price?: string;
}
/** A cell's span as a component receives it: its link resolved, or dropped (the words kept) when it goes nowhere now. */
export type ResolvedTableSpan = Omit<RichSpan, 'link'> & { link?: ResolvedLink };
/**
 * A table as a component receives it, and as the site runtime's Table.svelte takes it (resolveTable): every column
 * (`align` only when not at the start), and every row's cells by column ID with their links resolved. The stored
 * `TableValue` keeps links as `{ type, target }`, which the runtime's Link cannot follow: pass this, never that.
 */
export interface ResolvedTableValue {
  columns: Array<{ id: string; label: string; align?: TableAlign }>;
  /** A group heading's row carries `groupColumnId` (TableRow.groupColumnId), only while that column is the table's. */
  rows: Array<{ id: string; cells: Record<string, ResolvedTableSpan[]>; groupColumnId?: string }>;
}
export interface TableProp extends PropBase {
  type: 'table';
  default: TableValue;
  /**
   * The component shows visitors this table in full: every column's name and every row's cells, so they are page
   * content (checks, find and replace, sample review, search and the Markdown export read them through the one table
   * projection, generator/table-content.ts). Absent: the component's code decides what it shows of the table, and none
   * of it counts as page content. A component that filters rows or hides the table behind a toggle still publishes
   * the whole table when marked.
   */
  published?: true;
  /**
   * The design offers this table's cell text and column names to a live session's Copy Editor on the site's pages
   * (#3457); its rows, columns, alignment and links stay the host's. It is an offer the host's check still holds to
   * (engine/copy-editor.ts copyEditableLookup): only a top-level table of a managed design that passes it whole to
   * Foundation's own Table block, exactly as the app ships it, counts. A mark anywhere else grants nothing.
   */
  copyEditable?: true;
}
/**
 * Related values kept together as one property (a button's label and link), each a named single value. A managed
 * definition binds one field with `{ $prop, field }`, or passes the whole object to a component that takes one.
 */
export interface ObjectProp extends PropBase {
  type: 'object';
  fields: Record<string, ScalarPropSchema>;
  /** Every field's value, by field name. */
  default: Record<string, unknown>;
}
export type PropSchema = ScalarPropSchema | ListProp | TableProp | ObjectProp;
export type ListItem = { id: string } & Record<string, unknown>;

// ---------------------------------------------------------------------------
// Managed graph nodes
// ---------------------------------------------------------------------------

export const ELEMENT_TAGS = [
  'div',
  'section',
  'header',
  'footer',
  'nav',
  'main',
  'article',
  'aside',
  'figure',
  'ul',
  'ol',
  'li',
  'span',
  'blockquote',
  'figcaption',
  'address',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
  'p'
] as const;
export type ElementTag = (typeof ELEMENT_TAGS)[number];
export const TEXT_TAGS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'span',
  'small',
  'strong',
  'blockquote',
  'div',
  'cite',
  'dt',
  'dd',
  'figcaption'
] as const;
export type TextTag = (typeof TEXT_TAGS)[number];

interface NodeBase {
  id: string;
  /** Optional readable layer name. */
  name?: string;
  styles?: ResponsiveStyles;
  /**
   * The styles the element arrived with (#4172): a basic element's starting look from Insert, or theme content's
   * as placed. Editor only: the site renders `styles` alone, which still holds every rule in effect. Only where
   * `styles` differs from these is an author's change, which a reset takes back to these. Absent: every rule in
   * `styles` is a change.
   */
  startStyles?: ResponsiveStyles;
  /**
   * Render only when the bound value is truthy (non-empty string, true, non-empty list, link with target), or,
   * for a comparison, when the bound value equals (`eq`) or differs from (`ne`) the given literal.
   */
  when?: Condition;
  /** Render only when the bound value is empty, or, for a comparison, when the comparison does not hold. */
  unless?: Condition;
  /** Optional anchor ID for in-page links. */
  anchor?: string;
  /**
   * Only on a node that renders an element of its own (element, text, image, link, icon, divider): literal `data-*`
   * attributes written onto it, name to value, for a script or a test to find it by (shared/data-attributes.ts). An
   * empty value renders the attribute bare. Absent: none.
   */
  dataAttributes?: Record<string, string>;
  /**
   * Only on a top-level node of the shared header or footer: the language whose pages show it (a lower-case code such
   * as "es"), with that part's other nodes marked the same, in place of its nodes marked with none, which every other
   * page shows (src/shared/shell-languages.ts). Absent: shown on the pages of every language without nodes of its own.
   */
  language?: string;
  /**
   * Where the node came from when its component placement was detached: the design's key (as in its class names), the
   * node there, and the options that styled it. The node carries inert copies of those classes (`so--d-…`), which no
   * component's rules match but the theme's own hooks still read (a dark section's colours, print rules).
   */
  detachedFrom?: DetachedFrom;
  /**
   * Only on a node of a page or the shared header or footer: protected by its author. Neither the editor nor the
   * assistant may change, move or delete it, or anything inside it, until it is unlocked (node.setLocked), the one change
   * it takes (engine/locks.ts). A copy of it is not locked. Editor only: the website renders it as any other node.
   */
  locked?: true;
  /**
   * The style presets (#5388) linked to it, by ID, weakest first: each one's rules apply under its own, in this order, so
   * a later preset wins over an earlier one and its own styles win over every preset (shared/element-presets.ts). Only on
   * an element, text, image, button, icon or divider of a page, the shared header or footer, or a collection's layout.
   * Absent: none.
   */
  stylePresets?: string[];
}
export interface DetachedFrom {
  component: string;
  node: string;
  /** Variant options by axis, for the axes whose class the node carried. */
  options?: Record<string, string>;
  /** An image or link action repeated in a list: the images its viewer moved through together (one gallery). */
  group?: string;
}
export interface ElementNode extends NodeBase {
  kind: 'element';
  /** A literal tag, or an enum property whose options are all element tags. */
  tag: Bindable<ElementTag>;
  children: string[];
  /**
   * Makes the whole container one link (a card). It renders as an `<a>` while the destination resolves and as
   * its tag otherwise, so nothing inside it may be interactive (see `CARD_LINK_INTERACTIVE`).
   */
  link?: Bindable<LinkValue>;
  /**
   * What clicking the container does, chosen per placement or list item (a gallery photo): nothing, open its image
   * full size (`image`, the first image inside it that shows a picture) in a viewer, or follow `link`. With an action
   * set, `link` applies only while the action is `link`. The container keeps its tag either way: a working action
   * wraps it in one link, so nothing inside it may be interactive, as in a card. The tag must be fixed and one a link
   * may wrap (not a list item, term or disclosure); otherwise the action does nothing.
   */
  action?: Bindable<ElementAction>;
  /** Accessible name, for landmarks such as navigation regions. */
  ariaLabel?: Bindable<string>;
  /**
   * Render only when at least one child renders, judged from the children's own conditions (a nested
   * collapsing element by its children, a repeat by its list). A child that always renders keeps this one.
   */
  collapseEmpty?: boolean;
  /**
   * How the container enters when it first scrolls into view. Absent: it is simply there, unless it is one of the
   * top-level sections of a page or collection layout and the site has a motion style (see engine/entrance.ts); `none`:
   * no entrance even then. On a
   * design's root, a placement's own choice comes first.
   */
  appear?: AppearPreset | 'none';
  /** Which way its lift travels (see `AppearFrom`). Kept while it has no lift, which simply ignores it. */
  appearFrom?: AppearFrom;
  /** How many steps its entrance waits (see `AppearDelay`). Kept while it has no entrance, which simply ignores it. */
  appearDelay?: AppearDelay;
  /**
   * How it moves with the page's scroll, both ways (shared/scroll-motion.ts): every preset on an ordinary container of a
   * page, rise, fade or scale inside a list, a slot or a component's design (never its outer root), and never together with an explicit entrance (`appear`), which comes first in a project edited by hand
   * to have both.
   */
  scrollMotion?: ScrollMotion;
  /**
   * Makes a list (a literal `ul` with no link or action of its own) a carousel track: it scrolls sideways and snaps
   * to each item, and the runtime helper adds Previous and Next buttons and a count of the slides showing once the
   * page's script runs. Without it the list still scrolls, and it prints as a plain stack.
   */
  carousel?: true;
  /**
   * Inside a component's design: shows the container over the page, as a modal dialog or a drawer (a native
   * `<dialog>`), while the yes/no UI state its one condition reads says so, instead of in its place. The design's
   * buttons that set or toggle that state open and close it; Escape and a click beside it close it, giving focus back
   * to the button that opened it. It stays in the page while closed, and never prints. Only a plain `div` rendered once
   * per placement can be one (see engine/schema `overlayProblem`); otherwise it is an ordinary container.
   */
  overlay?: OverlayMode;
  /**
   * Inside a component's design, on a container its own condition shows by a UI state (a tab's panel, a disclosure's
   * content): how it comes into view as a visitor's click shows it (see `StateEnter`, engine/schema `stateEnterProblem`).
   * Absent: it simply shows.
   */
  stateEnter?: StateEnter;
  /**
   * Makes the container an interaction group (a card): the pointer anywhere over it, or focus anywhere inside it,
   * shows the `groupHover` and `groupFocus` styles of the elements inside it whose nearest group it is. A group inside
   * another is a boundary: what is inside it follows it, not the outer one.
   */
  interactionGroup?: true;
}
export interface TextNode extends NodeBase {
  kind: 'text';
  /** A literal tag, or (plain text only) an enum property whose options are all text tags. */
  tag: Bindable<TextTag>;
  /** For rich text nodes the value is structured blocks. */
  text: Bindable<string | RichText>;
  rich?: boolean;
  /**
   * Inserted to follow the site's text style for its tag, without one of its own (#5386): a heading with none of its
   * own then takes the theme's style for its level wherever the site gives its tag none (shared/element-defaults.ts
   * fallbackTextStyle). Absent: a text style it has none of is the theme's bare look for its tag, as for any text.
   */
  followsDefault?: true;
  /** A plain-text heading's entrance (see `TextAppear`). Absent: it is simply there. */
  appear?: TextAppear;
  /** How many steps its entrance waits (see `AppearDelay`); on a design's root, a placement's own choice comes first. */
  appearDelay?: AppearDelay;
  /** As a container's (see `ElementNode.stateEnter`): text its own condition shows by a UI state, coming into view. */
  stateEnter?: StateEnter;
  /**
   * Plain text only: the date (YYYY-MM-DD) the text states. The text then renders inside a `<time>` element with
   * this as its machine-readable `datetime`, while it is set.
   */
  datetime?: Bindable<string>;
  /**
   * Plain text only: where its words lead (a collection layout's entry title, `{ $item: 'entryLink' }`). The words
   * render as one link inside the text's own tag, so a heading stays a heading at the level its tag sets
   * (`<h2><a>…</a></h2>`); while the destination resolves to nowhere they render as plain words. Rich text links its
   * words span by span instead.
   */
  link?: Bindable<LinkValue>;
}
export interface ImageNode extends NodeBase {
  kind: 'image';
  image: Bindable<ImageValue>;
  /** What the image stands for, used as its alternative text when it has none (shown as hidden text when decorative). */
  fallbackAlt?: Bindable<string>;
  /** How the image enters when it first scrolls into view. Absent: it is simply there. */
  appear?: ImageAppearPreset;
  /** How many steps its entrance waits (see `AppearDelay`). */
  appearDelay?: AppearDelay;
  /**
   * Drawn in a clipping box of its own, the image's place, size and corners, which its picture scales inside (#4096):
   * what Zoom image gives a picture nothing around it clips, and takes away again with the preset. Absent: the image
   * is its own box.
   */
  zoomFrame?: true;
}
export type ButtonAppearance = 'primary' | 'secondary' | 'text' | 'light' | 'link' | 'plain';
export interface LinkNode extends NodeBase {
  kind: 'link';
  link: Bindable<LinkValue>;
  label: Bindable<string>;
  appearance: Bindable<ButtonAppearance | string>;
  /** An icon shown beside the label; none when empty. */
  icon?: Bindable<string>;
  /** Which side of the label the icon is on. Defaults to `start`. */
  iconPosition?: Bindable<IconPosition>;
  /** Accessible name, when the label alone does not say where the link goes. */
  ariaLabel?: Bindable<string>;
  /**
   * Inside a component's design: what clicking the button does to the component's UI state, instead of (a link of
   * type `none`) or alongside going somewhere.
   */
  stateAction?: StateAction;
  /**
   * What clicking the button does in place of going somewhere (#5392): copy text to the visitor's clipboard, or call
   * one of the site's own API endpoints with a GET. Only a button with no link (type `none`, never bound) and no UI
   * state action has one, on a page or in a component's design (shared/button-actions.ts).
   */
  clickAction?: ButtonClickAction;
}
/**
 * A button's click action (LinkNode.clickAction): `copy` puts `text`, as written, on the visitor's clipboard; `api`
 * calls `route`, a path of the site's own under /api/ with no parameters (`/api/status`), with a GET, and says
 * whether it answered.
 */
export type ButtonClickAction = { kind: 'copy'; text: string } | { kind: 'api'; route: string };
export interface IconNode extends NodeBase {
  kind: 'icon';
  icon: Bindable<string>;
  /** Accessible name; an icon without one is decorative. */
  ariaLabel?: Bindable<string>;
}
/**
 * How a divider is drawn: `line` (the default, also when absent) is a plain rule, a real separator. The others are
 * decorative rules inside content, drawn in the divider's text color and hidden from assistive technology: `wave` a
 * fine wavy line and `angle` a fine zigzag one (see the generator's BAND_PATHS), `icon` a hairline either side of an
 * icon.
 */
export const DIVIDER_SHAPES = ['line', 'angle', 'wave', 'icon'] as const;
export type DividerShape = (typeof DIVIDER_SHAPES)[number];
/** The icon a divider of shape `icon` shows when it names none (or one that is not available). */
export const DIVIDER_ICON = 'sparkles';
export interface DividerNode extends NodeBase {
  kind: 'divider';
  /** Absent for a plain rule. A literal, never bound: the shape is part of the design. */
  shape?: Exclude<DividerShape, 'line'>;
  /** Shape `icon` only: the icon between the hairlines, by name. Absent: `DIVIDER_ICON`. */
  icon?: string;
}
/**
 * What a repeat shows its children once for: an item of a component's list property (`$prop`, inside its design), an
 * entry a collection query finds (`$query`: a collection loop, anywhere), or an entry the archive page it is on lists
 * (`$archive`, in a collection's archive layout only). Inside a collection loop, `{ $item: field }` reads a field of
 * the entry (see shared/collection-rows.ts): `title`, `field.<name>`, `featuredImage`, `entryLink`, `terms.<taxonomy>`...
 * A query's loop with `browse: true` lets visitors search, filter and sort the entries it shows (as a connected list's
 * does, see ListConnection), the query alone deciding which those are; `empty` is what it shows in place of its rows
 * while the query finds none (see ListConnection.empty). In a collection's layout, `{ $entry: 'field.<name>' }` repeats
 * the rows of a list field of the entry shown (#2937), each row's elements reading its cells as `{ $item: cell }`.
 */
export type RepeatSource =
  { $prop: string } | { $query: CollectionQuery; browse?: true; empty?: string } | { $archive: true } | { $entry: string };

/** The list property a repeat shows, or undefined for a collection loop. */
export function repeatProp(node: { list?: unknown }): string | undefined {
  const l = node.list as { $prop?: unknown } | undefined;
  return l && typeof l === 'object' && typeof l.$prop === 'string' ? l.$prop : undefined;
}

/** Whether a repeat shows a collection's entries (a query's, or the archive page's) rather than a list property. */
export function isCollectionLoop(node: { kind?: unknown; list?: unknown }): boolean {
  const l = node.list as Record<string, unknown> | undefined;
  return node.kind === 'repeat' && !!l && typeof l === 'object' && (Object.hasOwn(l, '$query') || Object.hasOwn(l, '$archive'));
}

/**
 * Whether a repeat shows the rows of a list field of the entry its collection's layout is shown for (`{ $entry }`),
 * rather than a list property or a collection's entries.
 */
export function isEntryListLoop(node: { kind?: unknown; list?: unknown }): boolean {
  const l = node.list as Record<string, unknown> | undefined;
  return node.kind === 'repeat' && !!l && typeof l === 'object' && Object.hasOwn(l, '$entry');
}

/** Whether a repeat shows rows its tree does not hold: a collection's entries, or an entry's list field's rows. */
export function isRowLoop(node: { kind?: unknown; list?: unknown }): boolean {
  return isCollectionLoop(node) || isEntryListLoop(node);
}

export interface RepeatNode extends NodeBase {
  kind: 'repeat';
  list: RepeatSource;
  children: string[];
  /**
   * Items that enter together (a row of cards scrolling into view) start their entrances one after another. Only
   * the item's own entrance (`appear` on a direct child) is staggered; it does nothing without one.
   */
  appearStagger?: boolean;
  /**
   * Category filter pills for the items (a portfolio's Residential and Commercial): visitors pick a category, or All,
   * and only the items whose `field` (a text or choice field of the list's items) holds it show. Every item stays in
   * the page and in print. The pills show above the repeat's container, which holds the repeat alone, while `when` (a
   * yes/no property) is on, or always without it, and only when the items name two categories or more.
   */
  filter?: RepeatFilter;
}
export interface RepeatFilter {
  /** The item field holding each item's category: text (pills in the order items first use them) or a choice. */
  field: string;
  /** The yes/no property that turns the pills on; without it they always show. */
  when?: { $prop: string };
}
/**
 * Where a managed component's design shows what each placement puts in one of its slots. `children` is the design's
 * fallback for it: nodes of the same tree, shown only while the placement gives that slot nothing, and in their place
 * as soon as it gives it anything.
 */
export interface SlotNode extends NodeBase {
  kind: 'slot';
  slot: string;
  children?: string[];
}
export interface InstanceNode extends NodeBase {
  kind: 'instance';
  definitionId: string;
  props: Record<string, unknown>;
  /**
   * The option chosen on each of the definition's variant axes. An axis left out uses its default. Inside a
   * definition an axis can be bound to an enum property, or to enum UI state, whose options are all options of that
   * axis.
   */
  variants?: Record<string, string | BindingRef>;
  /** Instance style overrides keyed by public part ID ("root" is the instance boundary). */
  overrides?: Record<string, ResponsiveStyles>;
  /**
   * Styles for one repeated item only (one card of a grid), keyed by public part ID. They apply over `overrides` for
   * that part, so an item keeps the shared style for everything it does not set, and follow the item, by its stable
   * ID, when the list is reordered. Only a part inside exactly one repeat of a managed definition takes them.
   */
  itemOverrides?: Record<string, ItemStyles>;
  /** Content placed into the definition's declared slots. */
  slots?: Record<string, string[]>;
  /**
   * For the shared header or footer: brand properties (its site name, its copyright line) that keep their text when
   * the site is renamed, although that text says the site's name. The author wrote it before the site took the same
   * name (see shared/site-name.ts). For any placement, `detail:` and a field (`detail:actionLink`,
   * `detail:items[i1].value`): a value of the author's own that keeps it when the site's business details change,
   * although it shows the site's (see engine/business-details.ts). `cleared:` and a field: a value that followed a
   * business detail until it was cleared from the site, which Site details offers the detail's next value. Editing the
   * property gives either up. An editor that drops one only lets the text follow the next change, or leaves it out of
   * that offer, so it needs no new document version.
   */
  keepsText?: string[];
  /**
   * How the section enters when it first scrolls into view, on its component's root element. Absent: the design's own
   * choice for its root, else, for one of the top-level sections of a page or collection layout, the site's motion style
   * (see engine/entrance.ts); `none`: no entrance here, whatever the design or the site chooses. Managed components, and code that places it as
   * `data-appear={so_appear}` (see entranceCapable), which has no entrance of its own for `none` to turn off.
   */
  appear?: AppearPreset | 'none';
  /**
   * Which way the root's lift travels, and how many steps its entrance waits (see `AppearFrom`, `AppearDelay`). Absent:
   * the design's own choice for its root. Managed components, and code that places them as
   * `data-appear-from={so_appear_from}` and `data-appear-delay={so_appear_delay}` (see entranceModifiers).
   */
  appearFrom?: AppearFrom;
  appearDelay?: AppearDelay;
  /**
   * For a contact form: the name and description it is declared to AI agents by while the site has WebMCP on
   * (src/shared/webmcp.ts), as the author typed them. Either left out takes the default.
   */
  webmcp?: { toolName?: string; toolDescription?: string };
  /**
   * List properties connected to a collection, by property name: while connected, the list shows the entries the
   * query finds, each as an item whose fields are read from the entry as `fields` maps them (see
   * shared/collection-rows.ts), and the manual items kept in `props` wait unused until the list is disconnected.
   */
  listSources?: Record<string, ListConnection>;
  /**
   * For a contact form: the questions whose answers are a collection's entries, by the question's row ID in the
   * form's own `fields` (see shared/form-choice-sources.ts). Each such question offers the choices its connection
   * finds each time the site is generated; the choices kept in its `options` wait unused until it is disconnected.
   */
  choiceSources?: Record<string, ChoiceConnection>;
  /**
   * Prices the AI wrote here as placeholders, because the author gave none (#3961): each with the place it was written
   * to and its text. Project health names each as sample content while that place still shows that text, so an edit
   * that changes it ends it (see shared/sample-prices.ts).
   */
  samplePrices?: SamplePrice[];
}

/**
 * A placeholder price on a placement (InstanceNode.samplePrices): a text property, one field of an object property, or
 * one field of a list item by the item's ID, and the text written there.
 */
export interface SamplePrice {
  prop: string;
  itemId?: string;
  field?: string;
  value: string;
}

/**
 * Where a form question's answers come from (#3183): one choice for each entry `query` finds, labelled with the entry's
 * `labelField` (`title`, `field.<name>`...) and sent as that label, followed by `extras`, the question's own choices
 * ("Help me choose"), which keep the values they are sent as.
 */
export interface ChoiceConnection {
  query: CollectionQuery;
  labelField: string;
  extras?: ChoiceOption[];
}

/**
 * A list property connected to a collection: the entries `query` finds, newest first unless it sorts them, each an
 * item whose `fields` (item field → entry field, such as `name` ← `title`, `role` ← `field.role`, `portrait` ←
 * `featuredImage`, `link` ← `entryLink`) are read from it. An item field left out of the map shows its default; where
 * that default is sample copy (`sampleDefault`, #5302), the list's title field shows the entry's title and any other
 * field is empty.
 */
export interface ListConnection {
  query: CollectionQuery;
  fields: Record<string, string>;
  /**
   * Whether visitors can search, filter and sort the entries the list shows, with the controls the collection's
   * `browse` setting offers (see generator/collection-browse.ts): only those entries, never the rest of the collection.
   * Absent: they cannot. Kept apart from the query, so it never changes which entries show.
   */
  browse?: true;
  /**
   * What visitors read in the list's place while its query finds no published entry (#2870): plain text, kept per
   * placement, so each language's page says it in its own words. Absent: the list shows nothing, as it always has.
   */
  empty?: string;
}

/** A slot outlet's fallback: what its design shows while a placement gives the slot nothing (none for a list damaged by hand). */
export function slotFallback(node: { children?: unknown }): string[] {
  return Array.isArray(node.children) && node.children.every((c) => typeof c === 'string') ? (node.children as string[]) : [];
}

/** A placement's content in one slot: the list it holds, or none when a hand edit left something else there. */
export function slotChildren(node: { slots?: Record<string, string[]> }, slot: string): string[] {
  const ids = node.slots && Object.hasOwn(node.slots, slot) ? node.slots[slot] : undefined;
  return Array.isArray(ids) ? ids : [];
}

/** One part's styles for single items of a list. */
export interface ItemStyles {
  /**
   * The list property the part repeated over when these were set. Item IDs are unique only within one list, so the
   * styles apply only while the part still repeats over this list.
   */
  list: string;
  /** Styles keyed by stable item ID. */
  items: Record<string, ResponsiveStyles>;
}

export type GraphNode = ElementNode | TextNode | ImageNode | LinkNode | IconNode | DividerNode | RepeatNode | SlotNode | InstanceNode;
export type NodeKind = GraphNode['kind'];

/** A tree of nodes owned by a page, the shared shell or a component definition. */
export interface NodeTree {
  rootIds: string[];
  nodes: Record<string, GraphNode>;
}

// ---------------------------------------------------------------------------
// Component definitions
// ---------------------------------------------------------------------------

export interface PartDef {
  nodeId: string;
  label: string;
  /** Style properties offered for this part in the inspector. */
  styleControls?: string[];
  /**
   * Code components only: the list property this part is rendered once per item of (`{#each plans as plan (plan.id)}`),
   * so one item's part can be styled on its own. The code places that item's class, `so_oi?.[plan.id]?.card`, beside
   * the part's shared one. A managed component's repeated parts are read from its tree instead.
   */
  list?: string;
  /**
   * Code components only: the layout values a placement may set on the part like a style (shared/part-variables.ts),
   * keyed by a stable ID named for what it means here (`copyShare`), each mapped to the CSS custom property the part's
   * own stylesheet reads (`css`). Stored in the placement's overrides for the part beside its styles, by scope, under
   * `var:<id>`, and written into the part's override class under its CSS name.
   */
  variables?: Record<string, PartVariable>;
}

/**
 * A layout value only the component understands, declared on one of its parts (`PartDef.variables`): the number a
 * placement may set, within its bounds and on its steps, which the component's own CSS turns into layout.
 */
export interface PartVariable {
  /** The CSS custom property the component's stylesheet sets to `default` on the part and reads (`--hero-split`). */
  css: string;
  kind: 'number';
  label: string;
  description?: string;
  min: number;
  max: number;
  /** Values are `min` plus a whole number of steps (1 when left out). */
  step?: number;
  /** What the component's own stylesheet sets on the part when a placement sets nothing. */
  default: number;
  /** Named values offered as quick choices, in order. */
  presets?: Array<{ value: number; label: string }>;
  /** The variant options it belongs to (VariantMatch): offered only on a placement showing them. Every placement without. */
  variants?: VariantMatch;
}

/**
 * The variant options a part variable or a handle belongs to, by axis (`{ "layout": ["split", "splitWide"] }`): it is
 * offered where, on every axis named, the placement shows one of the options listed. A value it holds is kept while it
 * is not offered, and is there again when the placement shows those options again.
 */
export type VariantMatch = Record<string, string[]>;

/**
 * A canvas control a code component binds to one of its part variables (`ComponentDefinition.handles`): a `split` or an
 * `edge` (below). `split`: the divider between two parts side by side, `between[0]` taking the variable's value of `of`
 * shares and `between[1]` the rest; the variable is set on `part`, a part shown once. The two are shown once, or both
 * once per item of the same list, where the divider stands in one row and the value is every row's (#5623).
 */
export interface SplitHandle {
  kind: 'split';
  label: string;
  part: string;
  /** The variable's ID on `part` (not its CSS name). */
  variable: string;
  between: [string, string];
  of: number;
  /**
   * How the component's CSS turns the value into the two parts' widths: `tracks`, `part` is a grid and `between[0]`
   * covers its first round(tracks × value / of) tracks (clamped to leave each part one); `space`, the two share what
   * is left of the row after the gap between them, `between[0]` taking value / of of it.
   */
  sizing: 'tracks' | 'space';
  /** The variant options it belongs to (VariantMatch), beside its variable's own: drawn only where both hold. */
  variants?: VariantMatch;
}
/** A side of a part's box on the page, as a left-to-right page shows it (mirrored on a right-to-left one). */
export type HandleEdge = 'top' | 'bottom' | 'left' | 'right';
/**
 * `edge`: one side of a part's box, dragged along the axis across it to set one variable: how far a panel rises over a
 * photograph, how deep a stepped picture sits, how wide a rail is. The variable is set on `part`; the side dragged is
 * `edgePart`'s (`part`'s own when left out), and a drag `grows` way (on the side's own axis) makes the value larger.
 * The component's CSS may turn the value into the side's place however it likes (a `calc()`, a site style): the handle
 * follows what the page measures.
 */
export type EdgeHandle = {
  kind: 'edge';
  label: string;
  part: string;
  /** The variable's ID on `part` (not its CSS name). */
  variable: string;
  /** The part whose side is dragged, where it is not `part`. */
  edgePart?: string;
  /** The variant options it belongs to (VariantMatch), beside its variable's own: drawn only where both hold. */
  variants?: VariantMatch;
} & ({ edge: 'top' | 'bottom'; grows: 'up' | 'down' } | { edge: 'left' | 'right'; grows: 'left' | 'right' });
export type ComponentHandle = SplitHandle | EdgeHandle;

export interface VariantDef {
  label: string;
  /** Style rules applied when this variant is selected, keyed by definition node ID. */
  styles?: Record<string, ResponsiveStyles>;
  /** A theme option the assistant's page tool offers only on a full run, as ComponentDefinition.fullListingOnly does a section. Never an axis default. */
  fullListingOnly?: true;
}

/** One independent design choice, such as tone or layout. A placement picks one option on every axis. */
export interface VariantAxis {
  label: string;
  /**
   * Code components only: the property the component takes from `$props()` for this axis's selected option. Each
   * placement passes the option under this name, and nothing else; an axis without one reaches the code not at all.
   */
  prop?: string;
  /** Option ID used by placements that have not chosen one. */
  default: string;
  options: Record<string, VariantDef>;
}

/** Kinds of element a slot can take besides placed components, as stored: a heading and a paragraph are both text. */
export type SlotPrimitive = 'element' | 'text' | 'image' | 'link' | 'icon' | 'divider';
export const SLOT_PRIMITIVES: readonly SlotPrimitive[] = ['element', 'text', 'image', 'link', 'icon', 'divider'];
export const COMPONENT_CATEGORIES: readonly ComponentCategory[] = [
  'hero',
  'content',
  'social-proof',
  'conversion',
  'commerce',
  'media',
  'layout',
  'shell',
  'primitive',
  'custom'
];

/**
 * A place in a component where each placement puts content of its own. With none of `categories`, `componentIds` and
 * `primitives` it takes anything; with any of them, only what one of them lists: components of those categories,
 * the components named, and elements of those kinds. `max` caps how many children it holds (0 closes it).
 */
export interface SlotDef {
  label: string;
  /** What belongs there, for authors and the AI. */
  description?: string;
  categories?: ComponentCategory[];
  /**
   * Components it takes by name, whatever their category: a catalogue contract ID (`ComponentDefinition.componentId`,
   * the same in every compatible theme) or a project definition ID (`ComponentDefinition.id`).
   */
  componentIds?: string[];
  primitives?: SlotPrimitive[];
  max?: number;
}

/**
 * One of a managed component's own UI state variables: whether a panel is open, which tab or billing period shows.
 * Each placement starts at `initial`, and visitors change it with buttons (`LinkNode.stateAction`); it is never a
 * property placements set.
 */
export type UiStateSchema = BooleanUiState | EnumUiState | ItemUiState;
export interface BooleanUiState {
  type: 'boolean';
  label: string;
  initial: boolean;
}
export interface EnumUiState {
  type: 'enum';
  label: string;
  /** The values in order, which `next` and `prev` step through. */
  options: Array<{ value: string; label: string }>;
  initial: string;
}
/**
 * Which item of one of the component's own list properties is the active one (a step whose description is open and
 * whose picture shows). Buttons in a repeat of that list select their own item (`select`) or step through the items
 * (`next`, `prev`), and content in any repeat of the same list reads `{ $state: name }` as "this item is the active
 * one", so one list drives both the buttons and what they show. Each placement starts at the item in position
 * `initial` (counted from 0, the last when the list is shorter) and, once a visitor chooses, keeps that item while the
 * list changes around it.
 */
export interface ItemUiState {
  type: 'item';
  label: string;
  /** The list property whose items it chooses between. */
  list: string;
  initial: number;
}
export const UI_STATE_TYPES: ReadonlyArray<UiStateSchema['type']> = ['boolean', 'enum', 'item'];

/**
 * What a button does to UI state: `set` it to a value, `toggle` a yes/no state, or step a choice (or the active item)
 * to its `next` or `prev` option, staying at the last (or first) unless `wrap` goes round to the other end. `select`
 * makes the button's own list item the active one (a button in a repeat of the item state's list).
 */
export type StateAction =
  | { state: string; op: 'set'; value: boolean | string }
  | { state: string; op: 'toggle' }
  | { state: string; op: 'next' | 'prev'; wrap?: boolean }
  | { state: string; op: 'select' };
export type StateActionOp = StateAction['op'];
export const STATE_ACTION_OPS: readonly StateActionOp[] = ['set', 'toggle', 'next', 'prev', 'select'];

/** The value a definition's UI state starts at in every placement, or undefined when it declares no such state. */
export function stateInitial(def: Pick<ComponentDefinition, 'state'> | undefined, name: string): unknown {
  const s: unknown = def?.state && Object.hasOwn(def.state, name) ? def.state[name] : undefined;
  return s && typeof s === 'object' ? (s as { initial?: unknown }).initial : undefined;
}

/** A binding an outline's node reads: a property (or one field of an object property), or a field of the repeated item. */
export type OutlineBinding = { $prop: string; field?: string } | { $item: string };
interface OutlineNodeBase {
  /** The node's ID: a part's own ID where the markup styles that part, so a placement hiding it hides the words too. */
  id: string;
  /** Shown only while the binding has a value, as `{#if has(x)}` renders it. */
  when?: OutlineBinding;
  /** Shown only while the binding is empty. */
  unless?: OutlineBinding;
}
/** An element around other nodes: a list, a list item, a quote, a card. */
export interface OutlineElement extends OutlineNodeBase {
  kind: 'element';
  tag: ElementTag;
  /** The whole element is one link (a card that goes somewhere). */
  link?: OutlineBinding;
  /** What clicking it does, as ElementNode.action. */
  action?: OutlineBinding;
  /** Inside a repeat: kept in the page but hidden until a visitor chooses its item, as a tab's panel is. */
  shownWhenChosen?: true;
  children: OutlineNode[];
}
/** Words, from a binding or literal: in a heading, a paragraph, a list item. */
export interface OutlineText extends OutlineNodeBase {
  kind: 'text';
  /** Its tag, or the enum property whose choice it is (a heading's level). */
  tag: TextTag | { $prop: string };
  text: string | OutlineBinding;
  /** An item's title, shown one level below the section's own heading (`itemHeadingFor`). */
  itemHeading?: true;
  /** Read as a heading by the Markdown copies, though the markup does not make it one (a step's title on a button). */
  headingInMarkdownOnly?: true;
}
/** Rich text the markup shows through SoRichText. */
export interface OutlineRich extends OutlineNodeBase {
  kind: 'rich';
  text: OutlineBinding;
}
/** A link or button with its words. */
export interface OutlineLink extends OutlineNodeBase {
  kind: 'link';
  link: OutlineBinding;
  label: string | OutlineBinding;
  appearance: ButtonAppearance;
  /** An item's title that is a link, inside the heading the markup gives it. */
  itemHeading?: true;
}
/** Its children once for each item of a list property, as `{#each}` renders them. */
export interface OutlineRepeat extends OutlineNodeBase {
  kind: 'repeat';
  list: string;
  children: OutlineNode[];
}
/**
 * Where the markup shows what a placement puts in one of the component's declared slots (`{@render slot_x?.()}`): the
 * slot's own content, read in place, and nothing while it has none.
 */
export interface OutlineSlot extends OutlineNodeBase {
  kind: 'slot';
  slot: string;
}
export type OutlineNode = OutlineElement | OutlineText | OutlineRich | OutlineLink | OutlineRepeat | OutlineSlot;
/**
 * A code section's outline (ComponentDefinition.outline). With `buttonsOnly`, it stands for the section's buttons
 * alone, for a section the Markdown copies write another way (a comparison table): only the check for buttons with
 * nowhere to go reads it.
 */
export interface SectionOutline {
  root: OutlineNode;
  buttonsOnly?: true;
}

/**
 * One set of conditions a bundled section's marked text shows under (ComponentDefinition.shownWhen), all of which must
 * hold. Paths are property names, `object.field`, or, for a field of a list's items, `list.field` in the marked
 * path's own list (read on the same item).
 */
export interface TextShownWhen {
  /** By variant axis, the options it shows on. An axis bound to UI state, which changes while the page is open, may show any. */
  variant?: Record<string, string[]>;
  /** Values that must show (the runtime's `has()`). */
  has?: string[];
  /** Values that must not show. */
  lacks?: string[];
  /** Part paths (outermost first) the text is inside: hidden at every size by the placement, they hide it. */
  parts?: string[][];
}

export interface ComponentDefinition {
  schemaVersion: number;
  /** Unique installed definition identity. */
  id: string;
  /** Public catalogue contract ID, stable across compatible themes. */
  componentId: string;
  contractVersion: number;
  kind: 'managed' | 'code';
  owner: 'theme' | 'project';
  name: string;
  description: string;
  category: ComponentCategory;
  tags: string[];
  properties: Record<string, PropSchema>;
  parts: Record<string, PartDef>;
  slots?: Record<string, SlotDef>;
  variantAxes?: Record<string, VariantAxis>;
  /** UI state the design reads (`{ $state: name }`) and its buttons change (managed components only). */
  state?: Record<string, UiStateSchema>;
  /** Managed graph (managed components only). */
  tree?: NodeTree;
  /** Svelte source for code components bundled with a theme. */
  source?: string;
  /**
   * The copy a theme's code section offers a live session's Copy Editor (docs/themes.md, shared/copy-fields.ts): its
   * top-level text, rich text (as blocks) and image properties, and as `list.field` the fields of its own list's items,
   * that its markup shows only as words or a picture. It grants only on a definition that is exactly one a bundled
   * theme ships (engine/shipped-copy.ts bundledCopyFields), held to the release's code by tests; anywhere else it
   * grants nothing.
   */
  copyFields?: string[];
  /**
   * What a theme's code section shows, as the Markdown copies read it (docs/themes.md, shared/section-outline.ts): its
   * words in order, inside the elements that make them headings, lists, quotes and links, with the conditions that
   * decide whether they show. It is read only from a definition a bundled theme ships, for a placement whose definition
   * renders exactly as that one (generator/shipped-outlines.ts), held to the release's markup by tests; anywhere else
   * it is never read.
   */
  outline?: SectionOutline;
  /**
   * When a bundled theme's code section shows text its markup marks for typing over (`data-so-text`), where having
   * words is not enough (docs/themes.md): by marked path, the conditions it shows under, or a list of alternatives. Find
   * and Replace and Project health read a marked path as shown whenever it has words unless it is listed here. Read only
   * from a definition that renders exactly as a bundled theme ships it (engine/shipped-copy.ts bundledRendering), held
   * to the release's code by tests; Foundation's own sections are read by SiteOrigin Studio's table instead
   * (generator/checks.ts FOUNDATION_GATES).
   */
  shownWhen?: Record<string, TextShownWhen | TextShownWhen[]>;
  /**
   * How a theme's code section paints its own text, for the element contrast check (docs/themes.md,
   * shared/section-paint.ts): the elements from its root to each text and slot, with their classes, part hooks and
   * stylesheet rules. Read only on a definition that renders exactly as a bundled theme ships it (engine/shipped-copy.ts
   * bundledPaint), held to the release's code by tests; anywhere else it says nothing.
   */
  paint?: PaintNode;
  /**
   * The picture parts a theme's code section draws inside a frame that clips them at every size, which Zoom image may
   * scale (docs/themes.md, shared/hover-presets.ts). Read only on a definition that is exactly one a bundled theme
   * ships (engine/shipped-copy.ts bundledClippedPictures), held to the release's code by tests.
   */
  clippedPictures?: string[];
  /**
   * Whether Make it my own (#3478) can rebuild a theme's code section as a managed design, as someone who read it found
   * (docs/themes.md, engine/rebuild-review.ts): the SHA-256 of the implementation they read, and, when a managed design
   * can't reproduce it, why, read after the section's name. Read only on a definition that is exactly one a first-party
   * theme ships (engine/theme-rebuild.ts), and only while that implementation is the one named; anywhere else it grants
   * nothing.
   */
  rebuildReview?: { implementation: string; refused?: string };
  /** Canvas controls bound to the variables its parts declare (code components only, shared/part-variables.ts). */
  handles?: ComponentHandle[];
  /** Project-relative path of an authored project code component. */
  sourcePath?: string;
  /**
   * Code that is a design's generated file, edited outside the app and converted (code components only): the design's
   * definition ID. Its placements call it as they call that design's file, and the design (kept in the project) still
   * supplies the shared styles the file's classes name.
   */
  generatedFrom?: string;
  dependencies?: string[];
  /**
   * Where an imported component came from (#2204, #3468). `importedFrom` is the ID the component first had, in the
   * project that made it (`importedFromProject`, absent for a theme's own component), carried on through later exports,
   * so one component reached by two routes is still one. `importedHash` is the fingerprint of its content as the package
   * carried it, and `landedHash` the fingerprint it had here once it landed (see contentFingerprint): a later import of
   * the same content uses it as long as it still has that.
   */
  provenance?: {
    pack?: string;
    packVersion?: string;
    componentId?: string;
    forkedFrom?: string;
    importedFrom?: string;
    importedFromProject?: string;
    importedHash?: string;
    landedHash?: string;
    createdBy?: 'user' | 'ai';
  };
  license?: string;
  examples?: Array<{ description: string; props: Record<string, unknown> }>;
  /**
   * The icon Insert, Quick insert and the command menu show for it, by Lucide name (`layout-grid`): one of the app's
   * Insert icons (src/renderer/src/components/InsertIcon.tsx), which hold every name the shipped packs use. Any other
   * name shows a box.
   */
  icon?: string;
  /**
   * A theme section the assistant's page tool lists only on a full run: a small model (grammar-constrained, or a window
   * too small for the general tools) is offered the catalogue's core sections, which its window has room for, and a
   * project that already has this one installed. The insert panel and larger models offer every section.
   */
  fullListingOnly?: true;
  /**
   * Where Insert puts a new placement: beside the page's sections, or where an element goes, inside the selected
   * layout. Create component records where its source sat; copies carry it on. A theme's block (a feature card, a stat
   * card) ships with `element`; a theme component without it is a section. Without it a project component's role is
   * read from its design (engine/insert-role).
   */
  insertAs?: 'section' | 'element';
}

export type ComponentCategory =
  'hero' | 'content' | 'social-proof' | 'conversion' | 'commerce' | 'media' | 'layout' | 'shell' | 'primitive' | 'custom';

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export type TokenGroup = 'color' | 'font' | 'text' | 'space' | 'container' | 'radius' | 'shadow' | 'border';

export interface TextStyleValue {
  family: StyleValue;
  size: string;
  lineHeight: string;
  weight: number;
  tracking: string;
  transform?: string;
  /**
   * OpenType features (#4527), as a font-feature-settings value in its one spelling (`"tnum" 1, "liga" 0`; see
   * shared/font-features.ts). Absent for the font's own defaults.
   */
  features?: string;
  /** Variable font axes beside weight (#4527), as a font-variation-settings value (`"opsz" 32, "wdth" 90`). */
  variations?: string;
}
export type TokenValue = string | TextStyleValue | { token: string };

/**
 * Where in a design tokens file one of the author's own styles came from (#5915): the token's path there, and for a
 * Figma export the collection it is in. A revised file's token at the same place can then update the style rather than
 * come in beside it. `file` is the name of the file that last set it, shown and never matched: a designer's next file is
 * often named anew.
 */
export interface TokenOrigin {
  kind: 'dtcg' | 'figma';
  path: string;
  collection?: string;
  file: string;
}

export interface TokenDef {
  id: string;
  label: string;
  group: TokenGroup;
  value: TokenValue;
  description?: string;
  /** Set on one of the author's own styles a design tokens file brought. Absent: made here, or by anything else. */
  origin?: TokenOrigin;
}

/**
 * Which colour palettes the website gives its visitors: the one palette (`single`, and when absent), a dark one
 * beside it that follows the visitor's device setting (`system`), or that and a Light/Dark switch in the shared
 * header whose choice the browser remembers (`toggle`).
 */
export type ColorSchemeMode = 'single' | 'system' | 'toggle';
export const COLOR_SCHEME_MODES: readonly ColorSchemeMode[] = ['single', 'system', 'toggle'];

/** A colour of the dark palette: a colour, or another colour token followed within the dark palette. */
export type DarkColorValue = string | { token: string };

/** How quickly the site's entrances play: shorter and quicker (`brisk`), the presets' own timing, or slower. */
export type MotionSpeed = 'brisk' | 'standard' | 'leisurely';
export const MOTION_SPEEDS: readonly MotionSpeed[] = ['brisk', 'standard', 'leisurely'];

/** How one page gives way to the next as a visitor moves around the site: at once (`none`), or a short cross-fade. */
export type PageTransition = 'none' | 'cross-fade';
export const PAGE_TRANSITIONS: readonly PageTransition[] = ['none', 'cross-fade'];

/**
 * The site's own motion style (TokensDoc `motion`, read through shared/motion.ts): the entrance the top-level sections
 * of its pages and collection layouts take when neither they nor their design choose one (`none`: no entrance), how
 * quickly entrances play, and how one page gives way to the next (absent: at once, as `none`; only `cross-fade` is
 * stored).
 */
export interface SiteMotion {
  entrance: AppearPreset | 'none';
  speed: MotionSpeed;
  pageTransition?: PageTransition;
}

/** The HTML elements the site can give default styles (#5386): its headings, paragraphs, text links and buttons. */
export type ElementDefaultTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'p' | 'a' | 'button';
export const ELEMENT_DEFAULT_TAGS: readonly ElementDefaultTag[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'button'];

/** When the site's text links are underlined: at rest as well as under the pointer, or only under the pointer and keyboard focus. */
export type LinkUnderline = 'always' | 'hover';
export const LINK_UNDERLINES: readonly LinkUnderline[] = ['always', 'hover'];

/**
 * One element's default look (see shared/element-defaults.ts, which says which element takes which): the text style
 * its words are set in and their colour, each a link to a site style so both palettes and every later change of the
 * style reach it; when text links are underlined; and a stronger keyboard focus ring. Absent: the theme's own.
 */
export interface ElementDefault {
  textStyle?: { token: string };
  color?: { token: string };
  underline?: LinkUnderline;
  /** `strong`: a ring half as thick again as the theme's, never a thinner one or none. */
  focus?: 'strong';
}

/** The site's default styles for its elements (#5386), base only: every screen size, every state but focus. */
export type ElementDefaults = Partial<Record<ElementDefaultTag, ElementDefault>>;

export interface TokensDoc {
  schemaVersion: number;
  overrides: Record<string, TokenValue>;
  custom: TokenDef[];
  /** Absent: `single`. */
  colorSchemeMode?: ColorSchemeMode;
  /**
   * The dark palette's own colours, by colour token ID. A colour without one shows its value from the light palette
   * (`overrides`, else its definition), and a link there is followed within the dark palette. Made from the light
   * palette the first time a dark palette is turned on, and kept (unused) while the site is back to one palette.
   * Absent: never made.
   */
  darkOverrides?: Record<string, DarkColorValue>;
  /**
   * The dark palette was never turned on, and `darkOverrides` holds only the dark colours imported components brought
   * with them. Turning it on for the first time makes the theme's dark colours from the light palette as it is then, and
   * keeps these beside them. Absent: `darkOverrides` is the palette as made (or there is none).
   */
  darkPending?: true;
  /**
   * The site's own motion style (see shared/motion.ts, catalogue/motion.ts, engine/entrance.ts). Absent: the site
   * follows its theme's default motion style (the pack's `defaults.motion`), or, when the theme declares none, each
   * section and container shows only the entrance it or its design chooses.
   */
  motion?: SiteMotion;
  /**
   * The theme style variation the site's styles were last set from (theme.applyVariation, or New project), or the author's
   * own color scheme (token.applyColorScheme, #5601; its ID is the library entry's, `ss_…`): its ID and name, and the
   * values it gave, which are also in `overrides`. Site styles counts the site's changes from these values, not
   * the theme's, so a variation's own values are never shown as the author's edits. Absent: the site starts from its
   * theme's own look. Removed by token.resetAll and a switch of theme.
   */
  variation?: { id: string; name: string; tokens: Record<string, TokenValue> };
  /**
   * How visitors' browsers show each web font's text while its file loads (CSS `font-display`), by family, its CSS name
   * case folded (shared/fonts.ts `fontDisplayFor`): the theme's fonts and the project's own alike. A family without one
   * is `swap`. Kept across a switch of theme, where a family the new theme lacks simply goes unused; removed by
   * token.resetAll. Absent: every family is `swap`.
   */
  fontDisplay?: Record<string, FontDisplay>;
  /**
   * The site's style presets (#5388) by ID: named sets of resting styles that elements link to in order
   * (NodeBase.stylePresets), so a change to one restyles every element linked to it. Kept across a switch of theme and
   * token.resetAll. Absent: none.
   */
  stylePresets?: Record<string, StylePreset>;
  /**
   * The site's default styles for its headings, paragraphs, text links and buttons (#5386): written after the theme's
   * own element styles, under every element's own (shared/element-defaults.ts). Kept across a switch of theme, where a
   * style the new theme lacks is simply not written; removed by token.resetAll. Absent: the theme's own.
   */
  elementDefaults?: ElementDefaults;
}

/**
 * A style preset (#5388): a name, and the resting styles for all sizes it gives each element linked to it. It holds only
 * what paints, spaces and sets type on the element itself (shared/element-presets.ts PRESET_STYLE_PROPS).
 */
export interface StylePreset {
  name: string;
  styles: StyleProps;
}

/**
 * What a browser shows while a web font's file loads (CSS `font-display`): `swap` draws the fallback at once and the
 * font when it arrives, `optional` keeps the fallback unless the font is there almost at once, `fallback` waits a
 * moment and then keeps the fallback unless the font comes soon, `block` hides the text for a few seconds, `auto` leaves
 * it to the browser.
 */
export type FontDisplay = 'swap' | 'optional' | 'fallback' | 'block' | 'auto';

// ---------------------------------------------------------------------------
// Site, pages and assets
// ---------------------------------------------------------------------------

export interface PageSeo {
  title?: string;
  description?: string;
  /** The title a link preview shows, when it is not the search title. Absent: the search title. */
  socialTitle?: string;
  /** The description a link preview shows, when it is not the search description. Absent: the search description. */
  socialDescription?: string;
  socialImage?: string | null;
  noindex?: boolean;
  /**
   * Search engines are asked not to follow the page's links (`<meta name="robots" content="nofollow">`), whether or not
   * they may list it: a booking confirmation or a sold listing. Each link's own rel is set apart from this.
   */
  nofollow?: boolean;
  /** Left out of the site's own search (the Site search section), whatever search engines are told. */
  searchHidden?: boolean;
  /**
   * The address search engines are told is the page's own, when it is not where the site publishes it (a copy of an
   * article first published elsewhere): an absolute http(s) URL (see shared/seo `checkCanonicalUrl`). Absent: the
   * page's public URL.
   */
  canonical?: string;
  /**
   * What the page is, beyond a web page, for search engines and AI answer engines (shared/page-structured-data.ts): an
   * About or Contact page, or the page of one of the publisher's own services, products or events, with the
   * facts that describe it. Absent: a web page.
   */
  structuredData?: PageStructuredData;
}

/** Whether a product can be had now, as Schema.org's ItemAvailability names it. */
export type ProductAvailability =
  'InStock' | 'OutOfStock' | 'PreOrder' | 'BackOrder' | 'LimitedAvailability' | 'MadeToOrder' | 'SoldOut' | 'Discontinued';

/**
 * The kind of thing a page is and the facts it states, one kind at a time. A fact may be missing while the author
 * fills it in: the page's structured data names the entity only once the facts it needs are there.
 */
export type PageStructuredData =
  | { type: 'AboutPage' }
  | { type: 'ContactPage' }
  | { type: 'Service'; serviceType?: string; areaServed?: string }
  | { type: 'Product'; price?: string; currency?: string; availability?: ProductAvailability; offerUrl?: string }
  | {
      type: 'Event';
      startDate?: string;
      endDate?: string;
      venue?: string;
      address?: string;
      price?: string;
      currency?: string;
      availability?: ProductAvailability;
      offerUrl?: string;
    };

/** A page's structured type: a plain web page, or one a PageStructuredData record makes it. */
export type PageStructuredType = 'WebPage' | PageStructuredData['type'];

/**
 * A collection entry's search and sharing settings, read through generator/seo-metadata. Each one left out falls back
 * as the entry's page always has: its title, its excerpt, its featured image, its public URL.
 */
export interface EntrySeo {
  /** The browser title and, without a socialTitle, the title of a link preview, used as it is written (no site name added). */
  title?: string;
  /** What search engines and link previews show of it. Absent: its excerpt, else the site's description. */
  description?: string;
  /** The title a link preview shows, when it is not the search title. Absent: the search title, else its own. */
  socialTitle?: string;
  /** The description a link preview shows, when it is not the search description. Absent: the search description. */
  socialDescription?: string;
  /** A library image's asset ID to share it with. Absent: its featured image, else the site's sharing image. */
  socialImage?: string;
  /** Search engines are asked not to list it, and it is left out of the sitemap, as a page's switch does. */
  noindex?: boolean;
  /** Search engines are asked not to follow its page's links, as a page's switch does. */
  nofollow?: boolean;
  /** Left out of the site's own search, whatever search engines are told, as a page's switch does. */
  searchHidden?: boolean;
  /** The address search engines are told is its own, as a page's canonical override is. */
  canonical?: string;
  /**
   * What this entry's page is about for search engines, where it is not what its collection's entries are (one
   * service among a collection of products), read with that type's fields (CollectionStructuredData). Absent: its
   * collection's type.
   */
  structuredType?: EntryStructuredType;
}

/**
 * The Schema.org entity an entry's page is about (shared/entry-structured-data.ts): an article or a blog posting, a
 * product, a service, an event, a person, a course, a local business, a creative work, or nothing beyond the web page itself.
 */
export type EntryStructuredType =
  'Article' | 'BlogPosting' | 'Product' | 'Service' | 'Event' | 'Person' | 'Course' | 'LocalBusiness' | 'CreativeWork' | 'WebPage';

/** A fact an entry states for its entity, read from one of its custom fields. */
export type EntryStructuredFact =
  | 'price'
  | 'availability'
  | 'offerUrl'
  | 'serviceType'
  | 'areaServed'
  | 'startDate'
  | 'endDate'
  | 'venue'
  | 'address'
  | 'telephone'
  | 'jobTitle'
  | 'courseCode';

/**
 * What a collection's entries are for search engines and AI answer engines, and the custom fields that state each
 * type's facts, by the field's name: `{ type: "Product", currency: "USD", fields: { Product: { price: "retailPrice" } } }`.
 * Each type has fields of its own, so an entry set to another type reads that type's. A fact read from no field is not
 * stated. Absent: a blog's posts are blog postings, another editorial collection's entries articles, and a structured
 * collection's records web pages.
 */
/** A collection's comments (CollectionDoc.comments), as shared/comments.ts checks and keeps them. */
export interface CollectionComments {
  /** The comment provider's ID (a CommentAdapter's). */
  provider: string;
  /** Whether entries' pages show comments. */
  enabled: boolean;
  /** Whether a visitor clicks to load them, so nothing of the provider loads until they ask. */
  clickToLoad: boolean;
  /** The provider's settings, by its fields' keys: each value trimmed, an author's own address as its https origin. */
  settings: Record<string, string>;
}

export interface CollectionStructuredData {
  /** Absent: as the collection's kind says. */
  type?: EntryStructuredType;
  /** The currency every entry's price is in, as its three-letter code. */
  currency?: string;
  /**
   * The entries are the site's publisher's own: it sells the products, provides the services and courses and organizes
   * the events, and their structured data says so. Absent: nothing says who does, since a collection may list other
   * people's events or a dealer's shops.
   */
  byPublisher?: true;
  fields?: Partial<
    Record<
      Exclude<EntryStructuredType, 'Article' | 'BlogPosting' | 'CreativeWork' | 'WebPage'>,
      Partial<Record<EntryStructuredFact, string>>
    >
  >;
}

/** Where a page stands with a newer change to another version of it in another language (PageDoc.translationReview). */
export type TranslationReviewState = 'pending' | 'updated';

export interface PageDoc extends NodeTree {
  schemaVersion: number;
  id: string;
  title: string;
  route: string;
  navLabel?: string;
  seo: PageSeo;
  /** Whether this page shows the site's shared header. Each page chooses on its own. */
  showHeader: boolean;
  /** Whether this page shows the site's shared footer, independently of the header. */
  showFooter: boolean;
  /**
   * By default the website omits SvelteKit's client when safe, keeping site-wide entrance effects. True prefers
   * plain HTML even over those effects, false always loads the client. Interactive content always keeps its scripts
   * (see generator/static-pages.ts).
   */
  preferStaticHtml?: boolean;
  /**
   * A draft stays in the project (editable, previewed, in the editable project export) but is left out of the
   * website: no page file, no sitemap entry, no old address leading to it. Unlike seo.noindex, which publishes the
   * page and only asks search engines not to list it. The Home page is never a draft.
   */
  draft?: boolean;
  /**
   * Visitors need the site's password to open the page (#5515), while the rest of the website stays Public: it says
   * noindex and is left out of the sitemap, the RSS feed, the files for AI agents and the site's own search, and a
   * website exported as a Node.js server asks for the password before it sends it (shared/route-protection.ts). The
   * password is the site's own (SiteDoc.password). Stored only while on. The Home page is never protected.
   */
  passwordProtected?: true;
  /** The language this page is written in, as a code such as "fr" or "en-AU". Absent: the site's language. */
  language?: string;
  /**
   * Pages sharing this key are the same page in different languages: each lists every other as an alternate
   * version. No two pages of one group are in the same language. The key means nothing beyond that.
   */
  translationGroup?: string;
  /**
   * The other versions in its translation group whose content changed after this page's, by page ID (see
   * shared/translation-review.ts): `pending` while this page still needs reviewing against that change, `updated` once
   * this page has been edited since. Cleared when the page is marked up to date. Absent: nothing to review.
   */
  translationReview?: Record<string, TranslationReviewState>;
  /**
   * When the page's content was last revised, as the author states it (YYYY-MM-DD), as an entry's `updatedAt` is.
   * It is the sitemap's last-modified date for the page. Absent on pages stored before it existed: no date is made up.
   */
  updatedAt?: string;
  /**
   * The Home page, filled by a WordPress import with the old site's front page: the ID that WordPress page would
   * otherwise have been imported as, so a later import of the site knows this page as it.
   */
  importedFrom?: string;
  /**
   * The address the page was live at on the website a WordPress import brought it from, which it kept (#3092): kept
   * working for it once it leaves, as an address an export delivered is (see wasPublishedFor in shared/published).
   */
  liveAddress?: string;
}

export interface SiteDoc {
  schemaVersion: number;
  name: string;
  language: string;
  /** Which way the site's text runs. Absent: the way its language is written (right to left for Arabic or Hebrew). */
  direction?: 'ltr' | 'rtl';
  description: string;
  baseUrl?: string;
  favicon?: string | null;
  socialImage?: string | null;
  /** The site's X (Twitter) account, written "@handle", named by link previews as `twitter:site`. Absent: none. */
  twitterSite?: string;
  homePageId: string;
  pageOrder: string[];
  /**
   * The order of the header menu's links (src/engine/header-order.ts): `follow` keeps its page links in `pageOrder`
   * through every edit, so a reorder, a page added to the menu and a page deleted keep them in step. Absent: the menu
   * has its own order, which only the author changes.
   */
  headerMenuOrder?: 'follow';
  /**
   * Whether the shared header lists the site's other languages (src/shared/language-switcher.ts): links at the end of
   * its menu from each page to the same page in each other language, else to that language's Home. Absent: none.
   */
  languageSwitcher?: boolean;
  themeId: string;
  /** Shared header and footer instances. */
  shell: { header: NodeTree; footer: NodeTree };
  /**
   * Addresses kept working for old links and bookmarks: each sends visitors on to a page's or a collection entry's
   * current address, or to another address of the site (src/shared/redirects.ts). Moves record them for a page or an
   * entry; the author adds the rest in Site settings. Nothing else uses one of these routes; a page given one takes it
   * over, and an entry can take back its own.
   */
  redirects?: SiteRedirect[];
  /**
   * Addresses an export delivered for a page that the author stopped keeping working (removed in Site settings, or
   * left behind by a new Home page told not to keep it), lowercased, with that page's ID. An address an export
   * delivered is otherwise kept working for its page whenever the page has left it, however it left (an undone move
   * too, src/shared/published.ts), so these say which of them stay gone. Undo takes one back with the edit that left it.
   * An address delivered for a collection entry's page names the entry instead (#1888).
   */
  droppedAddresses?: Array<{ from: string; pageId: string } | { from: string; entryId: string }>;
  /**
   * How the website is built and deployed (src/shared/deploy-target.ts): `static` or absent, a static website of
   * prerendered pages any static host serves; `node`, a Node.js server (SvelteKit's adapter-node) that also answers the
   * project's own API endpoints (`src/routes/**\/+server.js` or `.ts`) when visitors ask, while its pages stay
   * prerendered. Absent, Publish to web picks it from the site's own server code (#2798); `static` is a developer's
   * own choice of a static site, which it keeps in Developer mode.
   */
  deployTarget?: 'static' | 'node';
  /**
   * Whether the not-found page has a search box that sends what visitors type to the site's search page (its first
   * published page with a search reading `?q=`, preferring one search engines may list, as the site's SearchAction
   * names). Stored only while on; the box is left out while no such page exists.
   */
  notFoundSearch?: boolean;
  /** More ways on from the not-found page, after its Home link, in order (src/shared/not-found.ts). Absent: none. */
  notFoundLinks?: NotFoundLink[];
  /**
   * The author's wording for what the site says on its own (the skip link, the menu button, a form's progress, the
   * not-found page), by lower-case language code and then by piece (src/shared/visitor-text.ts). Anything left out uses
   * the built-in wording for the language.
   */
  visitorText?: Record<string, Record<string, string>>;
  /**
   * The site's name and default search description in its other languages, by lower-case language code
   * (src/shared/site-text.ts): a page in one of them ends its default title with that name and falls back to that
   * description. The site's own language uses `name` and `description`; a language left out uses them too.
   */
  siteText?: Record<string, SiteTextFields>;
  /**
   * What the website offers AI agents beside its pages (src/shared/llms.ts): the llms.txt index of its pages and entries,
   * on unless this is false (off unless it is true while `crawlerPolicy` keeps AI search and AI assistants out); llms-full.txt, every one of them in one file, while true; a Markdown copy beside each one
   * (`/about/index.html.md`), while true; and the short summary the index opens with, else the site's description.
   */
  llmsTxt?: boolean;
  llmsFull?: boolean;
  markdownMirrors?: boolean;
  llmsSummary?: string;
  /**
   * Whether the website declares tools to AI agents in visitors' browsers through WebMCP (src/shared/webmcp.ts): its
   * contact forms, and its search while it has one. Off unless this is true.
   */
  webmcp?: boolean;
  /**
   * Whether pages with linked translations show visitors a language selector (src/generator/language-selector.ts): a
   * bar above the shared header listing the published versions of the page they are reading, each named in its own
   * language. Off unless this is true.
   */
  languageSelector?: boolean;
  /**
   * Which search the website's Site search runs (src/shared/site-search.ts): its own index while this is absent, or the
   * SearchSocket service it names.
   */
  search?: SiteSearchSettings;
  /**
   * Whether the whole site asks search engines not to list it (Site visibility, src/shared/seo.ts `siteNoindex`), as a
   * staging site or an intranet does: every page, entry and archive says noindex, the host is sent `X-Robots-Tag:
   * noindex` for every file, and the sitemap and the files for AI agents are left out. robots.txt stays open, so crawlers
   * read the noindex. Each page's and entry's own setting is kept as it is. Stored only while on. This is the Public
   * setting: while the site is in a holding mode (visibility), holdingPage.noindex says it instead.
   */
  noindex?: boolean;
  /**
   * Who can see the site (Site visibility, src/shared/site-visibility.ts): absent while it is Public. In Coming soon or
   * Maintenance the exported and published website holds only the holding page (src/generator/holding.ts), at Home and
   * at every missing address; the project and the editor keep the whole site. Password protected (#2618) delivers the
   * whole website behind the password its server checks (src/main/password-gate.ts).
   */
  visibility?: 'coming-soon' | 'maintenance' | 'password';
  /**
   * The password a Password protected site asks for, kept only as a salted PBKDF2-SHA256 hash (SitePassword). Set from
   * Site visibility alone, never by the AI, and kept while the site is Public for the next time it is protected.
   */
  password?: { iterations: number; salt: string; hash: string };
  /**
   * The holding page both holding modes show: its title and message (each absent while it is the mode's default), and
   * `noindex: false` once the author lets search engines list the site while it is held (on by default). Kept while the
   * site is Public, for the next time it is held.
   */
  holdingPage?: { title?: string; message?: string; noindex?: false };
  /**
   * Which crawlers the website's robots.txt asks to stay away, and whether its pages ask AI services not to train on
   * them (src/shared/crawler-policy.ts). Absent: every crawler is let in, as the website always did.
   */
  crawlerPolicy?: CrawlerPolicy;
  /**
   * Who publishes the site, as search engines and AI answer engines are told it in the pages' structured data
   * (src/shared/site-identity.ts). Absent: the site's name, as an organization, with nothing else said of it.
   */
  identity?: SiteIdentity;
  /**
   * The author's own markup for the <head> of every page of the published website (src/shared/site-code.ts): <meta>,
   * <link>, <script>, <style> and <noscript> elements, kept as typed (a <noscript> fallback with an image or frame goes
   * at the start of the body, and is left out while the site asks for consent). Never in the editor's preview. Absent: none.
   */
  headCode?: string;
  /** The author's own stylesheet, loaded after every other on every page, in the preview too. Absent: none. */
  globalCss?: string;
  /** Services added in Site settings, each set up from what the author chose (src/shared/integrations.ts). */
  integrations?: SiteIntegrations;
  /**
   * The website asks each visitor before it loads analytics and marketing: the integrations, and the head code's
   * scripts, early connections and outside stylesheets and fonts, wait until they accept (src/generator/privacy-consent.ts). Absent: everything loads with the page.
   */
  privacyConsent?: true;
  /**
   * The codes search engines gave to prove the site is the author's, by service (src/shared/site-verification.ts): the
   * published website writes each one's <meta> tag. Kept only while one is set.
   */
  verification?: SiteVerification;
  /**
   * The Shopify store the website sells from (#3217): its address, the Storefront API version every request is pinned
   * to, its public token and market (src/shared/shopify/connection.ts). Never a private token, which lives in the
   * website's server environment. While it can be used, the website has the Storefront library in
   * src/lib/siteorigin/shopify/. Absent: the site sells nothing.
   */
  shopify?: import('./shopify/connection').ShopifyConnection;
  /**
   * How the website's storefront is made while the site is connected to a store (#3219): the project components that
   * are its Product and Collection templates (absent: the default design, engine/storefront-templates.ts), how many
   * seconds a site with a server keeps a catalogue answer (absent: 30, 0: none), and whether a static website builds
   * the pages of the products and collections it finds (absent: it does).
   */
  storefront?: { productTemplate?: string; collectionTemplate?: string; cacheSeconds?: number; prerender?: false };
  /**
   * The collections and products the editor's shop components show while the site has no store to read (#5045), in
   * place of the built-in samples: its own titles, pictures, prices and options (src/shared/shop-samples.ts). A site kit
   * or a fixture supplies it. Never written into the website.
   */
  shopSamples?: import('./shop-samples').ShopSamples;
}

/** The site's name and default search description in one of its other languages; a piece left out is the site's own. */
export interface SiteTextFields {
  name?: string;
  description?: string;
}

/** A site's search engine verification codes, each the bare code its service gave. */
export interface SiteVerification {
  /** Google Search Console's, for its google-site-verification tag. */
  google?: string;
  /** Bing Webmaster Tools', for its msvalidate.01 tag. */
  bing?: string;
}

/**
 * One of the not-found page's recovery links: the author's label and the page, or the collection index, it leads to.
 * It names its target by ID, so a page renamed or moved is still where it leads.
 */
export interface NotFoundLink {
  label: string;
  link: { type: 'page' | 'collection'; target: string };
}

/** The integrations added to a site, each under its own key while it is added (src/shared/integrations.ts). */
export interface SiteIntegrations {
  /** Fathom Analytics, by the site ID from Fathom's own settings. */
  fathom?: { siteId: string };
  /**
   * Plausible Analytics, by the site's domain as Plausible knows it, or the script ID of its own snippet (pa-…); `host`
   * serves it from the author's own address; `script` and `collector` are its script's and collector's own addresses
   * (an https address, or a path on the site's own domain for a proxy there).
   */
  plausible?: { site: string; host?: string; script?: string; collector?: string };
  /** Simple Analytics, counting each visit under its own hostname, or under `hostname` when the author gives one. */
  simpleAnalytics?: { hostname?: string };
  /** Cabin Analytics, which has no setting: it counts each visit under its own hostname. */
  cabin?: Record<string, never>;
  /**
   * OpenPanel, by the project's client ID; `apiUrl` is the author's own OpenPanel's API, else OpenPanel Cloud; `script` is
   * its script's own address (an https address, or a path on the site's own domain).
   */
  openpanel?: { clientId: string; apiUrl?: string; script?: string };
  /** Swetrix, by project ID, with its script and collector addresses when the author serves their own. */
  swetrix?: { projectId: string; script?: string; collector?: string };
  /** Vemetric, by the project's token (`data-token`). */
  vemetric?: { token: string };
  /** Seline, by the project's token (`data-token`). */
  seline?: { token: string };
  /** Clicky, by the numeric site ID from the site's preferences there. */
  clicky?: { siteId: string };
  /** Pirsch, by the identification code from its dashboard. */
  pirsch?: { code: string };
  /**
   * Umami, by the website ID from Umami's own settings; `host` is the author's own Umami, else Umami Cloud; `script` and
   * `collector` as Plausible's.
   */
  umami?: { websiteId: string; host?: string; script?: string; collector?: string };
  /** Rybbit, by the site ID from Rybbit's own settings; `host` is the author's own Rybbit, else Rybbit Cloud. */
  rybbit?: { siteId: string; host?: string };
  /** GoatCounter, by the account's code, or the full collector address of a self-hosted instance. */
  goatcounter?: { site: string };
  /** Cloudflare Web Analytics, by the token in its JS snippet. */
  cloudflare?: { token: string };
  /** Microsoft Clarity, by the project ID from Clarity's own settings. */
  clarity?: { projectId: string };
  /** Google Analytics 4, by the measurement ID of the site's web data stream. */
  googleAnalytics?: { measurementId: string };
  /**
   * Google Ads, by the conversion ID of the account's Google tag (AW-…); `label` is a conversion action's label, which
   * each form the website sends is recorded as (absent: the tag alone, recording no conversion of its own).
   */
  googleAds?: { conversionId: string; label?: string };
  /**
   * PostHog, by the project API key: `region` its Cloud region (absent: us), `host` the author's own reverse proxy in its
   * place. `storage` cookies keeps an ID in the visitor's browser (absent: memory, nothing kept); `recordings` and
   * `autocapture` on let the project's own settings record sessions and clicks (absent: off).
   */
  posthog?: {
    apiKey: string;
    region?: 'us' | 'eu';
    host?: string;
    storage?: 'memory' | 'cookies';
    recordings?: 'off' | 'on';
    autocapture?: 'off' | 'on';
  };
  /**
   * Matomo, by the site ID Matomo gives the website; `host` is its Matomo Cloud address or the author's own Matomo's
   * (https://example.com/matomo); `cookies` on lets it set cookies (absent: off, it runs without them).
   */
  matomo?: { siteId: string; host: string; cookies?: 'off' | 'on' };
  /** Ahrefs Web Analytics, by the data key in its snippet. */
  ahrefs?: { dataKey: string };
  /** DataFast, by the website ID and domain in its tracking script; it is run in its cookieless mode. */
  datafast?: { websiteId: string; domain: string };
  /** The Pinterest Tag, by its 13-digit tag ID, for Pinterest ads. */
  pinterestTag?: { tagId: string };
  /** The TikTok Pixel, by its 20-character pixel ID, for TikTok ads. */
  tiktokPixel?: { pixelId: string };
  /** The LinkedIn Insight Tag, by its numeric partner ID, for LinkedIn ads, and the conversion each form sent counts as. */
  linkedinInsight?: { partnerId: string; conversionId?: string };
  /** The Meta Pixel, by its numeric pixel ID, for Facebook and Instagram ads. */
  metaPixel?: { pixelId: string };
}

/**
 * The site's search settings (src/shared/site-search.ts). The SearchSocket fields are kept when the site goes back to
 * its own index, so switching back finds them again.
 */
export interface SiteSearchSettings {
  /** Absent: the site's own index. */
  provider?: 'searchsocket';
  /** The SearchSocket service's public search address (https://…/api/search). */
  endpoint?: string;
  /** The part of the site results come from ("/docs/"). Absent: all of it. */
  pathPrefix?: string;
  /** False: a result opens its page at the top rather than scrolled to the passage found. */
  scrollToText?: false;
}

/** The kinds of entity a site can be published by. */
export type EntityKind = 'Organization' | 'LocalBusiness' | 'Person';

/**
 * The site's publisher. Every field is optional; one left out says nothing. Contact details are said of any kind;
 * service areas, opening hours, price range and map position only of a local business, and choosing another kind clears them.
 */
export interface SiteIdentity {
  /** Absent: not chosen yet, and the site is described as an organization. */
  kind?: EntityKind;
  /** The publisher's legal or brand name, when it is not the site's name. */
  name?: string;
  /** The publisher's own home page, when it is not this site (https://…). */
  url?: string;
  /** A library image's asset ID: the organization's logo, or the person's photo. */
  logo?: string;
  /** Addresses of the publisher's profiles elsewhere that say who it is (Wikidata, LinkedIn, GitHub…), in order. */
  sameAs?: string[];
  /** The publisher's X (Twitter) handle, with its @. */
  twitterSite?: string;
  /** A postal address, as one line: the one the site shows, written as its country writes addresses. */
  address?: string;
  telephone?: string;
  email?: string;
  /**
   * A local business's postal address in parts, for search engines only (Schema.org's PostalAddress): each part is
   * optional, and none of them changes the line the site shows (`address`).
   */
  streetAddress?: string;
  /** The city, town or locality. */
  addressLocality?: string;
  /** The state, province or region. */
  addressRegion?: string;
  postalCode?: string;
  /** The country, best as its two-letter ISO 3166-1 code ("US", "ZA"). */
  addressCountry?: string;
  /** Where a local business works, one area per line ("Cape Town Southern Suburbs"), for one with no street address to give. */
  areaServed?: string[];
  /** When a local business is open, one Schema.org period per line ("Mo-Fr 09:00-17:00"). */
  openingHours?: string[];
  /**
   * How a local business's hours are said beyond its periods, on one line ("By appointment only", "Closed public
   * holidays"): shown with the periods wherever the site shows its hours, and never in its structured data.
   */
  hoursNote?: string;
  /** A local business's price range ("$$", "R100–R400"). */
  priceRange?: string;
  /** Where a local business is on a map. */
  geo?: { latitude: number; longitude: number };
  /** A local business's Schema.org subtype ("Restaurant"); absent: a plain LocalBusiness. */
  businessType?: import('./site-identity').BusinessType;
  /** What a food or drink business serves ("Italian", "Pizza"), for a restaurant, cafe, bar or the like. */
  servesCuisine?: string[];
  /** The address of a food or drink business's menu (https://…). */
  hasMenu?: string;
  /** Whether a food or drink business takes reservations. */
  acceptsReservations?: boolean;
}

/**
 * An old address that sends visitors on: to a page or a collection entry, by ID, so it follows that one's later moves,
 * to a document of the library (`assetId`, #6465), by ID, so it follows the files it is given later, or to another
 * address of the site (`to`, a route), whatever has it then. It names exactly one of them. `custom` marks
 * one the author added, rather than one a move recorded. `archiveOf` marks one a collection's move recorded for a page
 * of its archive (its index, a later page, a category's), by the collection's ID: the collection's later moves send
 * it on to the page's new address, and the collection takes the address back when it returns there (#1548).
 * `grouping` marks one a term's rename kept for its archive (#5734), by the grouping's ID: it goes when the grouping
 * does.
 *
 * `to` may end in a query and a section ("/pricing/?term=annual", "/docs/#sign-in"); a document's are its `suffix`
 * ("#page=2"), and it is always `temporary`, or a browser would keep the file's address and miss the next one.
 * `temporary` marks one that is only for now (HTTP 302), which browsers and search engines do not remember; without it a redirect is permanent (301).
 *
 * `oldUrl` marks one an import kept for a WordPress site that was installed in a folder (#5961): the whole address the
 * old site had it at (`https://kitchen.example/newsletter/category/salt/`). What that is on the website depends on the
 * folder the website is published in, so `from` is worked out again whenever the Public URL changes (the engine's
 * settleOldUrls): the address without the website's folder, or `oldUrl` itself while the website can't answer there,
 * being outside its folder or where it has something else (isParkedRedirect).
 */
export type SiteRedirect = {
  from: string;
  custom?: true;
  temporary?: true;
  archiveOf?: string;
  grouping?: string;
  oldUrl?: string;
} & (
  | { pageId: string; entryId?: never; assetId?: never; suffix?: never; to?: never }
  | { entryId: string; pageId?: never; assetId?: never; suffix?: never; to?: never }
  | { assetId: string; suffix?: string; pageId?: never; entryId?: never; to?: never }
  | { to: string; pageId?: never; entryId?: never; assetId?: never; suffix?: never }
);

/**
 * A host that serves a static website from rule files of its own, which the website carries for each (#3101): how it
 * caches the website's files is read from its own (src/main/cache-policy.ts).
 */
export type StaticHost = 'cloudflare' | 'netlify' | 'vercel' | 'apache';

/** How the website is built and deployed (see SiteDoc.deployTarget). */
export type DeployTarget = 'static' | 'node';

export interface AssetRecord {
  id: string;
  name: string;
  file: string;
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  hash: string;
  /**
   * A document is a file visitors download (a PDF, a spreadsheet), linked to rather than shown. A video is an MP4 or
   * WebM clip the site plays in its own player (#1899), and audio an MP3, M4A, Ogg, Opus or WAV recording the site plays in a
   * native audio player (#1945), each stored as it was added.
   */
  kind: 'image' | 'font' | 'document' | 'video' | 'audio';
  /** For audio: how long the recording plays, in seconds, when its file's headers say. */
  duration?: number;
  /** For an image: its file moves (an animated GIF, PNG, WebP or AVIF), as read when the file was stored. */
  animated?: true;
  /**
   * Generated copies for responsive srcsets, narrowest first: smaller copies in the picture's own format, and WebP and
   * AVIF sets that reach its full width. Each copy's format is its file's extension (see shared/picture-formats.ts).
   * Originals are always kept.
   */
  variants?: Array<{ width: number; file: string }>;
  /**
   * The picture's copies are still being made (#979): it was added as soon as its own file was stored, and shows at its
   * own size until they arrive. The project records it, so copies a quit or a crash left unmade are made when it opens.
   */
  copiesPending?: true;
  description?: string;
  altSuggestion?: string;
  /**
   * The suggested alt text was written by AI and no one has checked it yet (#4263), so a wrong guess is not published
   * unseen. New words or the author's confirmation clear it; it is only ever on an image that has a suggestion.
   */
  altSuggestionUnchecked?: true;
  /**
   * Suggested alt text is to be written for this picture automatically (#4269): it was added, with none, while the
   * author had that turned on. The project records it, so a description a quit left unwritten is written when it opens
   * again. Any edit of its suggestion clears it, so words the author wrote, changed or removed meanwhile stay as they are.
   */
  altPending?: true;
  /**
   * A first-party theme's sample picture (#5061): the licence its theme dedicated it under (the bundled sample licence,
   * CC0-1.0), recorded by the app as it adds the picture from a SiteOrigin release. It travels with the record, so an
   * export's sample-pictures notice covers the picture whatever theme the site uses now, and after the theme that gave it
   * is updated or removed. A new file for the picture (asset.relink) takes it away; only the app ever sets it.
   */
  sampleLicense?: 'CC0-1.0';
  /**
   * For a photo added from the stock photo search (#5205): where it came from, who made it and the licence it is under,
   * recorded by the app as it adds the photo. Assets shows the credit, and a source export lists it. A new file for the
   * picture (asset.relink) takes it away; only the app ever sets it.
   */
  stockSource?: StockSource;
  /** For a font: the family it provides and the weight (or variable range, "100 900") and style of this file. */
  font?: FontFace;
  /**
   * For a font added from the font library (#1916): the package it came from, its licence and notice, which the
   * generated site carries in static/font-licenses.txt, and the characters this file is for when it is one subset of
   * its family. Absent for a font file the author imported themselves.
   */
  fontSource?: FontSource;
  /**
   * The name of the file on the author's computer this was added from, extension included, even when what is stored is
   * a converted or web-sized copy ("IMG_4821.HEIC"); renaming the asset keeps it. A document's downloads keep it, and a
   * font's tells its files apart. Absent for files that did not come from the author's disk (starter samples, component
   * package pictures, copies made in Assets).
   */
  originalName?: string;
  /**
   * How the picture was cropped and turned in Assets (#1932). Its file, size and copies above are then the edited
   * picture, which every use shows, and `source` is the picture it was made from, kept in the project so the edit can
   * be changed or undone without working from a copy of a copy. Absent for a picture as it was added.
   */
  edit?: AssetEdit;
  /**
   * For an image: the author's own groups it is in (#4223), such as a listing, a project or an event, by name, each
   * once however it is spelled. The editor's only: groups never reach the website (shared/asset-groups.ts).
   */
  groups?: string[];
  createdAt: string;
}

/** The picture an edited library image was made from: its file in static/assets/, as an import stored it. */
export interface AssetEditSource {
  file: string;
  mime: string;
  bytes: number;
  hash: string;
  /** Its size as it shows, turned the way its orientation says. */
  width: number;
  height: number;
}

export interface AssetEdit extends ImageEdit {
  source: AssetEditSource;
}

/** The kind of face a font is, which decides the generic fallback a stack using it ends in. */
export type FontCategory = 'serif' | 'sans-serif' | 'monospace';

export interface FontFace {
  family: string;
  weight: string;
  style: 'normal' | 'italic';
  /** The kind of face the file says it is (#1490); absent when its tables do not say. */
  category?: FontCategory;
}

/** Where a library font's file came from (#1916). */
export interface FontSource {
  /** The package and version the file was taken from, such as `@fontsource-variable/jetbrains-mono@5.3.0`. */
  package: string;
  /** SPDX identifier of the licence, such as `OFL-1.1`. */
  license: string;
  /** The licence text and copyright notice that travel with the file. */
  notice: string;
  /** The characters this file draws, as a CSS unicode-range, when it is one subset of its family. */
  unicodeRange?: string;
}

/**
 * Where a stock photo came from (#5205): the Openverse result the author chose, with its credit and licence. Only
 * licences that ask nothing of a site are offered (CC0 1.0 and the Public Domain Mark), so the credit is kept as a
 * courtesy and a record, never as a condition of use.
 */
export interface StockSource {
  provider: 'openverse';
  /** The photo's ID at Openverse. */
  id: string;
  title?: string;
  creator?: string;
  creatorUrl?: string;
  license: 'cc0' | 'pdm';
  licenseVersion?: string;
  licenseUrl: string;
  /** The photo's own page, at the collection it is in. */
  landingUrl: string;
  /** The collection it is in, as Openverse names it (`flickr`, `stocksnap`, `wikimedia`). */
  source: string;
}

export interface AssetsDoc {
  schemaVersion: number;
  assets: Record<string, AssetRecord>;
}

/** A page of the site this one was redesigned from, as it was there (ProjectManifest.formerPages). */
export interface FormerPage {
  title: string;
  route: string;
}

/**
 * An email address or telephone number a site kit links to (ProjectManifest.starterKit): the address in lower case, or
 * the number as its links dial it (dialString), with its leading + kept.
 */
export interface StarterContact {
  kind: 'email' | 'phone';
  value: string;
}

export interface ProjectManifest {
  schemaVersion: number;
  projectId: string;
  name: string;
  /**
   * The author's own name for this working copy (#176), given when the project was duplicated: Recent projects and the
   * toolbar show it in place of the site's name, through every rename of the site. Visitors never see it.
   */
  workingCopyName?: string;
  /**
   * The site's name when the Business starter made it, which its sample text was written with ("Meet the team behind
   * …"): Project health still knows that text as the starter's after the site is renamed.
   */
  starterSiteName?: string;
  /**
   * The site kit the project was made from, and its theme: what Project health reads that sample text from. `contacts`
   * are the email and phone links the kit itself wrote into the pages and the shared header and footer, besides the
   * catalogue's own samples (SAMPLE_CONTACT): kept as the site was made, so the export still names them after the
   * kit's next release changes them (#6416).
   */
  starterKit?: { theme: string; kit: string; contacts?: StarterContact[] };
  /**
   * The pages the starter made besides Home, by ID, each with what it was as the starter made it (see starterPageMark):
   * while a page is still exactly that, a WordPress import may put a page with the same address in its place (#3097).
   */
  starterPages?: Record<string, string>;
  /**
   * The pages of the site this one was redesigned from that its carried links still name, by the ID those links hold
   * (engine/redesign.ts, #5933): this site has no page at their address, so the website shows each link's words alone.
   * Project health names the page a link went to from here, and offers another. Read it with `formerPage`.
   */
  formerPages?: Record<string, FormerPage>;
  /**
   * Each part of the site its kit made, as it made it (see starterPartMarks): every page's sections (Home's too), every
   * page's title with its search settings, and the shared header and footer, by key (starterPartKey). While a part is
   * still exactly that, Personalize with AI may rewrite its words for the author's own business (#5507); one the author
   * has changed is theirs, and is left as it is.
   */
  starterParts?: Record<string, string>;
  /**
   * Each collection entry the kit made, by ID, with what it said and showed as the kit made it (shared/starter-entries.ts):
   * while any of that is left, and the website includes it, Project health offers it for review with the sample content
   * (#6443, #6931).
   */
  starterEntries?: Record<string, StarterEntryMarks>;
  /**
   * The whole site as its starter (blank included) made it (see starterSiteMark): while the site is still exactly that,
   * the AI composer's first request with nothing selected reaches the whole site without asking first (#3842).
   */
  starterSite?: {
    content: string;
    components: string;
    /** The hash of each library picture the new project was given (its sample photos), by asset ID: replacing one in place is an edit too. */
    pictures?: Record<string, string>;
  };
  /**
   * The `name` SiteOrigin Studio gave package.json and its lockfile when it made the project (#2755). While
   * package.json still has it, an editable export renames the package after the site as it is called then; a name of
   * the developer's own is never changed.
   */
  generatedPackageName?: string;
  /**
   * How this working copy opens for editing (#2403). `content`: Content mode, which protects the site's design (its
   * styles, theme, layout and the arrangement of its sections) while its words, pictures, SEO and posts stay editable
   * (pipeline/content-mode.ts). A guardrail against accidental changes, never a lock: anyone can unlock it. Absent: full
   * editing. It travels with the project folder and an editable export; a website export and a publication leave it out.
   */
  editingMode?: 'content';
  /**
   * Update the live site when publishing posts (#3069): while the project publishes to a host in one click, Publish
   * and Move to drafts in the writer go on to publish the whole site (Publish changes), as a CMS would. Off when
   * absent. Like `editingMode`, it is this working copy's and travels with an editable export, never with the website.
   */
  publishPostsLive?: true;
  /**
   * Project health's rules for this project (#4553, shared/health-rules.ts): advisory checks turned off, or shown as a
   * problem, a warning or a note, by their code. Tracked with the project, so everyone working on it sees the same
   * list; changed in Project health with Undo (`health.setRule`). Absent: every check as it reports itself.
   */
  healthRules?: HealthRules;
  createdAt: string;
  template: { id: string; version: string };
  generator: string;
  app: string;
}

/**
 * The project brief (#518): `siteorigin/brief.json`, what the project is for, kept for its author alone. It travels
 * with the project folder and Duplicate project, never reaches the website, and goes out with an editable export only
 * when its author asks (#2194). Absent while both fields are empty.
 */
export interface ProjectBriefDoc {
  schemaVersion: number;
  /**
   * What the site is and who it is for, in a line or two. Recent projects shows it under the project's name. The app
   * always writes both fields; one left out of a file written by hand reads as empty (see `briefText`).
   */
  description?: string;
  /** Free-form working notes: the client, the audience, what the site should achieve. */
  notes?: string;
}

/**
 * The client handover note (#2406): `siteorigin/handover.json` (shared/handover-note.ts), what the author leaves for
 * whoever the project is handed to. It travels with the project and editable project exports, never reaches the
 * website, and is absent while empty.
 */
export interface ProjectHandoverDoc {
  schemaVersion: number;
  /** As typed, line breaks kept. Empty when the document only says where the site is published. */
  note: string;
  /** Where the site is published (#2655), written by an editable export from the project's deployment target. */
  published?: HandoverPublication;
}

/**
 * Where the site was published when the project was handed over (#2655): the host, the account's and the site's names
 * as the host calls them, and the live address. Never a token or an account or site ID, so the next owner finds the same
 * site by its name rather than making a second one.
 */
export interface HandoverPublication {
  provider: 'vercel' | 'netlify' | 'cloudflare' | 'web-server';
  kind: 'site' | 'pages' | 'worker' | 'folder' | 'app';
  siteName: string;
  accountName?: string;
  url?: string;
  /**
   * The host's IDs of the deployments the project put live there, either way it published (#3070): while the site still
   * serves one of them, that site is this project's own, chosen by its next owner without being asked to replace it.
   */
  deployIds?: string[];
}

/** The site settings a project task can lead to, each opened in Site settings at its field (EditorDestination 'site'). */
export type TaskSiteField =
  | 'name'
  | 'description'
  | 'baseUrl'
  | 'favicon'
  | 'socialImage'
  | 'identity'
  | 'language'
  | 'privacyConsent'
  | 'search'
  | 'crawlerPolicy'
  | 'redirects';

/**
 * Where a project task leads in the editor (#1927): a page, a section placed on a page (a node of the page's own
 * tree), a collection's entry, or a site setting. It names the place by its IDs, so it follows the page or entry
 * through a rename, and says it has gone when that place is deleted.
 */
export type ProjectTaskTarget =
  | { kind: 'page'; pageId: string }
  | { kind: 'section'; pageId: string; nodeId: string }
  /** Entry IDs are unique across the project, so an entry is found by its ID alone. */
  | { kind: 'entry'; entryId: string }
  | { kind: 'site'; field: TaskSiteField };

/** One item of the project's to-do list. */
export interface ProjectTask {
  /** Stable for the task's life: edits, moves and ticks keep it. */
  id: string;
  /** One line, as typed. */
  title: string;
  /** Ticked off. */
  done: boolean;
  /** A longer note about the task. Absent while empty. */
  note?: string;
  target?: ProjectTaskTarget;
  /**
   * Lined up for the AI (Up next for AI in Notes & tasks): an open task the author means to hand to the AI assistant
   * with the others lined up, in the list's order. Absent while not; ticking a task off takes it out.
   */
  queued?: true;
  /**
   * The pinned note the task was made from (#4040), by its ID: Notes & tasks counts the two once, offers the note as a
   * task no more, and ticking the task off resolves the note. Set when the task is added, from the note's More menu
   * alone, and kept for the task's life.
   */
  sourceNoteId?: string;
  /**
   * What that note said when the task was made from it (#5749), set and kept with `sourceNoteId`: ticking the task off
   * resolves the note only while it still says this, so a note rewritten since stays open for its new request.
   */
  sourceNoteText?: string;
}

/**
 * The project's to-do list (#1927): `siteorigin/tasks.json`, the follow-up work its author keeps track of, private to
 * the project as the brief is. It travels with the project folder, Duplicate project and saved versions, never reaches
 * the website, and goes out with an editable export only when its author asks (#2194). Absent while the list is empty.
 */
export interface ProjectTasksDoc {
  schemaVersion: number;
  /** In the author's order, done and to-do together. */
  items: ProjectTask[];
}

export interface ThemeLock {
  schemaVersion: number;
  /**
   * The theme pack in use. `digest` pins an installed (not bundled) pack's exact release, so a different copy
   * under the same version is noticed before it restyles the site.
   */
  theme: { id: string; version: string; digest?: string };
  /**
   * By definition ID, each theme definition the project installed: its catalogue component ID, the version of the
   * release it came from and the definition's hash as installed. For one from an installed release, that release too,
   * by its theme's ID and `pack.json` digest (#5352): the project's own theme's or one it mixes sections in from, which
   * stays kept for the project while a newer one is installed (main/packs/kept-releases.ts).
   */
  components: Record<string, { componentId: string; version: string; hash: string; theme?: string; digest?: string }>;
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

/**
 * A calendar day an entry states (an event's date, a project's completion), written YYYY-MM-DD; '' for none. With
 * `time`, the field also holds a time of day (an event's start, a class's session): YYYY-MM-DDTHH:MM, 24-hour, the
 * wall-clock time where it happens with no time zone, or still a day alone while the time isn't known (#4228).
 */
export interface DateFieldSchema extends PropBase {
  type: 'date';
  /** Whether the field holds a time of day with its date. Only ever `true`; absent for a day alone. */
  time?: true;
  default: string;
}
/**
 * Entries of another collection (or of its own) that an entry names by ID: a project's lead from the team, a
 * testimonial's case study. One ID ('' for none), or with `multiple` an ordered list of them. Removing a named entry
 * is refused until every entry naming it names another or none.
 */
export interface ReferenceFieldSchema extends PropBase {
  type: 'reference';
  /** The collection whose entries it names, by ID. */
  collection: string;
  multiple?: boolean;
  default: string | string[];
}
/**
 * One photo of a gallery field: a library picture with the entry's own description of it, and a caption. Its `id` is
 * the photo's own, given once when it is added and kept through every edit and move, so the same picture can be in a
 * gallery twice with different words.
 */
export interface GalleryItem {
  id: string;
  image: ImageValue;
  caption: string;
}
/**
 * An ordered list of library pictures each entry chooses its own of: a listing's photos, a project's shots. Empty
 * until an entry adds one. A layout shows it as a list of photos (`image`, `caption`), which a Gallery's images or a
 * Carousel's slides take.
 */
export interface GalleryFieldSchema extends PropBase {
  type: 'gallery';
  default: GalleryItem[];
}
/** The most photos one entry's gallery field holds: as many as a Gallery or a Carousel shows. */
export const MAX_GALLERY_PHOTOS = 24;
/** The kinds of value one cell of a collection's list field holds: single values only, never a list inside a list. */
export type ListFieldCellSchema = StringProp | NumberProp | BooleanProp | EnumProp | ImageProp | LinkProp | RichTextProp | AudioProp;
export const LIST_FIELD_CELL_TYPES = ['string', 'number', 'boolean', 'enum', 'image', 'link', 'richtext', 'audio'] as const;
/**
 * An ordered list of rows each entry writes its own of: a project's key facts, a service's FAQ, a course's steps. Each
 * row is a `ListItem`: its own `id`, given once when the row is added and kept through every edit and move, and one
 * value for each of `fields`. Empty until an entry adds a row. A layout reads it as a list property of the same shape.
 */
export interface ListFieldSchema extends PropBase {
  type: 'list';
  /** What one row is called ("Step", "Question"). */
  itemLabel: string;
  /** The cell used as a row's readable title. */
  titleField?: string;
  fields: Record<string, ListFieldCellSchema>;
  default: ListItem[];
  /** The fewest and the most rows an entry's list holds. */
  min?: number;
  max?: number;
}
/** The most rows one entry's list field holds. */
export const MAX_LIST_FIELD_ROWS = 50;
/** The most cells one row of a list field has. */
export const MAX_LIST_FIELD_CELLS = 20;
/**
 * The kinds of custom field a collection's entries can fill in: one plain value, a picture, a link, rich text, a date,
 * other entries, photos, a recording (an episode's audio, which the RSS feed carries as its enclosure: #2207), or a
 * list of rows of such values.
 */
export type CollectionFieldSchema =
  | StringProp
  | NumberProp
  | BooleanProp
  | EnumProp
  | ImageProp
  | LinkProp
  | RichTextProp
  | DateFieldSchema
  | ReferenceFieldSchema
  | GalleryFieldSchema
  | AudioProp
  | ListFieldSchema;
export const COLLECTION_FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'enum',
  'image',
  'link',
  'richtext',
  'date',
  'reference',
  'gallery',
  'audio',
  'list'
] as const;
export type CollectionFieldValue =
  string | number | boolean | ImageValue | LinkValue | RichText | string[] | GalleryItem[] | AudioValue | ListItem[];

/** What a collection holds: dated articles (a blog, news) or structured records (team members, projects, events). */
export type CollectionKind = 'editorial' | 'structured';
export const COLLECTION_KINDS: readonly CollectionKind[] = ['editorial', 'structured'];

/**
 * The pages the website has for a collection: one per entry (`detail`) and the collection's index with its category
 * archives (`archive`). With neither, the collection is data only: its entries are records other pages show, at no
 * address of their own. An archive lists links to its entries' pages, so it needs them.
 */
export interface CollectionPages {
  detail: boolean;
  archive: boolean;
}

/** Where a synced entry came from: the external source, its own ID there, and the last sync that wrote it. */
export interface EntrySource {
  sourceId: string;
  /** The record's ID in the source. */
  externalId: string;
  /** When it was last written from the source (ISO 8601). */
  syncedAt: string;
  /** A hash of the source record as last synced, so a sync can tell whether it changed. */
  contentHash: string;
  /**
   * The web address of the record's own page on the source's site, where its kind of source gives one (a Ghost or
   * WordPress post's, a feed item's): how a link to it in another entry's text is known once the collection is detached
   * (#6187, shared/source-links.ts).
   */
  address?: string;
}

/** What a sync does with an entry whose record the source no longer has: draft it (saved links stay; the website leaves it out), delete it, or leave it. */
export type SourceRemoval = 'unpublish' | 'remove' | 'keep';

/** A setting that names one of the user's secrets (kept in their own source-secrets.json) instead of holding its value. */
export interface SecretRef {
  $secret: string;
}

/** The kinds of source the app reads, each with no package to install. */
export type SourceAdapterId =
  | 'rest'
  | 'graphql'
  | 'contentful'
  | 'sanity'
  | 'strapi'
  | 'directus'
  | 'wordpress'
  | 'ghost'
  | 'storyblok'
  | 'csv'
  | 'feed'
  | 'notion'
  | 'airtable';

/** Where a Storyblok space's Content Delivery API is (#5366): the region the space was made in. */
export type StoryblokRegion = 'eu' | 'us' | 'ca' | 'ap' | 'cn';

/**
 * How a REST source's records come in pages: all at once (`none`); by page number or by offset, until a page brings
 * fewer than it asked for; by a cursor each reply gives for the next; or by the address of the next page, which each
 * reply gives at `path` (or in its `Link: <…>; rel="next"` header). A GraphQL source pages only by cursor: `param` is the
 * query's variable the cursor at `cursorPath` is sent in (`after`), until it ends or its `hasNextPage` beside it is false.
 */
export type SourcePagination =
  | { type: 'none' }
  | { type: 'page'; param: string; sizeParam?: string; size: number; start?: number }
  | { type: 'offset'; param: string; limitParam?: string; limit: number }
  | { type: 'cursor'; param: string; cursorPath: string }
  | { type: 'nextLink'; path?: string };

/**
 * A source's settings for its kind of source. Credentials are only ever named: slot by slot for a CMS's own token
 * (`{ "token": { "$secret": "team-read" } }`), or as `${secret:NAME}` inside a REST or GraphQL header or query value,
 * so the document can be shared with the project. Each kind takes only its own settings.
 */
export interface SourceConfig {
  credentials?: Record<string, SecretRef>;
  /**
   * REST, GraphQL, Strapi, Directus, WordPress and Ghost: the address read (a site's own address for Strapi, WordPress and Ghost, and
   * Directus's, with any path it is served under).
   */
  url?: string;
  /** REST: how it is asked. Absent: GET. */
  method?: 'GET' | 'POST';
  /** REST and GraphQL: headers sent with every request. */
  headers?: Record<string, string>;
  /** REST: query parameters added to the address. */
  query?: Record<string, string>;
  /** REST with POST: the JSON sent, as text. */
  body?: string;
  /** REST and GraphQL: where the list of records is in a reply ("data.items"). Absent: the reply is the list. */
  itemsPath?: string;
  pagination?: SourcePagination;
  /** GraphQL: the query sent, a read only. */
  graphql?: string;
  /** GraphQL: its variables. */
  variables?: Record<string, unknown>;
  /** GraphQL: which operation of a document with several is run, by its name. Absent: the server runs the only one. */
  operationName?: string;
  /** Contentful. */
  spaceId?: string;
  /** Contentful. Absent: master. */
  environment?: string;
  /** Contentful: the content type's ID. Storyblok (#5366): the content type (block) its stories are of; absent, every story. */
  contentType?: string;
  /** Storyblok (#5366): the region its space is in. Absent: EU. */
  region?: StoryblokRegion;
  /** Storyblok (#5366): only the stories whose full slug starts with this ("blog/"). Absent: every story. */
  startsWith?: string;
  /**
   * Storyblok (#5682): the references to other stories it reads as those stories, each the block and the field holding
   * it, comma-separated ("post.authors,post.categories"), sent as `resolve_relations`. Absent: each is the story's UUID.
   */
  resolveRelations?: string;
  /** Sanity. */
  projectId?: string;
  dataset?: string;
  /** Sanity: the GROQ query whose result is the list of records. */
  groq?: string;
  /**
   * Sanity (#4651): `drafts` lets the author edit its documents' drafts (`drafts.<id>`), publish, unpublish and restore
   * them from SiteOrigin Studio, signed in with the `writeToken` credential, which only those actions send. Absent: it is only read.
   */
  editing?: 'drafts';
  /**
   * Strapi: the collection's API ID, plural ("articles"). Directus: the collection's name, as its `/items/<name>`
   * address has it. WordPress: the type of post ("posts", "pages"). Ghost: its posts or its pages ("posts", "pages"); absent, its posts.
   */
  resource?: string;
  /**
   * Directus: the field its records are read in order of, page after page, so none is read twice or missed: its
   * primary key. Absent: `id`.
   */
  sortField?: string;
  /** A feed (#4557): how many of its newest items are kept, 10 to 200. Absent: 50. */
  maxItems?: number;
  /** A feed (#4557): what an entry's address is made from. Absent: its post's link. */
  slugFrom?: 'link' | 'guid' | 'title';
  /** Notion (#5367): the data source whose pages are read, by its ID. */
  dataSourceId?: string;
  /** Airtable (#5365): the base its table is in, by its ID (`app…`). */
  baseId?: string;
  /** Airtable (#5365): the table whose records are read, by its ID (`tbl…`) or its name. */
  table?: string;
}

/**
 * Where each detail of an entry is read from in a record a source sends, as a path ("fields.fullName",
 * "fields.avatar.url", "tags[0]"). Left out, a detail keeps the kind of source's own reading of it.
 */
export interface SourceMapping {
  externalId?: string;
  title?: string;
  slug?: string;
  publishedAt?: string;
  updatedAt?: string;
  draft?: string;
  author?: string;
  excerpt?: string;
  /** The featured image's address. */
  featuredImageUrl?: string;
  featuredImageAlt?: string;
  body?: string;
  /**
   * What the text at `body` is written in: Sanity's Portable Text and Strapi 5's Blocks as the JSON their APIs send.
   * Absent: plain text, or Contentful's, Sanity's or Strapi's own JSON when that is what it plainly is.
   */
  bodyFormat?: 'text' | 'html' | 'markdown' | 'contentful' | 'portabletext' | 'strapi-blocks';
  /** The entry's search title, its description, the address search engines are told is its own, and whether they may list it. */
  seoTitle?: string;
  description?: string;
  canonical?: string;
  noindex?: string;
  /** Whether search engines may follow its links (#6158). */
  nofollow?: string;
  /** Custom fields, by field name: a path, or for a list field where its rows are read (SourceListMapping). */
  values?: Record<string, string | SourceListMapping>;
  /** The terms an entry is filed under, by grouping ID: the terms' IDs or names, as a list or one alone. */
  terms?: Record<string, string>;
}

/**
 * Where a list field's rows are read in a record (#2942): the list at `path` (a REST array, WordPress's
 * `acf.<repeater>`), one row for each of its items, each cell read at its own path in the item. A row's ID is made from
 * the item's own key at `rowId` when there is one, so a row keeps its ID through edits and moves in the source; without
 * one, from what the row holds. A list read this way is the source's: every sync writes its rows whole.
 */
export interface SourceListMapping {
  path: string;
  /** Where in each item its own key is (`id`, `uuid`): absent, a row is known by what it holds. */
  rowId?: string;
  /** Paths within each item, by the list field's cell name. */
  fields: Record<string, string>;
}

/**
 * A source whose records are put in shape by the author's own code: `siteorigin/sources/<id>/converter.mjs`, beside its
 * settings. Its settings name the file; the project in memory holds its text too.
 */
export interface SourceConverter {
  file: 'converter.mjs';
  /** The module's text. Never in source.json: written to, and read from, the file it names. */
  code?: string;
}

/**
 * An external source a collection's entries are synced from: `siteorigin/sources/<id>/source.json`. It is part of the
 * project and travels with it, so it holds no credential, only the names of the user's secrets.
 */
export interface SourceDoc {
  schemaVersion: number;
  /** Stable lowercase slug; also its folder name. */
  id: string;
  name: string;
  /** The kind of source it is, which says how its records are read ("rest", "contentful"…). */
  adapter: string;
  /** The collection its records are synced into. */
  collectionId: string;
  config: SourceConfig;
  /** Where its records' details are read from, for a source read without a converter. */
  mapping?: SourceMapping;
  /** The author's converter, which puts its records in shape instead of `mapping`. */
  converter?: SourceConverter;
  /** Absent: `unpublish`. */
  removal?: SourceRemoval;
}

/** One way of grouping a collection's entries, such as categories or tags. */
export interface CollectionTaxonomy {
  label: string;
  /** Terms by stable ID, in the order they are offered. Renaming a term keeps every entry's assignment. */
  terms: Record<string, CollectionTerm>;
  /**
   * The key of the WordPress taxonomy an import filled it from (#6153, `tax_feature`): a later import fills it with
   * that taxonomy's terms again, whatever its ID or name, and never with another taxonomy's whose key makes the same ID.
   */
  wordpressTaxonomy?: string;
}

/** One term of a grouping. */
export interface CollectionTerm {
  label: string;
  /**
   * The whole search title of the term's archive, in browser tabs, search results and link previews, as a page's own is
   * (no site name is added). Absent: wording that names the collection and the term (see shared/archives.ts). The
   * archive's heading and address stay the term's.
   */
  seoTitle?: string;
  /**
   * What a category's archive page says of itself to search engines and link previews. Absent: a sentence naming the
   * category, the collection and the site (see shared/archives.ts).
   */
  description?: string;
  /** The term's archive asks search engines not to list it: it stays on the website for visitors. Absent: it can be listed. */
  noindex?: true;
  /**
   * The slug of the WordPress term an import made it of, after its site (#6282): a later import files that term's posts under it
   * whatever either is called, and never another term's of its name.
   */
  wordpressSlug?: string;
  /**
   * The IDs it had before its renames (#6418), oldest first, at most MAX_FORMER_TERM_IDS: a visitor's shared view of
   * the collection's index that names one still selects it, unless another term has that ID now. Absent: never renamed.
   */
  formerIds?: string[];
}

/**
 * A collection's settings: `siteorigin/collections/<id>/collection.json`. Its entries are files of their own beside
 * it, under `entries/`, so editing one post rewrites one file.
 */
/** What a collection's entries' items in the RSS feeds carry (CollectionDoc.rssContent). */
export type RssContent = 'summary' | 'full';
export const RSS_CONTENTS: readonly RssContent[] = ['summary', 'full'];

export interface CollectionDoc {
  schemaVersion: number;
  /** Stable lowercase slug such as "posts" or "case-studies"; also the collection's folder name. */
  id: string;
  name: string;
  /** Absent: editorial, as every collection made before kinds is. */
  kind?: CollectionKind;
  /**
   * What the collection's index says of itself to search engines and link previews. Absent: the site's description,
   * else a sentence naming the collection and the site (see shared/archives.ts).
   */
  description?: string;
  /**
   * The whole search title of its index, in browser tabs, search results and link previews, as a page's own is (no site
   * name is added). Absent: the collection's name and the site's (see shared/archives.ts).
   */
  seoTitle?: string;
  /** What one entry is called ("Team member" of "Team"), where the collection's name would read wrong. */
  singularName?: string;
  /**
   * The author of the site's directory a new entry made in the editor is credited to (#4327): an imported or synced
   * one, or one made with its credits given (none among them), is credited as it says. Absent: no one.
   */
  defaultAuthorId?: string;
  /** Whether entries have text of their own (`body`). Absent: they do. A record without it keeps an empty body. */
  hasBody?: boolean;
  /** The pages the website has for it. Absent: an entry page each and an archive, as a blog has. */
  pages?: CollectionPages;
  /**
   * The address prefix every entry's address starts with, such as "/blog/". With entry pages, each entry owns its prefix
   * plus slug; with an archive, the collection owns this exact address too. No page or old page address may use them.
   * A data-only collection needs none, and one it keeps claims nothing until it has pages again.
   */
  route?: string;
  /**
   * The language its index, archives and entries are written in, as a code such as "ar" or "en-AU". Absent: the
   * language of the translated Home its address is under (a collection at /ar/news/ under an Arabic Home at /ar/),
   * else the site's (see shared/languages.ts collectionLanguage).
   */
  language?: string;
  /**
   * Collections sharing this key are the same collection in different languages: each index lists every other as an
   * alternate version. No two collections of one group are in the same language. The key means nothing beyond that.
   */
  translationGroup?: string;
  /**
   * The external source its entries are synced from. While set, its entries are read-only to manual edits: detaching
   * (removing it) makes them local entries, edited as any other.
   */
  sourceId?: string;
  /** Groupings by stable ID ("categories", "tags"). */
  taxonomies: Record<string, CollectionTaxonomy>;
  /** Custom fields every entry can fill in, by stable name. An entry without a value of its own shows the default. */
  fields: Record<string, CollectionFieldSchema>;
  /**
   * The facts a record's ready-made card shows on the index (#2165): the names of at most three of its fact fields, in
   * the order of `fields`; one a record lacks leaves its place empty, and an empty list shows none. Absent: the first
   * three facts each record holds. Records only (see shared/entry-feed.ts).
   */
  cardFields?: string[];
  /** What its entries' pages are about for search engines, and the fields that say it (shared/entry-structured-data.ts). */
  structuredData?: CollectionStructuredData;
  /**
   * Comments under each entry's page (#5742), from the provider it chooses (shared/comments.ts). Absent: none. Turned
   * off, its provider and settings are kept for when they are turned on again.
   */
  comments?: CollectionComments;
  /**
   * An editorial order chosen for the entries, listing each exactly once. Absent, entries go newest first by
   * `publishedAt` (then by ID), as dated articles do.
   */
  entryOrder?: string[];
  /**
   * How many entries each page of the collection's index (its own address, then `page/2/`, `page/3/`...) and of each
   * category's archive lists, in the collection's order (`entryOrder` when set, otherwise newest first). Absent: 10.
   */
  pageSize?: number;
  /** Whether each category and tag with a published entry gets an archive at `category/<term ID>/` or `tag/<term ID>/`. Absent: it does. */
  termArchives?: boolean;
  /**
   * Whether each author of the site's directory credited on a published entry gets an archive at `author/<slug>/`
   * (#4333). Absent: as its kind says, so a blog's authors do and a structured collection's do not.
   */
  authorArchives?: boolean;
  /**
   * Whether its published entries with pages of their own are listed in the website's RSS feed. Absent: as its kind
   * says, so a blog's posts are and a structured collection's records (staff, listings) are not.
   */
  rss?: boolean;
  /**
   * Visitors need the site's password to open its entries' pages and its index and archives (#5515), as a page's
   * `passwordProtected` does (shared/route-protection.ts). Stored only while on.
   */
  passwordProtected?: true;
  /**
   * What each of its entries' items in the RSS feeds carries: `summary`, its one-line summary alone, or `full`, the
   * article itself as HTML (`<content:encoded>`, with full addresses for its links and pictures) as well. Absent: summary.
   */
  rssContent?: RssContent;
  /**
   * The layout every entry's page is shown with: a tree of sections and elements, edited like a page's, whose nodes
   * and placed sections read the entry they are shown for through `{ $entry: field }` bindings. Editing it changes
   * every entry's page; each entry keeps its own words and details.
   */
  template: NodeTree;
  /**
   * The layout of the collection's index and category archive pages, edited like a page's, in place of the ready-made
   * list of cards: a collection loop over `{ $archive: true }` in it repeats once for every entry the page shown lists
   * (its share of the index or of one category, page by page). Absent: the ready-made cards. Archives only.
   */
  archiveTemplate?: NodeTree;
  /**
   * The ready-made layout the index and its category and tag archives take, with its shared options (see
   * shared/archive-presets.ts). Absent: Featured first. Kept while the collection has a layout of its own, which
   * shows instead. Archives only.
   */
  archivePreset?: ArchivePreset;
  /**
   * The controls every page of the collection's index gives visitors (see shared/collection-browse.ts), which work in
   * their own browser over every published entry. Absent: none. With the ready-made cards, or in the index's own
   * design's loops over the page's entries.
   */
  browse?: CollectionBrowse;
  /**
   * The field its index and term archives list its published entries by, and which way (see shared/archive-sort.ts):
   * the title, publishedAt, or field.<name> of a text, number or date field. Absent: the collection's own order
   * (`entryOrder` when set, otherwise newest first). Holds whichever layout the index shows. Archives only.
   */
  archiveSort?: ArchiveSort;
  /**
   * Which of its published entries its index, term and author archives list by one of its date fields (#4227, see
   * shared/archive-sort.ts): only those dated today or later, or only those dated before today, on the day the website
   * is generated. Absent: every published entry. Holds whichever layout the index shows. Archives only: an entry left
   * out keeps its own page.
   */
  archiveDates?: ArchiveDates;
}

/** How a collection's index and term archives order its entries: by one field, ascending or descending. */
export interface ArchiveSort {
  field: string;
  direction: 'asc' | 'desc';
}

/**
 * Which entries a collection's index and archives list by a date field (`field.<name>` of a date field): `upcoming`,
 * those dated today or later; `past`, those dated before today. An entry with no date there is listed by neither.
 */
export interface ArchiveDates {
  field: string;
  show: 'upcoming' | 'past';
}

/**
 * What visitors can do on a collection's index: search its entries' titles, excerpts, categories, the facts its
 * ready-made cards show and the options its filters show, filter them (`filters`) and sort them (`sort`), by fields
 * named as queries name them (`terms.<grouping>`, `field.<name>`, `title`, `publishedAt`).
 */
export interface CollectionBrowse {
  search?: boolean;
  filters?: string[];
  sort?: string[];
}

/** What a site's kit made of an entry, as marks (shared/starter-entries.ts). */
export interface StarterEntryMarks {
  /**
   * The whole entry: as the kit made it, then as it read each time a change made elsewhere rewrote it untouched (a
   * picture replaced everywhere, a field removed).
   */
  whole: string[];
  /** Each line, paragraph and picture the kit wrote in it, by field: what tells the kit's from the author's once it is edited. */
  pieces: string[];
}

/** One entry of a collection: `siteorigin/collections/<collectionId>/entries/<id>.json`. */
export interface EntryDoc {
  schemaVersion: number;
  /** Stable `en_…` ID, unique across the whole project, so links to it name no collection. */
  id: string;
  /** The last segment of its address: one lowercase segment, unique among the site's addresses. */
  slug: string;
  /**
   * Its slug was given by an operation (the author, the assistant, a theme's sample or an import chose it), not made
   * from its title: a new title never moves it (#6936). Absent, the slug is the one its title gave it.
   */
  slugSet?: true;
  title: string;
  /** Publication date, a calendar day written YYYY-MM-DD. It may be in the past (a backdated piece). */
  publishedAt: string;
  /** When it was last revised, as the author states it (YYYY-MM-DD). */
  updatedAt?: string;
  /** A draft stays in the project and keeps its address, but is left out of the website. */
  draft: boolean;
  /**
   * When it goes on the website (#5504), as ISO 8601 in UTC: until then it is left out as a draft is, though it is
   * out of drafts. Apart from `publishedAt`, the date it shows; a draft keeps it for when it comes out of drafts.
   * Absent: as soon as it is out of drafts. A stored value that names no moment holds the entry back.
   */
  publishAt?: string;
  /**
   * Who it is credited to, in order (#4327, shared/authors): a profile of the site's author directory by its ID, or a
   * credit written out once ("Guest post by the Harbour Trust"). Absent: no one. Read as one line through entryByline.
   */
  authors?: EntryAuthorCredit[];
  excerpt?: string;
  /** A library image's asset ID. */
  featuredImage?: string;
  /**
   * What the featured image shows, in this entry's own words, on one line. Left out, the library's suggested alt text
   * for the picture is published; it is the entry's own, so another entry showing the same file says its own.
   */
  featuredImageAlt?: string;
  /**
   * The featured image says nothing a visitor needs: published with an empty description (`alt=""`), never the
   * library's. `featuredImageAlt` is kept while it is on, so turning it off brings the entry's words back.
   */
  featuredImageDecorative?: true;
  /** Search settings. Absent on every entry stored before they existed. */
  seo?: EntrySeo;
  /** Assigned term IDs, by taxonomy ID. */
  terms: Record<string, string[]>;
  /** Custom field values by field name. A field left out shows its default. */
  values: Record<string, CollectionFieldValue>;
  body: RichText;
  /**
   * Entries sharing this key are the same entry in different languages, each in its collection's: each page lists
   * every other as an alternate version. No two entries of one group are in the same language.
   */
  translationGroup?: string;
  /** Where it was synced from, for an entry written by a sync. Detaching its collection clears it: the entry is local. */
  source?: EntrySource;
  /** The post it was imported from, so importing that site's later export or that folder again knows it (#1519, #2241). */
  imported?: EntryImport;
}

/** One credit of an entry's byline (#4327): an author of the site's directory, or a name written out for this entry alone. */
export type EntryAuthorCredit = { authorId: string } | { credit: string };

/**
 * What an entry was imported from: a WordPress post (the site's address, as its export names it, and the post's ID
 * there), a Markdown file (the folder it was read from, as a digest of its real path, and the file's path in it), or a
 * Webflow CMS item (its collection's, locale's and item's IDs there, as a CMS export's columns give them: #6271), which
 * a later export of that collection is matched to whatever its slug has become. Or, for an entry of a collection detached
 * from its source (#6187), the web address the article had there, which links to it still go to until they are changed:
 * only detaching gives one, never an operation.
 */
export type EntryImport = (
  | { kind: 'wordpress'; site: string; postId: string }
  | { kind: 'markdown'; folder: string; file: string }
  | { kind: 'webflow'; collection: string; item: string; locale?: string }
  | { kind: 'source'; url: string }
) & {
  /**
   * The address the source had the post at on the website, lowercased: its own there, or one the import kept working
   * for it. Visitors know it before any export, so a move keeps it working as an export would (#3093).
   */
  address?: string;
};

/** A Webflow CMS ID (a collection's, a locale's or an item's), as its CMS export writes one: 24 lowercase hexadecimal digits. */
export const WEBFLOW_ID_RE = /^[0-9a-f]{24}$/;

/** Whether `file` is a Markdown file's path in the folder it was imported from: relative, `/`-separated, never leaving it. */
export function isImportedFile(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.length > 0 &&
    file.length <= 1000 &&
    !/[\\\0]/.test(file) &&
    file.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
  );
}

/** A collection in memory: its settings and its entries, each stored in a file of its own. */
export interface Collection {
  settings: CollectionDoc;
  entries: Record<string, EntryDoc>;
}

/** The full in-memory project state. */
export interface ProjectState {
  manifest: ProjectManifest;
  site: SiteDoc;
  pages: Record<string, PageDoc>;
  components: Record<string, ComponentDefinition>;
  tokens: TokensDoc;
  assets: AssetsDoc;
  themeLock: ThemeLock;
  /** Collections by ID. Empty for a project without any (and for every project stored before collections). */
  collections: Record<string, Collection>;
  /** The private project brief. Absent while it is empty, as for every project stored before it existed. */
  brief?: ProjectBriefDoc;
  /** The private project to-do list. Absent while it has no tasks. */
  tasks?: ProjectTasksDoc;
  /** The client handover note (#2406). Absent while it is empty. */
  handover?: ProjectHandoverDoc;
  /** External sources by ID. Absent or empty for a project without any. */
  sources?: Record<string, SourceDoc>;
  /** The page addresses the website has been exported with (see shared/published). Absent until the first export. */
  published?: PublishedDoc;
  /** The site's public author directory (#4325, shared/authors). Absent while it has no profile. */
  authors?: AuthorsDoc;
  /** What the WordPress imports committed here found and kept (#5770, shared/wordpress-migration). Absent until one is. */
  wordpressMigration?: WordpressMigrationDoc;
}

/**
 * One public author profile of the site's directory (#4325): who a byline names, as visitors may see it. It holds no
 * credential and grants nothing: who may edit the project is never decided by it.
 */
export interface AuthorProfile {
  /** `au_` and lowercase letters and numbers, the same as its key in the directory. Never changes. */
  id: string;
  /** The name the site shows, on one line. */
  name: string;
  /** Its part of an address (a single URL segment), unique in the directory whatever its case. */
  slug: string;
  /** A short title, on one line ("Editor", "Staff photographer"). */
  role?: string;
  /** A few words about the author, as plain text. */
  bio?: string;
  /** A library image's ID: the author's portrait. */
  avatar?: string;
  /** The author's own website. */
  url?: string;
  /** The author's profiles elsewhere (social networks, Wikidata), each an address. */
  sameAs?: string[];
  /** No longer writing for the site: kept for the posts that name it, offered for no new one. */
  retired: boolean;
  /** The WordPress user an import made it from, so importing that site again finds it. */
  imported?: AuthorImport;
}

/** What an author profile was imported from: a WordPress site's user, by the site's key (wordpressSiteKey) and the user's ID there. */
export interface AuthorImport {
  kind: 'wordpress';
  site: string;
  authorId: string;
}

/** The site's author directory, as stored in siteorigin/authors.json: each profile by its ID. */
export interface AuthorsDoc {
  schemaVersion: number;
  authors: Record<string, AuthorProfile>;
}

/** The page addresses exports delivered (see shared/published), as stored in siteorigin/published.json. */
export interface PublishedDoc {
  /** Each exported page address, lowercased, and the ID of the page it led to when it was last exported. */
  pages: Record<string, string>;
  /**
   * Each exported address of a collection entry's own page, lowercased, and the ID of the entry it led to when it was
   * last exported (#1888). An address is in one of the two maps, never both: the one whose page it last led to.
   */
  entries: Record<string, string>;
  /**
   * Each exported address of a collection's archive page (its index, a later page of it, a category's or tag's archive),
   * lowercased, and the ID of the collection it belonged to when it was last exported (#3093). Only these are kept
   * working when the collection moves. An address is in one of the three maps, never more.
   */
  archives?: Record<string, string>;
  /**
   * Each of those addresses that was a page of an author's archive (#4333), lowercased, and the ID of the author it
   * was then, so the address follows that author when their slug changes, and no other who has the slug later.
   */
  archiveAuthors?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Selection identity
// ---------------------------------------------------------------------------

export type OwnerKind = 'page' | 'shell' | 'component' | 'template' | 'archive';
export interface OwnerRef {
  kind: OwnerKind;
  /** Page ID, shell part ('header' | 'footer'), definition ID, or (for a layout template or archive layout) collection ID. */
  id: string;
}

export interface ElementRef {
  owner: OwnerRef;
  /** Instances entered from the owner tree down to the target's containing definition. */
  instancePath: string[];
  /** Target node within the innermost tree (owner tree when instancePath is empty). */
  nodeId: string;
  /** Public part ID when the target is a declared part of a definition. */
  partId?: string;
  /** Repeated item IDs from outermost to innermost. */
  itemPath?: string[];
  /**
   * One slot of the placement `nodeId` names, a placement in the owner's own tree: the place its content goes, picked
   * on the canvas by its empty box, rather than the placement itself.
   */
  slot?: string;
}

export function refKey(ref: ElementRef): string {
  return [
    `${ref.owner.kind}:${ref.owner.id}`,
    ...ref.instancePath,
    ref.nodeId,
    ref.itemPath?.length ? `#${ref.itemPath.join(',')}` : '',
    // A slot is told apart from its placement, and from the placement's other slots.
    ...(ref.slot !== undefined ? [`@${ref.slot}`] : [])
  ].join('|');
}

export function sameRef(a: ElementRef | null | undefined, b: ElementRef | null | undefined): boolean {
  if (!a || !b) return a === b;
  return refKey(a) === refKey(b);
}
