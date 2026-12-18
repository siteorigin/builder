/**
 * A style chosen in the Inspector, shown on the canvas the moment it is chosen rather than once its save has been
 * generated, written and published (a second or more on a large project). An editing aid only: the page is told the
 * declarations the saved stylesheet will give the element, it shows them over the element until the page has the save,
 * and then lets them go as soon as the page shows the same without them (see `stylePreview` in the preview bridge). The
 * project, the save and History are untouched: the main process stays the only source of what the page shows.
 *
 * Shown only where the declarations are known to be what the generator will write and to win where they land: a
 * resting style of a page element, a placement's root or one of its declared parts, at All sizes or the size the canvas
 * shows, for a property whose CSS is exactly `styleToCss` and that nothing else in the same styles outranks at that
 * width. The page writes them as strong as the saved rule (its selector's classes, important or not) right after the
 * site's stylesheet, so whatever beats the saved rule beats them. Any other change shows when its save does, as before.
 * Plain functions, tested without a renderer.
 */
import type { ElementRef, GraphNode, OwnerRef, ProjectState, ResponsiveStyles, StyleScope, StyleState, StyleValue } from '@shared/types';
import { isContainerScope, parseStyleScopeKey, styleScopeKey } from '@shared/types';
import {
  backgroundImageLayers,
  canonicalStyleValue,
  isStylePropRef,
  MEDIA_QUERIES,
  isInsetSide,
  STYLE_PROP_MAP,
  styleFallbackCss,
  styleReducedMotionCss,
  styleToCss,
  validateStyleValue,
  wideOnlyStyle
} from '@shared/styles';
import { normalizeColorText } from '@shared/color-names';
import { isVariableStyleKey, partVariable, variableValueProblem } from '@shared/part-variables';
import { BUCKET_ORDER, scopeAppliesAt, type ScreenSize } from '@shared/responsive-scopes';
import { codeImportantProps, codeTakesOverrides } from '@engine/tree';
import { designCalled } from '@generator/index';
import {
  backgroundExtrasOf,
  designMedia,
  isBorderDecl,
  mayDrawLink,
  overrideWeight,
  restingDecls,
  ruleFrame
} from '@generator/style-rules';
import { safeDecl } from '@generator/tokens';
import { BG_VARS, RANGE_WIDTHS, backgroundImageDecls, paintDecls } from '@generator/background';
import { hasBackgroundPaint, isBackgroundImageValue } from '@shared/background-image';
import { effectiveTokens } from '@engine/effective-tokens';
import { treeFor } from '@shared/model';
import { sendingHeldPicks } from './pick-gate';
import { overrideClass, pageNodeClass } from '@shared/component-names';

/**
 * The properties shown before their save. Colour and type, whose CSS is plain declarations that follow the site's
 * variables (a family is left out: a font the page does not use yet has no face on it until the save adds one). The
 * box's layout, spacing, size, offsets and resting transforms (a transform stack, its origins and perspective included), whose CSS is plain declarations too (a shift also starts both
 * axes at zero beneath every rule, as the saved stylesheet does). And its background colour or gradient (with the
 * longhands that paint its picture again, where it can carry one), borders, corners and shadow. Background layers only
 * as they are dragged: a colour or gradient layer, or a picture's focus, changed in a stack saved where it is edited
 * (see layerStep). A picture element's focus too, which Compare sizes shows as well (ON_EVERY_SIZE). Anything the generator writes with more than that (a picture added or swapped, columns, visibility,
 * motion) waits for its save.
 */
export const PREVIEW_PROPS: ReadonlySet<string> = new Set([
  'clipPath',
  'color',
  'opacity',
  'textStyle',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'textTransform',
  'lineHeight',
  'letterSpacing',
  'fontFeatureSettings',
  'fontVariationSettings',
  'textAlign',
  'layout',
  'justify',
  'align',
  'gap',
  'rowGap',
  'columnGap',
  'paddingBlock',
  'paddingInline',
  'paddingBlockStart',
  'paddingBlockEnd',
  'paddingInlineStart',
  'paddingInlineEnd',
  'marginBlockStart',
  'marginBlockEnd',
  'marginInlineStart',
  'marginInlineEnd',
  'marginInline',
  'width',
  'minWidth',
  'maxWidth',
  'height',
  'minHeight',
  'maxHeight',
  'top',
  'right',
  'bottom',
  'left',
  'translateX',
  'translateY',
  'scale',
  'rotate',
  'background',
  'backgroundImage',
  'border',
  'borderBlockStart',
  'borderBlockEnd',
  'borderInlineStart',
  'borderInlineEnd',
  'radius',
  'radiusStartStart',
  'radiusStartEnd',
  'radiusEndStart',
  'radiusEndEnd',
  'shadow',
  'transform',
  'transformOrigin',
  'backfaceVisibility',
  'perspective',
  'perspectiveOrigin',
  // A picture's focus, dragged or stepped (#6935).
  'objectPosition'
]);

/**
 * The properties Compare sizes' pages show before their save too, each judged at its own width (#6935): a picture's
 * focus, chosen by looking at the crop.
 */
const ON_EVERY_SIZE: ReadonlySet<string> = new Set(['objectPosition']);

/** The style each side or corner is written after, and so over. */
const WHOLE_OF: Record<string, string> = {
  borderBlockStart: 'border',
  borderBlockEnd: 'border',
  borderInlineStart: 'border',
  borderInlineEnd: 'border',
  radiusStartStart: 'radius',
  radiusStartEnd: 'radius',
  radiusEndStart: 'radius',
  radiusEndEnd: 'radius'
};

/** The most declarations one preview carries (a text style writes six). */
export const MAX_PREVIEW_DECLS = 12;

