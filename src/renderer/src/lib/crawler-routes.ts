/**
 * The website's pages as Site settings' closed paths are matched against them (#4552): every page and entry the
 * website publishes, and every archive page of its collections, each once, with whether it asks search engines not to
 * list it (its own setting, or the whole site's, as the site's visibility has it).
 */
import type { ProjectState } from '@shared/types';
import type { CrawlerRoute } from '@shared/crawler-path-rules';
import { archivePages } from '@shared/archives';
import { routeUrl } from '@shared/routes';
import { siteNoindex } from '@shared/seo';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { publishedState } from '@engine/published-state';
import { readableState } from '@engine/readable-state';

const byState = new WeakMap<ProjectState, CrawlerRoute[]>();

export function crawlerRoutes(state: ProjectState): CrawlerRoute[] {
  const known = byState.get(state);
  if (known) return known;
  const hidden = siteNoindex(state.site);
  const out = new Map<string, CrawlerRoute>();
  const add = (route: string, title: string, noindex: boolean) => {
    const key = routeUrl(route);
    const had = out.get(key);
    if (!had) out.set(key, { route, title, noindex: noindex || hidden });
    else if (noindex) had.noindex = true;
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
  const routes = [...out.values()].sort((a, b) => (a.route < b.route ? -1 : a.route > b.route ? 1 : 0));
  byState.set(state, routes);
  return routes;
}
