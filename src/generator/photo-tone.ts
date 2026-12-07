/**
 * A theme section's words over a picture its overlay darkens (#4089). A Centered hero paints its words in the theme's
 * colours for its tone, whatever is behind them: on a light tone, the theme's text colour, which is dark in a light
 * palette, and its muted grey, faint over a dark picture in any. A darkening overlay is chosen so light words read over
 * the picture, so a placement whose picture is darkened at every screen size, on a light tone (Default or Soft
 * background), renders with the hero's Dark tone: the theme's own colours for a dark ground, for its heading, copy,
 * eyebrow, note and buttons. Nothing is stored: the placement keeps its tone, which shows again once the overlay or the
 * picture goes.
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
import { cascadeStyles, scrimColors, scrimVars } from '@shared/styles';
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
/** How opaque the strongest part of an overlay that darkens a picture is, at least. */
const MIN_COVER = 0.4;
/** How light the colour of words on a dark ground is, at least, in every palette, for the Dark tone to stand in. */
const LIGHT_WORDS = 0.4;

/**
 * Whether an overlay darkens the picture under it, whatever the palette: written in colours of its own (none a site
 * colour's variable), every one of them dark, the strongest at least 40% opaque. The darkening presets (Darken, Darken
 * strongly, Darken toward the bottom, Darken from the left) all do.
 */
export function darkensPicture(scrim: string): boolean {
  if (scrimVars(scrim).length) return false;
  // Each colour as it paints, a color-mix() of colours of its own worked out (none follows a site colour here).
  const colors = scrimColors(scrim)?.map((c) => scrimColor(c, []));
  if (!colors?.length || colors.some((c) => c === null)) return false;
  const read = colors as Rgba[];
  return read.every((c) => c.a === 0 || relativeLuminance(c) <= DARKEST) && Math.max(...read.map((c) => c.a)) >= MIN_COVER;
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
  def: Pick<ComponentDefinition, 'kind' | 'componentId' | 'provenance' | 'variantAxes'>,
  node: Pick<InstanceNode, 'variants' | 'overrides'>
): InstanceNode['variants'] {
  // The release, or a copy made of it (Make unique), which keeps its placements' pictures and choices.
  const own = [def.componentId, def.provenance?.componentId].some((id) => OWN_WORDS.includes(id ?? ''));
  if (def.kind !== 'code' || !own) return node.variants;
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
