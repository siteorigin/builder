import { ROUTE_CSS_PREFIX } from '@generator/index';

/**
 * Every route's own stylesheet of a generated website, joined in path order (#5314): where the rules of a page's
 * elements and placements are, whichever page holds them. site.css keeps the shared header's and footer's.
 */
export function routeCss(files: Map<string, string>): string {
  return [...files]
    .filter(([path]) => path.startsWith(ROUTE_CSS_PREFIX))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, css]) => css)
    .join('\n');
}
