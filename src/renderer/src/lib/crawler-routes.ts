/**
 * The website's pages as Site settings' closed paths are matched against them (#4552): every page and entry the
 * website publishes, every archive page of its collections, and a connected store's pages, each once, with whether it asks search engines not to
 * list it (its own setting, or the whole site's, as the site's visibility has it).
 */
import type { ProjectState } from '@shared/types';
import { CATALOGUE_STAND_IN, type CrawlerRoute } from '@shared/crawler-path-rules';
import { archivePages } from '@shared/archives';
import { routeUrl } from '@shared/routes';
import { siteNoindex } from '@shared/seo';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { publishedState } from '@engine/published-state';
import { readableState } from '@engine/readable-state';
import { isShopifyConnection } from '@shared/shopify/connection';
import { CATALOGUE_FOLDERS, STOREFRONT_PAGES } from '@shared/storefront/routes';

const byState = new WeakMap<ProjectState, CrawlerRoute[]>();

export function crawlerRoutes(state: ProjectState): CrawlerRoute[] {
  const known = byState.get(state);
  if (known) return known;
  const hidden = siteNoindex(state.site);
  const out = new Map<string, CrawlerRoute>();
  // A store's page added where the author has one of their own leaves that page as it is: the author's stands.
  const add = (route: string, title: string, noindex: boolean, generated = false) => {
    const key = routeUrl(route);
    const had = out.get(key);
    if (!had) out.set(key, { route, title, noindex: noindex || hidden });
    else if (noindex && !generated) had.noindex = true;
  };
  for (const meta of createSeoResolver(state).published()) add(meta.route, meta.socialTitle || meta.title, meta.noindex);
  try {
    // Read as the SEO view reads them: a record too damaged to work out its archives never hides the rest.
    for (const archive of archivePages(publishedState(readableState(state)))) {
      const meta = archiveMetadata(state, archive);
      add(archive.route, meta.socialTitle || meta.title, meta.noindex);
    }
  } catch {
    // Pages and entries are listed still.
  }
  // A connected store's own pages, where no page of the author's stands in their place, and one address standing for
  // each kind of catalogue page, whose handles only the store knows: a rule closing the folder still counts them.
  if (isShopifyConnection(state.site.shopify)) {
    add(STOREFRONT_PAGES.shop, 'Shop', false, true);
    add(STOREFRONT_PAGES.cart, 'Cart', true, true);
    add(STOREFRONT_PAGES.search, 'Search', true, true);
    add(`/${CATALOGUE_FOLDERS.product}/${CATALOGUE_STAND_IN}/`, 'products', false, true);
    add(`/${CATALOGUE_FOLDERS.collection}/${CATALOGUE_STAND_IN}/`, 'collections', false, true);
  }
  const routes = [...out.values()].sort((a, b) => (a.route < b.route ? -1 : a.route > b.route ? 1 : 0));
  byState.set(state, routes);
  return routes;
}