export interface StylePick {
  state: ProjectState;
  owner: OwnerRef;
  /** The element, or the placement, whose styles are being set. */
  nodeId: string;
  /** For a placement, its part being styled ('root' for the placement itself); none for an element's own styles. */
  partId?: string;
  scope: StyleScope;
  /** A hover, focus or pressed style: never shown before its save. */
  inState?: StyleState;
  property: string;
  value: StyleValue | null;
  /** The screen size the canvas shows (its width's, see scopeForWidth). */
  size: ScreenSize;
  /** Saved without showing early (the AI is changing the project, or the canvas is made to show a state). */
  quiet?: boolean;
}

/** What the page is told to show for a pick, and how strong to make it. */
export interface StyleShow {
  /** Where the canvas finds the element(s) the saved rule reaches. */
  ref: ElementRef;
  /** The set of styles the pick changes: another control's pick there that writes the same CSS waits for its save. */
  target: string;
  /** The declarations the saved stylesheet will give the element, as [property, value]. */
  decls: Array<[string, string]>;
  /** Starting values it gives the element beneath every rule (a shift's two axes at zero), as [property, value]. */
  base: Array<[string, string]>;
  /** How many classes the saved rule's selector carries. */
  times: number;
  /** Whether its declarations are important. */
  important: boolean;
  /** The class it names: an element that carries another placement style's class may take that one's rule instead. */
  cls: string;
  /**
   * It writes a border where a secondary button may be drawn: the saved rule has a copy for that button hovered, which
   * the theme's own hover border would otherwise beat (see the generator's secondaryHoverRule).
   */
  edge?: boolean;
  /**
   * Where the site's stylesheet keeps the saved rule: the query of the size it is for, null for All sizes. Left out
   * where the rule's declarations cannot be read back one by one: the page then compares what it shows with and without.
   */
  rule?: string | null;
}

/** A declaration's property and value, split as `styleToCss` writes it ("color: var(--so-color-accent)"). */
function split(decl: string): [string, string] | null {
  const i = decl.indexOf(':');
  if (i <= 0) return null;
  const prop = decl.slice(0, i).trim();
  const value = decl.slice(i + 1).trim();
  return /^(--[a-z][a-z0-9-]*|[a-z_-]+)$/.test(prop) && value ? [prop, value] : null;
}

const EDGES = ['block-start', 'block-end', 'inline-start', 'inline-end'];
const CORNERS = ['start-start', 'start-end', 'end-start', 'end-end'];
/**
 * The logical edges and corners each name covers. A physical left or right (code, custom CSS) is either inline edge, as
 * the text may run either way.
 */
const EDGE_NAMES: Record<string, string[]> = {
  block: ['block-start', 'block-end'],
  inline: ['inline-start', 'inline-end'],
  top: ['block-start'],
  bottom: ['block-end'],
  left: ['inline-start', 'inline-end'],
  right: ['inline-start', 'inline-end']
};
const CORNER_NAMES: Record<string, string[]> = {
  'top-left': ['start-start', 'start-end'],
  'top-right': ['start-start', 'start-end'],
  'bottom-left': ['end-start', 'end-end'],
  'bottom-right': ['end-start', 'end-end']
};
const BORDER_PROP =
  /^border(?:-(block-start|block-end|inline-start|inline-end|block|inline|top|bottom|left|right))?(?:-(width|style|color))?$/;
const RADIUS_PROP = /^border(?:-(start-start|start-end|end-start|end-end|top-left|top-right|bottom-left|bottom-right))?-radius$/;
const BACKGROUND_LONGHANDS = ['color', 'image', 'position', 'size', 'repeat', 'attachment', 'origin', 'clip'].map((k) => `background-${k}`);

/** The properties a shorthand the named styles write sets: two rules collide when they set the same one. */
const LONGHANDS: Record<string, string[]> = {
  gap: ['row-gap', 'column-gap'],
  'padding-block': ['padding-block-start', 'padding-block-end'],
  'padding-inline': ['padding-inline-start', 'padding-inline-end'],
  'margin-block': ['margin-block-start', 'margin-block-end'],
  'margin-inline': ['margin-inline-start', 'margin-inline-end']
};
function longhands(prop: string): string[] {
  if (prop === 'background') return BACKGROUND_LONGHANDS;
  const radius = RADIUS_PROP.exec(prop);
  if (radius) return (radius[1] ? (CORNER_NAMES[radius[1]] ?? [radius[1]]) : CORNERS).map((c) => `border-${c}-radius`);
  const border = BORDER_PROP.exec(prop);
  if (border) {
    const edges = border[1] ? (EDGE_NAMES[border[1]] ?? [border[1]]) : EDGES;
    return edges.flatMap((e) => (border[2] ? [border[2]] : ['width', 'style', 'color']).map((k) => `border-${e}-${k}`));
  }
  return LONGHANDS[prop] ?? [prop];
}

/**
 * The CSS a stored style writes, as [property, value] (through a link's or button's variables with `link`), or null
 * when it could write anything (custom CSS).
 */
function writes(property: string, value: unknown, link = false): Array<[string, string]> | null {
  if (property === 'customCss') return null;
  return restingDecls(undefined, link, property, value as StyleValue).flatMap((d) => {
    const s = split(d);
    return s ? [s] : [];
  });
}

/** Whether two sets of declarations set the same property (a shorthand and its own longhand included) differently. */
function collide(a: Array<[string, string]>, b: Array<[string, string]>): boolean {
  return a.some(([k, v]) => b.some(([l, w]) => (k === l ? v !== w : longhands(k).some((x) => longhands(l).includes(x)))));
}

/** The code component a node renders: itself a code placement, or through the roots of the designs placed there. */
function codeAt(state: ProjectState, node: GraphNode | undefined) {
  for (let n = node, seen = new Set<string>(); n?.kind === 'instance' && !seen.has(n.definitionId);) {
    seen.add(n.definitionId);
    const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (def?.kind === 'code') return def;
    n = def?.tree?.nodes[def.tree.rootIds[0]];
  }
  return undefined;
}

