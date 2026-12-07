/**
 * A theme section's words over a picture its overlay darkens (#4089). A Centered hero paints its words in the theme's
 * colours for its tone, whatever is behind them: on a light tone, the theme's text colour, which is dark in a light
 * palette, and its muted grey, faint over a dark picture in any. A darkening overlay is chosen so light words read over
 * the picture, so a placement whose picture is darkened where its words sit (darkensPicture) at every screen size, on
 * a light tone (Default or Soft background), renders with the hero's Dark tone: the theme's own colours for a dark
 * ground, for its heading, copy, eyebrow, note and buttons. Nothing is stored: the placement keeps its tone, which
 * shows again once the overlay or the picture goes.
 *
 * Only a section whose words are all its own takes it. A Section shows what is placed in it, which may paint a light
 * surface of its own (a white card) whose words take the Section's colour: they would turn light on it. The contrast
 * check reads a Section's content over its picture, and says what to change there.
 *
 * The generator renders a placement's options from here, and the contrast check reads them from here, so Project
 * health measures what the site shows. An overlay that follows a site colour (Fade to the page background) is the
 * palette's to decide, light in one and dark in the other, so it leaves the tone alone, as does a lightening one.
 */
import type { AssetRecord, ComponentDefinition, InstanceNode, ProjectState, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES, parseStyleScopeKey } from '@shared/types';
import { cascadeStyles, scrimStops, scrimVars } from '@shared/styles';
import { scrimColor } from '@shared/scrim-color';
import { selectedVariants } from '@shared/variants';
import { parseColor, type Rgba } from '@shared/color';
import { relativeLuminance } from '@shared/contrast';
import { hasDarkPalette, resolvedCss } from '@shared/color-scheme';
import { effectiveTokens } from '@engine/effective-tokens';
import { paintsPicture } from './background';

/** The photo sections (CODE_PHOTO_SECTIONS in shared/styles.ts) whose words are all their own: no slot for content. */
const OWN_WORDS: readonly string[] = ['hero.centered'];
/** The axis their tone is on, its option for a dark ground, and the light tones that one stands in for. */
const TONE_AXIS = 'tone';
const DARK_TONE = 'inverse';
const LIGHT_TONES: readonly string[] = ['default', 'muted'];

/** The lightest an overlay's colours are when it darkens a picture: #333333. */
const DARKEST = relativeLuminance({ r: 0x33, g: 0x33, b: 0x33 });
/** How opaque an overlay that darkens a picture is, at least, where the hero's words sit. */
const MIN_COVER = 0.4;
/** How light the colour of words on a dark ground is, at least, in every palette, for the Dark tone to stand in. */
const LIGHT_WORDS = 0.4;

/**
 * Whether an overlay darkens the picture under a Centered hero's words, whatever the palette: written in colours of its
 * own (none a site colour's variable), every one of them dark, and at least 40% opaque wherever the words may sit. The
 * words sit across the middle from top to bottom, whatever the layout, so a gradient that runs top to bottom is read
 * there; across the section, or out from a point, they may sit anywhere along it, so it is read at its faintest.
 * Darken, Darken strongly and Darken toward the bottom do; Darken from the left, clear at the right, doesn't.
 */
export function darkensPicture(scrim: string): boolean {
  if (scrimVars(scrim).length) return false;
  const read = scrimStops(scrim);
  // Each colour as it paints, a color-mix() of colours of its own worked out (none follows a site colour here).
  const stops = read?.stops.map((s) => ({ color: scrimColor(s.color, []), at: s.at }));
  if (!read || !stops?.length || stops.some((s) => s.color === null)) return false;
  const colors = stops as Array<{ color: Rgba; at: string[] }>;
  if (!colors.every(({ color: c }) => c.a === 0 || relativeLuminance(c) <= DARKEST)) return false;
  const marks = read.kind === 'color' ? null : placed(colors);
  // Top to bottom, across the middle. Any other way, the faintest the section shows: along the line from its start to
  // its end (a radial one's last colour carries on past it), or, with a stop placed in pixels, any stop's.
  const cover = !marks
    ? Math.min(...colors.map((s) => s.color.a))
    : read.kind === 'linear' && upright(read.lead)
      ? alphaAt(marks, 0.5)
      : Math.min(
          alphaAt(marks, 0),
          alphaAt(marks, 1),
          ...(read.kind === 'radial' ? [marks[marks.length - 1].a] : []),
          ...marks.filter((m) => m.at >= 0 && m.at <= 1).map((m) => m.a)
        );
  // The tolerance is for the sums: Darken toward the bottom is 40% in the middle, which adds up to a hair under it.
  return cover >= MIN_COVER - 1e-9;
}

/** Whether a linear gradient runs top to bottom, or bottom to top: no direction, or one of those, or an angle that is. */
function upright(lead: string | null): boolean {
  if (lead === null || /^to (bottom|top)$/i.test(lead)) return true;
  const m = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(deg|grad|rad|turn)$/i.exec(lead);
  const turns = m ? parseFloat(m[1]) / { deg: 360, grad: 400, rad: 2 * Math.PI, turn: 1 }[m[2].toLowerCase() as 'deg'] : NaN;
  return Math.abs(turns * 2 - Math.round(turns * 2)) < 1e-4;
}

/**
 * A gradient's stops placed along its line (0 its start, 1 its end), as CSS places them: the first at the start and the
 * last at the end unless placed, none before one earlier, and those left out spread evenly between their neighbours.
 * Null when a stop is placed in pixels, whose place in the section depends on its size.
 */
