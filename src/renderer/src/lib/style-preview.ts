/**
 * A style chosen in the Inspector, shown on the canvas the moment it is chosen rather than once its save has been
 * generated, written and published (a second or more on a large project). An editing aid only: the page is told the
 * declarations the saved stylesheet will give the part, it shows them over the part until the page has the save, and
 * then lets them go as soon as the page shows the same without them (see `stylePreview` in the preview bridge). The
 * project, the save and History are untouched: the main process stays the only source of what the page shows.
 *
 * Shown only where the declarations are known to be what the generator will write and to win where they land: a
 * resting style of a code placement's declared part, at All sizes or the size the canvas shows, for a property whose
 * CSS is exactly `styleToCss` and that nothing else in the placement's rules for that part outranks at that width. Any
 * other change shows when its save does, as before. Plain functions, tested without a renderer.
 */
import type { ElementRef, OwnerRef, ProjectState, ResponsiveStyles, StyleScope, StyleState, StyleValue } from '@shared/types';
import { isContainerScope, parseStyleScopeKey } from '@shared/types';
import {
  canonicalStyleValue,
  isStylePropRef,
  STYLE_PROP_MAP,
  styleFallbackCss,
  styleReducedMotionCss,
  styleToCss,
  validateStyleValue,
  wideOnlyStyle
} from '@shared/styles';
import { normalizeColorText } from '@shared/color-names';
import { codeImportantProps, codeTakesOverrides } from '@engine/tree';
import { designCalled } from '@generator/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { repeatedPartList } from '@shared/item-styles';
import { treeFor } from '@shared/model';

/**
 * The properties shown before their save: colour and type, whose CSS is plain declarations that follow the site's
 * variables. A family is left out (a font the page does not use yet has no face on it until the save adds one), and so
 * is anything the generator writes with more than its declarations (backgrounds, layout, visibility, motion, sizes).
 */
export const PREVIEW_PROPS: ReadonlySet<string> = new Set([
  'color',
  'opacity',
  'textStyle',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'textTransform',
  'lineHeight',
  'letterSpacing',
  'textAlign'
]);

/** The most declarations one preview carries (a text style writes six). */
export const MAX_PREVIEW_DECLS = 12;

export interface StylePick {
  state: ProjectState;
  owner: OwnerRef;
  /** The code placement. */
  nodeId: string;
  /** Its declared part being styled (never its root: the root is reached through the placement's own class). */
  partId: string;
  scope: StyleScope;
  /** A hover, focus or pressed style: never shown before its save. */
  inState?: StyleState;
  property: string;
  value: StyleValue | null;
  /** The size the canvas shows (its width's: phone, tablet or desktop). */
  size: 'phone' | 'tablet' | 'desktop';
}

/** A declaration's property and value, split as `styleToCss` writes it ("color: var(--so-color-accent)"). */
function split(decl: string): [string, string] | null {
  const i = decl.indexOf(':');
  if (i <= 0) return null;
  const prop = decl.slice(0, i).trim();
  const value = decl.slice(i + 1).trim();
  return /^[a-z-]+$/.test(prop) && value ? [prop, value] : null;
}

/** The CSS properties a stored style writes, or null when it could write anything (custom CSS). */
function writes(property: string, value: unknown): Set<string> | null {
  if (property === 'customCss') return null;
  const out = new Set<string>();
  for (const d of styleToCss(property, value as StyleValue)) {
    const s = split(d);
    if (s) out.add(s[0]);
  }
  return out;
}

/**
 * The declarations the saved stylesheet will give the part for this pick, as [property, value] pairs, when they can be
 * shown now; null when the pick must wait for its save to show.
 */