/** Where a pick's styles are kept and how the saved stylesheet writes them, or null for a target never shown early. */
interface Target {
  ref: ElementRef;
  styles: ResponsiveStyles;
  times: number;
  important: boolean;
  cls: string;
  /** The code whose own important values beat the saved rule, when the rule reaches what a code component renders. */
  code?: ReturnType<typeof codeAt>;
  /** How the stylesheet frames the element's box, which rewrites an auto width (see framedDecls): read only for one. */
  frame: () => ReturnType<typeof ruleFrame>;
  /** A link or button, which the stylesheet paints through its variables (see restingDecls). */
  link: boolean;
  /** It may draw a button, so the stylesheet writes a border again for a secondary one hovered. */
  edge: () => boolean;
  /** The rule can carry a background picture, so a background colour in it paints the picture again (see mediaFor). */
  picture: () => boolean;
}

function previewTarget(p: StylePick): Target | null {
  // A design's own styles (edited everywhere) are written in the components' stylesheet, beside its variants.
  if (p.owner.kind === 'component') return null;
  const tree = treeFor(p.state, p.owner);
  const node = tree && Object.hasOwn(tree.nodes, p.nodeId) ? tree.nodes[p.nodeId] : undefined;
  if (!node) return null;
  if (node.kind !== 'instance') {
    // A page's own element: its one-class rule.
    if (p.partId !== undefined || node.kind === 'repeat' || node.kind === 'slot') return null;
    return {
      ref: { owner: p.owner, instancePath: [], nodeId: node.id },
      styles: node.styles ?? {},
      times: 1,
      important: false,
      cls: pageNodeClass(node.id),
      frame: () => ruleFrame(p.state, undefined, node),
      link: node.kind === 'link',
      edge: () => node.kind === 'link',
      picture: () => node.kind !== 'link' && hasBackgroundPaint(node.styles)
    };
  }
  const partId = p.partId;
  const def = Object.hasOwn(p.state.components, node.definitionId) ? p.state.components[node.definitionId] : undefined;
  if (!partId || !def || (partId !== 'root' && !Object.hasOwn(def.parts, partId))) return null;
  // One item's own styles outrank the rule every item shares: left to the save.
  if (node.itemOverrides && Object.hasOwn(node.itemOverrides, partId)) return null;
  const { times, important } = overrideWeight(p.state, def, partId);
  const placement: ElementRef = { owner: p.owner, instancePath: [], nodeId: node.id };
  if (def.kind === 'code') {
    if (!codeTakesOverrides(def)) return null;
    // A design converted to code styles the design's parts as the design did (see the generator's stylesCode).
    if (designCalled(p.state, def)) return null;
    // The page finds the root by a class it gives only beside the root's own: a placement with no root style yet is
    // given none (see the generator's emitInstance), so its first waits for its save.
    if (partId === 'root' && !Object.hasOwn(node.overrides ?? {}, 'root')) return null;
    // A repeated part's rule reaches every copy (one item's own styles, which outrank it, are left to the save above).
    const ref = partId === 'root' ? placement : pickRef(p.owner, node.id, partId, p.state);
    return ref
      ? {
          ref,
          styles: node.overrides?.[partId] ?? {},
          times,
          important,
          cls: overrideClass(node.id, partId),
          code: def,
          frame: () => ruleFrame(p.state, def, undefined, node, partId),
          link: false,
          edge: () => true,
          picture: () => hasBackgroundPaint(node.overrides?.[partId])
        }
      : null;
  }
  if (def.kind !== 'managed' || !def.tree) return null;
  // The design's element the rule lands on, as the stylesheet finds it (its root for the placement's own styles).
  const nodeId = (Object.hasOwn(def.parts, partId) ? def.parts[partId].nodeId : undefined) ?? def.tree.rootIds[0];
  const at = nodeId && Object.hasOwn(def.tree.nodes, nodeId) ? def.tree.nodes[nodeId] : undefined;
  if (!at) return null;
  return {
    ref: { owner: p.owner, instancePath: [node.id], nodeId },
    styles: node.overrides?.[partId] ?? {},
    times,
    important,
    cls: overrideClass(node.id, partId),
    code: important ? codeAt(p.state, at) : undefined,
    frame: () => ruleFrame(p.state, def, at, node, partId),
    link: at.kind === 'link',
    edge: () => mayDrawLink(def, nodeId),
    picture: () => at.kind !== 'link' && (designMedia(p.state, def, nodeId) || hasBackgroundPaint(node.overrides?.[partId]))
  };
}

/**
 * The variables a step of a background stack may show before its save (#5952): one colour or gradient layer's paint,
 * or the list of where each layer lies (a picture's focus). Never the list of pictures, which names files, nor the
 * size, repeat or extras lists, nor a moving picture's own position on a box with parallax: a focus dragged there
 * changes that too, so it waits for its save, and the page lets only these through (bridge/style-preview).
 */
const LAYER_STEP = /^(--so-bg-paint-\d+|--so-bg-position)$/;

/**
 * A background stack's step, as it is dragged (a gradient's stops, angle or opacity, or a picture's focus): the
 * variables the saved stylesheet will write differently from the stack saved where it is edited, and only when those
 * are all LAYER_STEP's. Worked out from what the generator writes for both stacks (backgroundImageDecls), so it shows
 * exactly what the save will. Null for any other change (a layer added, removed, moved or swapped, a picture's size or
 * repeat), for a stack only shown through from elsewhere (nothing saved here to step from), and where another rule of
 * the element's stack at the canvas's width comes after the one edited: another size's, a container width's, or a
 * state's.
 */
