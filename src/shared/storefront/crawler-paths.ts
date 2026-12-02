/**
 * The paths a site's robots.txt closes to every crawler, matched as crawlers match them, so the storefront's sitemap
 * (pages.ts) leaves out what the author closed. src/shared/crawler-policy.ts uses the same function for every other page.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/storefront/), beside the Shopify library it imports.
 */

/**
 * Whether a checked path pattern matches an address of the website (its path from the site's root, percent-encoded as
 * browsers send it), as RFC 9309 matches: from the start of the address, "*" standing for any characters, and a "$"
 * at the end for the end of the address.
 */
export function crawlerPathMatches(pattern: string, address: string): boolean {
  const anchored = pattern.endsWith('$');
  const p = anchored ? pattern.slice(0, -1) : pattern;
  // Greedy wildcard matching that backs up only to the last "*", so a pattern of many stars stays linear in practice
  // and never backtracks the way a regular expression would.
  let i = 0;
  let j = 0;
  let star = -1;
  let from = 0;
  while (j < address.length) {
    if (i === p.length && !anchored) return true;
    if (i < p.length && p[i] === '*') {
      star = i++;
      from = j;
    } else if (i < p.length && p[i] === address[j]) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++from;
    } else return false;
  }
  while (i < p.length && p[i] === '*') i++;
  return i === p.length;
}
