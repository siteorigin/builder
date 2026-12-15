/** Style rules: each design's and placement's scoped, responsive and state CSS, and the site's stylesheets made from them. */
import type {
  AssetRecord,
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  ListProp,
  MotionSpeed,
  NodeTree,
  OwnerRef,
  ProjectState,
  RepeatNode,
  ResponsiveScope,
  StyleState,
  ResponsiveStyles,
  StyleValue,
  UiStateSchema
} from '@shared/types';
import {
  isCollectionLoop,
  repeatProp,
  CONTAINER_SCOPES,
  STYLE_SCOPES,
  STYLE_STATES,
  isContainerScope,
  isGroupStyleState,
  parseStyleScopeKey,
  styleScopeKey,
  type ContainerScope,
  type GroupStyleState,
  type StyleScope
} from '@shared/types';
import { sitePageTransition } from '@shared/motion';
import { INTERACTION_GROUP_CLASS, groupLookup, partInInteractionGroup } from '@shared/interaction-groups';
import {
  CONTAINER_QUERIES,
  MEDIA_QUERIES,
  gridCapCss,
  GRID_CAP_THROUGH_CODE_CSS,
  gridItemsSelector,
  containerStyleError,
  REDUCED_MOTION_QUERY,
  MOTION_OK_QUERY,
  STATE_MOTION_PROPS,
  TRANSLATE_DECL,
  hasStateStyles,
  isStateStyleProp,
  isValidGradient,
  isScrim,
  backgroundImageLayers,
  customDisplay,
  displayWinner,
  resolveVisibility,
  hideKeptToBand,
  styleDeclOrder,
  COLUMN_START_DECL,
  styleFallbackCss,
  styleReducedMotionCss,
  styleToCss,
  wideOnlyStyle,
  withColumnSizes,
  hasStylePropRef,
  isStylePropRef,
  styleBindingProblem,
  stylePropVar
} from '@shared/styles';
import {
  RANGE_WIDTHS,
  backgroundImageAt,
  backgroundImageDecls,
  clipDecls,
  clipReplayDecls,
  offersTypes,
  paintDecls,
  paintNeeds,
  paintPropertiesCss,
  resetDecls,
  typesCss
} from './background';
import {
  backgroundExtras,
  backgroundImageError,
  hasBackgroundPaint,
  isBackgroundImageValue,
  type BackgroundExtra
} from '@shared/background-image';
import { allTrees } from '@engine/tree';
import { DRAFT_NOTE_CSS, PAGE_TRANSITION_CSS } from './runtime-files';
import { siteGlobalCss } from '@shared/site-code';
import { sha256Hex } from '@shared/sha256';
import { axesOf, selectedVariantStyles } from '@shared/variants';
import { itemOverrideClass, liveItemStyles } from '@shared/item-styles';
import { liveVariables, withoutVariables } from '@shared/part-variables';
import { listEmptyMessage } from '@shared/collection-rows';
import { brokenCardKeys, isCarouselTrack } from '@engine/card-links';
import { declaredState, overlayProblem, repeatFilterProblem, stateEnterOf } from '@engine/schema';
import { derived, isTracked } from './cache';
import { keepsDrafts } from './kept-history';
import { SHOPIFY_CART_CSS, sellsOnline } from './shopify-cart';
import { SHOPIFY_MARKET_CSS } from './shopify-market';
import { siteAppearCss, siteMotionSpeed, usesAppear } from './appear';
import { PARALLAX_CSS, setsParallax, whereMoving } from './parallax';
import { designRises, pageRises, scrollMotionCss, siteRises, type Rise } from './scroll-motion';
import { motionHelpers, siteMotionCss } from './motion';
import { THEME_TOGGLE_CSS, usesThemeToggle } from './color-scheme';
import { LANGUAGE_SELECTOR_CSS } from './language-selector';
import { CONSENT_CSS, CONSENT_PURPOSES_CSS, asksPurposes, showsConsent } from './privacy-consent';
import { perRun } from './structured-data';
import { designCalled, calledFor, parentMap, STYLES_DIR } from './primitives';
import { defKey } from '@shared/component-paths';
import { usesLanguageSelector } from './translations';
import { safeDecl, inComment } from './tokens';
import { colorsHandedDown, fallbackTextStyle, OWN_INK, siteTypeVar } from '@shared/element-defaults';
import { effectiveTokens } from '@engine/effective-tokens';
import { nodeClass, variantClass, overrideClass, pageNodeClass } from '@shared/component-names';
import { naturalDisplay, designHasMedia, keepWeakerHides } from '@engine/design-styles';
import { linkedPresets, presetRules } from '@shared/element-presets';
import {
  BAND_QUERIES,
  RESPONSIVE_SCOPES,
  SCREEN_SIZES,
  TABLET_AND_UP,
  responsiveScopesAt,
  scopeAppliesAt,
  type ScreenSize
} from '@shared/responsive-scopes';

/**
 * `tabletAndUp` holds the rules for All sizes kept off phones (see `wideOnlyStyle`), written for every screen from
 * tablet up (`TABLET_AND_UP`); `reduced`, the rules for visitors who ask for reduced motion; `states`, the rules for
 * each interactive state at each size.
 */
type RuleSet = {
  base: string[];
  tabletAndUp: string[];
  phone: string[];
  tablet: string[];
  desktop: string[];
  wide: string[];
  /** Rules for each width range of the query container around the element, written after every screen size's. */
  container: Record<ContainerScope, string[]>;
  reduced: string[];
  states: Record<StyleState, Record<StyleScope, string[]>>;
  /**
   * The copy of a picture a phone's or tablet's screen takes, for a rule written for every size (see
   * addBackgroundImage): first in that size's block, so it beats every rule for all sizes, as later layers' own copies
   * beat it, and never a rule written for that size.
   */
  copies: Record<StyleState | 'rest', { phone: string[]; tablet: string[] }>;
  /** Written for the editor's canvas (the instrumented build), where Edit keeps every element pickable (editorDecls). */
  editor: boolean;
};
const containerLists = (): Record<ContainerScope, string[]> => ({ 'cq-narrow': [], 'cq-medium': [], 'cq-wide': [] });
const sizeLists = (): Record<StyleScope, string[]> => ({ base: [], phone: [], tablet: [], desktop: [], wide: [], ...containerLists() });
const copyLists = () => ({ phone: [] as string[], tablet: [] as string[] });
const newRules = (editor = false): RuleSet => ({
  editor,
  base: [],
  tabletAndUp: [],
  phone: [],
  tablet: [],
  desktop: [],
  wide: [],
  container: containerLists(),
  reduced: [],
  states: {
    groupHover: sizeLists(),
    groupFocus: sizeLists(),
    hover: sizeLists(),
    selected: sizeLists(),
    focus: sizeLists(),
    active: sizeLists()
  },
  copies: {
    rest: copyLists(),
    groupHover: copyLists(),
    groupFocus: copyLists(),
    hover: copyLists(),
    selected: copyLists(),
    focus: copyLists(),
    active: copyLists()
  }
});
/**
 * The variable the editor's bridge sets to `auto` in Edit (`html[data-so-editing]`, runtime/bridge.client.js), so an
 * element styled to let the pointer pass through stays hoverable, selectable and editable there, while Preview (no
 * variable) takes it as the website does. Only the instrumented stylesheet names it; the website's is plain CSS.
 */
export const EDITOR_POINTER_VAR = '--_so-editor-pointer-events';
/** One style's declarations as the editor's canvas writes them (see EDITOR_POINTER_VAR); the website's are unchanged. */
function editorDecls(rules: RuleSet, prop: string, decls: string[]): string[] {
  if (!rules.editor || prop !== 'pointerEvents') return decls;
  return decls.map((d) => (d === 'pointer-events: none' ? `pointer-events: var(${EDITOR_POINTER_VAR}, none)` : d));
}
/**
 * Where each interactive state applies. `:where()` adds no weight, so a state rule is exactly as strong as the rule it
 * changes, and wins by coming after every resting rule. Focus is the keyboard's (`:focus-visible`), not a click's. A
 * card with an action is wrapped in the runtime's link (`.so-action`), which is what takes focus and is pressed with the
 * keyboard, so the card it wraps (its one child) shows those states with it. A card that is a link itself takes them
 * on its own element. Keyboard focus anywhere inside an element counts as its focus too, as the pointer anywhere over
 * it counts as its hover: a card whose link inside it is tabbed to shows its focus style (#3492). A box that holds
 * content takes no focus of its own, so this gives its focus style a meaning rather than changing one.
 */
const STATE_PSEUDO: Record<Exclude<StyleState, GroupStyleState>, string> = {
  hover: ':hover',
  selected: '[aria-selected="true"], [aria-pressed="true"], [aria-expanded="true"]',
  focus: ':focus-visible, .so-action:focus-visible > *, :has(:focus-visible)',
  active: ':active, .so-action:active > *'
};
/**
 * A `selected` rule is written six pseudo-classes heavier than its element's own selector (`:not(:root)` holds for
 * every element but the page's root and weighs a class), in every layer alike. The theme styles a chosen tab, segment
 * or toggle itself, with rules as heavy as three or four classes (a segmented control's chosen button, a tab's chosen
 * label), and what the author sets for it must win over them, and over every layer's resting values and hover, focus
 * and pressed rules: a chosen button looks chosen wherever its colours are set at rest. The layers keep their order
 * among themselves (a variant's, placement's or item's over the design's), and written last of the states. The styles the Inspector shows and the
 * folds of detaching and pasting rank a selected rule above every resting one to match (SELECTED_STATE_BOOST).
 */
const SELECTED_WEIGHT = ':not(:root)'.repeat(6);
/** Hover rules apply only where a pointer can hover, so a tap on a touch screen never leaves one stuck on. */
const HOVER_QUERY = '(hover: hover)';
/**
 * When an interaction group counts as hovered, or as holding focus: itself, or the action link that wraps it (a card
 * with an action is that link's one child, and the link is what takes focus and can be hovered around it).
 */
const GROUP_PSEUDO: Record<GroupStyleState, string> = {
  groupHover: ':hover, .so-action:hover > *',
  groupFocus: ':focus-within, .so-action:focus-within > *'
};

/**
 * The selector of a group state rule for the element `subject` names. It applies while a group around the element is
 * hovered or holds focus, unless a group between that one and the element is not: `:hover` and `:focus-within` hold on
 * every element around the one pointed at or focused, so a group that does not, inside one that does, is a nearer group
 * the visitor is outside of. An outer card never shows what an inner card holds, and a group with no hovered group
 * around it (a card in a dialog, over the page) still shows its own. Everything around the subject is `:where()`, so the
 * rule is exactly as strong as the subject's resting rule.
 */
export function groupStateSelector(subject: string, state: GroupStyleState): string {
  const on = `.${INTERACTION_GROUP_CLASS}:is(${GROUP_PSEUDO[state]})`;
  const off = `.${INTERACTION_GROUP_CLASS}:not(${GROUP_PSEUDO[state]})`;
  // A subject that reaches its element through another (a placement's root, then its part) is matched whole.
  let top = subject;
  for (let i = 0; i < 20 && /\([^()]*\)/.test(top); i++) top = top.replace(/\([^()]*\)/g, '');
  const own = /[\s>+~,]/.test(top) ? `:is(${subject})` : subject;
  return `:where(${on}) ${own}:not(:where(${on} ${off} *))`;
}

interface RuleOpts {
  /** A code part's override, its variables already held to the part's declarations (liveVariables): they are written. */
  variables?: boolean;
  /** Link nodes: colours also set --so-btn-bg / --so-btn-fg so button hover states follow them. */
  link?: boolean;
  /**
   * The element may be a button though this node is not a link: a placed component whose root is one. Its borders are
   * written again for a secondary button's hover too (see SECONDARY_HOVER), as a link's are.
   */
  edge?: boolean;
  /**
   * Variants and instance overrides: a multi-column value set for all sizes applies from tablet up, so the
   * component's own phone layout (usually one column) still applies unless a phone value is set explicitly.
   */
  wideColumns?: boolean;
  /** Variants and instance overrides: the display value that shows a part a weaker layer hides, for `hidden: false`. */
  unhide?: (scope: ResponsiveScope) => string | null;
  /** Finishes each selector written (a component's own <style> block makes them `:global()`). */
  wrap?: (sel: string) => string;
  /**
   * The weaker rules on the same element, weakest first (a design's node rules and options under a placement's): the
   * container layout a show here keeps (see restoreContainerLayouts).
   */
  under?: ResponsiveStyles[];
  /** Converted code's own stylesheet: the marker each hide is gated on (see `shownGate`). */
  gateHides?: string;
  /**
   * Set for an element that can carry a background image (its own rules or a weaker layer's give it one): the library
   * its pictures are written from, and where the declarations naming a file go instead of this stylesheet (a design's
   * own .svelte file, so a design that only drafts place never makes the website ship its picture). See background.ts.
   */
  media?: MediaOpts;
  /**
   * Set for a node whose picture drifts in its frame (see parallaxFrame): an image's styles land on its frame, where
   * Auto width keeps the picture's own width, and a box's picture paints for its moving layer, which an explicit
   * Normal position would cut loose from the box (a relative one sits where a normal one does).
   */
  frame?: ParallaxFrame;
  /**
   * Set for an image drawn in a clipping box of its own (`zoomFrame`, #4096): its styles land on that box, as for a
   * drifting picture, except its scale, which zooms the picture inside it, and the timing that eases it, which the
   * picture takes too.
   */
  zoom?: boolean;
  /**
   * Overrides of what a code component renders: its own scoped styles can be more specific than any number of
   * classes (an id, a long descendant chain), so every declaration is important. Only its own important ones win.
   */
  important?: boolean;
  /**
   * The selector interactive state rules are written for, when not the resting rules' own: one that names only the
   * styled element, where the resting selector reaches it through an ancestor (and so could also reach a copy of it
   * nested inside). `null` writes no state rules.
   */
  stateSelector?: string | null;
  /**
   * Whether an interaction group encloses the styled element in its own document, so its group state rules can apply.
   * Without one they are written nothing for (validation says why).
   */
  grouped?: boolean;
  /**
   * The site gives its headings or paragraphs a colour (#5386, generator/element-defaults.ts): an element given a text
   * colour of its own (by a style or its custom CSS) also marks what it holds (OWN_INK), so its unstyled headings and
   * paragraphs take the colour they inherit, as they would without the default, never the site's.
   */
  ink?: boolean;
}

/** Whether rules hand an element's text colour down (RuleOpts.ink): worked out once per run. */
const handsInk = (state: ProjectState): boolean =>
  isTracked(state) ? derived(state, 'handsInk', inkOf) : perRun(state, 'handsInk', inkOf);
const inkOf = (state: ProjectState) => colorsHandedDown(state.tokens, effectiveTokens(state));

/** An element's text colour, and the mark that hands it down when the site's element defaults read it (RuleOpts.ink). */
const handInk = (opts: RuleOpts, out: string[]): string[] =>
  opts.ink && out.some((d) => /^color\s*:/i.test(d)) ? [...out, `${OWN_INK}: currentColor`] : out;

/** A declaration made important, unless it already is (custom CSS may say so itself). */
const important = (decl: string) => (/!\s*important\s*$/i.test(decl) ? decl : `${decl} !important`);