function layerStep(p: StylePick, t: Target, value: StyleValue): StyleShow | null {
  // A link or button paints no layers of its own.
  if (t.link) return null;
  // A container width's stack is written in a query the canvas's width alone doesn't settle.
  if (isContainerScope(p.scope)) return null;
  const mine = BUCKET_ORDER[p.scope];
  const styles = t.styles;
  const own = styleScopeKey(p.scope);
  // The stack saved where it is edited, else the one showing through there from a size it inherits (All sizes under
  // Phone only): a first drag at a size of its own steps from that, and its save makes the size's own copy.
  const through = Object.entries(styles)
    .flatMap(([key, props]) => {
      const at = parseStyleScopeKey(key);
      return at &&
        !at.state &&
        !isContainerScope(at.scope) &&
        props &&
        typeof props === 'object' &&
        Object.hasOwn(props, 'backgroundImage') &&
        scopeAppliesAt(at.scope, p.size) &&
        BUCKET_ORDER[at.scope] < mine
        ? [{ order: BUCKET_ORDER[at.scope], value: (props as Record<string, StyleValue>).backgroundImage }]
        : [];
    })
    .sort((a, b) => b.order - a.order)[0]?.value;
  const saved = Object.hasOwn(styles, own) ? styles[own as keyof ResponsiveStyles]?.backgroundImage : through;
  if (!isBackgroundImageValue(saved) || !isBackgroundImageValue(value)) return null;
  for (const [key, props] of Object.entries(styles)) {
    const at = parseStyleScopeKey(key);
    if (key === own || !at || !props || typeof props !== 'object' || !Object.hasOwn(props, 'backgroundImage')) continue;
    // A state's and a container width's rules come after every resting one, so the step shown could cover them.
    if (isContainerScope(at.scope)) return null;
    if (!scopeAppliesAt(at.scope, p.size)) continue;
    // A size's own rule comes after All sizes': the shown size's own stack wins over one edited for All sizes.
    if (at.state || BUCKET_ORDER[at.scope] > BUCKET_ORDER[p.scope]) return null;
  }
  // As addBackgroundImage writes the stack in the rule for the size edited (a box with parallax writes its moving
  // picture's variables too). The pictures' copies by size never differ between the two: a step changes no picture.
  const span = p.scope === 'phone' ? RANGE_WIDTHS.phone : p.scope === 'tablet' ? RANGE_WIDTHS.tablet : undefined;
  const parallax = t.frame() === 'box';
  const extras = backgroundExtrasOf(p.state);
  const assets = p.state.assets.assets;
  // Split at the first colon whatever the variable's name: a picture's variable carries its asset's id (`--so-bgm-a_…`).
  const pair = (decl: string): [string, string] | null => {
    const i = decl.indexOf(':');
    return i > 0 ? [decl.slice(0, i).trim(), decl.slice(i + 1).trim()] : null;
  };
  const before = backgroundImageDecls(saved, assets, span, undefined, parallax, extras).map(pair);
  const after = backgroundImageDecls(value, assets, span, undefined, parallax, extras).map(pair);
  if (!before.length || before.length !== after.length || before.some((d) => !d) || after.some((d) => !d)) return null;
  const was = before as Array<[string, string]>;
  const now = after as Array<[string, string]>;
  // The same variables in the same order, or the stack changed shape.
  if (now.some(([k], i) => k !== was[i][0])) return null;
  const pairs = now.filter(([, v], i) => v !== was[i][1]);
  // Nothing changed (a drag back where it began): the page shows what is saved.
  if (!pairs.length || pairs.length > MAX_PREVIEW_DECLS) return null;
  if (!pairs.every(([k, v]) => LAYER_STEP.test(k) && safeDecl(`${k}: ${v}`))) return null;
  return {
    ref: t.ref,
    target: `${p.owner.kind}:${p.owner.id}/${p.nodeId}/${p.partId ?? ''}`,
    decls: pairs,
    base: [],
    times: t.times,
    important: t.important,
    cls: t.cls,
    // The stack's variables are written in the rule for the size edited (see the generator's addRules).
    rule: p.scope === 'base' ? null : MEDIA_QUERIES[p.scope]
  };
}

/**
 * What the page is told to show for a pick: the declarations the saved stylesheet will give the element, written as
 * strong as the saved rule. Null when the pick must wait for its save to show.
 */
