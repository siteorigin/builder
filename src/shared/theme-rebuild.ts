/**
 * Make it my own (#3478): a theme's code section rebuilt by the AI as a managed design of the author's own, matching
 * it, with the change they asked for. Code needs Developer mode to copy (#3463); a managed design does not. The theme's
 * original stays installed, read-only and updatable, and the new design records it as where it came from
 * (provenance.forkedFrom, see component-lineage).
 *
 * Only sections a managed design can express are offered. What can't be is refused with its reason, here, so the
 * Components preview, the Inspector, the AI run and the engine all say the same thing: the shared header and footer,
 * store components, forms, blocks used inside sections, lists the site fills in as it changes, media players, and the
 * Foundation sections whose behaviour is their code's. Foundation's sections were reviewed one by one (below); one
 * that wasn't, or another theme's, is refused until it is.
 */
import type { ComponentDefinition } from './types';
import { isFormDefinition } from './form-contract';

/** The themes whose sections were reviewed one by one: Foundation, and its development twin. */
const REVIEWED_PACKS = ['foundation', 'foundation-alt'];

/**
 * The Foundation sections a managed design can express, each reviewed: its words, pictures, links, lists, layout and
 * responsive rules, with UI state for tabs, steps and the billing switch, and Foundation's blocks for a table, a map or
 * an embed. A section not here and not refused below (one a later release adds, or another theme's) is refused until
 * it is reviewed.
 */
const OFFERED = new Set([
  'hero.centered',
  'hero.split',
  'hero.screenshot',
  'features.grid',
  'features.bento',
  'features.alternating',
  'content.media',
  'content.steps',
  'content.steps-media',
  'content.text',
  'tabs.showcase',
  'stats.row',
  'testimonials.grid',
  'team.grid',
  'pricing.plans',
  'pricing.toggle',
  'cta.banner',
  'layout.section',
  'layout.split',
  'media.gallery',
  'media.carousel',
  'data.table',
  'media.map',
  'media.embed'
]);

/** Why it can't, after its name: the Foundation sections whose behaviour lives in their code (#3478). */
const REVIEWED: Record<string, string> = {
  'intro.page': 'shows breadcrumbs that follow where each page sits in the site, which a design of your own can’t reproduce.',
  'logos.strip': 'scrolls its logos in a ticker that measures and pauses itself, which a design of your own can’t reproduce.',
  'site.search': 'searches the site as visitors type, which a design of your own can’t reproduce.',
  'faq.list': 'tells search engines its questions and answers, which a design of your own can’t.',
  'contact.details': 'tells search engines the business’s contact details, which a design of your own can’t.',
  'pricing.menu': 'groups its items by category and splits their badges as it shows them, which a design of your own can’t reproduce.',
  'content.schedule': 'lists its items under a heading for each day as it shows them, which a design of your own can’t reproduce.',
  'pricing.compare': 'builds its comparison table from the plans and features as it shows them, which a design of your own can’t reproduce.'
};

/** Whether Make it my own is for `def` at all: a theme's code component. A theme's managed design is duplicated instead. */
export const rebuildApplies = (def: Pick<ComponentDefinition, 'owner' | 'kind'>): boolean => def.owner === 'theme' && def.kind === 'code';

/**
 * Why `def` can't be made the author's own (#3478), as one sentence that starts with its name; null when it can. Only
 * for a theme's code component (rebuildApplies); anything else is refused as not one.
 */
export function rebuildRefusal(def: ComponentDefinition): string | null {
  const name = `“${def.name}”`;
  if (!rebuildApplies(def)) return `${name} is not a theme’s code component, so there is nothing to rebuild.`;
  if (def.category === 'shell' || def.componentId.startsWith('shell.')) {
    const part = def.componentId === 'shell.footer' ? 'footer' : def.componentId === 'shell.header' ? 'header' : 'header or footer';
    return `${name} is the site’s shared ${part}, which every page shows. Make it my own builds a section of your own.`;
  }
  const props = Object.values(def.properties ?? {});
  if (def.category === 'commerce' || props.some((p) => p.type === 'shopify'))
    return `${name} shows the store’s live products, prices and cart, which a design of your own can’t reproduce.`;
  if (isFormDefinition(def)) return `${name} sends what visitors type through the form’s service, which a design of your own can’t do.`;
  if (def.insertAs === 'element') return `${name} is a block used inside sections. Make it my own rebuilds whole sections.`;
  if (props.some((p) => p.type === 'list' && (p.feed !== undefined || p.pageTeaser !== undefined)))
    return `${name} lists the site’s pages or posts as they change, which a design of your own can’t do.`;
  if (props.some((p) => p.type === 'video' || p.type === 'audio'))
    return `${name} plays a video or recording in its own player, which a design of your own can’t reproduce.`;
  const pack = def.provenance?.pack;
  const reviewed = !!pack && REVIEWED_PACKS.includes(pack);
  if (reviewed && Object.hasOwn(REVIEWED, def.componentId)) return `${name} ${REVIEWED[def.componentId]}`;
  if (reviewed && OFFERED.has(def.componentId)) return null;
  return `${name} hasn’t been checked to see whether a design of your own can reproduce it, so it can’t be made your own yet.`;
}

/**
 * Whether a design's instance node places the original itself: its definition, the same section by its componentId,
 * or another install of it (`placed`, the definition the node names). A rebuild is the design, never the original
 * wrapped in a section of its own.
 */
export function placesOriginal(
  source: Pick<ComponentDefinition, 'id' | 'componentId'>,
  node: { definitionId?: string; componentId?: string },
  placed: Pick<ComponentDefinition, 'componentId' | 'owner'> | undefined
): boolean {
  return (
    node.definitionId === source.id ||
    node.componentId === source.componentId ||
    (placed?.owner === 'theme' && placed.componentId === source.componentId)
  );
}