function nodeDisplay(layout: unknown): string | null {
  return layout === 'stack' || layout === 'row' ? 'flex' : layout === 'grid' ? 'grid' : layout === 'block' ? 'block' : null;
}

/**
 * For a part shown again by an instance (`hidden: false`), the display value that undoes the definition's or
 * variant's `display: none` at that scope, or null when nothing hides it there.
 */
function unhider(
  def: ComponentDefinition,
  nodeId: string,
  variants: InstanceNode['variants'] | null,
  override: ResponsiveStyles,
  earlier: ResponsiveStyles[] = [],
  later: ResponsiveStyles[] = []
) {
  const natural = naturalDisplay(def.tree?.nodes[nodeId]);
  const layers = [
    def.tree?.nodes[nodeId]?.styles,
    ...earlier,
    ...(variants === null ? [] : selectedVariantStyles(def, variants, nodeId)),
    ...later
  ].filter(Boolean) as ResponsiveStyles[];
  return (scope: ResponsiveScope): string | null => {
    // A hide at any size an edit for All sizes reaches, or at a size by any rule that applies there.
    const scopes = scope === 'base' ? RESPONSIVE_SCOPES : responsiveScopesAt(scope);
    if (!layers.some((l) => scopes.some((s) => l[s]?.hidden === true))) return null;
    let layout: unknown;
    const reach = scope === 'base' ? (['base'] as const) : responsiveScopesAt(scope);
    for (const l of [...layers, override]) for (const s of reach) if (l[s]?.layout !== undefined) layout = l[s]!.layout;
    return nodeDisplay(layout) ?? natural;
  };
}

/** The scope whose visibility setting decides a screen size in one layer's own rules: the last reaching it to set one. */
function visibilityScope(styles: ResponsiveStyles, size: ScreenSize): ResponsiveScope | undefined {
  return responsiveScopesAt(size).findLast((s) => styles[s]?.hidden !== undefined);
}

/** The visibility one layer's own rules give a screen size: the last of the scopes reaching it that sets one. */
function hiddenAt(styles: ResponsiveStyles, size: ScreenSize, withBase = true): boolean | undefined {
  let hidden: boolean | undefined;
  for (const scope of responsiveScopesAt(size))
    if ((withBase || scope !== 'base') && styles[scope]?.hidden !== undefined) hidden = styles[scope]!.hidden === true;
  return hidden;
}

/** The marker a placement of converted code `def` sets where it shows a part again (see `shownGate`). */
const shownMark = (def: Pick<ComponentDefinition, 'id'>) => `so-shown--${defKey(def.id)}`;

/**
 * Classes a placement of converted code takes on a part it shows again (`hidden: false`), at all sizes or one. Only
 * code whose stylesheet gates its hides on them gets any, so other code keeps one class per part.
 */
export function shownClasses(def: ComponentDefinition, override: ResponsiveStyles | undefined): string {
  const mark = shownMark(def);
  if (!override || def.kind !== 'code' || !def.source?.includes(mark)) return '';
  const out = override.base?.hidden === false ? [` ${mark}`] : [];
  // Marked at each size the override's own sizes show it: Desktop's show reaches a Wide screen unless Wide hides it.
  for (const size of SCREEN_SIZES) if (hiddenAt(override, size, false) === false) out.push(` ${mark}--${size}`);
  return out.join('');
}

/**
 * Code made from a managed design keeps that design's hides in its own stylesheet, where a placement's overrides can
 * no longer see them. Each hide is written for an element not marked shown at that size by a placement of this very
 * component (its marker for every size, or for that size): `:where()` adds no weight, so the hide keeps its place in
 * the cascade, and a marked element simply takes whatever display its other rules give it. A nested component's
 * marker names that component, so it never lifts a hide its container sets on the same element.
 */
const shownGate = (raw: string, size: ScreenSize, mark: string) => `${raw}:not(:where(.${mark}, .${mark}--${size}))`;

/**
 * Declaration order inside a rule. Composite values come first so the specific ones win (`gap` before `columnGap`,
 * which would otherwise sort ahead of it); custom CSS follows the named properties and visibility has the last word.
 */
const ORDER = styleDeclOrder;

/** What a background image is written from (see RuleOpts.media). */
interface MediaOpts {
  assets: Record<string, AssetRecord>;
  /** What the project's layers and clips use anywhere (see BackgroundExtra): every rule that paints says them. */
  extras: ReadonlySet<BackgroundExtra>;
  /**
   * A design's rules: each picture is named by its file variable (see background.ts), whose value is kept here for
   * the design's own file to define. Without it (page rules, in site.css), each rule names its file.
   */
  files?: Map<string, string>;
}

/**
 * A background image in one rule: its declarations into `decls`, and, for a rule at every size, the copy a phone's
 * and a tablet's screen need, in those sizes' own rules. Written by the generator from the library, never through
 * safeDecl, which refuses url() everywhere else.
 */
function addBackgroundImage(
  rules: RuleSet,
  selector: string,
  value: StyleValue,
  scope: StyleScope,
  state: StyleState | null,
  media: MediaOpts,
  decls: string[],
  strong?: boolean,
  parallax = false
) {
  const span = scope === 'phone' ? RANGE_WIDTHS.phone : scope === 'tablet' ? RANGE_WIDTHS.tablet : undefined;
  const own = backgroundImageDecls(value, media.assets, span, media.files, parallax, media.extras);
  if (!own.length) return;
  decls.push(...own);
  if (scope !== 'base') return;
  for (const size of ['phone', 'tablet'] as const) {
    const at = backgroundImageAt(value, media.assets, RANGE_WIDTHS[size], media.files, parallax);
    if (at) rules.copies[state ?? 'rest'][size].push(`${selector} {\n${at.map((d) => `\t${strong ? important(d) : d};`).join('\n')}\n}`);
  }
}

/**
 * A resting rule's declarations for one style, as the element takes them: in its frame (see framedDecls), and for a
 * link or button through the variables it paints from (the editor's early preview writes the same, lib/style-preview).
 */
export function restingDecls(frame: ParallaxFrame | undefined, link: boolean | undefined, k: string, v: StyleValue): string[] {
  const out = framedDecls(frame, styleToCss(k, v));
  // Links and buttons paint from --so-btn-bg / --so-btn-fg, so a styled button keeps its hover state
  // whatever the specificity of the rule that styles it.
  // A gradient cannot go through the hover state's color-mix(), so it stays as it is on hover.
  if (link && k === 'background' && out.length)
    out.splice(
      0,
      out.length,
      ...out.map((d) => d.replace(/^background:/, '--so-btn-bg:')),
      `--so-btn-bg-hover: ${typeof v === 'string' && isValidGradient(v) ? v.trim() : 'initial'}`
    );
  if (link && k === 'color') out.push(...out.map((d) => d.replace(/^color:/, '--so-btn-fg:')));
  return out;
}

/** A framed node's declarations for one style (see RuleOpts.frame). */
export function framedDecls(frame: ParallaxFrame | undefined, decls: string[]): string[] {
  return frame === 'image' ? decls.map((d) => (d === 'width: auto' ? 'width: fit-content' : d)) : decls;
}

/**
 * A box set to Normal position that carries a moving picture is positioned only where the picture moves, so its layer
 * stays inside it there. Offsets kept from another position stay as idle as Normal leaves them, unless some size (or a
 * weaker layer) places the box another way, which may need them. Its layer (z-index) is left alone: a flex or grid
 * parent honours it at Normal. Anywhere else (print, reduced motion, an older browser) it is Normal, as the author set it.
 */
const movesNormal = (frame: ParallaxFrame | undefined, decls: string[]) => frame === 'box' && decls.includes('position: static');
function movingNormal(input: ResponsiveStyles, opts: RuleOpts): string[] {
  const placed = [input, ...(opts.under ?? [])].some((layer) =>
    Object.values(layer ?? {}).some((p) => !!p && typeof p === 'object' && p.position !== undefined && p.position !== 'static')
  );
  return placed ? ['position: relative'] : ['position: relative', 'inset: auto'];
}

/** A framed image is its frame, a flex box (see SoImage): shown again, it is laid out as one. */
const framedUnhide =
  (unhide: NonNullable<RuleOpts['unhide']>): NonNullable<RuleOpts['unhide']> =>
  (scope) => {
    const d = unhide(scope);
    return d === 'block' ? 'flex' : d;
  };

/** Each declaration once, at its last place in the rule: for the generated declarations the builder writes itself. */
const lastCopies = (decls: string[]) => decls.filter((d, i) => decls.lastIndexOf(d) === i);
/**
 * The theme's hover on a secondary button turns its border to the label's colour from `:is(a, button).so-btn--secondary:hover`
 * (0,2,1), which beats a button's own one-class rules. Each of a button's rules that writes a border is written again for
 * that moment with this after its subject: as strong as the theme's and later, every one raised alike, so the button's
 * own resting, size and state borders keep their order among themselves (#4175).
 */
const SECONDARY_HOVER = ':is(a, button).so-btn--secondary:where(:hover)';
export const isBorderDecl = (d: string) => /^border(?:-[a-z-]+)?\s*:/i.test(d) && !/^border[a-z-]*radius\s*:/i.test(d);
/**
 * The theme's hovers that beat a link's own one-class rules, and what each would undo: a secondary button's border,
 * and a link's underline (#4525). All of a link's decoration is written again, line and style included, though a text
 * link's hover changes only colour and thickness: a copied `text-decoration` shorthand would otherwise reset them.
 */
const isDecorationDecl = (d: string) => /^text-decoration(-line|-style|-color|-thickness)?\s*:/i.test(d);
const THEME_HOVERS: ReadonlyArray<[string, (decl: string) => boolean]> = [
  [SECONDARY_HOVER, isBorderDecl],
  [':is(a, button).so-link:where(:hover)', isDecorationDecl],
  [':is(a, button).so-plain-link:where(:hover)', isDecorationDecl]
];
/** A link's rule written again for each of those moments, its subject followed by what `selectorFor` is given, or null. */
function themeHoverRules(selectorFor: (hover: string) => string, decls: string[], strong?: boolean): string | null {
  const out = THEME_HOVERS.flatMap(([hover, undoes]) => {
    const kept = decls.filter(undoes);
    return kept.length
      ? [
          `${selectorFor(hover)} {\n${lastCopies(kept)
            .map((d) => `\t${strong ? important(d) : d};`)
            .join('\n')}\n}`
        ]
      : [];
  });
  return out.length ? out.join('\n') : null;
}
/**
 * Whether a design's node may draw a button: a link, a placed component (whatever its root turns out to be), or a part
 * no tree describes (code). Every layer on such an element gets the secondary-hover copy alike, so their order holds
 * however deep or converted what is placed there is; on anything else the copy matches nothing.
 */
export function mayDrawLink(def: ComponentDefinition | undefined, nodeId: string): boolean {
  const n = def?.tree && Object.hasOwn(def.tree.nodes, nodeId) ? def.tree.nodes[nodeId] : undefined;
  return !n || n.kind === 'link' || n.kind === 'instance';
}
/** Both shift axes write the same translate: once is enough. Nothing else is touched, so no value can shift onto another. */
const oneTranslate = (decls: string[]) => decls.filter((d, i) => d !== TRANSLATE_DECL || decls.lastIndexOf(d) === i);
/** A rule that sets both a column start and a span composes the start line once. */
const oneStartLine = (decls: string[]) => decls.filter((d, i) => d !== COLUMN_START_DECL || decls.lastIndexOf(d) === i);

/**
 * What an image in its own clipping box moves inside it (see RuleOpts.zoom): its scale in a state (hover), and the
 * timing that eases it. A resting scale stays the box's, so the image is drawn at that size with its corners.
 */
const zoomsPicture = (prop: string, key: string) => (prop === 'scale' && key.includes(':')) || prop.startsWith('transition');

/** Each bucket of `input` with only the properties `keep` takes; empty buckets go. */
function pickStyles(input: ResponsiveStyles, keep: (prop: string, key: string) => boolean): ResponsiveStyles {
  const out: Record<string, Record<string, StyleValue>> = {};
  for (const [key, props] of Object.entries(input)) {
    if (!props || typeof props !== 'object') continue;
    const kept = Object.entries(props).filter(([k]) => keep(k, key));
    if (kept.length) out[key] = Object.fromEntries(kept);
  }
  return out as ResponsiveStyles;
}