export function stylePreview(p: StylePick): StyleShow | null {
  // A code part's variable (shared/part-variables.ts), stored as `var:<id>`, is a number written under the CSS name its
  // declaration gives it: shown like any spacing.
  const variable = isVariableStyleKey(p.property);
  if (p.inState || p.value === null) return null;
  if (!variable && (!PREVIEW_PROPS.has(p.property) || !Object.hasOwn(STYLE_PROP_MAP, p.property))) return null;
  // All sizes, or the size the canvas shows; a container width depends on the box the element sits in.
  if (isContainerScope(p.scope) || (p.scope !== 'base' && p.scope !== p.size)) return null;
  const t = previewTarget(p);
  if (!t) return null;
  // The value as the save will store it (see nodeSetStyle): a hex colour with its #, a link token first.
  let value = p.value;
  if (isStylePropRef(value)) return null;
  if (!variable && STYLE_PROP_MAP[p.property].kind === 'color' && typeof value === 'string') value = normalizeColorText(value);
  if (variable ? typeof value !== 'number' || !Number.isFinite(value) : validateStyleValue(p.property, value)) return null;
  // The variables of the part it styles, by their stored keys: the CSS name each is written as, where the stylesheet
  // writes the value (null where it writes nothing: an undeclared key, or a value the declaration does not take).
  const placed = (() => {
    const tree = treeFor(p.state, p.owner);
    const node = tree && Object.hasOwn(tree.nodes, p.nodeId) ? tree.nodes[p.nodeId] : undefined;
    return node?.kind === 'instance' && Object.hasOwn(p.state.components, node.definitionId)
      ? p.state.components[node.definitionId]
      : undefined;
  })();
  const variableCss = (key: string, v: unknown): string | null => {
    const spec = p.partId ? partVariable(placed, p.partId, key) : undefined;
    return spec && variableValueProblem(spec, v) === null ? spec.css : null;
  };
  let cssName = p.property;
  if (variable) {
    const name = variableCss(p.property, value);
    if (name === null) return null;
    cssName = name;
  }
  if (typeof value === 'object') {
    value = canonicalStyleValue(value);
    const token = value && typeof value === 'object' && 'token' in value ? value.token : undefined;
    if (token !== undefined && !effectiveTokens(p.state).some((tk) => tk.id === token)) return null;
  }
  // A stack of background layers is written through variables, its pictures by their files: only a step of a colour,
  // a gradient or a picture's focus shows before its save.
  if (p.property === 'backgroundImage') return layerStep(p, t, value);
  // Nothing the generator writes beside the declarations themselves, but a shift's starting values.
  const fallback = styleFallbackCss(p.property, value);
  const shift = p.property === 'translateX' || p.property === 'translateY';
  if (wideOnlyStyle(p.property, value, true) || (fallback.length && !shift) || styleReducedMotionCss(p.property, value).length) return null;
  // As the stylesheet writes them for the element's box: a picture in a frame of its own is laid out at its content's
  // width where it would be auto (see framedDecls).
  const frame = styleToCss(cssName, value).includes('width: auto') ? t.frame() : undefined;
  const written = restingDecls(frame, t.link, cssName, value);
  // The background shorthand resets a picture's longhands, so its rule paints them again (see the generator's addRules).
  const repaints = p.property === 'background' && written.length > 0 && t.picture();
  // As many longhands as the stylesheet paints again: a layer's scrolling, origin or clip kept while the colour shows.
  const extras = backgroundExtrasOf(p.state);
  if (repaints) written.push(...paintDecls(backgroundImageLayers(value), extras));
  // Left to the save: a link's clip, which its rule cuts again after the shorthand, and a rule whose own layers are an
  // empty stack, which the stylesheet writes after the shorthand's picture.
  if (p.property === 'background' && written.length > 0) {
    if (t.link && extras.has('clip')) return null;
    const mine = t.styles[styleScopeKey(p.scope)]?.backgroundImage;
    if (isBackgroundImageValue(mine) && !mine.layers.length) return null;
  }
  // What the stylesheet leaves out is never shown.
  if (!written.every(safeDecl)) return null;
  const decls = written.map(split);
  const base = fallback.map(split);
  if (!decls.length || decls.length > MAX_PREVIEW_DECLS || decls.some((d) => !d) || base.some((d) => !d)) return null;
  const pairs = decls as Array<[string, string]>;
  const mine = new Set(pairs.flatMap(([k]) => longhands(k)));
  // A value the code marks important beats the placement's style, saved or shown: written out, as a shorthand of type
  // (font), or as a Svelte style directive.
  if (t.code) {
    const important = new Set(codeImportantProps(t.code));
    for (const m of (t.code.source ?? '').matchAll(/\bstyle:([a-z-]+)(?:\|[a-z|]*)?\|important\b/g)) important.add(m[1]);
    if (important.has('font') && [...mine].some((k) => k.startsWith('font-') || k === 'line-height')) return null;
    if ([...important].some((k) => longhands(k).some((x) => mine.has(x)))) return null;
  }
  const styles = t.styles;
  const own = styleScopeKey(p.scope);
  // The value being replaced, where it writes something the new one does not: shown over it, that would stay.
  const was = Object.hasOwn(styles, own) ? styles[own as keyof ResponsiveStyles]?.[p.property] : undefined;
  const wasName = variable ? variableCss(p.property, was) : p.property;
  if (was !== undefined && wasName !== null) {
    const old = writes(wasName, was, t.link);
    if (!old || old.some(([k]) => !longhands(k).every((x) => mine.has(x)))) return null;
  }
  // Nothing else in these styles writes the same CSS where the canvas is: another property of the same size (a size
  // after a text style, a gap's own row gap), the shown size's own value over All sizes, a container width's, a state's
  // (hover, pressed: those rules are as strong and come later, so the shown pick could cover them), a hide, or custom
  // CSS. A layout over styles that hide or show the element again at some size waits too: the stylesheet writes that
  // display from the layout.
  for (const [key, props] of Object.entries(styles)) {
    const at = parseStyleScopeKey(key);
    if (!at || !props || typeof props !== 'object') continue;
    if (p.property === 'layout' && Object.hasOwn(props, 'hidden')) return null;
    const active = isContainerScope(at.scope) || scopeAppliesAt(at.scope, p.size);
    if (!active) continue;
    // An offset of a box with a moving picture set to Normal here waits: where the picture moves, the stylesheet may
    // position it with its offsets set to auto (the generator's movingNormal), which a shown offset would cover.
    if (isInsetSide(p.property) && !at.state && props.position === 'static' && t.frame() === 'box') return null;
    for (const [k, v] of Object.entries(props)) {
      if (!at.state && at.scope === p.scope && k === p.property) continue;
      // All sizes' value of this style, or of the whole border or radius it is a side or corner of, is written before a
      // size's rule; the whole is written before its side in one rule too.
      const under = !at.state && at.scope === 'base' && p.scope === p.size;
      if (under && (k === p.property || k === WHOLE_OF[p.property])) continue;
      if (!at.state && at.scope === p.scope && k === WHOLE_OF[p.property]) continue;
      // A link's state background also paints through the variables, over whatever the resting one shows.
      if (at.state && t.link && k === 'background' && p.property === 'background') return null;
      // A variable is written under its CSS name, and only where its part declares it and takes the value.
      const name = isVariableStyleKey(k) ? variableCss(k, v) : k;
      if (name === null) continue;
      const theirs = writes(name, v, t.link);
      if (!theirs || collide(pairs, theirs)) return null;
    }
  }
  return {
    ref: t.ref,
    target: `${p.owner.kind}:${p.owner.id}/${p.nodeId}/${p.partId ?? ''}`,
    decls: pairs,
    base: base as Array<[string, string]>,
    times: t.times,
    important: t.important,
    cls: t.cls,
    ...(written.some(isBorderDecl) && t.edge() ? { edge: true } : {}),
    // A shorthand with longhands after it in one rule reads back as nothing.
    ...(repaints ? {} : { rule: p.scope === 'base' || isContainerScope(p.scope) ? null : MEDIA_QUERIES[p.scope] })
  };
}

