/**
 * Make it my own (#3478): a theme's code section rebuilt by the AI as a managed design of the author's own, matching
 * it, with the change they asked for. Code needs Developer mode to copy (#3463); a managed design does not. The theme's
 * original stays installed, read-only and updatable, and the new design records it as where it came from
 * (provenance.forkedFrom, see component-lineage).
 *
 * Only sections a managed design can express are offered. What can't be is refused with its reason, here, so the
 * Components preview, the Inspector, the AI run and the engine all say the same thing. Some are refused for what their
 * definition says they are, whatever anyone declares (rebuildExclusion): the shared header and footer, store components,
 * forms, blocks used inside sections, lists the site fills in as it changes, and media players. Any other is offered
 * only once someone read its code and found that a design can reproduce it. The section's own definition carries that
 * decision (`rebuildReview`, #6330), so it is made in the theme, travels with the theme's release and ends when the
 * section changes (rebuild-review.ts). It counts only on a definition that is exactly one a first-party release on this
 * computer ships: no theme's name, component ID or copied declaration grants anything.
 */
import type { ComponentDefinition, PropSchema } from '@shared/types';
import { isFormDefinition } from '@shared/form-contract';
import { packsGeneration } from '@catalogue/index';
import { shipsItsComponent, shippedExactly } from './shipped-copy';
import { declaredVerdict, type RebuildVerdict } from './rebuild-review';

/**
 * The releases reviewed before a section could declare its review (#6330), by the digest of their `pack.json`, which
 * pins every byte of code in them: Foundation 0.5.0, the one the theme catalogue offers, and the Foundation 0.1.0 and
 * development fixture committed here. Their sections declare nothing, so OFFERED and REVIEWED below are the decisions
 * for these releases alone; a section 0.5.0 added is in neither, and waits to be reviewed. No release is added here:
 * the next Foundation declares its own (docs/themes.md, "Make it my own"), and all three go once the catalogue and this
 * checkout have it (tests/unit/theme-rebuild.test.ts).
 */
export const REVIEWED_RELEASES: ReadonlySet<string> = new Set([
  'd23a4971b068d8fb0879183495e162dcf25a5c46bc246ef5909a8bbe92212366',
  'fe26e65bd5c73afb9d49afc8beed4b0f0c4b3e841fa0b34aae8f2ab16f9a7641',
  'a7117c2662b630c6c8692a1ce362667775d86b63d56f1c377b948f2c6c3cae70'
]);

/**
 * The sections of those releases a managed design can express, each reviewed: its words, pictures, links, lists, layout
 * and responsive rules, with UI state for tabs, steps and the billing switch, and Foundation's blocks for a table, a
 * map or an embed.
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

/** Why it can't, after its name: the sections of those releases whose behaviour lives in their code (#3478). */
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

/** A section's properties with the fields of its lists and objects, at any depth: one in a list counts as the section's own. */
const withFields = (props: Record<string, PropSchema>): PropSchema[] =>
  Object.values(props).flatMap((p) => (p.type === 'list' || p.type === 'object' ? [p, ...withFields(p.fields)] : [p]));

/**
 * Why no managed design can be the theme's code component `def`, whatever it declares, read from what its definition
 * says it is, as one sentence that starts with its name; null for a section only someone reading its code can answer for.
 */
export function rebuildExclusion(def: ComponentDefinition): string | null {
  const name = `“${def.name}”`;
  if (def.category === 'shell' || def.componentId.startsWith('shell.')) {
    const part = def.componentId === 'shell.footer' ? 'footer' : def.componentId === 'shell.header' ? 'header' : 'header or footer';
    return `${name} is the site’s shared ${part}, which every page shows. Make it my own builds a section of your own.`;
  }
  const props = withFields(def.properties ?? {});
  if (def.category === 'commerce' || props.some((p) => p.type === 'shopify'))
    return `${name} shows the store’s live products, prices and cart, which a design of your own can’t reproduce.`;
  if (isFormDefinition(def)) return `${name} sends what visitors type through the form’s service, which a design of your own can’t do.`;
  if (def.insertAs === 'element') return `${name} is a block used inside sections. Make it my own rebuilds whole sections.`;
  if (props.some((p) => p.type === 'list' && (p.feed !== undefined || p.pageTeaser !== undefined)))
    return `${name} lists the site’s pages or posts as they change, which a design of your own can’t do.`;
  if (props.some((p) => p.type === 'video' || p.type === 'audio'))
    return `${name} plays a video or recording in its own player, which a design of your own can’t reproduce.`;
  return null;
}

/** What the release that ships `shipped` says of it: its own declaration, else the review made before one could be declared. */
function releaseVerdict(shipped: ComponentDefinition, releaseDigest: string | undefined): RebuildVerdict {
  if (shipped.rebuildReview !== undefined || !releaseDigest || !REVIEWED_RELEASES.has(releaseDigest)) return declaredVerdict(shipped);
  if (Object.hasOwn(REVIEWED, shipped.componentId)) return { state: 'refused', reason: REVIEWED[shipped.componentId] };
  return { state: OFFERED.has(shipped.componentId) ? 'offered' : 'unreviewed' };
}

/** What each release's own definition was found to say, for as long as the loaded packs stay: hashing one reads all its code. */
const verdicts = new WeakMap<ComponentDefinition, { generation: number; verdict: RebuildVerdict }>();

/**
 * What the review of `def` says, read from the first-party release `def` is exactly a definition of, loaded or kept for
 * a project that uses it (shippedExactly), never from what `def` itself claims. `changed`: its theme ships the section
 * here, but not as `def` has it.
 */
function verdictOf(def: ComponentDefinition): RebuildVerdict | { state: 'changed' } {
  const shipped = shippedExactly(def);
  if (!shipped) return { state: shipsItsComponent(def) ? 'changed' : 'unreviewed' };
  const generation = packsGeneration();
  const known = verdicts.get(shipped.def);
  if (known?.generation === generation) return known.verdict;
  const verdict = releaseVerdict(shipped.def, shipped.release.digest);
  verdicts.set(shipped.def, { generation, verdict });
  return verdict;
}

/**
 * Why `def` can't be made the author's own (#3478), as one sentence that starts with its name; null when it can. Only
 * for a theme's code component (rebuildApplies); anything else is refused as not one.
 */
export function rebuildRefusal(def: ComponentDefinition): string | null {
  const name = `“${def.name}”`;
  if (!rebuildApplies(def)) return `${name} is not a theme’s code component, so there is nothing to rebuild.`;
  const excluded = rebuildExclusion(def);
  if (excluded) return excluded;
  const verdict = verdictOf(def);
  if (verdict.state === 'offered') return null;
  if (verdict.state === 'refused') return `${name} ${verdict.reason}`;
  if (verdict.state === 'changed')
    return `${name} differs from the one in its theme’s release on this computer, so a design of your own can’t be matched to it.`;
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