function addRules(rules: RuleSet, raw: string, given: ResponsiveStyles | undefined, opts: RuleOpts = {}) {
  // A part variable is written only by a code part's own override that has passed its declaration (liveVariables).
  const input = opts.variables ? given : withoutVariables(given);
  if (!input) return;
  if (opts.zoom) {
    // The box takes everything but the scale; the picture inside it scales, eased as the box is (#4096).
    const wrap = opts.wrap ?? ((sel: string) => sel);
    addRules(
      rules,
      raw,
      pickStyles(input, (k, key) => !(k === 'scale' && key.includes(':'))),
      {
        ...opts,
        zoom: false,
        frame: opts.frame ?? 'image'
      }
    );
    addRules(rules, raw, pickStyles(input, zoomsPicture), {
      wrap: (sel) => wrap(`${sel} > picture > img`),
      important: opts.important,
      stateSelector: opts.stateSelector,
      grouped: opts.grouped
    });
    return;
  }
  if (opts.frame === 'image' && opts.unhide) opts = { ...opts, unhide: framedUnhide(opts.unhide) };
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const selector = wrap(raw);
  // Starting values for the element itself at zero specificity, which every rule naming it overrides.
  const quiet = wrap(`:where(${raw})`);
  const styles = resolveVisibility(withColumnSizes(input));
  const rule = (decls: string[]) => `${selector} {\n${decls.map((d) => `\t${opts.important ? important(d) : d};`).join('\n')}\n}`;
  const itemsRule = (decls: string[]) =>
    `${gridItemsSelector(raw, wrap)} {\n${lastCopies(decls)
      .map((d) => `\t${opts.important ? important(d) : d};`)
      .join('\n')}\n}`;
  const media = opts.link ? undefined : opts.media;
  // A link paints no layers, but its own clip is replayed after its background as a box's is.
  const linkClip = !!opts.link && !!opts.media?.extras.has('clip');
  // A picture's variables never come from an element around this one.
  if (media)
    rules.base.push(
      `${quiet} {\n${resetDecls(media.extras)
        .map((d) => `\t${d};`)
        .join('\n')}\n}`
    );
  for (const scope of RESPONSIVE_SCOPES) {
    // Showing a part a weaker layer hides needs an explicit display value, decided before visibility folding, and
    // only in the ranges where it is hidden: anywhere else the weaker layer's own layout must keep applying.
    // A show reaching more than its own size (Desktop's, on a Wide screen too, unless Wide sets its own) undoes the
    // weaker hide in each: one display for all of them when they agree, else each in its own band.
    const unhide = opts.unhide;
    const bands =
      scope !== 'base' && input[scope]?.hidden === false && unhide
        ? SCREEN_SIZES.filter((r) => visibilityScope(input, r) === scope).map((r) => [r, unhide(r)] as const)
        : [];
    const agreed = bands.every(([, v]) => v === bands[0][1]);
    const shown = agreed ? (bands[0]?.[1] ?? null) : null;
    const bandShows = agreed ? [] : bands.filter(([, v]) => v !== null);
    const props = styles[scope] ?? (shown || bandShows.length ? {} : undefined);
    if (!props) continue;
    const decls: string[] = shown ? [`display: ${shown}`] : [];
    const tabletAndUp: string[] = [];
    // What the columns set here hold the grid's items to (#4902), on the items, at the same size and strength.
    const items: string[] = [];
    const tabletAndUpItems: string[] = [];
    const fallback: string[] = [];
    const reduced: string[] = [];
    // Composite text styles first so explicit typography wins; visibility last so it can override display.
    const keys = Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b));
    const gated = !!opts.gateHides && props.hidden === true;
    // A hide whose wider sizes are shown again is written for its own band only (Desktop's, under Wide).
    const bandOnly = hideKeptToBand(styles, scope);
    const bandHide: string[] = [];
    for (const k of keys) {
      if (gated && k === 'hidden') continue;
      if (bandOnly && k === 'hidden') {
        bandHide.push(...editorDecls(rules, k, handInk(opts, restingDecls(opts.frame, opts.link, k, props[k]))).filter(safeDecl));
        continue;
      }
      if (k === 'backgroundImage') {
        if (media) addBackgroundImage(rules, selector, props[k], scope, null, media, decls, opts.important, opts.frame === 'box');
        continue;
      }
      const out = editorDecls(rules, k, handInk(opts, restingDecls(opts.frame, opts.link, k, props[k])));
      const target = scope === 'base' && wideOnlyStyle(k, props[k], opts.wideColumns) ? tabletAndUp : decls;
      const safe = out.filter(safeDecl);
      target.push(...safe);
      const cap = safe.length ? gridCapCss(k, props[k]) : null;
      if (cap) (target === tabletAndUp ? tabletAndUpItems : items).push(cap);
      // The background shorthand resets the layers' longhands: they paint them again, from wherever they are set.
      if (media && k === 'background' && safe.length) target.push(...paintDecls(backgroundImageLayers(props[k]), media.extras));
      // A clip of the element's own, for each of those repaints to cut to.
      if ((media || linkClip) && k === 'backgroundClip' && safe.length) target.push(...clipDecls(props[k], opts.frame === 'box'));
      if (linkClip && k === 'background' && safe.length) target.push(...clipReplayDecls());
      fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
      reduced.push(...styleReducedMotionCss(k, props[k]).filter(safeDecl));
    }
    if (fallback.length)
      rules[scope].push(
        `${quiet} {\n${lastCopies(fallback)
          .map((d) => `\t${d};`)
          .join('\n')}\n}`
      );
    // Before the size's own rule, so its own layout still wins there.
    for (const [r, v] of bandShows) rules[scope].push(`@media ${BAND_QUERIES[r]} {\n${rule([`display: ${v}`]).replace(/^/gm, '\t')}\n}`);
    if (decls.length) rules[scope].push(rule(oneStartLine(oneTranslate(decls))));
    if (bandHide.length && scope !== 'base')
      rules[scope].push(`@media ${BAND_QUERIES[scope]} {\n${rule(bandHide).replace(/^/gm, '\t')}\n}`);
    if (items.length) rules[scope].push(itemsRule(items));
    const edge =
      (opts.link || opts.edge) && decls.length ? themeHoverRules((hover) => wrap(`${raw}${hover}`), decls, opts.important) : null;
    if (edge) rules[scope].push(edge);
    if (movesNormal(opts.frame, decls)) rules[scope].push(whereMoving(rule(movingNormal(input, opts))));
    // The hide right after the rule it came from, per size, so it keeps its place in the cascade.
    if (gated && scope === 'base')
      for (const size of SCREEN_SIZES)
        rules.base.push(`@media ${BAND_QUERIES[size]} {\n\t${wrap(shownGate(raw, size, opts.gateHides!))} {\n\t\tdisplay: none;\n\t}\n}`);
    else if (gated && scope !== 'base') {
      // A size whose rules reach a wider one (Desktop's reach Wide) is gated on each band's own marker, and not
      // written where the element's own rules show it again.
      const reach = bandOnly ? [scope] : SCREEN_SIZES.filter((size) => scopeAppliesAt(scope, size));
      if (reach.length === 1 && SCREEN_SIZES.filter((size) => scopeAppliesAt(scope, size)).length === 1)
        rules[scope].push(`${wrap(shownGate(raw, scope, opts.gateHides!))} {\n\tdisplay: none;\n}`);
      else
        for (const size of reach)
          rules[scope].push(
            `@media ${BAND_QUERIES[size]} {\n\t${wrap(shownGate(raw, size, opts.gateHides!))} {\n\t\tdisplay: none;\n\t}\n}`
          );
    }
    // At every size: a transition set for one size is turned off wherever the element is. Against important styles
    // (a code component's placement) it takes their own selector, and wins by coming last.
    if (reduced.length)
      rules.reduced.push(
        `${opts.important ? selector : quiet} {\n${lastCopies(reduced)
          .map((d) => `\t${d};`)
          .join('\n')}\n}`
      );
    // Shown at all sizes: each range where it is hidden gets the display its own layout gives it.
    if (scope === 'base' && input.base?.hidden === false && opts.unhide)
      for (const r of SCREEN_SIZES) {
        // Not where a size's own visibility reaches (a Desktop hide holds on a Wide screen too).
        const own = responsiveScopesAt(r).some((s) => s !== 'base' && input[s]?.hidden !== undefined);
        const d = own ? null : opts.unhide(r);
        if (d) rules[r].push(rule([`display: ${d}`]));
      }
    // Custom CSS has the last word from tablet up too, where these values land after the base rule. A display in it is
    // left to the base rule when that hides the element: again here, it would show what the hide after it there hides.
    if (tabletAndUp.length && props.customCss !== undefined) {
      const custom = styleToCss('customCss', props.customCss).filter(safeDecl);
      tabletAndUp.push(...(props.hidden === true ? custom.filter((d) => !/^display\s*:/i.test(d)) : custom));
    }
    if (tabletAndUp.length) rules.tabletAndUp.push(rule(oneStartLine(tabletAndUp)));
    if (tabletAndUpItems.length) rules.tabletAndUp.push(itemsRule(tabletAndUpItems));
    const tabletAndUpEdge =
      (opts.link || opts.edge) && tabletAndUp.length
        ? themeHoverRules((hover) => wrap(`${raw}${hover}`), tabletAndUp, opts.important)
        : null;
    if (tabletAndUpEdge) rules.tabletAndUp.push(tabletAndUpEdge);
  }
  addContainerRules(rules, raw, styles, input, opts);
  addStateRules(rules, raw, input, opts);
}

/**
 * The resting rules for each width range of the query container around the element, in their own blocks after every
 * screen size's, so they win over a screen size's value of the same layer. They never show what the same layer hides
 * at a screen size: a layout (or custom CSS) setting a display is followed, in the same block, by the hide at each
 * screen size where the display that wins there among this layer's resting rules is a hide. `styles` is `input`
 * folded, as the stylesheet writes its hides.
 */
function addContainerRules(rules: RuleSet, raw: string, styles: ResponsiveStyles, input: ResponsiveStyles, opts: RuleOpts) {
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const selector = wrap(raw);
  const quiet = wrap(`:where(${raw})`);
  const media = opts.link ? undefined : opts.media;
  // A link paints no layers, but its own clip is replayed after its background as a box's is.
  const linkClip = !!opts.link && !!opts.media?.extras.has('clip');
  const mark = (d: string) => (opts.important ? important(d) : d);
  for (const scope of CONTAINER_SCOPES) {
    const props = styles[scope];
    if (!props || typeof props !== 'object') continue;
    const decls: string[] = [];
    // What the columns set at this width hold the grid's items to (#4902), as addRules writes it for a screen size.
    const items: string[] = [];
    const fallback: string[] = [];
    const reduced: string[] = [];
    for (const k of Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b))) {
      // Validation reports what a container range cannot hold (visibility); nothing is written for it.
      if (containerStyleError(k)) continue;
      if (k === 'backgroundImage') {
        if (media) addBackgroundImage(rules, selector, props[k], scope, null, media, decls, opts.important, opts.frame === 'box');
        continue;
      }
      const out = editorDecls(rules, k, handInk(opts, restingDecls(opts.frame, opts.link, k, props[k])));
      const safe = out.filter(safeDecl);
      decls.push(...safe);
      const cap = safe.length ? gridCapCss(k, props[k]) : null;
      if (cap) items.push(cap);
      if (media && k === 'background' && safe.length) decls.push(...paintDecls(backgroundImageLayers(props[k]), media.extras));
      if ((media || linkClip) && k === 'backgroundClip' && safe.length) decls.push(...clipDecls(props[k], opts.frame === 'box'));
      if (linkClip && k === 'background' && safe.length) decls.push(...clipReplayDecls());
      fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
      reduced.push(...styleReducedMotionCss(k, props[k]).filter(safeDecl));
    }
    const list = rules.container[scope];
    if (fallback.length)
      list.push(
        `${quiet} {\n${lastCopies(fallback)
          .map((d) => `\t${d};`)
          .join('\n')}\n}`
      );
    if (decls.length)
      list.push(
        `${selector} {\n${oneStartLine(oneTranslate(decls))
          .map((d) => `\t${mark(d)};`)
          .join('\n')}\n}`
      );
    if (items.length)
      list.push(
        `${gridItemsSelector(raw, wrap)} {\n${lastCopies(items)
          .map((d) => `\t${mark(d)};`)
          .join('\n')}\n}`
      );
    const edge =
      (opts.link || opts.edge) && decls.length ? themeHoverRules((hover) => wrap(`${raw}${hover}`), decls, opts.important) : null;
    if (edge) list.push(edge);
    if (movesNormal(opts.frame, decls))
      list.push(
        whereMoving(
          `${selector} {\n${movingNormal(input, opts)
            .map((d) => `\t${mark(d)};`)
            .join('\n')}\n}`
        )
      );
    if (reduced.length)
      rules.reduced.push(
        `${opts.important ? selector : quiet} {\n${lastCopies(reduced)
          .map((d) => `\t${d};`)
          .join('\n')}\n}`
      );
    if (decls.some((d) => /^display\s*:/i.test(d))) {
      // Hidden at a screen size by this layer's own rules there: hidden in every container too. A stronger layer's
      // display shows what a weaker one hides, at a container width as at a screen size.
      const hidden = SCREEN_SIZES.filter((size) => displayWinner([input], size) === 'none');
      const hide = (size: ScreenSize) => (opts.gateHides ? wrap(shownGate(raw, size, opts.gateHides)) : selector);
      if (hidden.length === SCREEN_SIZES.length && !opts.gateHides) list.push(`${selector} {\n\t${mark('display: none')};\n}`);
      else for (const size of hidden) list.push(`@media ${BAND_QUERIES[size]} {\n\t${hide(size)} {\n\t\t${mark('display: none')};\n\t}\n}`);
    }
  }
  restoreContainerLayouts(rules, selector, input, opts);
}

/**
 * Where this layer shows the element again (`hidden: false`), the display it writes beats a weaker layer's container
 * layout too: in each container range a weaker layer lays it out in (and this one does not), the display that layout
 * writes is written again over it, at the sizes this layer shows it.
 */
function restoreContainerLayouts(rules: RuleSet, selector: string, styles: ResponsiveStyles, opts: RuleOpts) {
  const unhide = opts.unhide;
  if (!unhide || !opts.under?.length) return;
  const shown = SCREEN_SIZES.filter((size) => hiddenAt(styles, size) === false && unhide(size) !== null);
  if (!shown.length) return;
  const mark = (d: string) => (opts.important ? important(d) : d);
  for (const scope of CONTAINER_SCOPES) {
    // A display of this layer's own for the range keeps its place.
    if (styles[scope]?.layout !== undefined || customDisplay(styles[scope]?.customCss) !== undefined) continue;
    let layout: unknown;
    for (const l of opts.under) if (l?.[scope]?.layout !== undefined) layout = l[scope]!.layout;
    const display = nodeDisplay(layout);
    if (!display) continue;
    const rule = `${selector} {\n\t${mark(`display: ${display}`)};\n}`;
    if (shown.length === SCREEN_SIZES.length) rules.container[scope].push(rule);
    else for (const size of shown) rules.container[scope].push(`@media ${BAND_QUERIES[size]} {\n${rule.replace(/^/gm, '\t')}\n}`);
  }
}

/**
 * The rules for each interactive state at each size, on the element itself. Only appearance properties are written
 * (validation reports any other). A link's or button's background also goes through its own variables, so the theme's
 * hover rule for a button, which is stronger, paints the same colour.
 */
function addStateRules(rules: RuleSet, raw: string, input: ResponsiveStyles, opts: RuleOpts) {
  if (opts.stateSelector === null) return;
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const base = opts.stateSelector ?? raw;
  const fallback: string[] = [];
  for (const state of STYLE_STATES) {
    const group = isGroupStyleState(state);
    if (group && !opts.grouped) continue;
    for (const scope of STYLE_SCOPES) {
      const props = input[styleScopeKey(scope, state)];
      if (!props || typeof props !== 'object') continue;
      const decls: string[] = [];
      // A shift, scale or turn, written apart so it moves the element only for visitors who have not asked for less motion.
      const motion: string[] = [];
      const media = opts.link ? undefined : opts.media;
      const linkClip = !!opts.link && !!opts.media?.extras.has('clip');
      const selector = wrap(
        group ? groupStateSelector(base, state) : `${base}:where(${STATE_PSEUDO[state]})${state === 'selected' ? SELECTED_WEIGHT : ''}`
      );
      for (const k of Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b))) {
        if (!isStateStyleProp(k, state)) continue;
        if (k === 'backgroundImage') {
          if (media) addBackgroundImage(rules, selector, props[k], scope, state, media, decls, opts.important, opts.frame === 'box');
          continue;
        }
        const out = editorDecls(rules, k, handInk(opts, styleToCss(k, props[k])));
        // A shift on one axis keeps the other where the element's own rules put it, not where an ancestor's shift
        // (the variables are inherited) would: both start at zero, at no weight, as a resting shift's do.
        fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
        // It paints through the variable too, so a stronger layer's resting colour (which sets only the variable)
        // still wins, as it does over every other state value; a text button paints no background of its own.
        if (opts.link && k === 'background')
          out.splice(
            0,
            out.length,
            ...out.flatMap((d) =>
              d.startsWith('background:')
                ? [
                    d.replace(/^background:/, '--so-btn-bg:'),
                    d.replace(/^background:/, '--so-btn-bg-hover:'),
                    'background: var(--so-btn-bg)'
                  ]
                : [d]
            )
          );
        if (opts.link && k === 'color') out.push(...out.map((d) => d.replace(/^color:/, '--so-btn-fg:')));
        const safe = out.filter(safeDecl);
        if (STATE_MOTION_PROPS.has(k)) {
          motion.push(...safe);
          continue;
        }
        decls.push(...safe);
        if (media && k === 'background' && safe.length && safe.some((d) => d.startsWith('background:')))
          decls.push(...paintDecls(backgroundImageLayers(props[k]), media.extras));
        if ((media || linkClip) && k === 'backgroundClip' && safe.length) decls.push(...clipDecls(props[k], opts.frame === 'box'));
        if (linkClip && k === 'background' && safe.some((d) => d.startsWith('background:'))) decls.push(...clipReplayDecls());
      }
      const rule = (list: string[]) =>
        `${selector} {\n${lastCopies(list)
          .map((d) => `\t${opts.important ? important(d) : d};`)
          .join('\n')}\n}`;
      if (decls.length) rules.states[state][scope].push(rule(decls));
      const edge =
        (opts.link || opts.edge) && decls.length
          ? themeHoverRules(
              (hover) =>
                wrap(
                  group
                    ? groupStateSelector(`${base}${hover}`, state)
                    : `${base}${hover}:where(${STATE_PSEUDO[state]})${state === 'selected' ? SELECTED_WEIGHT : ''}`
                ),
              decls,
              opts.important
            )
          : null;
      if (edge) rules.states[state][scope].push(edge);
      // Right after the state's other rule, so it keeps its place among the states and sizes.
      if (motion.length) rules.states[state][scope].push(`@media ${MOTION_OK_QUERY} {\n${rule(motion).replace(/^/gm, '\t')}\n}`);
    }
  }
  if (fallback.length)
    rules.base.push(
      `${wrap(`:where(${base})`)} {\n${lastCopies(fallback)
        .map((d) => `\t${d};`)
        .join('\n')}\n}`
    );
}