/** The declarations a pick shows before its save, or null when it must wait for its save to show. */
export function stylePreviewDecls(p: StylePick): Array<[string, string]> | null {
  return stylePreview(p)?.decls ?? null;
}

/** The part a pick styles, as the canvas finds it on the page: the placement's declared part. */
export function pickRef(owner: OwnerRef, nodeId: string, partId: string, state: ProjectState): ElementRef | null {
  const node = treeFor(state, owner)?.nodes[nodeId];
  const def =
    node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const part = def && Object.hasOwn(def.parts, partId) ? def.parts[partId] : undefined;
  return part ? { owner, instancePath: [nodeId], nodeId: part.nodeId, partId } : null;
}

// ---------------------------------------------------------------------------
// The way to the canvas
// ---------------------------------------------------------------------------

/**
 * What the canvas does with a preview: show it on the page (false when it cannot now; `pointed`: an option pointed at,
 * kept while it is, never handed to a save), hand it to a save, or end it.
 */
export interface StylePreviewSink {
  show(id: string, seq: number, pick: StyleShow, media: string, pointed?: boolean): boolean;
  handoff(id: string, seq: number, revision: number): void;
  clear(id: string, seq: number): void;
}

/** Set while a canvas is shown and ready for its page to be told (see Canvas). Not React state: nothing renders for it. */
let sink: StylePreviewSink | null = null;
export function setStylePreviewSink(s: StylePreviewSink | null): void {
  sink = s;
  // An option pointed at, taken off while there was none (see endPointedPick).
  if (s && unclearedPointed) {
    s.clear(pointedId(unclearedPointed.id), unclearedPointed.n);
    unclearedPointed = null;
  }
}

/** A page beside the canvas that shows picks too (Compare sizes): the screen size it is laid out at, and the way to it. */
interface SizePage {
  size: ScreenSize;
  sink: StylePreviewSink;
}
const sizePages = new Set<SizePage>();
/** Show the picks every size shows (ON_EVERY_SIZE) on a page laid out at `size` too. Returns the way to stop. */
export function addStylePreviewPage(size: ScreenSize, s: StylePreviewSink): () => void {
  const page = { size, sink: s };
  sizePages.add(page);
  return () => {
    sizePages.delete(page);
    // A dragged step still unsaved comes off a page that will hear no more of the drag; a save's pick is handed to it.
    for (const [id, now] of shownNow) {
      if (now.forSave || now.sent || !now.on.includes(s)) continue;
      s.clear(id, now.n);
      now.on = now.on.filter((at) => at !== s);
      if (!now.on.length) shownNow.delete(id);
    }
    noteStepping();
  };
}

/** Where a pick shows: the canvas, whichever sink speaks for it now, or a page beside it. */
type Shown = 'canvas' | StylePreviewSink;
const sinkOf = (at: Shown): StylePreviewSink | null => (at === 'canvas' ? sink : at);

/** A pick to show on one page, at the size that page is laid out at. */
interface Place {
  at: Shown;
  pick: StyleShow;
  media: string;
}

let seq = 0;
/**
 * The pick each control shows now, by its id, until its save is answered: the pick's number, the styles it changes, the
 * CSS properties it writes there, whether it was shown for a save of its own (rather than as a colour was dragged), and
 * whether a step shown as it was dragged has since been handed to a save (handOverShown).
 */
const shownNow = new Map<string, { n: number; on: Shown[]; target: string; props: Set<string>; forSave: boolean; sent?: boolean }>();

/**
 * Whether a control is showing a dragged step on the canvas now (a colour, a gradient's stop, a picture's focus): the
 * canvas keeps its handles off the element meanwhile, so the words being judged aren't covered (#5952).
 */
let steppingNow = false;
const steppingListeners = new Set<() => void>();
function noteStepping(): void {
  // Only one the canvas itself shows: its handles cover nothing on the pages beside it.
  const now = [...shownNow.values()].some((v) => !v.forSave && !v.sent && v.on.includes('canvas'));
  if (now === steppingNow) return;
  steppingNow = now;
  for (const l of steppingListeners) l();
}
/** For useSyncExternalStore: whether a dragged step shows on the canvas (see steppingNow). */
export const styleStepping = {
  subscribe(l: () => void): () => void {
    steppingListeners.add(l);
    return () => steppingListeners.delete(l);
  },
  get: (): boolean => steppingNow
};
/** How long a save is waited on at most: as long as the page shows a pick whose save never answers. */
const SAVE_WAIT_MS = 15000;

/** Take a control's pick off the canvas, if it shows one: a save of it that cannot be shown early is on its way. */
export function endPick(id: string): void {
  const now = shownNow.get(id);
  if (!now) return;
  shownNow.delete(id);
  noteStepping();
  for (const at of now.on) sinkOf(at)?.clear(id, now.n);
}

/**
 * Take a control's dragged step off the canvas, as the drag ends with nothing saved (let go where it began, called off
 * with Escape). A pick already sent with its save is left: it is that save's, handed over to it as it settles, so a
 * control that saves its last step and then ends its drag never shows the old value between the two.
 */
export function endStep(id: string): void {
  const now = shownNow.get(id);
  if (now && !now.forSave && !now.sent) endPick(id);
}

