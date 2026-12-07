/**
 * The shared header's logo size (#576) only means something once the header shows a logo, so its Content leaves the
 * choice out until a logo is chosen. Clearing the logo keeps the size it was given, ready for the next one.
 *
 * Beside the site name, Foundation's header shows its logo decorative (#4081): the name announces the brand once, and
 * the logo's description is never read, so nothing asks for one there.
 */
import { rendersAsShipped } from '@engine/shipped-copy';
import { isBinding, type ComponentDefinition, type ProjectState } from './types';

/** The header property that holds the logo's size. */
export const LOGO_SIZE_PROP = 'logoSize';

/** A header design with a logo and a size for it: the shared header, or a copy of it made unique. */
function sizesLogo(def: ComponentDefinition): boolean {
  if (def.componentId !== 'shell.header' && def.provenance?.componentId !== 'shell.header') return false;
  return def.properties.logo?.type === 'image' && def.properties[LOGO_SIZE_PROP]?.type === 'enum';
}

/** Whether a logo value as the header holds it shows a picture: one the library has, as an image. */
function showsPicture(state: ProjectState, logo: unknown): boolean {
  const assetId = logo && typeof logo === 'object' ? (logo as { assetId?: unknown }).assetId : undefined;
  return typeof assetId === 'string' && Object.hasOwn(state.assets.assets, assetId) && state.assets.assets[assetId].kind === 'image';
}

/** The properties a header placement leaves out of its Content: the logo's size while it shows no logo. */
export function headerHiddenProps(state: ProjectState, def: ComponentDefinition | undefined, props: Record<string, unknown>): string[] {
  if (!def || !sizesLogo(def)) return [];
  const logo = (Object.hasOwn(props, 'logo') ? props.logo : undefined) ?? def.properties.logo.default;
  // A logo bound to data or to the design around it is known only where the header renders, so its size stays.
  if (isBinding(logo)) return [];
  return showsPicture(state, logo) ? [] : [LOGO_SIZE_PROP];
}

/** A placement's setting as its code is given it: its own value, or else its default. */
const given = (def: ComponentDefinition, props: Record<string, unknown>, key: string): unknown =>
  (Object.hasOwn(props, key) ? props[key] : undefined) ?? def.properties[key]?.default;

/** Said in the logo's card in place of its description while the site name shows beside it (logoUndescribed). */
const LOGO_BESIDE_NAME_NOTE =
  'Screen readers skip the logo beside the site name, which already names the link, so it needs no description. Shown alone, it needs one.';

/**
 * Whether a header placement shows the site name beside any logo it is given, where Foundation's header shows the
 * logo decorative (#4081; tests/unit/foundation-html.test.ts holds the release to that). Only for the header exactly as
 * Foundation ships it (rendersAsShipped): a copy made unique decides in its own code what it does with its logo. Each
 * setting is read as the code is given it, its own value or else its default; one bound to data or state is known only
 * where the header renders, so the name is not taken to show.
 */
function namesBesideLogo(def: ComponentDefinition | undefined, props: Record<string, unknown>): def is ComponentDefinition {
  if (!def || def.componentId !== 'shell.header' || def.properties.logo?.type !== 'image' || !rendersAsShipped(def)) return false;
  const name = given(def, props, 'siteName');
  return given(def, props, 'showSiteName') === true && typeof name === 'string' && !!name.trim();
}

/**
 * Whether a header placement shows its logo beside the site name (namesBesideLogo), so its description is never read.
 * A logo with no picture (removed, or one the library no longer has as an image) sits beside nothing.
 */
export function headerLogoBesideName(state: ProjectState, def: ComponentDefinition | undefined, props: Record<string, unknown>): boolean {
  return namesBesideLogo(def, props) && showsPicture(state, given(def, props, 'logo'));
}

/**
 * For a placement's field `prop`, why a picture in it needs no description: the header's logo beside the site name
 * (namesBesideLogo). Said by the Inspector's image card while it shows a picture, and with any picture chosen there;
 * undefined for every other field.
 */
export function logoUndescribed(def: ComponentDefinition | undefined, props: Record<string, unknown>, prop: string): string | undefined {
  return prop === 'logo' && namesBesideLogo(def, props) ? LOGO_BESIDE_NAME_NOTE : undefined;
}