const containerBlock = (query: string, list: string[]) => `@container ${query} {\n${list.map((r) => r.replace(/^/gm, '\t')).join('\n')}\n}`;

export function emitRules(rules: RuleSet): string {
  const out: string[] = [...rules.base];
  const block = (query: string, list: string[]) => `@media ${query} {\n${list.map((r) => r.replace(/^/gm, '\t')).join('\n')}\n}`;
  if (rules.tabletAndUp.length) out.push(block(TABLET_AND_UP.mediaQuery, rules.tabletAndUp));
  for (const scope of SCREEN_SIZES) {
    const list = scope === 'phone' || scope === 'tablet' ? [...rules.copies.rest[scope], ...rules[scope]] : rules[scope];
    if (!list.length) continue;
    out.push(block(MEDIA_QUERIES[scope], list));
  }
  // Each container width range after every screen size, so it wins over a screen size's value in the same layer.
  for (const scope of CONTAINER_SCOPES)
    if (rules.container[scope].length) out.push(containerBlock(CONTAINER_QUERIES[scope], rules.container[scope]));
  // Every state after every resting rule, so a state beats the resting style at every size, as hand-written `:hover`
  // does; within a state, a size's own rule after the rule for all sizes; and the element's own states after its
  // group's, active after focus after hover, so the state a visitor is in last, and nearest, wins while several hold.
  for (const state of STYLE_STATES)
    for (const scope of STYLE_SCOPES) {
      const list =
        scope === 'phone' || scope === 'tablet'
          ? [...rules.copies[state][scope], ...rules.states[state][scope]]
          : rules.states[state][scope];
      if (!list.length) continue;
      const cq = isContainerScope(scope);
      const query = [scope === 'base' || cq ? null : MEDIA_QUERIES[scope], state === 'hover' || state === 'groupHover' ? HOVER_QUERY : null]
        .filter(Boolean)
        .join(' and ');
      // A container range's state rules sit in its container block, inside the hover query where there is one.
      const body = cq ? [containerBlock(CONTAINER_QUERIES[scope], list)] : list;
      if (query) out.push(block(query, body));
      else out.push(...body);
    }
  // Last, and with !important as the theme's own rule has, so no duration set for any size outlasts it.
  if (rules.reduced.length) out.push(block(REDUCED_MOTION_QUERY, [...new Set(rules.reduced)]));
  return out.join('\n');
}

/**
 * The class an inner part of a code component placed in a design takes (through `so_o`) for that design's override:
 * node IDs recur across designs (a copy keeps them), so the design names it too.
 */
/**
 * The class an inner part of a managed component placed in a design takes (through `so_o`) for that design's state
 * rules on it (see nestedStateMarker). Hashed, so no two placements' parts share one however their IDs run together.
 */
