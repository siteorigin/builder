/**
 * Which shop the editor's preview shows on a site with shop components and no store to read (#6474): the editor's
 * sample products (`samples`, the default), or what the website shows its visitors without a store (`visitors`): each
 * placement's own words and pictures for no store, and the shop unavailable. The choice is the running preview's alone:
 * never saved in the project, never in its files, and back to samples when the project opens again.
 */
import { GEN_ROOT } from './component-paths';
import { isShopifyConnection } from './shopify/connection';
import type { ComponentDefinition, ProjectState } from './types';

export type ShopView = 'samples' | 'visitors';

export const isShopView = (v: unknown): v is ShopView => v === 'samples' || v === 'visitors';

/**
 * The shop runtime's connection module (generator/commerce: SHOP_CONNECTION_FILE in RUNTIME_DIR). The website's copy has
 * no samples; the editor's has them. Visitors' view serves the website's copy to the editor's pages.
 */
export const SHOP_CONNECTION_PATH = `${GEN_ROOT}/runtime/shop-connection.js`;

/** A module path that names one of the runtime's files, however the path leads to it. */
const NAMES_SHOP = /['"`][^'"`\n]*\/(?:shop\.svelte\.js|Shop[A-Z][A-Za-z]*\.svelte)['"`]/;

/** Whether a code component is a shop component: its code names the shop runtime. */
export const showsShop = (def: ComponentDefinition): boolean =>
  def.kind === 'code' && typeof def.source === 'string' && NAMES_SHOP.test(def.source);

/** Whether the site has a shop component (see showsShop). */
export const usesShop = (state: ProjectState): boolean => Object.values(state.components).some(showsShop);

/** Whether the preview can show the site as its visitors see it without a store: it has a shop and no store to read. */
export const offersVisitorShop = (state: ProjectState): boolean => usesShop(state) && !isShopifyConnection(state.site.shopify);