export function stylePreviewDecls(p: StylePick): Array<[string, string]> | null {
  if (p.inState || p.value === null || !PREVIEW_PROPS.has(p.property) || !Object.hasOwn(STYLE_PROP_MAP, p.property)) return null;
  // All sizes, or the size the canvas shows; a container width depends on the box the part sits in.
  if (isContainerScope(p.scope) || (p.scope !== 'base' && p.scope !== p.size)) return null;
  const node = treeFor(p.state, p.owner)?.nodes[p.nodeId];
  if (node?.kind !== 'instance') return null;
  const def = Object.hasOwn(p.state.components, node.definitionId) ? p.state.components[node.definitionId] : undefined;
  if (def?.kind !== 'code' || p.partId === 'root' || !Object.hasOwn(def.parts, p.partId) || !codeTakesOverrides(def)) return null;
  // A design converted to code styles the design's parts as the design did (see the generator's stylesCode).
  if (designCalled(p.state, def)) return null;
  // One rule for every item of a repeated part, which an item's own styles outrank: left to the save.
  if (repeatedPartList(def, p.partId) || node.itemOverrides?.[p.partId]) return null;
  // The value as the save will store it (see nodeSetStyle): a hex colour with its #, a link token first.
  let value = p.value;
  if (isStylePropRef(value)) return null;
  if (STYLE_PROP_MAP[p.property].kind === 'color' && typeof value === 'string') value = normalizeColorText(value);
  if (validateStyleValue(p.property, value)) return null;
  if (typeof value === 'object') {
    value = canonicalStyleValue(value);
    const token = value && typeof value === 'object' && 'token' in value ? value.token : undefined;
    if (token !== undefined && !effectiveTokens(p.state).some((t) => t.id === token)) return null;
  }
  // Nothing the generator writes beside the declarations themselves.
  if (
    wideOnlyStyle(p.property, value, true) ||
    styleFallbackCss(p.property, value).length ||
    styleReducedMotionCss(p.property, value).length
  )
    return null;
  const decls = styleToCss(p.property, value).map(split);
  if (!decls.length || decls.length > MAX_PREVIEW_DECLS || decls.some((d) => !d)) return null;
  const pairs = decls as Array<[string, string]>;
  const mine = new Set(pairs.map(([k]) => k));
  // A value the component's own code marks important beats the placement's style, saved or shown: written out, as a
  // shorthand of type (font), or as a Svelte style directive.
  const important = new Set(codeImportantProps(def));
  for (const m of (def.source ?? '').matchAll(/\bstyle:([a-z-]+)(?:\|[a-z|]*)?\|important\b/g)) important.add(m[1]);
  if (important.has('font') && [...mine].some((k) => k.startsWith('font-') || k === 'line-height')) return null;
  if ([...important].some((k) => mine.has(k))) return null;
  // Nothing else in the placement's rules for this part writes the same CSS where the canvas is: another property of the
  // same size (a size after a text style), the shown size's own value over All sizes, a container width's, a state's
  // (hover, pressed: those rules are as strong and come later, so the shown pick could cover them), or custom CSS.
  const layer: ResponsiveStyles = node.overrides?.[p.partId] ?? {};
  for (const [key, props] of Object.entries(layer)) {
    const at = parseStyleScopeKey(key);
    if (!at || !props || typeof props !== 'object') continue;
    const active = at.scope === 'base' || at.scope === p.size || isContainerScope(at.scope);
    if (!active) continue;
    for (const [k, v] of Object.entries(props)) {
      if (!at.state && at.scope === p.scope && k === p.property) continue;
      const theirs = writes(k, v);
      if (!theirs || [...theirs].some((c) => mine.has(c))) return null;
    }
  }
  return pairs;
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

/** What the canvas does with a preview: show it on the part (false when it cannot now), hand it to a save, or end it. */
export interface StylePreviewSink {
  show(id: string, seq: number, ref: ElementRef, decls: Array<[string, string]>, media: string): boolean;
  handoff(id: string, seq: number, revision: number): void;
  clear(id: string, seq: number): void;
}

/** Set while a canvas is shown and ready for its page to be told (see Canvas). Not React state: nothing renders for it. */
let sink: StylePreviewSink | null = null;
export function setStylePreviewSink(s: StylePreviewSink | null): void {
  sink = s;
}

let seq = 0;
/**
 * The pick each control shows now, by its id, until its save is answered: the pick's number, its part, and the CSS
 * properties it writes there.
 */
const shownNow = new Map<string, { n: number; part: string; props: Set<string> }>();
const partOf = (ref: ElementRef) => `${ref.owner.kind}:${ref.owner.id}/${ref.instancePath.join('/')}/${ref.partId}`;

/** Take a control's pick off the canvas, if it shows one: a save of it that cannot be shown early is on its way. */
export function endPick(id: string): void {
  const now = shownNow.get(id);
  if (!now) return;
  shownNow.delete(id);
  sink?.clear(id, now.n);
}

/** Hand pick `n` of control `id` over to `saved` as it settles (see previewPick). */
function handOver(id: string, n: number, saved: unknown): void {
  const done = () => {
    if (shownNow.get(id)?.n === n) shownNow.delete(id);
  };
  void Promise.resolve(saved).then(
    (r) => {
      done();
      const res = r as { ok?: boolean; revision?: number } | null | undefined;
      if (res && res.ok && typeof res.revision === 'number') sink?.handoff(id, n, res.revision);
      else sink?.clear(id, n);
    },
    () => {
      done();
      sink?.clear(id, n);
    }
  );
}

/**
 * Hand whatever control `id` shows now over to `saved`: a colour step shown as it was picked, whose save went out
 * ahead of another edit (see pick-gate), and is that step's.
 */
export function handOverShown(id: string, saved: unknown): void {
  const now = shownNow.get(id);
  if (now) handOver(id, now.n, saved);
}

/**
 * Show a pick on the canvas now, keyed by `id` (one control of one part: a later pick there takes its place), while the
 * page's width matches `media` (the size the pick was judged at: the page shows nothing early at another). What it
 * returns takes the pick's save, and hands the pick over to it as it settles: to the revision it made, or ends the pick
 * when the save was refused or failed. Null when nothing is shown.
 */
export function previewPick(
  id: string,
  ref: ElementRef | null,
  decls: Array<[string, string]> | null,
  media: string
): ((saved: unknown) => void) | null {
  const s = sink;
  if (!s || !ref || !decls) return null;
  // Another control's pick of the same part still on its way to the project, writing the same CSS: which of the two
  // the stylesheet writes last is the generator's to say, so this one waits for its save.
  const part = partOf(ref);
  const props = new Set(decls.map(([k]) => k));
  for (const [other, o] of shownNow) {
    if (other !== id && o.part === part && [...o.props].some((k) => props.has(k))) {
      endPick(id);
      return null;
    }
  }
  const n = ++seq;
  if (!s.show(id, n, ref, decls, media)) {
    endPick(id);
    return null;
  }
  shownNow.set(id, { n, part, props });
  return (saved) => handOver(id, n, saved);
}