export function nestedStateClass(owner: ComponentDefinition, instanceId: string, partId: string): string {
  return `so-os-${sha256Hex(JSON.stringify([owner.id, instanceId, partId])).slice(0, 16)}`;
}
export function nestedOverrideClass(owner: ComponentDefinition, instanceId: string, partId: string): string {
  return `so-o-${defKey(owner.id)}--${instanceId}-${partId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/**
 * Whether a design's element has a background image from the design itself: in its own rules or a variant option's,
 * or, for a component placed as that element, the placement's own root styles and that component's root, and so on in.
 */
export function designMedia(state: ProjectState, def: ComponentDefinition | undefined, nodeId: string, seen = new Set<string>()): boolean {
  const tree = def?.tree;
  if (!def || !tree || !Object.hasOwn(tree.nodes, nodeId) || seen.has(`${def.id}/${nodeId}`)) return false;
  seen.add(`${def.id}/${nodeId}`);
  const n = tree.nodes[nodeId];
  if (
    hasBackgroundPaint(n.styles) ||
    axesOf(def).some(([, a]) =>
      Object.values(a.options).some((o) => !!o.styles && Object.hasOwn(o.styles, nodeId) && hasBackgroundPaint(o.styles[nodeId]))
    )
  )
    return true;
  if (n.kind !== 'instance') return false;
  if (hasBackgroundPaint(n.overrides?.root)) return true;
  const inner = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return !!inner?.tree && designMedia(state, inner, inner.tree.rootIds[0], seen);
}

/** How a node's picture is framed for parallax: an image inside a frame, or a box with a moving layer. */
type ParallaxFrame = 'image' | 'box';

/** Whether an image is drawn in a clipping box of its own, which Zoom image gives it (#4096). */
export const zoomFramed = (node: GraphNode | undefined): boolean => node?.kind === 'image' && node.zoomFrame === true;

/** Whether some image anywhere in the project is drawn in a clipping box of its own (see zoomFramed). */
export function hasZoomFrames(state: ProjectState): boolean {
  const some = (tree: NodeTree | undefined) => !!tree && Object.values(tree.nodes ?? {}).some(zoomFramed);
  // Code converted from a design keeps the frame it asked its images for.
  // Read loosely (an attribute's value may hold a ">"): a helper that frames for nothing frames nothing.
  const asks = (def: ComponentDefinition) => def.kind === 'code' && /<SoImage\b[\s\S]*?\szoom(?=[\s/>])/.test(def.source ?? '');
  return treeOwners(state).some(({ tree }) => some(tree)) || Object.values(state.components).some((def) => some(def.tree) || asks(def));
}

/**
 * Where some style anywhere in the project turns parallax on (see generator/parallax.ts): a design's node, as
 * "{definition ID}/{node ID}", from its own rules, a variant option's, or any placement's override or item styles for
 * its part; a page's node (or the shell's, or a layout's), as "/{node ID}", from its own rules. Only those nodes are
 * framed, so every other image and box is written as before, and a design is framed wherever any placement needs it.
 */
export function parallaxNodes(state: ProjectState): ReadonlySet<string> {
  const keys = isTracked(state) ? derived(state, 'parallaxNodes', findParallaxNodes) : perRun(state, 'parallaxNodes', findParallaxNodes);
  let set = PARALLAX_SETS.get(keys);
  if (!set) PARALLAX_SETS.set(keys, (set = new Set(keys)));
  return set;
}

/** Whether a set of styles cuts text off with an ellipsis at some size, in some range or for some item. */
const setsTruncate = (styles: ResponsiveStyles | undefined): boolean =>
  !!styles &&
  typeof styles === 'object' &&
  Object.values(styles).some((props) => {
    const v = !!props && typeof props === 'object' ? props.truncate : undefined;
    return typeof v === 'string' && v.trim() === 'ellipsis';
  });

const findTruncatedNodes = (state: ProjectState): readonly string[] => findStyledNodes(state, setsTruncate);

/**
 * Whether anything in the project is cut off with an ellipsis. Every link then wraps its label in a box of its own
 * (see `linkContent`): a button lays its content out in a row, where an ellipsis never reaches bare text. Asked of
 * the whole project, since a placement's rule can reach a link any number of designs down.
 */
export function truncatesText(state: ProjectState): boolean {
  const keys = isTracked(state)
    ? derived(state, 'truncatedNodes', findTruncatedNodes)
    : perRun(state, 'truncatedNodes', findTruncatedNodes);
  // The finder also lists code that frames its own parallax, which cuts nothing off.
  return keys.some((key) => !key.endsWith('/so_px'));
}

/** Each list of framed nodes as a set to look in, made once per list. */
const PARALLAX_SETS = new WeakMap<readonly string[], ReadonlySet<string>>();

/**
 * The framed nodes, sorted: a list, which the tracked cache compares by value, so an edit that leaves the same nodes
 * framed (any other style) leaves every file that asked where they are as it was.
 */
function findParallaxNodes(state: ProjectState): readonly string[] {
  return findStyledNodes(state, setsParallax);
}

/** Whether some rule shows a picture at its own size: Original size or Scale down, at any size or state. */
const setsOwnSize = (styles: ResponsiveStyles | undefined): boolean =>
  !!styles &&
  typeof styles === 'object' &&
  Object.values(styles).some((props) => {
    const v = !!props && typeof props === 'object' ? props.objectFit : undefined;
    return typeof v === 'string' && (v.trim() === 'none' || v.trim() === 'scale-down');
  });

/** The nodes shown at their own size. A rule on a placement inside a design lands on the root of what it places. */
function findOwnSizeNodes(state: ProjectState): readonly string[] {
  const out = new Set(findStyledNodes(state, setsOwnSize));
  // A set visits what is added to it, so placements of placements are followed to the end, each once.
  for (const key of out) {
    const [defId, nodeId] = key.split('/');
    const node = state.components[defId]?.tree?.nodes[nodeId];
    const tree = node?.kind === 'instance' ? state.components[node.definitionId]?.tree : undefined;
    if (node?.kind === 'instance' && tree) out.add(`${node.definitionId}/${tree.rootIds[0]}`);
  }
  return [...out].sort();
}

/**
 * Whether some style anywhere shows this image at its own size (see `imageSizes`): its own rules, a variant option's,
 * or any placement's for its part.
 */
export function showsAtOwnSize(state: ProjectState, def: ComponentDefinition | null | undefined, node: GraphNode): boolean {
  // Read from what is being written too: a design converted to code is generated under an ID the project has not got.
  if ('styles' in node && setsOwnSize(node.styles)) return true;
  if (def && axesOf(def).some(([, axis]) => Object.values(axis.options).some((o) => setsOwnSize(o.styles?.[node.id])))) return true;
  const keys = isTracked(state) ? derived(state, 'ownSizeNodes', findOwnSizeNodes) : perRun(state, 'ownSizeNodes', findOwnSizeNodes);
  return keys.includes(`${def?.id ?? ''}/${node.id}`);
}

/**
 * The nodes some style anywhere in the project passes `sets`, keyed as `parallaxNodes` keys them, sorted.
 */
function findStyledNodes(state: ProjectState, sets: (styles: ResponsiveStyles | undefined) => boolean): readonly string[] {
  const out = new Set<string>();
  const placed = (n: InstanceNode) => {
    const placedDef = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (!placedDef) return;
    const design = designCalled(state, placedDef);
    const mark = (partId: string, styles: ResponsiveStyles | undefined, item = false) => {
      if (!sets(styles)) return;
      const def = calledFor(placedDef, design, partId);
      // A code component's part is framed by its own code, told per placement (see codeParallaxFrame); never per item.
      if (def.kind === 'code') {
        if (!item && codeParallaxFrame(def, partId, styles)) out.add(`${def.id}/${partId}`);
        return;
      }
      const nodeId = Object.hasOwn(def.parts, partId) ? def.parts[partId].nodeId : partId === 'root' ? def.tree?.rootIds[0] : undefined;
      if (def.tree && nodeId) out.add(`${def.id}/${nodeId}`);
    };
    for (const partId of Object.keys(n.overrides ?? {})) mark(partId, n.overrides![partId]);
    for (const partId of Object.keys(n.itemOverrides ?? {})) {
      const items = n.itemOverrides![partId]?.items;
      if (items && typeof items === 'object') for (const own of Object.values(items)) mark(partId, own, true);
    }
  };
  const walk = (tree: NodeTree, defId = '') => {
    for (const id of Object.keys(tree.nodes ?? {})) {
      const n = tree.nodes[id];
      if (n.kind === 'instance') placed(n);
      else if ('styles' in n && sets(n.styles)) out.add(`${defId}/${id}`);
    }
  };
  for (const { tree } of treeOwners(state)) walk(tree);
  for (const def of Object.values(state.components)) {
    // Code that hands a placement its parts to frame itself (a design converted to code keeps what it passed) needs
    // the rules and the image's frame as much as the design did, whether or not the design is still there.
    if (def.kind === 'code' && /\bso_px\s*=\s*\{/.test(def.source ?? '')) out.add(`${def.id}/so_px`);
    if (!def.tree) continue;
    walk(def.tree, def.id);
    for (const [, axis] of axesOf(def))
      for (const option of Object.values(axis.options))
        for (const nodeId of Object.keys(option.styles ?? {})) if (sets(option.styles![nodeId])) out.add(`${def.id}/${nodeId}`);
  }
  return [...out].sort();
}

/**
 * How a node's picture is framed for parallax, when some style gives it parallax: an image always, and a box (an
 * element) unless it is a carousel's track, whose children are its slides. A component placed in a design is framed
 * as the code component at the root of it is, through any designs between (see instanceFrame). Undefined for every other node.
 */
export function parallaxFrame(
  state: ProjectState,
  def: ComponentDefinition | null | undefined,
  node: GraphNode | undefined
): ParallaxFrame | undefined {
  if (node?.kind === 'instance') return instanceFrame(state, node);
  if (!node || (node.kind !== 'image' && node.kind !== 'element')) return undefined;
  if (!parallaxNodes(state).has(`${def?.id ?? ''}/${node.id}`)) return undefined;
  return node.kind === 'image' ? 'image' : isCarouselTrack(node) ? undefined : 'box';
}

/**
 * How a part of a code component frames its picture for parallax, as its manifest says: only a part whose manifest
 * lists `parallax` (the code draws that frame itself, told which parts through `so_px`, see emitInstance), as a box
 * when the manifest also lists `backgroundImage` (the host class, and the moving layer as its first child) and as an
 * image otherwise (given `frame`). Read from the manifest alone, never from what the editor adds to a release's list.
 */
function codeFrameKind(def: ComponentDefinition, partId: string): ParallaxFrame | undefined {
  const list = Object.hasOwn(def.parts, partId) ? def.parts[partId].styleControls : undefined;
  if (def.kind !== 'code' || !list?.includes('parallax')) return undefined;
  return list.includes('backgroundImage') ? 'box' : 'image';
}

/**
 * How a placed component's root is framed: as the code component it is, or that the designs it places at their roots
 * lead to, frames its root where that code's own placement turns Parallax on for it. A design passes nothing on to the
 * code it places, so only that placement can; a placement of a design around it styles the same root, and its picture
 * (a background image it puts in place of the code's own) moves in the same frame rather than lying still beneath it.
 */
function instanceFrame(state: ProjectState, node: InstanceNode): ParallaxFrame | undefined {
  const seen = new Set<string>();
  for (let at: InstanceNode | undefined = node; at && !seen.has(at.definitionId);) {
    seen.add(at.definitionId);
    const placed: ComponentDefinition | undefined = Object.hasOwn(state.components, at.definitionId)
      ? state.components[at.definitionId]
      : undefined;
    // Code converted from a design is styled as its design (calledFor), whose rules frame it there.
    if (placed?.kind === 'code') return designCalled(state, placed) ? undefined : codeParallaxFrame(placed, 'root', at.overrides?.root);
    const root: GraphNode | undefined = placed?.kind === 'managed' && placed.tree ? placed.tree.nodes[placed.tree.rootIds[0]] : undefined;
    at = root?.kind === 'instance' ? root : undefined;
  }
  return undefined;
}

/** How a part of a code component's placement is framed, where the placement's own override turns Parallax on for it. */
export function codeParallaxFrame(
  def: ComponentDefinition,
  partId: string,
  styles: ResponsiveStyles | undefined
): ParallaxFrame | undefined {
  return setsParallax(styles) ? codeFrameKind(def, partId) : undefined;
}

/**
 * How the site's stylesheet frames the box of a page element (`inst` absent) or of a placement's part (or root), as
 * its rule's options say (see pageRule's and overrideOpts' `frame`, and a zoomed picture's in addRules).
 */
export function ruleFrame(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  node: GraphNode | undefined,
  inst?: InstanceNode,
  partId?: string
) {
  const frame =
    parallaxFrame(state, def, node) ?? (def && inst && partId ? codeParallaxFrame(def, partId, inst.overrides?.[partId]) : undefined);
  return zoomFramed(node) ? (frame ?? 'image') : frame;
}

/** The background longhands beyond the four the project's stylesheet writes and paints again (see projectExtras). */
export const backgroundExtrasOf = (state: ProjectState): ReadonlySet<BackgroundExtra> =>
  isTracked(state) ? derived(state, 'backgroundExtras', projectExtras, { opaque: true }) : perRun(state, 'backgroundExtras', projectExtras);

/** The background options for an element that can carry layers or a clip (see RuleOpts.media). */
function mediaFor(state: ProjectState, capable: boolean, files?: Map<string, string>): MediaOpts | undefined {
  return capable ? { assets: state.assets.assets, extras: backgroundExtrasOf(state), ...(files ? { files } : {}) } : undefined;
}

/**
 * What the project's background layers and clips use anywhere, in every tree and every design's options: a layer
 * fixed as the page scrolls, placed or cut in another box, or an element's own clip. Only a project that uses one
 * writes its longhands, so a site without them keeps its stylesheet as it was.
 */
function projectExtras(state: ProjectState): ReadonlySet<BackgroundExtra> {
  const out = new Set<BackgroundExtra>();
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const rules = (rs: unknown) => {
    if (!plain(rs)) return;
    for (const props of Object.values(rs)) {
      if (!plain(props)) continue;
      const v = props.backgroundImage;
      if (isBackgroundImageValue(v) && !backgroundImageError(v, isScrim)) for (const x of backgroundExtras(v)) out.add(x);
      if (props.backgroundClip !== undefined) out.add('clip');
    }
  };
  for (const t of allTrees(state))
    for (const n of Object.values(t.tree.nodes ?? {})) {
      if (!plain(n)) continue;
      rules(n.styles);
      if (plain(n.overrides)) Object.values(n.overrides).forEach(rules);
      if (plain(n.itemOverrides))
        for (const part of Object.values(n.itemOverrides)) if (plain(part) && plain(part.items)) Object.values(part.items).forEach(rules);
    }
  for (const def of Object.values(state.components))
    for (const [, a] of axesOf(def)) for (const o of Object.values(a.options)) if (plain(o.styles)) Object.values(o.styles).forEach(rules);
  // The same set for the same uses, so a run's cache sees an unchanged answer as unchanged (it compares sets by identity).
  const key = [...out].sort().join(' ');
  const known = EXTRA_SETS.get(key);
  if (known) return known;
  EXTRA_SETS.set(key, out);
  return out;
}

/** Each set of background extras worked out so far, by its members: at most one for each of the eight there can be. */
const EXTRA_SETS = new Map<string, ReadonlySet<BackgroundExtra>>();

/**
 * The files a design's pictures are drawn from, for its own .svelte file's <style> block: each picture's variable (see
 * background.ts), defined on :root. The site loads them only where a page imports the design, and the website's export
 * ships only what the files it builds name, so a design that only drafts place never brings its picture.
 */
export function designFileCss(state: ProjectState, def: ComponentDefinition): string {
  if (!designHasMedia(def)) return '';
  const files = new Map<string, string>();
  definitionRules(state, def, false, files);
  if (!files.size) return '';
  const css = `:global(:root) {\n${[...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `\t${k}: ${v};`)
    .join('\n')}\n}`;
  // The switch a picture's modern formats are offered behind, beside the files that name it.
  return offersTypes(css) ? `${typesCss(true)}${css}` : css;
}

/**
 * A design node's rules with each one that follows a component property reading the variable the element carries its
 * placement's site style in (see propVarAttr). One that cannot follow it (a property gone or of another group, a
 * nested placement's) writes nothing, rather than reading a variable an element around it may carry.
 */
function boundStyles(
  def: ComponentDefinition,
  node: GraphNode | undefined,
  rs: ResponsiveStyles | undefined
): ResponsiveStyles | undefined {
  if (!rs || !hasStylePropRef(rs)) return rs;
  const out: ResponsiveStyles = {};
  for (const [key, props] of Object.entries(rs)) {
    if (!props || typeof props !== 'object') {
      (out as Record<string, unknown>)[key] = props;
      continue;
    }
    const next: Record<string, StyleValue> = {};
    for (const [prop, v] of Object.entries(props as Record<string, StyleValue>)) {
      if (!isStylePropRef(v)) next[prop] = v;
      else if (!styleBindingProblem(def, node, prop, v)) next[prop] = `var(${stylePropVar(v.$prop)})`;
    }
    (out as Record<string, unknown>)[key] = next;
  }
  return out;
}

/**
 * The properties a design node's rules follow, its own and every option's, each once: whichever option a placement
 * chooses, its element carries what they read.
 */
export function boundProps(def: ComponentDefinition, node: GraphNode): string[] {
  const out = new Set<string>();
  const add = (rs: ResponsiveStyles | undefined) => {
    if (!hasStylePropRef(rs)) return;
    for (const [key, props] of Object.entries(rs!)) {
      if (!parseStyleScopeKey(key) || !props || typeof props !== 'object') continue;
      for (const [prop, v] of Object.entries(props as Record<string, StyleValue>))
        if (isStylePropRef(v) && !styleBindingProblem(def, node, prop, v)) out.add(v.$prop);
    }
  };
  add((node as { styles?: ResponsiveStyles }).styles);
  for (const [, a] of axesOf(def))
    for (const o of Object.values(a.options)) add(o.styles && Object.hasOwn(o.styles, node.id) ? o.styles[node.id] : undefined);
  return [...out].sort();
}

/**
 * A managed definition's node, nested-override and variant rules. `standalone` emits them for a component's own
 * <style> block: selectors are global (the class prefix already makes them unique, and parts rendered by child
 * components must match). Specificity matches components.css, so variant rules still beat node rules at every
 * range; site.css gives code-component overrides one more class so they win wherever this stylesheet lands.
 */
export function definitionRules(
  state: ProjectState,
  def: ComponentDefinition,
  standalone = false,
  files?: Map<string, string>,
  editor = false
): RuleSet {
  const rules = newRules(editor);
  if (!def.tree) return rules;
  const wrap = (sel: string) => (standalone ? `:global(${sel})` : sel);
  // A code component's own source (a design converted to code) always hands its colours down: it keeps what it was
  // written with whatever the site's element defaults become later (OWN_INK).
  const ink = standalone || handsInk(state);
  // Which nodes an interaction group of the design encloses, and so can show their group states.
  const group = groupLookup(def.tree);
  const lookups = new Map<string, (nodeId: string) => string | null>();
  const tokens = effectiveTokens(state);
  for (const id of Object.keys(def.tree.nodes).sort()) {
    const n = def.tree.nodes[id];
    // A heading of the site's own design that follows its tag's default takes the theme's style for its level where the
    // site gives its tag none, as on a page (addPageNodeRules). Code converted from it is never written again as the site
    // changes, so it reads the site's style for its tag first, which the site's rule for the tag sets on it
    // (siteTypeVar): it follows the site as its colour and paragraphs do, with the theme's style where the site has none.
    const fallback = def.owner === 'project' ? fallbackTextStyle(state.tokens, tokens, n, standalone) : undefined;
    if (fallback && standalone && n.kind === 'text' && typeof n.tag === 'string') {
      const tag = n.tag;
      const decls = styleToCss('textStyle', { token: fallback }).map((d) => {
        const property = d.slice(0, d.indexOf(':')).trim();
        return `\t${property}: var(${siteTypeVar(tag, property)}, ${d.slice(d.indexOf(':') + 1).trim()});`;
      });
      rules.base.push(`${wrap(`.${nodeClass(def, id)}`)} {\n${decls.join('\n')}\n}`);
    } else if (fallback) addRules(rules, `.${nodeClass(def, id)}`, { base: { textStyle: { token: fallback } } }, { wrap });
    addRules(rules, `.${nodeClass(def, id)}`, boundStyles(def, n, n.styles), {
      link: n.kind === 'link',
      ink,
      edge: mayDrawLink(def, id),
      wrap,
      gateHides: standalone ? shownMark(def) : undefined,
      media: mediaFor(state, designMedia(state, def, id), files),
      frame: parallaxFrame(state, def, n),
      zoom: zoomFramed(n),
      grouped: group(id) !== null
    });
    if (n.kind === 'instance' && n.overrides)
      addOverrideRules(rules, state, def, n, `.${nodeClass(def, id)}`, wrap, files, group(id) !== null, lookups, ink);
  }
  const axes = axesOf(def);
  axes.forEach(([axis, a], index) => {
    for (const vid of Object.keys(a.options).sort()) {
      const v = a.options[vid];
      const vc = `.${variantClass(def, axis, vid)}`;
      for (const nid of Object.keys(v.styles ?? {}).sort()) {
        // Styles for a node the tree no longer has match nothing, and a stray key must never reach a selector.
        if (!Object.hasOwn(def.tree!.nodes, nid)) continue;
        // The option's class and the node's, on the node itself: variant rules beat node rules and lose to overrides.
        const sel = `${vc}.${nodeClass(def, nid)}`;
        // An axis earlier in the cascade may be what hides this node, so showing it again has to undo that too.
        const earlier = axes
          .slice(0, index)
          .flatMap(([, x]) => Object.values(x.options).flatMap((o) => (o.styles?.[nid] ? [o.styles[nid]] : [])));
        // No container layout is restored for an option's show (see restoreContainerLayouts): its options and the other
        // axes' share one stylesheet block, where it would come after another option's hide.
        const opts = {
          link: def.tree!.nodes[nid]?.kind === 'link',
          edge: mayDrawLink(def, nid),
          wideColumns: true,
          unhide: unhider(def, nid, null, v.styles![nid], earlier),
          wrap,
          gateHides: standalone ? shownMark(def) : undefined,
          media: mediaFor(state, designMedia(state, def, nid), files),
          frame: parallaxFrame(state, def, def.tree!.nodes[nid]),
          zoom: zoomFramed(def.tree!.nodes[nid]),
          grouped: group(nid) !== null,
          ink
        };
        const styles = boundStyles(def, def.tree!.nodes[nid], v.styles![nid]);
        addRules(rules, sel, styles, opts);
      }
    }
  });
  return rules;
}

/**
 * The class a panel kept in the page takes while its component's state hides it (see stateWidgets). It hides on screen
 * while scripts run (SCRIPTS_CLASS): printed, or where nothing would ever show it, every panel shows.
 */
export const STATE_OFF_CLASS = 'so-state-off';
/**
 * The class an option's content kept in the page takes while another option of its choice is chosen (a billing
 * period's price, StatePanel.choice). It hides while scripts run, printed too: a page prints the option chosen.
 */
export const CHOICE_OFF_CLASS = 'so-choice-off';
/**
 * The class <html> takes as the page starts, from a script of its own at the top of its head (see generateLayout): while
 * it is missing, the buttons that change a component's state would do nothing, so all the content they choose between
 * shows. A page served as plain HTML (see ./static-pages) has no such script and nothing that needs it.
 */
export const SCRIPTS_CLASS = 'so-js';
/**
 * The class of a group of a choice's buttons (see stateWidgets). Its labels may say something the page does not say
 * again, so print keeps it; a theme leaves out of print the groups of its own designs that repeat nothing.
 */
export const CHOICE_GROUP_CLASS = 'so-choice-group';
/**
 * Content a component's UI state shows (`stateEnter`, see engine/schema stateEnterProblem) carries STATE_ENTER_CLASS
 * (and `--lift` for a lift), and STATE_ENTER_ON_CLASS once a visitor has changed some state of its placement.
 */
export const STATE_ENTER_CLASS = 'so-enter';
export const STATE_ENTER_ON_CLASS = 'so-enter-on';
/** How long content takes to come into view as its state shows it, at each of the site's motion speeds. */
export const STATE_ENTER_MS: Readonly<Record<MotionSpeed, number>> = { brisk: 150, standard: 200, leisurely: 260 };
/** How long a placement stays armed after each change to its state: longer than any entrance plays. */
export const STATE_ENTER_ARMED_MS = 1000;
/**
 * How long after a placement mounts it waits before a change to its state can arm it: longer than any entrance plays,
 * so the still entrances of what it first drew have played out and a duration given to them now changes nothing.
 */
export const STATE_ENTER_SETTLE_MS = 400;

/**
 * The rules that bring content a UI state shows into view, at the site's speed: only on a screen, while scripts run,
 * for a visitor who has not asked for reduced motion, so print, a page without scripts and reduced motion simply show
 * it. Each such element plays its entrance whenever it is drawn (as `{#if}` puts it in the page or its hiding class
 * comes off), but in no time at all unless its placement is armed (STATE_ENTER_ON_CLASS, set for a moment by each
 * change to its state, never by the first draw): a change to an animation's duration never starts it again, so content
 * already showing as a placement arms or disarms stays still, while what the visitor's click shows fades in, and what
 * shows later for another reason (back from print) simply shows. Focus reaching the content finishes its entrance at
 * once (the placement's script), so a keyboard user never reaches a faded control. Hiding is at once, as
 * the existing hiding rules have it. Lift
 * adds its travel to the element's own transform, ending on nothing added, as the scroll entrances do (appear.ts).
 * Nothing changes visibility, focus or the accessibility tree: the content is there and focusable throughout. In the
 * editor's preview (`instrument`), Edit draws it at once, so content the selection reveals there never plays.
 */
export function stateEnterCss(speed: MotionSpeed, instrument: boolean): string {
  const on = instrument
    ? `html.${SCRIPTS_CLASS}:not([data-so-editing]) .${STATE_ENTER_CLASS}.${STATE_ENTER_ON_CLASS}`
    : `.${SCRIPTS_CLASS} .${STATE_ENTER_CLASS}.${STATE_ENTER_ON_CLASS}`;
  return `/* Content a component's UI state shows, coming into view as a visitor's click shows it: on screens, without reduced motion. */
@keyframes so-enter-fade { from { opacity: 0; } }
@keyframes so-enter-lift { from { transform: translateY(0.5rem); } to { transform: translateY(0); } }
@media screen and (prefers-reduced-motion: no-preference) {
	.${SCRIPTS_CLASS} .${STATE_ENTER_CLASS} { animation: so-enter-fade 0s cubic-bezier(0.22, 1, 0.36, 1); }
	.${SCRIPTS_CLASS} .${STATE_ENTER_CLASS}--lift { animation-name: so-enter-fade, so-enter-lift; animation-composition: replace, add; }
	${on} { animation-duration: ${STATE_ENTER_MS[speed] ?? STATE_ENTER_MS.standard}ms; }
}`;
}

/** Whether a design has content that comes into view as its UI state shows it. */
export function entersByState(def: ComponentDefinition): boolean {
  return def.kind === 'managed' && !!def.tree && Object.values(def.tree.nodes).some((n) => !!n && stateEnterOf(def, n) !== null);
}

/** The class an item of a list takes while its category filter hides it (see FilterGen). */
export const FILTER_OFF_CLASS = 'so-filter-off';
/**
 * The attribute the editor's preview marks content hidden by STATE_OFF_CLASS or CHOICE_OFF_CLASS with while the
 * selection is inside it (#4516, src/runtime/bridge/hidden-reveal.js): shown, as the rest of its styles lay it out,
 * without the component's own state changing. Only the instrumented styles know it.
 */
const SHOWN_ATTR = 'data-so-shown';

/**
 * The screen-only hiding and print rules of category filters (see FilterGen), as generated CSS: the items a filter
 * hides, its buttons, which print leaves out, and its status, read out but not shown, whatever the theme's own CSS has.
 * `global` for a component's own <style> block, where an item a helper renders (a card's link) is outside its scope.
 */
export function filterCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [
    `/* Items a list's category filter hides on screen, its buttons, which print leaves out, and its status, read out only. */`,
    `@media not print {\n\t${g(`.${FILTER_OFF_CLASS}:not(#so-print)`)} { display: none !important; }\n}`,
    `@media print {\n\t${g('.so-filter:not(#so-print)')} { display: none !important; }\n}`,
    `${g('.so-filter__status')} { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }`
  ].join('\n');
}

/**
 * The decorative rules, each one long line of its shape in a 3584 × 14 box: a fine wave with a crest every 56 units,
 * or a zigzag with a peak every 32, both 6 units deep and a crest at the middle. Drawn at the divider's height and cut
 * to its width about the middle (`xMidYMid slice`), a rule keeps its shape at any width and ends the same way at both
 * edges; a taller divider draws the shape larger.
 */
export const BAND_PATHS = {
  wave: `M-14 7Q0 1 14 7${'t28 0'.repeat(128)}`,
  angle: `M-16 10L0 4${'l16 6 16-6'.repeat(113)}`
} as const;

/**
 * The decorative divider shapes' own look, whatever the theme's CSS has. Wave and Angle are fine wavy and zigzag
 * rules across their container, Line with icon an icon between two hairlines. All are drawn in the divider's text
 * color (the text color around it until the design gives it one, which a theme keeps readable on any section's
 * background), the lines as fine at any size: a rule is that color faded until the design gives it its own, Line with
 * icon's hairlines are fainter than its icon. Sizes and colors stay the design's own (zero specificity); the strokes
 * are the band's own, so a theme's rules for icons or plain spans leave them be. `global` for a component's own
 * <style> block, where the icon a helper renders is outside its scope.
 */
export function bandCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [
    '/* Decorative divider shapes. */',
    // Faint by default: the text color around it at 35%. A color the design gives the divider shows as given.
    `${g(':where(.so-band)')} { display: block; width: 100%; height: 0.875rem; color: color-mix(in srgb, currentColor 35%, transparent); }`,
    `${g('.so-band > path')} { fill: none; stroke: currentColor; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }`,
    `${g(':where(.so-band-icon)')} { display: flex; align-items: center; gap: 0.75rem; width: 100%; }`,
    // The hairlines are the band's own, never styled by the design: a theme's resets of plain spans leave them be.
    `${g('.so-band-icon > .so-band-icon__rule')} { display: block; flex: 1 1 0; min-width: 0; height: 0; border: 0; border-top: 1px solid currentColor; opacity: 0.35; }`,
    `${g(':where(.so-band-icon > .so-icon)')} { flex: none; width: 1.25em; height: 1.25em; }`,
    // Forced colors draw every line in the system's text color, as they draw a plain rule. A rule's faded color is
    // mixed from its section's own text color before the system's palette applies, so on a dark section it would be
    // light on the system's light background; a hairline's faintness would leave it a non-system grey.
    `@media (forced-colors: active) {\n\t${g('.so-band > path')} { stroke: CanvasText; }\n\t${g('.so-band-icon > .so-band-icon__rule')} { opacity: 1; }\n}`
  ].join('\n');
}

/**
 * A collection loop's empty-state message (#2870): only a query's loop has one, the trimmed text it keeps, or undefined
 * when it has none.
 */
export function loopEmptyMessage(node: GraphNode): string | undefined {
  if (node.kind !== 'repeat' || !isCollectionLoop(node)) return undefined;
  const list = node.list as { $query?: unknown; empty?: unknown };
  return Object.hasOwn(list, '$query') ? listEmptyMessage(list.empty) : undefined;
}

/** The class of a collection list's empty-state message (#2870). */
export const LIST_EMPTY_CLASS = 'so-collection-empty';

/** Whether a tree holds a collection loop, or a placement's connected list, with an empty-state message (#2870). */
export const saysWhenEmpty = (tree: NodeTree | undefined) =>
  Object.values(tree?.nodes ?? {}).some(
    (n) =>
      !!n &&
      (loopEmptyMessage(n) !== undefined ||
        (n.kind === 'instance' &&
          Object.values(n.listSources ?? {}).some((c) => listEmptyMessage((c as { empty?: unknown } | undefined)?.empty) !== undefined)))
  );

/** Whether any page, layout, shared header or footer, or design has a collection list that says when it finds nothing. */
function usesListEmpty(state: ProjectState): boolean {
  return (
    treeOwners(state).some((t) => saysWhenEmpty(t.tree)) || sortedDefs(state).some((d) => d.kind === 'managed' && saysWhenEmpty(d.tree))
  );
}

/**
 * A collection loop's empty-state message across the whole of its rows' grid or flex row, so it never sits in one
 * cell. Its look is otherwise the theme's (zero specificity). `global` for a component's own <style> block.
 */
export function listEmptyCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [
    `/* A collection list's message for when it finds nothing. */`,
    `${g(`:where(.${LIST_EMPTY_CLASS})`)} { grid-column: 1 / -1; flex: 1 1 100%; }`
  ].join('\n');
}