/** Hand pick `n` of control `id`, shown on `on`, over to `saved` as it settles (see previewPick). */
function handOver(id: string, n: number, on: Shown[], saved: unknown): void {
  const done = () => {
    clearTimeout(timer);
    if (shownNow.get(id)?.n === n) shownNow.delete(id);
    noteStepping();
  };
  // A save that never answers: the page lets its pick go by then, and so does this.
  const timer = setTimeout(done, SAVE_WAIT_MS);
  void Promise.resolve(saved).then(
    (r) => {
      done();
      const res = r as { ok?: boolean; revision?: number } | null | undefined;
      for (const at of on)
        if (res && res.ok && typeof res.revision === 'number') sinkOf(at)?.handoff(id, n, res.revision);
        else sinkOf(at)?.clear(id, n);
    },
    () => {
      done();
      for (const at of on) sinkOf(at)?.clear(id, n);
    }
  );
}

/**
 * Hand what control `id` shows now over to `saved`: a colour step shown as it was picked, whose save went out ahead of
 * another edit (see pick-gate), and is that step's. Never a pick shown for a save of its own (a colour chosen from the
 * list since the step was dragged): that one is its own save's.
 */
export function handOverShown(id: string, saved: unknown): void {
  const now = shownNow.get(id);
  if (!now || now.forSave) return;
  now.sent = true;
  noteStepping();
  handOver(id, now.n, now.on, saved);
}

/** Whether another control than `id` shows a pick of the same styles, writing one of `props`, still on its way to a save. */
function clashes(id: string, target: string, props: Set<string>): boolean {
  for (const [other, o] of shownNow) if (other !== id && o.target === target && [...o.props].some((k) => props.has(k))) return true;
  return false;
}

/**
 * Show a pick on the canvas now, keyed by `id` (one control of one element: a later pick there takes its place), while
 * the page's width matches `media` (the size the pick was judged at: the page shows nothing early at another). What it
 * returns takes the pick's save, and hands the pick over to it as it settles: to the revision it made, or ends the pick
 * when the save was refused or failed. `forSave` says that save is on its way now. Null when nothing is shown.
 */
export function previewPick(id: string, pick: StyleShow | null, media: string, forSave = false): ((saved: unknown) => void) | null {
  return showOn(id, pick ? [{ at: 'canvas', pick, media }] : [], forSave);
}

/** previewPick on each page a pick shows on: the canvas, and the pages beside it, one number for them all. */
function showOn(id: string, places: Place[], forSave: boolean): ((saved: unknown) => void) | null {
  if (!places.length) return null;
  const { target } = places[0].pick;
  // Another control's pick of the same styles still on its way to the project, writing the same CSS: which of the two
  // the stylesheet writes last is the generator's to say, so this one waits for its save.
  const props = new Set(places.flatMap((p) => p.pick.decls.flatMap(([k]) => longhands(k))));
  if (clashes(id, target, props)) {
    endPick(id);
    return null;
  }
  const n = ++seq;
  const on = places.flatMap((p) => (sinkOf(p.at)?.show(id, n, p.pick, p.media) ? [p.at] : []));
  if (!on.length) {
    endPick(id);
    return null;
  }
  // A page that showed the control's last dragged step and takes none of this one lets that step go. One sent with its
  // save stays: that save still reaches the page.
  const was = shownNow.get(id);
  if (was && !was.forSave && !was.sent) for (const at of was.on) if (!on.includes(at)) sinkOf(at)?.clear(id, was.n);
  shownNow.set(id, { n, on, target, props, forSave });
  noteStepping();
  return (saved) => handOver(id, n, on, saved);
}

/**
 * The Inspector's saves of styles still on their way to the project, each with the styles it changes, where (size and
 * state), the style, and the CSS it writes there (null: any, for custom CSS). A pick is judged against the project as
 * it was before them, so one whose rule they could still come after at the width shown waits for its own save.
 */
interface Way {
  target: string;
  scope: StyleScope;
  inState?: StyleState;
  property: string;
  props: Set<string> | null;
}
const onTheWay = new Set<Way>();
function wayOf(p: StylePick): Way {
  let value: unknown = p.value;
  // A style cleared writes nothing: what changes is what the value it had wrote.
  if (value === null) {
    const styles = previewTarget(p)?.styles;
    const key = styleScopeKey(p.scope, p.inState);
    value = styles && Object.hasOwn(styles, key) ? styles[key as keyof ResponsiveStyles]?.[p.property] : undefined;
  }
  // A stack of background layers writes its variables (see layerStep), which `writes` leaves out: every stack its list.
  const out =
    value === undefined || value === null
      ? []
      : p.property === 'backgroundImage'
        ? Object.values(BG_VARS).map((k): [string, string] => [k, ''])
        : writes(p.property, value);
  return {
    target: `${p.owner.kind}:${p.owner.id}/${p.nodeId}/${p.partId ?? ''}`,
    scope: p.scope,
    inState: p.inState,
    property: p.property,
    props: out ? new Set(out.flatMap(([k]) => longhands(k))) : null
  };
}
/**
 * Whether a save on its way writes a rule that comes after the pick's where the canvas is (see the generator's
 * emitRules): a state's or a container width's after every resting rule, the shown size's own after All sizes', and
 * another style in the same rule in whichever order the rule writes them. Not one for another size, whose rule never
 * applies at the canvas's width, nor the same style at the same size, which the pick takes the place of, nor All
 * sizes' under a size's own.
 */
function comesAfter(o: Way, p: StylePick): boolean {
  if (!isContainerScope(o.scope) && !scopeAppliesAt(o.scope, p.size)) return false;
  if (o.inState || isContainerScope(o.scope)) return true;
  if (o.scope === p.scope) return o.property !== p.property;
  // Between two resting rules that both apply where the canvas is, the later block in the stylesheet.
  return !isContainerScope(p.scope) && scopeAppliesAt(p.scope, p.size) && BUCKET_ORDER[o.scope] > BUCKET_ORDER[p.scope];
}
function awaited(p: StylePick): boolean {
  const way = wayOf(p);
  // Auto width is written for the frame the element is drawn in (see ruleFrame), which another of its styles can change
  // at any size: it waits for every other one.
  const framed = p.value !== null && styleToCss(p.property, p.value).includes('width: auto');
  return [...onTheWay].some(
    (o) =>
      o.target === way.target &&
      // A picture being set or taken away, at any size, changes what a background's rule writes beside the colour.
      ((p.property === 'background' && o.property === 'backgroundImage') ||
        (framed
          ? !(o.scope === p.scope && !o.inState && o.property === p.property)
          : comesAfter(o, p) && (!o.props || !way.props || [...o.props].some((k) => way.props!.has(k)))))
  );
}

