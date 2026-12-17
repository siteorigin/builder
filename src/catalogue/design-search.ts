/**
 * Browse themes and New project search the same releases they can start a project from. Only keys cross back
 * to the editor. Each gallery still applies its own kind, theme, refused starters and chosen display order.
 */
import type { CatalogueKit, CatalogueOffers } from './catalogue-index';
import { SITE_TYPES, type SiteKit, type SiteType } from './content';
import { designKey } from './design-priority';
import type { ThemePack } from './pack';
import { fold, type DesignMatches, type DesignSearchScope, type ThemeCatalogueView } from './theme-catalogue';
import { projectThemeChoices, type ProjectThemeChoice } from './theme-choices';

/**
 * Search the releases the gallery shows. A saved catalogue and On this computer both prefer installed copies
 * over updates, even when only the renderer has learned that the connection dropped. Only the former also
 * shows themes the author hasn't downloaded yet.
 */
export function searchProjectDesigns(
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  query: string,
  typeLabels: readonly string[],
  scope: DesignSearchScope,
  held?: string
): Promise<DesignMatches> {
  const pinned = scope === 'all' ? (held ? [held] : []) : installed.map((t) => t.id);
  const { choices } = projectThemeChoices(view, installed, false, new Set(pinned));
  return searchDesigns(scope === 'installed' ? choices.filter((c) => c.kind === 'installed') : choices, query, typeLabels);
}

interface IndexedKit {
  id: string;
  name: string;
  tags: string;
  types: readonly SiteType[];
  about: string;
}

/** Search the words in the listing. An installed kit's collection settings aren't validated until site creation. */
function indexKit(kit: SiteKit | CatalogueKit): IndexedKit {
  const about = [kit.description, ...kit.pages.map((p) => p.title)];
  for (const c of kit.collections ?? []) {
    const details = 'settings' in c ? c.settings : c;
    about.push(c.key);
    if (typeof details?.name === 'string') about.push(details.name);
    if (typeof details?.kind === 'string') about.push(details.kind);
  }
  if (('shopSamples' in kit && kit.shopSamples) || ('hasShop' in kit && kit.hasShop)) about.push('shop');
  return {
    id: kit.id,
    name: fold(kit.name),
    tags: fold((kit.tags ?? []).join(' ')),
    types: kit.siteTypes ?? [],
    about: fold(about.join(' '))
  };
}

// Catalogue views rebuild their entries, but share the verified release's offers. Replacing a release, even
// with a new copy of the same version, replaces the object. Nothing holds old releases or their indexes alive.
const releases = new WeakMap<CatalogueOffers | ThemePack, { styles: string; kits: IndexedKit[] }>();

function indexed(choice: ProjectThemeChoice) {
  const release = choice.kind === 'available' ? choice.release.offers : choice.theme;
  let result = releases.get(release);
  if (!result) {
    const words = (release.fonts ?? []).map((f) => (typeof f === 'string' ? f : f.name));
    for (const v of release.styleVariations ?? []) {
      words.push(v.name, v.description ?? '');
      if ('tags' in v && v.tags) words.push(...v.tags);
    }
    result = { styles: fold(words.join(' ')), kits: (release.siteKits ?? []).map(indexKit) };
    releases.set(release, result);
  }
  return result;
}

/**
 * Each word has to occur somewhere. The least specific match needed for any word determines the rank: the name,
 * the kit's own tags, the broad kind of site, the listing's words, then the theme.
 */
function rank(kit: IndexedKit, words: string[], labels: Map<SiteType, string>, theme: string): number {
  let result = 0;
  for (const word of words) {
    if (kit.name.includes(word)) continue;
    if (kit.tags.includes(word)) result = Math.max(result, 1);
    else if (kit.types.some((t) => labels.get(t)?.includes(word))) result = Math.max(result, 2);
    else if (kit.about.includes(word)) result = Math.max(result, 3);
    else if (theme.includes(word)) result = 4;
    else return -1;
  }
  return result;
}

/** Labels follow SITE_TYPES in the language of the editor. A changed language never needs a new index. */
export async function searchDesigns(
  choices: readonly ProjectThemeChoice[],
  query: string,
  typeLabels: readonly string[]
): Promise<DesignMatches> {
  const words = [...new Set(fold(query).split(' ').filter(Boolean))];
  const labels = new Map(SITE_TYPES.map((id, i) => [id, fold(id + ' ' + (typeLabels[i] ?? ''))]));
  const matches: DesignMatches = { ranked: [[], [], [], [], []], themes: [] };
  let until = performance.now() + 5;
  for (const choice of choices) {
    const { theme } = choice;
    const { styles, kits } = indexed(choice);
    // Theme tags can change independently of a release. Its general description often names several businesses
    // at once, so search it for kitless themes only. A café in that description shouldn't find the blog as well.
    const shared = fold([theme.name, ...(theme.tags ?? [])].join(' ')) + ' ' + styles;
    const about = fold(theme.description);
    if (words.every((w) => shared.includes(w) || about.includes(w))) matches.themes.push(theme.id);
    for (const kit of kits) {
      const r = rank(kit, words, labels, shared);
      if (r >= 0) matches.ranked[r].push(designKey(theme.id, kit.id));
    }
    // A first search of thousands of designs builds the index. Give the main process time for input and
    // higher priority picture requests between batches, without adding a round trip for a small catalogue.
    if (performance.now() >= until) {
      await new Promise((done) => setTimeout(done, 0));
      until = performance.now() + 5;
    }
  }
  return matches;
}