/** Whether a tree holds a decorative divider shape the generator draws. */
export const drawsBand = (tree: NodeTree | undefined) =>
  Object.values(tree?.nodes ?? {}).some((n) => n?.kind === 'divider' && (n.shape === 'angle' || n.shape === 'wave' || n.shape === 'icon'));

/** Whether any page, layout, shared header or footer, or design shows a decorative divider shape. */
function usesDividerShapes(state: ProjectState): boolean {
  return treeOwners(state).some((t) => drawsBand(t.tree)) || sortedDefs(state).some((d) => d.kind === 'managed' && drawsBand(d.tree));
}

/** Whether a design has a dialog or drawer that works (see stateWidgets). */
function hasOverlays(def: ComponentDefinition): boolean {
  return (
    def.kind === 'managed' &&
    !!def.tree &&
    Object.values(def.tree.nodes).some((n) => n?.kind === 'element' && n.overlay !== undefined && !overlayProblem(def, n))
  );
}

/**
 * Components' dialogs and drawers (see emitOverlay), whatever the theme's own CSS has: hidden while closed, whatever
 * display their own styles give them; the page behind an open one held still, its scrollbar's room kept so nothing
 * moves; each one along its edge or in the middle (start and end follow the text's direction), scrolling inside
 * itself; and none printed, open or closed, nor the backdrop. Placed sizes stay the design's own (zero specificity).
 */
const OVERLAY_CSS = `/* Components' dialogs and drawers. */
@media not print {
\tdialog.so-overlay:not([open]):not(#so-print) { display: none !important; }
\thtml:has(dialog.so-overlay) { scrollbar-gutter: stable; }
\thtml:has(dialog.so-overlay:modal) { overflow: hidden; }
}
:where(dialog.so-overlay:modal) { box-sizing: border-box; max-width: calc(100vw - 2rem); max-height: calc(100vh - 2rem); max-height: calc(100dvh - 2rem); overflow: auto; overscroll-behavior: contain; }
:where(dialog.so-overlay--drawer-start:modal, dialog.so-overlay--drawer-end:modal) { width: min(26rem, 100vw - 3rem); max-width: none; height: 100vh; height: 100dvh; max-height: none; margin-block: 0; }
:where(dialog.so-overlay--drawer-start:modal) { margin-inline: 0 auto; }
:where(dialog.so-overlay--drawer-end:modal) { margin-inline: auto 0; }
:where(dialog.so-overlay--drawer-bottom:modal) { width: 100%; max-width: none; max-height: 85vh; max-height: 85dvh; margin: auto 0 0; }
@media print {
\tdialog.so-overlay:not(#so-print), dialog.so-overlay:not(#so-print)::backdrop { display: none !important; }
}`;

export function generateComponentsCss(state: ProjectState, instrument = false): string {
  const parts: string[] = ['/* Component definition styles. Generated from siteorigin/components. */'];
  // A tab's panel while another tab is chosen, or a closed disclosure's content, stays in the page hidden on screen
  // only, so printing shows it with its own layout. An id no element has (#so-print) outweighs a placement's styles.
  // In the editor's preview, content the selection is inside shows while editing (SHOWN_ATTR).
  const shown = instrument ? `:not(html[data-so-editing] [${SHOWN_ATTR}])` : '';
  if (sortedDefs(state).some((def) => def.kind === 'managed' && stateLocals(def).size))
    parts.push(
      `/* Content a component's state hides on screen, while scripts run (without them, its buttons do nothing). */\n@media not print {\n\t.${SCRIPTS_CLASS} .${STATE_OFF_CLASS}:not(#so-print)${shown} { display: none !important; }\n}\n.${SCRIPTS_CLASS} .${CHOICE_OFF_CLASS}:not(#so-print)${shown} { display: none !important; }`
    );
  if (sortedDefs(state).some(hasOverlays)) parts.push(OVERLAY_CSS);
  if (sortedDefs(state).some(entersByState)) parts.push(stateEnterCss(siteMotionSpeed(state), instrument));
  // The canvas's code wrappers passing a matched grid's hold on to what they wrap (#4902): here, which the page canvas
  // and a component previewed alone both load.
  if (instrument) parts.push(GRID_CAP_THROUGH_CODE_CSS);
  // Items a list's category filter hides stay in the page, hidden on screen only, so printing shows them all; the
  // row of category buttons is left out of print.
  if (sortedDefs(state).some((def) => def.kind === 'managed' && repeatFilters(def).length)) parts.push(filterCss());
  // Asked as one answer, so a change to a page's content makes this file again only when the answer changes.
  if (derived(state, 'dividerShapes', usesDividerShapes)) parts.push(bandCss());
  if (derived(state, 'listEmpty', usesListEmpty)) parts.push(listEmptyCss());
  // The motion helpers' rules at the site's speed, while some code imports them (see generator/motion.ts): here rather
  // than in site.css, so a code component previewed alone moves as it does on its page.
  if (motionHelpers(state)) parts.push(siteMotionCss(state).trimEnd());
  for (const def of sortedDefs(state)) {
    if (def.kind !== 'managed' || !def.tree) continue;
    // A design's pictures are named in its own .svelte file (see designFileCss), never here.
    const css = emitRules(definitionRules(state, def, false, new Map(), instrument));
    if (css) parts.push(`/* ${inComment(def.name)} (${inComment(def.id)}) */\n${css}`);
  }
  // The scroll motion of the designs' containers (#5379): here, beside their own rules, so a design Component Studio
  // shows alone moves as it does on a page.
  const rises = designRises(state);
  if (rises.length) parts.push(scrollMotionCss(rises, instrument).trimEnd());
  return withScrimProperty(parts.join('\n\n') + '\n');
}

/**
 * A stylesheet that paints background layers: each colour or gradient layer's variable registered ahead of its rules
 * (see paintPropertiesCss), and the switch its pictures' modern formats are offered behind (see typesCss), when it
 * offers them.
 */
const withScrimProperty = (css: string) => `${paintPropertiesCss(css)}${offersTypes(css) ? typesCss() : ''}${css}`;

/**
 * Overrides set on an instance that sits inside a definition (`owner`) use descendant selectors from the nested
 * instance root; a code component's inner parts take classes of the design's own instead.
 */
function addOverrideRules(
  rules: RuleSet,
  state: ProjectState,
  owner: ComponentDefinition,
  inst: InstanceNode,
  rootSelector: string,
  wrap = (sel: string) => sel,
  files?: Map<string, string>,
  placed = false,
  lookups?: Map<string, (nodeId: string) => string | null>,
  ink = handsInk(state)
) {
  const placedDef = state.components[inst.definitionId];
  if (!placedDef) return;
  const design = designCalled(state, placedDef);
  for (const partId of Object.keys(inst.overrides ?? {}).sort()) {
    // Code converted from a design's file takes overrides as that design does, through the design's own classes; a
    // part its code added since is reached as any code component's is.
    const def = calledFor(placedDef, design, partId);
    const part = def.parts[partId];
    // An override for a part the definition no longer declares styles nothing.
    if (partId !== 'root' && !part) continue;
    // A group around the placement in the design, or one in its own design around the part, can show its group states.
    const grouped = partInInteractionGroup(def, partId, placed, lookups);
    // A code component's own styles are scoped, so its inner parts are reached only by the classes it is given.
    if (def.kind === 'code' && partId !== 'root') {
      const cls = nestedOverrideClass(owner, inst.id, partId);
      addRules(rules, `.${cls}.${cls}.${cls}`, liveVariables(placedDef, partId, inst.overrides![partId]), {
        variables: true,
        ...overrideOpts(state, def, inst, partId, files),
        ink,
        wrap,
        grouped
      });
      continue;
    }
    // Doubled root selector: nested overrides must beat the nested definition's variant rules.
    const isRoot = partId === 'root' || !part || part.nodeId === def.tree?.rootIds[0];
    const sel = isRoot ? `${rootSelector}${rootSelector}${rootSelector}` : `${rootSelector}${rootSelector} .${nodeClass(def, part.nodeId)}`;
    // An inner part is reached through the placement's root, which also reaches that part in a copy of the component
    // placed inside this one (in its slot). Its state rules name the class the part takes for this override instead,
    // as strong as the resting rule.
    const marker = nestedStateMarker(owner, def, inst, partId);
    addRules(rules, sel, liveVariables(placedDef, partId, inst.overrides![partId]), {
      variables: true,
      ...overrideOpts(state, def, inst, partId, files),
      ink,
      wrap,
      grouped,
      ...(marker ? { stateSelector: `.${marker}`.repeat(3) } : {})
    });
  }
}