function placed(stops: Array<{ color: Rgba; at: string[] }>): Array<{ a: number; at: number }> | null {
  const marks: Array<{ a: number; at: number | undefined }> = [];
  for (const { color, at } of stops) {
    if (at.some((x) => x !== '0' && !x.endsWith('%'))) return null;
    if (!at.length) marks.push({ a: color.a, at: undefined });
    for (const x of at) marks.push({ a: color.a, at: x === '0' ? 0 : parseFloat(x) / 100 });
  }
  marks[0].at ??= 0;
  marks[marks.length - 1].at ??= 1;
  let most = -Infinity;
  for (const m of marks) if (m.at !== undefined) m.at = most = Math.max(most, m.at);
  for (let i = 1; i < marks.length; i++) {
    if (marks[i].at !== undefined) continue;
    let j = i;
    while (marks[j].at === undefined) j++;
    const from = marks[i - 1].at!;
    for (let k = i; k < j; k++) marks[k].at = from + ((marks[j].at! - from) * (k - i + 1)) / (j - i + 1);
  }
  return marks as Array<{ a: number; at: number }>;
}

/** How opaque placed stops paint at a place along the line. */
function alphaAt(marks: Array<{ a: number; at: number }>, t: number): number {
  if (t <= marks[0].at) return marks[0].a;
  for (let i = 1; i < marks.length; i++) {
    const [a, b] = [marks[i - 1], marks[i]];
    if (t <= b.at) return b.at === a.at ? b.a : a.a + ((b.a - a.a) * (t - a.at)) / (b.at - a.at);
  }
  return marks[marks.length - 1].a;
}

/**
 * Whether a definition is a Centered hero's release, or a copy of it (Make unique) whose code is still the release's: a
 * copy keeps its placements' pictures and choices. A copy whose code was changed may paint surfaces of its own behind
 * the words, and a project component that only shares the release's ID is one of its own.
 */
function heroCode(
  state: ProjectState,
  def: Pick<ComponentDefinition, 'kind' | 'owner' | 'componentId' | 'provenance' | 'source'>
): boolean {
  if (def.kind !== 'code') return false;
  if (def.owner === 'theme') return OWN_WORDS.includes(def.componentId ?? '');
  const from = def.provenance;
  if (!from?.pack || !from.forkedFrom || !OWN_WORDS.includes(from.componentId ?? '')) return false;
  return Object.values(state.components).some(
    (d) =>
      d.owner === 'theme' &&
      d.kind === 'code' &&
      d.componentId === from.componentId &&
      d.provenance?.pack === from.pack &&
      d.source === def.source
  );
}

/** Whether a background image value shows a picture under an overlay that darkens it. */
function darkened(v: StyleValue | undefined, assets: Record<string, AssetRecord>): boolean {
  if (!v || typeof v !== 'object' || !paintsPicture(v, assets)) return false;
  const scrim = (v as { scrim?: unknown }).scrim;
  return typeof scrim === 'string' && darkensPicture(scrim);
}

/**
 * The options a placement renders with: its own, except that a Centered hero's light tone is its Dark one while the
 * picture behind it is darkened at every screen size (see the top). Its own options, as they are, otherwise.
 */
export function photoVariants(
  state: ProjectState,
  def: Pick<ComponentDefinition, 'kind' | 'owner' | 'componentId' | 'provenance' | 'source' | 'variantAxes'>,
  node: Pick<InstanceNode, 'variants' | 'overrides'>
): InstanceNode['variants'] {
  if (!heroCode(state, def)) return node.variants;
  const axis = def.variantAxes && Object.hasOwn(def.variantAxes, TONE_AXIS) ? def.variantAxes[TONE_AXIS] : undefined;
  if (!axis || !Object.hasOwn(axis.options, DARK_TONE)) return node.variants;
  const tone = selectedVariants(def, node.variants)[TONE_AXIS];
  if (typeof tone !== 'string' || !LIGHT_TONES.includes(tone)) return node.variants;
  const root = node.overrides && Object.hasOwn(node.overrides, 'root') ? node.overrides.root : undefined;
  if (!root) return node.variants;
  const assets = state.assets.assets;
  // A picture set for a width of the section's container, or for a state, shows in place of the size's there: it has
  // to be darkened too.
  for (const [key, props] of Object.entries(root)) {
    const scope = parseStyleScopeKey(key);
    const ranged = !scope || scope.state !== undefined || (CONTAINER_SCOPES as readonly string[]).includes(scope.scope);
    if (ranged && props && typeof props === 'object' && Object.hasOwn(props, 'backgroundImage') && !darkened(props.backgroundImage, assets))
      return node.variants;
  }
  const sizes = cascadeStyles([{ styles: root, strength: 1 }]);
  if (!(['phone', 'tablet', 'desktop'] as const).every((size) => darkened(sizes[size]?.backgroundImage, assets))) return node.variants;
  // Only where the Dark tone's words are light, in every palette visitors see.
  const schemes = hasDarkPalette(state.tokens) ? (['light', 'dark'] as const) : (['light'] as const);
  const light = schemes.every((scheme) => {
    const css = resolvedCss(effectiveTokens(state, scheme), 'color.on-inverse');
    const c = css ? parseColor(css) : null;
    return !!c && c.a >= 1 && relativeLuminance(c) >= LIGHT_WORDS;
  });
  return light ? { ...(node.variants ?? {}), [TONE_AXIS]: DARK_TONE } : node.variants;
}