/** Show a pick on the canvas now if it can be, at the size it was judged at (see previewPick). */
export function showPick(id: string, p: StylePick | null, forSave = false): ((saved: unknown) => void) | null {
  if (!p || p.quiet) return null;
  const places: Place[] = [];
  const judge = (at: Shown, q: StylePick) => {
    const pick = awaited(q) ? null : stylePreview(q);
    if (pick) places.push({ at, pick, media: MEDIA_QUERIES[q.size] });
  };
  judge('canvas', p);
  // Each page beside the canvas at its own width, where the size edited may not reach, or keeps a value of its own.
  if (ON_EVERY_SIZE.has(p.property)) for (const page of sizePages) judge(page.sink, { ...p, size: page.size });
  return showOn(id, places, forSave);
}

/**
 * A control's step shown as it is dragged (inspector previewStyle). One the canvas cannot show exactly (the box set to
 * Normal meanwhile, at any size) takes the control's last step off, as a save that cannot show early does (savePick):
 * the page shows what is saved, never a step it would not. One waiting on a save of its own style leaves it: that step
 * is the save's, on its way.
 */
export function showStep(id: string, p: StylePick | null): void {
  if (!showPick(id, p) && !(p && !p.quiet && awaited(p))) endPick(id);
}

/** Note a save on its way until it is answered (see onTheWay), or at most SAVE_WAIT_MS. */
function onItsWay(p: StylePick | null, saved: unknown): void {
  if (!p) return;
  const way = wayOf(p);
  onTheWay.add(way);
  const timer = setTimeout(() => onTheWay.delete(way), SAVE_WAIT_MS);
  const done = () => {
    clearTimeout(timer);
    onTheWay.delete(way);
  };
  void Promise.resolve(saved).then(done, done);
}

/** Set while a style chosen in the Inspector is being saved: a held step it sends ahead of it shows nothing over it. */
let sending = false;
/**
 * Save a style chosen in the Inspector, showing it on the canvas the moment it is chosen when it can be (`pick`, or
 * null when it cannot) and handing what shows to the save as it settles. One that cannot show early takes the control's
 * last step off the canvas, so the save shows. A colour step held for the save before it, sent now because a newer edit
 * is being sent (see pick-gate), only saves: the newer edit is what shows, and the step the control showed as it was
 * dragged is handed to this save.
 */
export function savePick(id: string, pick: () => StylePick | null, save: () => unknown): unknown {
  // Sent ahead of a newer edit: synchronously from that edit's own save, or as the edit is sent after others it waited
  // for, its own pick already showing (see pick-gate).
  if (sending || sendingHeldPicks()) {
    const held = save();
    onItsWay(pick(), held);
    handOverShown(id, held);
    return held;
  }
  const p = pick();
  // One waiting on another save leaves the control's last pick showing: that one is its own save's, on its way.
  const waits = !!p && !p.quiet && awaited(p);
  const handOn = waits ? null : showPick(id, p, true);
  if (!handOn && !waits) endPick(id);
  sending = true;
  let saved: unknown;
  try {
    saved = save();
  } finally {
    sending = false;
  }
  onItsWay(p, saved);
  handOn?.(saved);
  // The step left showing is handed to this save, so a drag ended after it leaves it (endStep) and a refusal ends it.
  if (waits) handOverShown(id, saved);
  return saved;
}

// ---------------------------------------------------------------------------
// An option pointed at in a style control's list (#4594)
// ---------------------------------------------------------------------------

/** The option pointed at now, one in the whole editor (there is one pointer): the control's id and what was shown. */
let pointedNow: { id: string; n: number } | null = null;
const pointedId = (id: string) => `point:${id}`;

/**
 * Show an option pointed at in control `id`'s list (a preset, a site style) on the canvas, before it is chosen: what
 * its save would show, worked out as a pick is (null, or one that cannot show early: nothing). Never saved: nothing is
 * written and History is untouched. Not one of the picks on their way to a save (shownNow), so none waits for it and it
 * waits for none: the newest thing shown, it shows over them until it goes. A choice made from the list shows as its own
 * pick first (savePick), so the option pointed at can then come off with nothing between.
 */
export function pointPick(id: string, p: StylePick | null): void {
  let pick = p && !p.quiet && !awaited(p) ? stylePreview(p) : null;
  // Shown only where choosing it would show too (previewPick), so a choice never takes off what it cannot replace.
  if (pick && clashes(id, pick.target, new Set(pick.decls.flatMap(([k]) => longhands(k))))) pick = null;
  const s = sink;
  const was = pointedNow;
  // Another control's option comes off first; the same control's is replaced on the page in one step.
  if (was && was.id !== id) endPointedPick();
  const n = ++seq;
  if (p && pick && s?.show(pointedId(id), n, pick, MEDIA_QUERIES[p.size], true)) {
    pointedNow = { id, n };
    return;
  }
  if (pointedNow?.id === id) endPointedPick();
}

/** Take the option pointed at off the canvas, if one shows: the list closed, or the pointer and keys left it. */
export function endPointedPick(): void {
  const was = pointedNow;
  pointedNow = null;
  if (!was) return;
  // Without a canvas just now (it hands its port over as it renders again), the next one told takes it off: the page
  // keeps an option pointed at until it is told.
  if (sink) sink.clear(pointedId(was.id), was.n);
  else unclearedPointed = was;
}
let unclearedPointed: { id: string; n: number } | null = null;