/**
 * The class an inner part of a managed component placed in a design takes (through `so_o`) for the design's state
 * rules on it: none for its root, which the design's own class reaches directly, or a part with no state rules.
 */
export function nestedStateMarker(
  owner: ComponentDefinition,
  def: ComponentDefinition,
  inst: InstanceNode,
  partId: string
): string | undefined {
  if (def.kind !== 'managed' || partId === 'root' || !Object.hasOwn(def.parts, partId) || def.parts[partId].nodeId === def.tree?.rootIds[0])
    return undefined;
  return hasStateStyles(inst.overrides?.[partId]) ? nestedStateClass(owner, inst.id, partId) : undefined;
}

/**
 * Whether a placement's part is something a code component renders: its own part, or a code component placed as it,
 * directly or as the root of the designs placed there.
 */
function stylesCode(state: ProjectState, placed: ComponentDefinition, partId: string): boolean {
  // A design's file converted to code renders the design's parts as the design did, styled from the shared stylesheet;
  // a part its code added is its code's own.
  const def = calledFor(placed, designCalled(state, placed), partId);
  if (def.kind === 'code') return true;
  let target = def.tree?.nodes[def.parts[partId]?.nodeId ?? def.tree.rootIds[0]];
  for (const seen = new Set<string>(); target?.kind === 'instance' && !seen.has(target.definitionId);) {
    seen.add(target.definitionId);
    const inner = designCalled(state, state.components[target.definitionId]) ?? state.components[target.definitionId];
    if (inner?.kind === 'code') return true;
    target = inner?.tree?.nodes[inner.tree.rootIds[0]];
  }
  return false;
}

/**
 * How the site stylesheet writes a page placement's override of one of its parts (the root included): how many times
 * the selector repeats the part's override class, and whether every declaration is important. A code component's own
 * styles are scoped (one class plus Svelte's hash class), so its overrides take one more class to win whatever order
 * the stylesheets load in, and a part that is itself a placed component also carries its definition's three-class
 * override rule. The editor's early preview of a style (lib/style-preview) is written as strong.
 */
export function overrideWeight(state: ProjectState, placed: ComponentDefinition, partId: string): { times: number; important: boolean } {
  const def = calledFor(placed, designCalled(state, placed), partId);
  const target = def.tree?.nodes[def.parts[partId]?.nodeId ?? def.tree.rootIds[0]];
  return { times: target?.kind === 'instance' ? 4 : def.kind === 'code' ? 3 : 2, important: stylesCode(state, def, partId) };
}

function overrideOpts(
  state: ProjectState,
  def: ComponentDefinition,
  inst: InstanceNode,
  partId: string,
  files?: Map<string, string>
): RuleOpts {
  const nodeId = def.parts[partId]?.nodeId ?? def.tree?.rootIds[0] ?? '';
  return {
    link: def.tree?.nodes[nodeId]?.kind === 'link',
    ink: handsInk(state),
    edge: mayDrawLink(def, nodeId),
    wideColumns: true,
    unhide: unhider(def, nodeId, inst.variants, inst.overrides?.[partId] ?? {}),
    under: [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId)].filter(Boolean) as ResponsiveStyles[],
    important: stylesCode(state, def, partId),
    media: mediaFor(state, designMedia(state, def, nodeId) || hasBackgroundPaint(inst.overrides?.[partId]), files),
    frame: parallaxFrame(state, def, def.tree?.nodes[nodeId]) ?? codeParallaxFrame(def, partId, inst.overrides?.[partId]),
    zoom: zoomFramed(def.tree?.nodes[nodeId])
  };
}

/**
 * Rule options for one item's styles: what it shows again undoes the definition, variants and shared override. A part
 * that is a code component placed in the design takes them as important, as its shared override does.
 */
function itemOverrideOpts(
  state: ProjectState,
  def: ComponentDefinition,
  inst: InstanceNode,
  partId: string,
  own: ResponsiveStyles
): RuleOpts {
  const nodeId = def.parts[partId].nodeId;
  return {
    link: def.tree?.nodes[nodeId]?.kind === 'link',
    ink: handsInk(state),
    edge: mayDrawLink(def, nodeId),
    wideColumns: true,
    unhide: unhider(def, nodeId, inst.variants, own, [], inst.overrides?.[partId] ? [inst.overrides[partId]] : []),
    under: [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId), inst.overrides?.[partId]].filter(
      Boolean
    ) as ResponsiveStyles[],
    important: stylesCode(state, def, partId),
    media: mediaFor(state, designMedia(state, def, nodeId) || hasBackgroundPaint(inst.overrides?.[partId]) || hasBackgroundPaint(own)),
    frame: parallaxFrame(state, def, def.tree?.nodes[nodeId]),
    zoom: zoomFramed(def.tree?.nodes[nodeId])
  };
}

function treeOwners(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree }> {
  const out: Array<{ owner: OwnerRef; tree: NodeTree }> = [
    { owner: { kind: 'shell', id: 'header' }, tree: state.site.shell.header },
    { owner: { kind: 'shell', id: 'footer' }, tree: state.site.shell.footer }
  ];
  for (const id of state.site.pageOrder) if (state.pages[id]) out.push({ owner: { kind: 'page', id }, tree: state.pages[id] });
  // Each collection's layout, whose elements style every entry's page; its node IDs are its own (see themeArticleTemplate).
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const t = state.collections[id]?.settings?.template;
    if (t?.nodes && typeof t.nodes === 'object') out.push({ owner: { kind: 'template', id }, tree: t });
    // And its archive pages' layout, whose node IDs are its own too.
    const a = state.collections[id]?.settings?.archiveTemplate;
    if (a?.nodes && typeof a.nodes === 'object') out.push({ owner: { kind: 'archive', id }, tree: a });
  }
  return out;
}

/**
 * A page shorter than the window still fills it, so the shared footer sits at the foot of the window rather than
 * halfway up it with empty page below (#3768): the page is a column, and <main> takes the room left over. Only while a
 * footer (a <footer>, or what says it is one with role="contentinfo") follows <main>, straight after it or inside what
 * comes after (the display: contents wrappers a footer in another language, and the editor's preview, give it, or a
 * shell's own markup): a page without one (hidden on it, none in its language, a holding page) flows as it always has.
 * A taller page flows as before too. On screen only, and with no specificity, so the site's own CSS wins wherever it
 * says otherwise. <main>'s share does nothing while the page is not a column.
 */
export const LAYOUT_FILL_CSS = `/* A short page with a footer fills the window: the footer sits at its foot. */
@media screen {
  :where(body:has(> div > main#main ~ :is(footer, [role='contentinfo']), > div > main#main ~ * :is(footer, [role='contentinfo']))) { display: flex; flex-direction: column; min-block-size: 100vh; min-block-size: 100dvh; }
  :where(body > div > main#main) { flex: 1 0 auto; }
}`;

/**
 * The rules a node of a page, a layout or the shared header and footer (not a placement) takes: each style preset it links
 * (#5388), weakest first, then its own styles, all under its own class. Equally strong and written in that order, a later
 * preset wins over an earlier one and its own rules win over every preset, at every size and in every state. A preset
 * holds only resting rules for all sizes that paint, space and set type on the element (shared/element-presets.ts), so
 * all of its rules land among the unconditional ones, before any of the element's own rules for a size or a state.
 */
function addPageNodeRules(rules: RuleSet, state: ProjectState, n: GraphNode, grouped: boolean) {
  const opts: RuleOpts = {
    link: n.kind === 'link',
    ink: handsInk(state),
    frame: parallaxFrame(state, undefined, n),
    zoom: zoomFramed(n),
    grouped
  };
  const selector = `.${pageNodeClass(n.id)}`;
  // A heading with no text style of its own takes the theme's for its level where the site gives its tag none (#5386),
  // as one inserted then would: its presets and its own styles come after, so either wins over it.
  const fallback = fallbackTextStyle(state.tokens, effectiveTokens(state), n);
  if (fallback) addRules(rules, selector, { base: { textStyle: { token: fallback } } }, opts);
  // A preset paints no picture, so it needs none of the media a background image's rules take.
  for (const { preset } of linkedPresets(state.tokens, n)) addRules(rules, selector, { base: presetRules(preset) }, opts);
  addRules(rules, selector, n.styles, { ...opts, media: mediaFor(state, hasBackgroundPaint(n.styles)) });
}

/**
 * The rules generateSiteCss writes for `ids`, nodes of `tree` (a page's, a layout's, or the shared header's or footer's):
 * what the editor's stand-in for a new element carries until the page's own stylesheet has it (#4593).
 */
export function pageNodesCss(state: ProjectState, tree: NodeTree, ids: Iterable<string>): string {
  // Only ever drawn on the editor's canvas.
  const rules = newRules(true);
  const group = groupLookup(tree);
  for (const id of [...ids].sort()) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (n && n.kind !== 'instance') addPageNodeRules(rules, state, n, group(id) !== null);
  }
  // A stand-in's picture offers its modern formats behind the same switch as the site's own (see typesCss), and its
  // layers' variables are registered as the site's are.
  return withScrimProperty(emitRules(rules));
}

/**
 * A page placement's own rules in the site's stylesheet: its parts' overrides, and its items' own styles. What they write
 * can follow the options the placement chooses (an override is written over the options' styles), so the editor's early
 * preview of an option (lib/variant-preview) compares them with the option chosen and without.
 */
function addPlacementRules(
  rules: RuleSet,
  state: ProjectState,
  n: InstanceNode,
  placed: boolean,
  lookups: Map<string, (nodeId: string) => string | null>
): void {
  const placedDef = state.components[n.definitionId];
  // Code converted from a design's file is styled as that design's placements are (see designCalled).
  const design = designCalled(state, placedDef);
  for (const partId of Object.keys(n.overrides ?? {}).sort()) {
    if (!placedDef) continue;
    const def = calledFor(placedDef, design, partId);
    // The class repeated as overrideWeight says (the editor's early preview reads it too).
    const sel = `.${overrideClass(n.id, partId)}`.repeat(overrideWeight(state, placedDef, partId).times);
    // Only the variables the part declares, each with a value it takes (liveVariables): the placed code's own, whose
    // declaration the edit was checked against, even where a design's file styles the part.
    addRules(rules, sel, liveVariables(placedDef, partId, n.overrides![partId]), {
      variables: true,
      ...overrideOpts(state, def, n, partId),
      grouped: partInInteractionGroup(def, partId, placed, lookups)
    });
  }
  for (const partId of Object.keys(n.itemOverrides ?? {}).sort()) {
    // A part the code converted from a design added is its code's own (see calledFor).
    const def = placedDef ? calledFor(placedDef, design, partId) : undefined;
    const entry = liveItemStyles(def, n, partId);
    if (!entry) continue;
    // A code component's list connected to a collection shows its entries, which take no item classes.
    if (def!.kind === 'code' && Object.hasOwn(n.listSources ?? {}, entry.list)) continue;
    // A code component has no tree: its part is an element of its own markup.
    const target = def!.tree?.nodes[def!.parts[partId].nodeId];
    // One class more than the part's shared override, so an item's own value wins over it at every size.
    const times = target?.kind === 'instance' ? 5 : def!.kind === 'code' ? 4 : 3;
    for (const itemId of Object.keys(entry.items).sort()) {
      const cls = itemOverrideClass(n.id, partId, itemId);
      const own = entry.items[itemId];
      // A hand-edited record that holds no styles writes nothing (validation reports it).
      if (!own || typeof own !== 'object') continue;
      addRules(rules, `.${cls}`.repeat(times), liveVariables(placedDef, partId, keepWeakerHides(def!, n, partId, own)), {
        variables: true,
        ...itemOverrideOpts(state, def!, n, partId, own),
        grouped: partInInteractionGroup(def, partId, placed, lookups)
      });
    }
  }
}

/** A page placement's own rules, as the site's stylesheet writes them (see addPlacementRules). */
export function placementCss(state: ProjectState, n: InstanceNode): string {
  const rules = newRules();
  addPlacementRules(rules, state, n, false, new Map());
  return emitRules(rules);
}

/** A tree's own rules (see generateSiteCss): each of its nodes `keep` says yes to, in the order of their IDs. */
function addTreeRules(
  rules: RuleSet,
  state: ProjectState,
  tree: NodeTree,
  lookups: Map<string, (nodeId: string) => string | null>,
  keep: (n: GraphNode) => boolean = () => true
): void {
  // Which nodes an interaction group of the page encloses, and so can show their group states.
  const group = groupLookup(tree);
  for (const id of Object.keys(tree.nodes).sort()) {
    const n = tree.nodes[id];
    if (!keep(n)) continue;
    if (n.kind === 'instance') addPlacementRules(rules, state, n, group(id) !== null, lookups);
    else addPageNodeRules(rules, state, n, group(id) !== null);
  }
}

/**
 * Every rule of the site's own (the shared header's and footer's, each page's and each collection layout's), then the
 * site-wide rules after them: what the editor's preview loads as site.css, on every page. The website splits it
 * (generateSharedSiteCss and generateRouteCss).
 */
export function generateSiteCss(state: ProjectState, instrument = false): string {
  const rules = newRules(instrument);
  const lookups = new Map<string, (nodeId: string) => string | null>();
  for (const { tree } of treeOwners(state)) addTreeRules(rules, state, tree, lookups);
  return withScrimProperty(siteCssText(state, emitRules(rules), instrument));
}

/**
 * site.css around `rules`: its note, then the site-wide rules, which come after every element's own. `rises` are the
 * containers whose scroll motion it holds (every one but those of the pages that hold their own, see generateRouteCss).
 */
function siteCssText(state: ProjectState, rules: string, instrument: boolean, rises: readonly Rise[] = siteRises(state)): string {
  // The entrance rules, while the site has entrances, at its speed: they only ever animate what the observer arms.
  const appear = appearPlumbing(state) ? `\n${siteAppearCss(state)}` : '';
  // The parallax rules, while some node has parallax.
  const parallax = parallaxNodes(state).size ? `\n${PARALLAX_CSS}` : '';
  // The scroll motion rules, while some page's container rises with the scroll (a design's are in components.css).
  const scroll = rises.length ? `\n${scrollMotionCss(rises, instrument)}` : '';
  // The cross-fade between pages, while the site's motion style asks for it (inert in the editor's preview, which
  // never starts one).
  const pageFade = sitePageTransition(state.tokens) === 'cross-fade' ? `\n${PAGE_TRANSITION_CSS}` : '';
  // The visitor's Light/Dark switch, while the site has one.
  const toggle = usesThemeToggle(state) ? `\n${THEME_TOGGLE_CSS}` : '';
  // The consent banner and its Privacy settings button, while the site asks visitors before analytics load.
  // A banner with a box for each purpose has rules of its own, on a site with an advertising service.
  const consent = showsConsent(state) ? `\n${CONSENT_CSS}${asksPurposes(state) ? CONSENT_PURPOSES_CSS : ''}` : '';
  // The visitor's language selector, while some page shows it.
  const selector = usesLanguageSelector(state) ? `\n${LANGUAGE_SELECTOR_CSS}` : '';
  // The buyer's cart, its header button and drawer, while the site sells from a Shopify store.
  const cart = sellsOnline(state) ? `\n${SHOPIFY_CART_CSS}${SHOPIFY_MARKET_CSS}` : '';
  // The draft keeper's note, while the layout runs the keeper (see DRAFTS_JS and ./kept-history), and the page filling
  // the window.
  const draftNote = keepsDrafts(state) ? `\n${DRAFT_NOTE_CSS}` : '';
  return `/* Page content styles and instance overrides. Generated from siteorigin/pages and siteorigin/site.json. */\n${rules}\n${appear}${pageFade}${parallax}${scroll}${toggle}${consent}${selector}${cart}${draftNote}\n${LAYOUT_FILL_CSS}\n`;
}

