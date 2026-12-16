/**
 * How the theme's sections are grouped on the Showcase pages. The gallery can draw its sketch from this
 * list without loading the code that builds a project and generates its Svelte files.
 */
import type { ComponentDefinition } from '@shared/types';
import { getTheme } from './index';

export type ShowcaseKind = 'heroes' | 'features' | 'content' | 'media' | 'proof' | 'pricing' | 'contact' | 'blog' | 'blocks';

/** The kind pages in the order the site lists them, each with its title and address. */
export const SHOWCASE_KINDS: ReadonlyArray<{ kind: ShowcaseKind; title: string; route: string }> = [
  { kind: 'heroes', title: 'Heroes', route: '/heroes/' },
  { kind: 'features', title: 'Features', route: '/features/' },
  { kind: 'content', title: 'Content', route: '/content/' },
  { kind: 'media', title: 'Media', route: '/media/' },
  { kind: 'proof', title: 'Proof', route: '/proof/' },
  { kind: 'pricing', title: 'Pricing', route: '/pricing/' },
  { kind: 'contact', title: 'Contact', route: '/contact/' },
  { kind: 'blog', title: 'Blog', route: '/blog/' },
  { kind: 'blocks', title: 'Blocks', route: '/blocks/' }
];

/** Home's sections, by kind: the one named when the theme ships it, else the first of that kind. */
const HOME: ReadonlyArray<[ShowcaseKind, string]> = [
  ['heroes', 'hero.split'],
  ['features', 'features.grid'],
  ['content', 'content.media'],
  ['proof', 'testimonials.grid'],
  ['contact', 'cta.banner']
];

export const hasFeed = (def: ComponentDefinition, feed?: string) =>
  Object.values(def.properties).some((p) => p.type === 'list' && !!p.feed && (feed === undefined || p.feed === feed));

/** The page of the showcase a theme component goes on, or null for the shared header and footer. */
export function showcaseKind(def: ComponentDefinition): ShowcaseKind | null {
  const id = def.componentId;
  const tags = new Set(def.tags);
  if (def.category === 'shell') return null;
  // What a store sells, beside its prices. The shop's blocks work inside its sections only, so they go with them.
  if (def.category === 'commerce') return 'pricing';
  // Blocks, and the layouts that hold them.
  if (def.insertAs === 'element') return 'blocks';
  if (def.category === 'layout' && Object.keys(def.slots ?? {}).length) return 'blocks';
  // Sections that list the site's posts, or read their own page.
  if (id.startsWith('blog.') || hasFeed(def)) return 'blog';
  if (id.startsWith('pricing.') || tags.has('pricing')) return 'pricing';
  if (id.startsWith('features.') || tags.has('features') || tags.has('steps')) return 'features';
  if (def.category === 'hero') return 'heroes';
  if (def.category === 'media') return 'media';
  if (def.category === 'social-proof') return 'proof';
  if (def.category === 'conversion') return 'contact';
  return 'content';
}

/**
 * The theme's components on each kind page, in the theme's order; a kind with none has no page.
 */
export function showcasePages(
  themeId: string
): Array<{ kind: ShowcaseKind; title: string; route: string; components: ComponentDefinition[] }> {
  const pages = new Map<ShowcaseKind, ComponentDefinition[]>();
  for (const def of getTheme(themeId).components) {
    const kind = showcaseKind(def);
    if (!kind) continue;
    const listed = pages.get(kind);
    if (listed) listed.push(def);
    else pages.set(kind, [def]);
  }
  return SHOWCASE_KINDS.flatMap((k) => {
    const components = pages.get(k.kind);
    return components ? [{ ...k, components }] : [];
  });
}

/** Home's sections from those same pages, in order. */
export function showcaseHome(pages: ReturnType<typeof showcasePages>): string[] {
  const out: string[] = [];
  for (const [kind, preferred] of HOME) {
    const sections = pages.find((p) => p.kind === kind)?.components.filter((c) => c.insertAs !== 'element') ?? [];
    const pick = sections.find((c) => c.componentId === preferred) ?? sections[0];
    if (pick) out.push(pick.componentId);
  }
  // A theme with none of those kinds still opens on a section of its own.
  const first = pages.flatMap((p) => p.components).find((c) => c.insertAs !== 'element' && !c.slots);
  if (!out.length && first) out.push(first.componentId);
  return out;
}