/**
 * Whose rules a route of the website loads in a stylesheet of its own (#5314): a page's, a collection's entry layout's
 * (every entry's page loads the same one) or its archive layout's (every archive page that shows it).
 */
export type RouteStyleOwner = { kind: 'page' | 'template' | 'archive'; id: string };

/** The start of every route's own stylesheet's path (see routeCssFile). */
export const ROUTE_CSS_PREFIX = `${STYLES_DIR}/route-`;

/** An ID a route's stylesheet is named with as it reads: lowercase letters, digits and `_`, with single dashes between. */
const PLAIN_ROUTE_ID = /^[a-z0-9_]+(?:-[a-z0-9_]+)*$/;

/**
 * Where a route's own stylesheet is written: beside site.css, named by its owner's ID, never its address, so renaming a
 * page keeps the file. A plain ID (a page's `pg_…`, a collection's `posts`) reads as itself; any other is spelled out
 * whole, its UTF-8 bytes as one base-36 number after `x--`, which no plain ID contains, so no two owners share a file,
 * even on a disk that ignores case.
 */
export function routeCssFile(owner: RouteStyleOwner): string {
  const kind = owner.kind === 'page' ? 'page' : owner.kind === 'template' ? 'entry' : 'archive';
  let name = owner.id;
  if (!PLAIN_ROUTE_ID.test(name)) {
    let n = BigInt(1);
    for (const b of new TextEncoder().encode(owner.id)) n = n * BigInt(256) + BigInt(b);
    name = `x--${n.toString(36)}`;
  }
  return `${ROUTE_CSS_PREFIX}${kind}-${name}.css`;
}

/** The tree a route's own stylesheet is made from, when the state has it. */
function routeTree(state: ProjectState, owner: RouteStyleOwner): NodeTree | undefined {
  if (owner.kind === 'page') return Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
  const settings = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id]?.settings : undefined;
  const tree = owner.kind === 'template' ? settings?.template : settings?.archiveTemplate;
  return tree?.nodes && typeof tree.nodes === 'object' ? tree : undefined;
}

/** The classes a node's own rules are written for (see addPageNodeRules and addPlacementRules), as a key of each. */
function nodeClassKeys(n: GraphNode): string[] {
  // An item's own class hashes its placement's ID, which the first key already names.
  const keys = [pageNodeClass(n.id)];
  if (n.kind === 'instance') for (const partId of Object.keys(n.overrides ?? {})) keys.push(overrideClass(n.id, partId));
  return keys;
}

/**
 * The classes more than one tree writes rules for: the classes of a node, or of a placement's part, that another tree's
 * node shares (a node inserted with an ID of its own choosing can repeat another page's, and the classes read only the
 * IDs' letters and digits). Every page has always loaded each of their rules, so the website keeps them in site.css.
 */
function sharedRouteClasses(state: ProjectState): string[] {
  const trees = new Map<string, number>();
  const count = (own: Set<string>) => {
    for (const key of own) trees.set(key, (trees.get(key) ?? 0) + 1);
  };
  for (const { tree } of treeOwners(state)) count(new Set(Object.values(tree.nodes).flatMap((n) => (n ? nodeClassKeys(n) : []))));
  // The classes definitions put on the page, wherever they are placed, that read as a page's own can: a page's
  // placement or element whose ID spells one out shares it.
  count(new Set(once(state, 'definitionPageClasses', definitionPageClasses)));
  return [...trees].flatMap(([key, n]) => (n > 1 ? [key] : [])).sort();
}

/**
 * A value of the site's route stylesheets worked out once: for each state in a cached run (derived), and for each run
 * otherwise (perRun), so a site of many entries never works out its layout's stylesheet once for each.
 */
function once<T>(state: ProjectState, name: string, compute: (state: ProjectState) => T): T {
  return isTracked(state) ? derived(state, name, compute) : perRun(state, name, compute);
}

/** The namespaces a page's own classes are in (pageNodeClass and overrideClass). */
const PAGE_CLASS = /\bso-[no]-[A-Za-z0-9_-]+/g;

/**
 * The classes in a page's namespaces that a definition puts on what it renders, wherever it is placed: a design's
 * element and option classes (a definition's ID can begin `n.` or `o.`), the classes it hands the parts of code it
 * places (nestedOverrideClass), and any a code component's own source writes out, a design's converted to code among
 * them.
 */
function definitionPageClasses(state: ProjectState): string[] {
  const out = new Set<string>();
  const add = (cls: string) => {
    if (/^so-[no]-[A-Za-z0-9_-]+$/.test(cls)) out.add(cls);
  };
  for (const def of sortedDefs(state)) {
    if (def.kind === 'code') {
      if (typeof def.source === 'string') for (const m of def.source.matchAll(PAGE_CLASS)) out.add(m[0]);
      continue;
    }
    if (def.kind !== 'managed' || !def.tree?.nodes || typeof def.tree.nodes !== 'object') continue;
    for (const n of Object.values(def.tree.nodes)) {
      if (!n) continue;
      add(nodeClass(def, n.id));
      if (n.kind === 'instance') for (const partId of Object.keys(n.overrides ?? {})) add(nestedOverrideClass(def, n.id, partId));
    }
    for (const [axis, a] of axesOf(def)) for (const option of Object.keys(a.options)) add(variantClass(def, axis, option));
  }
  return [...out].sort();
}

/** Whether a node's rules stay in the website's site.css, as one of a class another tree's node shares. */
function sharedNode(state: ProjectState): (n: GraphNode) => boolean {
  const shared = new Set(once(state, 'sharedRouteClasses', sharedRouteClasses));
  return (n) => nodeClassKeys(n).some((key) => shared.has(key));
}

/** The owners whose rules the website's site.css leaves to their routes' own stylesheets. */
function routeOwners(state: ProjectState): RouteStyleOwner[] {
  return treeOwners(state).flatMap(({ owner }) => (owner.kind === 'shell' ? [] : [owner as RouteStyleOwner]));
}

/** An owner's own rules, as its route's stylesheet holds them: '' when it has none. */
function routeRules(state: ProjectState, owner: RouteStyleOwner, shared: (n: GraphNode) => boolean): string {
  const tree = routeTree(state, owner);
  if (!tree) return '';
  const rules = newRules();
  addTreeRules(rules, state, tree, new Map(), (n) => !shared(n));
  return emitRules(rules);
}

/**
 * The website's site.css, which every page loads: the shared header's and footer's rules, and those of every class more
 * than one tree shares, then the site-wide rules, as the editor's whole site.css has them (generateSiteCss). Each page's
 * own rules, and each collection layout's, are in their routes' own stylesheets (generateRouteCss). What a document holds
 * once whichever page shows it (the registered paint variables, the switch to modern picture formats) is worked out from
 * every route's rules, so it is the same on every page, whichever pages a visitor opened before.
 */
export function generateSharedSiteCss(state: ProjectState): string {
  const rules = newRules();
  const lookups = new Map<string, (nodeId: string) => string | null>();
  const shared = sharedNode(state);
  for (const { owner, tree } of treeOwners(state)) addTreeRules(rules, state, tree, lookups, (n) => owner.kind === 'shell' || shared(n));
  // The scroll motion of the containers no page's own stylesheet holds (see generateRouteCss), in siteRises' order.
  const routed = new Set(routeOwners(state).flatMap((owner) => (owner.kind === 'page' ? [owner.id] : [])));
  const rises = Object.keys(state.pages)
    .sort()
    .flatMap((pageId) => pageRises(state, pageId).filter((r) => !routed.has(pageId) || shared(state.pages[pageId].nodes[r.nodeId])));
  const css = siteCssText(state, emitRules(rules), false, rises);
  const routes = once(state, 'routeStyleNeeds', routeStyleNeeds);
  return `${paintPropertiesCss(`${css}\n${routes.paint}`)}${offersTypes(css) || routes.types ? typesCss() : ''}${css}`;
}

/**
 * What the routes' own stylesheets need registered in site.css (see generateSharedSiteCss): their paint variables, and
 * whether they offer modern picture formats. Worked out apart, so a change to one page's styles that needs nothing new
 * there makes its own stylesheet again and not site.css.
 */
function routeStyleNeeds(state: ProjectState): { paint: string; types: boolean } {
  const shared = sharedNode(state);
  const css = routeOwners(state)
    .map((owner) => routeRules(state, owner, shared))
    .join('\n');
  return { paint: paintNeeds(css), types: offersTypes(css) };
}

/**
 * Whether the website loads each page's own rules in a stylesheet of its route's (#5314): only while the site has no
 * Custom CSS. Its global.css comes after site.css, so it has always won a tie with an element's own rule; a route's
 * stylesheet, imported by its page, comes after global.css on the first page and is added after every stylesheet the
 * page has on each page a visitor moves to, so it would win that tie instead (and a copy of the Custom CSS after the
 * page's rules would not do: a layer it opens anew would be put after the ones it named before). Nothing else that came
 * after the element's own rules can tie with them: the site-wide rules after them in site.css style markup of their
 * own (the entrances' attributes, the selector, toggle, banner and cart, the parallax layers), weigh more or nothing,
 * or set what no element's rule can (an element's own Custom CSS is declarations alone, see parseCustomCss), and a
 * component's own rules carry its class (a placement's overrides of one weigh a class more, see overrideWeight). A
 * site with Custom CSS keeps every rule in site.css, as the editor's preview does.
 */
export function splitsRouteCss(state: ProjectState): boolean {
  return !siteGlobalCss(state.site);
}

/**
 * A route's own stylesheet in the website (#5314): the rules of its page's or collection layout's elements and
 * placements that no other tree shares, as the editor's site.css writes them; its route imports it, so a visitor loads
 * only the rules of the pages they open. '' when the owner has no rules of its own (see splitsRouteCss for when the
 * website has these).
 */
export function generateRouteCss(state: ProjectState, owner: RouteStyleOwner): string {
  const shared = sharedNode(state);
  const rules = routeRules(state, owner, shared);
  // A page's containers that move with the scroll, after its rules as they come after every element's own in site.css.
  const rises =
    owner.kind === 'page' && routeTree(state, owner)
      ? pageRises(state, owner.id).filter((r) => !shared(state.pages[owner.id].nodes[r.nodeId]))
      : [];
  const scroll = rises.length ? `\n${scrollMotionCss(rises, false)}` : '';
  return rules || scroll
    ? `/* This page's own styles. Generated from siteorigin/pages or a collection's layout in siteorigin/collections. */\n${rules}\n${scroll}`
    : '';
}

/**
 * The project path of an owner's own stylesheet on the website (generateRouteCss), which its routes import, or
 * undefined while the website has none for it. Worked out apart, so a route's module depends on whether its stylesheet
 * is there and not on what it holds: a change to one element's styles makes the stylesheet again, not the page.
 */
export function routeStyles(state: ProjectState, owner: RouteStyleOwner): string | undefined {
  const own = once(state, `routeStyles:${owner.kind}:${owner.id}`, (s) => splitsRouteCss(s) && generateRouteCss(s, owner) !== '');
  return own ? routeCssFile(owner) : undefined;
}

/** The cards that must render as their plain container, in a stable order so an unchanged answer compares equal. */
export const sortedBrokenCards = (state: ProjectState) => [...brokenCardKeys(state)].sort();

export function sortedDefs(state: ProjectState): ComponentDefinition[] {
  return Object.values(state.components).sort((a, b) => a.id.localeCompare(b.id));
}

/** One UI state variable of the definition being emitted: the local holding it and its well-formed declaration. */
export interface UiStateLocal {
  local: string;
  schema: UiStateSchema;
  /** An enum's values in order, which `next` and `prev` step through; empty for a yes/no state. */
  values: string[];
  /**
   * An item state's active item: the ID of the item its list shows as active, worked out from the item a visitor chose
   * (held in `local`, null until one does) and the list as it is now (see the generated util's activeItem).
   */
  item?: string;
}

/**
 * A definition's UI state the generated component can hold, by name: each well-formed declaration (as validation
 * judges it), in a `$state` local of its own (`so_state_<name>`, a prefix no property's local takes). A declaration a
 * hand edit damaged is left out, and reads of it show the value it starts at, as validation reports it.
 */
export function stateLocals(def: ComponentDefinition): Map<string, UiStateLocal> {
  const out = new Map<string, UiStateLocal>();
  if (def.kind !== 'managed' || !def.state || typeof def.state !== 'object' || Array.isArray(def.state)) return out;
  for (const name of Object.keys(def.state).sort()) {
    const schema = declaredState(def, name);
    if (schema)
      out.set(name, {
        local: `so_state_${name}`,
        schema,
        values: schema.type === 'enum' ? schema.options.map((o) => o.value) : [],
        ...(schema.type === 'item' ? { item: `so_state_${name}_item` } : {})
      });
  }
  return out;
}

/**
 * A list's category filter (RepeatNode.filter) as a generated component runs it. Each placement holds the category
 * chosen (`local`, null for All) and works out from its list the items that render, the categories they name, whether
 * the pills show, the category in effect and how many items show, in locals named after it.
 */
export interface FilterGen {
  /** The repeat. */
  repeat: RepeatNode;
  /** The element holding the repeat alone, which the pills go just above. */
  host: string;
  local: string;
  field: string;
  /** A choice field's options, as the generated helpers take them; undefined for a text field. */
  options?: Array<{ value: string; label: string }>;
}

/**
 * The design's working category filters, in the order of their repeats' IDs. A filter validation reports
 * (repeatFilterProblem) is left out, so its items render as a plain list, every one showing.
 */
export function repeatFilters(def: ComponentDefinition): FilterGen[] {
  // Any design with a tree: a copy being converted to code is generated from its design before it is stored.
  const tree = def.tree;
  if (!tree) return [];
  const out: FilterGen[] = [];
  const parents = parentMap(tree);
  for (const id of Object.keys(tree.nodes).sort()) {
    const n = tree.nodes[id];
    if (n?.kind !== 'repeat' || n.filter === undefined || repeatFilterProblem(def, n)) continue;
    const list = def.properties[repeatProp(n)!] as ListProp;
    const field = list.fields[n.filter.field];
    out.push({
      repeat: n,
      host: parents.get(n.id)!,
      local: `so_filter_${out.length}`,
      field: n.filter.field,
      options: field.type === 'enum' ? field.options.map((o) => ({ value: o.value, label: o.label })) : undefined
    });
  }
  return out;
}

/**
 * Whether the site has entrances (see generator/appear.ts). Only then do designs take one from their placements
 * (`so_appear`) and an item's place in a staggered list (`so_stagger`), so a site without them is generated as
 * before.
 */
export function appearPlumbing(state: ProjectState): boolean {
  // Asked of every node written, and answering reads the collections' pages: once per state in a cached run, and
  // once per run without a cache.
  return isTracked(state) ? derived(state, 'usesAppear', usesAppear) : perRun(state, 'usesAppear', usesAppear);
}
