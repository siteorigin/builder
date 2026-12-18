/**
 * Site-building macro tools. One call describes a whole page; it compiles to one validated EditOperation
 * batch that goes through the same scope checks, validation and undo group as any other edit, so a small
 * model never has to carry page IDs or revisions from one turn to the next.
 */
import { pageIds } from '@generator/checks';
import { axesOf, findVariant, variantOptions } from '@shared/variants';
import { propBindingValue } from '@shared/bindings';
import { z } from 'zod';
import { fixedJsonSchema } from './schema-cache';
import { exportBlockers } from './export-blockers';
import { unchangedLink } from './local-buttons';
import type {
  ComponentDefinition,
  GraphNode,
  ImageValue,
  InstanceNode,
  ListItem,
  LinkValue,
  PageDoc,
  ProjectState,
  PropSchema,
  ScalarPropSchema,
  SlotDef,
  VariantAxis
} from '@shared/types';
import { slotChildren } from '@shared/types';
import { effectiveItem, followsPage, teaserFields } from '@shared/page-teasers';
import { STRUCTURED_DATA_PATCH_BRIEF, type EditOperation } from '@shared/ops';
import { normalizeRoute, validateRoute } from '@shared/routes';
import { linkQuery, MAX_LINK_QUERY } from '@shared/richtext';
import { archivePages } from '@shared/archives';
import { newId } from '@shared/ids';
import { isLanguageCode, pageLanguage, translationPeers } from '@shared/languages';
import { showsPart } from '@shared/page-shell';
import { TEXT_LIMITS } from '@shared/text-limits';
import { CANONICAL_URL_MAX } from '@shared/seo';
import { catalogueComponent, catalogueEntries, findTheme, listThemes } from '@catalogue/index';
import { hasCollections, listsEntries } from '@shared/entry-feed';
import { FORM_SERVICES, NEWSLETTER_PROVIDERS, PLACEHOLDER_NAME, TURNSTILE_PROP, readsFormServices } from '@shared/form-contract';
import { applyOperation } from '@pipeline/apply';
import { definitionPack } from '@engine/install';
import { sameValue } from '@engine/restore';
import { homeIsOnlyPage, homeLinkFirst } from '@engine/home-link';
import { anchorCapable, anchorsInUse, displayName, headerMenuSlot, itemLinkPairs, menuRoom, shellMenu, shellMenuRoom } from '@engine/tree';
import { sectionLinkShape, sectionLinkUses } from '@engine/page-links';
import { lockedAt, lockedInside } from '@engine/locks';
import { definitionRole } from '@engine/insert-role';
import { slotAccepts, slotDeclProblem, takesComponent } from '@engine/slots';
import { followText, joinedLines } from '@shared/contact-links';
import { normalizeLink, normalizePlacedProp, normalizeProp, normalizeScalar } from '@engine/values';
import { compactPropsSchema, IMAGE_SCHEMA, REQUIRED_IMAGE_SCHEMA, type JsonSchema, type InitialFields } from './propschema';
import type { ToolHost, ToolOutcome } from './tools';
import { applyFailure, replayed, stamp, toolError, type ResultOutcome, type ToolResult } from './result';
import { liveSamplePrices, parsePricePath, pricePathProblem, priceTextIn } from '@shared/sample-prices';
import { PLACEMENT_ARGS, PLACEMENT_LIST, PLACEMENT_LIST_SCHEMA, placementFields, placementOps } from './placement-fields';

const MAX_SECTIONS = 16;

const MAX_BLOCKS = 12;

/** The installed theme whose design a section or block is, when not the site theme's (#3801): two themes may each ship one under the same componentId. */
const PACK_ARG = z
  .string()
  .min(1)
  .max(40)
  .optional()
  .describe("The installed theme whose design this is, when not the site theme's. Omit for the site theme.");

const VARIANTS_ARG = z
  .record(z.string(), z.string())
  .optional()
  .describe('Options by axis, such as { "tone": "muted", "layout": "two-columns" }. Axes left out keep their choice.');

/**
 * A block (a feature card, a callout, a signup form) placed in one of a section's slots. Other keys are kept for the
 * page check to refuse with their path, so the call's draft is kept for a repair like any other problem in it.
 */
export const BLOCK_ARGS = z
  .object({
    componentId: z.string().min(1),
    packId: PACK_ARG,
    variant: z.string().optional(),
    variants: VARIANTS_ARG,
    props: z.record(z.string(), z.unknown()).optional()
  })
  .loose();
export type BlockInput = z.infer<typeof BLOCK_ARGS>;
const BLOCK_KEYS = new Set(['componentId', 'packId', 'variant', 'variants', 'props']);

const SLOTS_DESCRIPTION =
  'For a section with slots, such as layout.section ("content") or layout.split ("primary", "secondary"): the blocks in each slot, in order. A slot sent sets its blocks: one of the same componentId is updated in place, others are added, and blocks left out go. Slots left out keep what they hold.';

export const SECTION_ARGS = z.object({
  componentId: z.string().min(1),
  packId: PACK_ARG,
  index: z.number().int().min(0).optional().describe('With repair: the section index the error named.'),
  variant: z.string().optional(),
  variants: VARIANTS_ARG,
  props: z.record(z.string(), z.unknown()).optional(),
  slots: z.record(z.string(), z.array(BLOCK_ARGS).max(MAX_BLOCKS)).optional().describe(SLOTS_DESCRIPTION),
  /** Its anchor, entrance and form tool, from the call's placements: kept with the section, so a draft holds them for a repair. */
  placement: z.object(PLACEMENT_ARGS).optional(),
  /** The prices in its props the call made up, from the call's samplePrices ("plans[0].price"): kept with it, as placement is. */
  samplePrices: z.array(z.string()).optional()
});
export type SectionInput = Omit<z.infer<typeof SECTION_ARGS>, 'index'>;

const DRAFT_DESCRIPTION =
  'true keeps the page as a draft: editable and previewed, but left out of the exported website. false publishes it. Omit to leave it as it is. The home page is never a draft.';
const LANGUAGE_DESCRIPTION = 'Language code such as "fr", when not the site language. "" uses the site language. Omit to leave it.';
const TRANSLATION_DESCRIPTION =
  'Slug of the page this one translates, such as "about": links them, joining any versions it has. Each version needs its own language; a page without one uses the site language. "" unlinks. Omit to leave it.';

const SEO_TITLE_DESCRIPTION =
  'Search result title, about 50 to 60 characters, a Chinese, Japanese or Korean character counting as two. "" uses the page title.';
const SOCIAL_IMAGE_DESCRIPTION = 'Link preview image assetId. "" uses the site\'s.';
const NOINDEX_DESCRIPTION = 'true keeps the page out of search engines and AI answers.';
const CANONICAL_DESCRIPTION = 'The original https:// address, when published elsewhere first. "" uses its own.';
const SEARCH_HIDDEN_DESCRIPTION = "Out of the site's own search.";
const NOFOLLOW_DESCRIPTION = "true asks search engines not to follow the page's links.";
const SHOW_HEADER_DESCRIPTION = 'false hides the shared header on this page.';
const SHOW_FOOTER_DESCRIPTION = 'false hides the shared footer on this page.';
const STATIC_HTML_DESCRIPTION = 'Omit for automatic scripts. True prefers plain HTML over site-wide entrances. False always loads scripts.';

/** Long enough for any valid route, also escaped as a browser copies it: four segments of up to 120 bytes, each
 *  escaped as three characters, and their slashes. */
const SLUG_CHARS = 1500;

/** What the page is for search engines (Service, Product, Event), with the facts its author gave. */
export const STRUCTURED_DATA_DESCRIPTION =
  'What the page is for search engines, built in (no custom code): Service (serviceType, areaServed), Product (price, currency, availability, offerUrl) or Event (startDate, endDate, venue, address, and optional ticket offer price, currency, availability, offerUrl); type WebPage clears it. Only facts the author gave or the page shows, never invented. "" clears a fact.';

/** The most prices one call can name as made up, and the longest place it can name one by. */
const MAX_SAMPLE_PRICES = 60;
const SAMPLE_PRICE_PATH_CHARS = 200;

/** Prices made up as placeholders (#3961): named so Project health asks the author for the real ones. */
export const SAMPLE_PRICES_DESCRIPTION =
  'Each price in these sections that you made up because the user gave none, by its place, such as "sections[2].props.plans[0].price" (a list item by its position as sent). Project health shows each as a sample price until the author changes it or keeps it as it is; sending it again unchanged leaves it a sample. Never list a price the user gave.';

export const UPSERT_ARGS = z
  .object({
    slug: z.string().min(1).max(SLUG_CHARS).describe('Page path such as "services" or "/about/team/". "home" or "/" is the home page.'),
    title: z.string().min(1).max(80).optional().describe('Page title. Defaults to one made from the slug for a new page.'),
    navLabel: z.string().max(40).optional(),
    description: z.string().max(320).optional().describe('Search engine description.'),
    seoTitle: z.string().max(TEXT_LIMITS.seoTitle).optional().describe(SEO_TITLE_DESCRIPTION),
    socialImage: z.string().max(200).optional().describe(SOCIAL_IMAGE_DESCRIPTION),
    noindex: z.boolean().optional().describe(NOINDEX_DESCRIPTION),
    nofollow: z.boolean().optional().describe(NOFOLLOW_DESCRIPTION),
    searchHidden: z.boolean().optional().describe(SEARCH_HIDDEN_DESCRIPTION),
    canonical: z.string().max(CANONICAL_URL_MAX).optional().describe(CANONICAL_DESCRIPTION),
    draft: z.boolean().optional().describe(DRAFT_DESCRIPTION),
    showHeader: z.boolean().optional().describe(SHOW_HEADER_DESCRIPTION),
    showFooter: z.boolean().optional().describe(SHOW_FOOTER_DESCRIPTION),
    preferStaticHtml: z.boolean().optional().describe(STATIC_HTML_DESCRIPTION),
    language: z.string().max(20).optional().describe(LANGUAGE_DESCRIPTION),
    translationOf: z.string().max(120).optional().describe(TRANSLATION_DESCRIPTION),
    structuredData: STRUCTURED_DATA_PATCH_BRIEF.optional().describe(STRUCTURED_DATA_DESCRIPTION),
    addToHeaderNav: z.boolean().optional(),
    addToFooterNav: z.boolean().optional(),
    removeOtherSections: z.boolean().optional(),
    sections: z.array(SECTION_ARGS).min(1).max(MAX_SECTIONS).optional(),
    placements: PLACEMENT_LIST.max(MAX_SECTIONS).optional(),
    samplePrices: z.array(z.string().max(SAMPLE_PRICE_PATH_CHARS)).max(MAX_SAMPLE_PRICES).optional().describe(SAMPLE_PRICES_DESCRIPTION),
    repair: z.boolean().optional().describe('After an error: sections holds only the failed sections, each with its index.')
  })
  .strict();
export type UpsertArgs = z.infer<typeof UPSERT_ARGS>;

const PUBLIC_PAGE_LINKS =
  'Link new public pages from existing content or with addToHeaderNav / addToFooterNav unless intentionally unlisted.';
const UPSERT_HEAD = `Create or update a whole page in one call. ${PUBLIC_PAGE_LINKS} No page IDs or revisions needed. From copy or notes the user supplies, put every block of it, in reading order, in the section that fits it, keeping its wording, figures, lists, quotes and links, add nothing the copy does not call for, and set or clear each sample text the section shows so only the supplied copy remains. On an existing page, a section with the same componentId is updated in place (props you omit keep their value; a list you send sets its items and their order, and an item keeps the fields you omit when it has its id from read_page, or no id and the same name or title as exactly one existing item); other existing sections stay unless removeOtherSections is true. Pass it when a draft of the whole page replaces a title-only introduction or starter sample sections, or when the user asks to replace the page; never to add to a page, and keep sections the author wrote otherwise.`;
const UPSERT_TAIL =
  'Internal links may use the route of a page you have not built yet; they connect when that page is created. placements sets sections\' anchors (#id), entrances and forms\' WebMCP tools by index; "" clears. If a section is invalid, nothing is applied and the error names the section and field: call again with repair: true and only that section, with its index. News, announcements and blog posts are entries of the "posts" collection, never pages.';
/** How a call places blocks in a section's slots: told only to a run whose tool offers them (see upsertToolSchema). */
const UPSERT_BLOCKS =
  'A block (a feature card, a callout, key facts, a signup form) is never one of the sections: it goes in the slots of a section that has them, such as { "componentId": "layout.section", "slots": { "content": [{ "componentId": "block.facts", "props": { ... } }] } }; a slot sent sets its blocks, and slots left out keep theirs.';

export const UPSERT_DESCRIPTION = `${UPSERT_HEAD} ${UPSERT_TAIL}`;
export const UPSERT_BLOCKS_DESCRIPTION = `${UPSERT_HEAD} ${UPSERT_BLOCKS} ${UPSERT_TAIL}`;

const UPSERT_BRIEF_HEAD = `Create or update a whole page without IDs or revisions. ${PUBLIC_PAGE_LINKS} Supplied copy: each block in order in a fitting section, kept word for word unless asked to edit, nothing added, sample text cleared. On an existing page a section with the same componentId is updated in place: omitted props keep their value, a list you send sets its items and their order, and an item keeps omitted fields when it has its id from read_page, or no id and the same name or title as exactly one existing item. Other sections stay unless removeOtherSections is true: for a whole-page draft over a title-only introduction or starter samples, never to add to a page or over the author's own unless asked.`;
const UPSERT_BRIEF_TAIL =
  'Links may use routes of pages not built yet. A contact form\'s formName names it in Netlify Forms and in the site\'s analytics: give each form on a site its own. placements: a section\'s anchor, appear, webmcp fields by index. If a section is invalid nothing is applied: call again with repair: true and only that section, with its index. structuredData only from facts the author gave. samplePrices names each price you made up, by place ("sections[2].props.plans[0].price"). News and blog posts are entries of the "posts" collection, never pages.';
export const UPSERT_BRIEF = `${UPSERT_BRIEF_HEAD} ${UPSERT_BRIEF_TAIL}`;
export const UPSERT_BLOCKS_BRIEF = `${UPSERT_BRIEF_HEAD} Blocks (callout, key facts, signup) go in a section's slots, such as layout.section "content"; a slot sent sets them. ${UPSERT_BRIEF_TAIL}`;

/** A link whose page does not exist yet. It connects as soon as a page takes that route. */
export interface PendingLink {
  route: string;
  pageId: string;
  nodeId: string;
  prop: string;
  itemId?: string;
  field?: string;
  /** The query the link was sent with, which it keeps once its page exists (#6136). */
  query?: string;
}

/** What the macro tools remember during one run. */
export interface MacroMemory {
  /** Per request, protect a button's words when an unsupported text edit targeted its destination. */
  protectedButtonLabels?: { pageId: string; nodeId: string; label: string }[];
  /** The last rejected page per route, so one section can be repaired without resending the page. */
  drafts: Map<string, Omit<UpsertArgs, 'repair' | 'sections'> & { sections: SectionInput[]; pageId: string | null }>;
  pendingLinks: PendingLink[];
  /**
   * upsert_managed_component calls that did not apply, as sent, by the component they are about (see draftKey), so the
   * next can repair only what it names. `target`: the rebuilt component as it was, so a repair never applies a
   * description made before that component changed.
   */
  componentDrafts?: Map<string, { args: Record<string, unknown>; target: string | null }>;
  /** IDs created by the local editor during this request, to distinguish a revision from a second creation. */
  createdComponents?: Set<string>;
  /** Finished calls by call ID: a replayed call returns its first result and changes nothing. */
  replay: Map<string, { args: string; result: ToolResult }>;
  /**
   * Routes whose rejected draft predates an edit the author saved while the run waited for an answer (#1281): it is
   * never repaired, which would put back what the draft held of what the author changed, but still counts as a page
   * not built until the page is sent whole again.
   */
  outdated?: Set<string>;
  /**
   * Routes whose rejected draft a later call for the page replaced before it could be read (its arguments did not
   * parse): it is never repaired, which would apply what that later call meant to change, but still counts as a page
   * not built until the page is sent whole again.
   */
  replaced?: Set<string>;
}

export const newMacroMemory = (): MacroMemory => ({ drafts: new Map(), pendingLinks: [], replay: new Map() });

export interface FieldIssue {
  field: string;
  message: string;
}

/**
 * A list of choices that ends a field problem ("must be one of …", "Use one of: …", "Fields: …"), long enough to be
 * worth naming once. It runs to the end of the message, so only two whole lists that are the same are ever shared: a
 * choice can have a full stop in it, and a token ID always has a dot.
 */
const CHOICE_LIST = /((?:one of:?|Use one of:|Fields:|Items:) )([^;]{60,}?)(\.?)$/;

/**
 * The problems with each list of choices written out once (#2072): a later problem with the same list names the field
 * that has it. A batch of sections with the same wrong option on each, say, says the options once, not once per section.
 */
export function shareChoiceLists(issues: FieldIssue[]): FieldIssue[] {
  const first = new Map<string, string>();
  return issues.map((i) => {
    const message = i.message.replace(CHOICE_LIST, (whole, lead: string, list: string, stop: string) => {
      const at = first.get(list);
      if (at === undefined) {
        first.set(list, i.field);
        return whole;
      }
      return `${lead}the choices listed for ${at}${stop}`;
    });
    return message === i.message ? i : { ...i, message };
  });
}

/** The author's manual items stay saved behind a collection loop. Editing
 * them would report success with no change to the page. */
export function connectedListIssue(node: GraphNode | undefined, prop: string, field: string): FieldIssue | undefined {
  if (node?.kind === 'instance' && Object.hasOwn(node.listSources ?? {}, prop))
    return {
      field,
      message: `"${prop}" shows collection entries. Edit the entries to change what visitors see. The manual items stay saved while connected.`
    };
}

/** A call refused for problems in its fields, each named by its path (in details.fields) and in the message. */
export function fieldError(issues: FieldIssue[], note: string): ToolOutcome {
  const shared = shareChoiceLists(issues);
  const problem = shared
    .map((i) => `${i.field}: ${i.message}`)
    .join('; ')
    .trimEnd();
  return toolError('VALIDATION_FAILED', `${problem}${/[.!?]$/.test(problem) ? '' : '.'} ${note}`, {
    details: { fields: shared }
  });
}

/**
 * The variant options a call picks, by axis: `variant` names one option on whichever axis has it, `variants` names
 * one per axis, so tone and layout can be set together. Returns undefined when nothing is picked. `at` prefixes the
 * field names of any problems (for example "sections[2].").
 */
export function chooseVariants(
  def: ComponentDefinition,
  variant: string | undefined,
  variants: Record<string, string> | undefined,
  at: string,
  issues: FieldIssue[]
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const options = () => [...new Set(variantOptions(def).map((o) => o.id))].join(', ') || 'none';
  if (variant !== undefined) {
    const found = findVariant(def, variant);
    if ('error' in found)
      issues.push({ field: `${at}variant`, message: `"${def.name}" has no variant "${variant}". Variants: ${options()}` });
    else out[found.axis] = found.id;
  }
  for (const [axis, id] of Object.entries(variants ?? {})) {
    const found = findVariant(def, id, axis);
    if ('error' in found) {
      issues.push({ field: `${at}variants.${axis}`, message: found.error });
      continue;
    }
    if (Object.hasOwn(out, axis) && out[axis] !== found.id) {
      issues.push({
        field: `${at}variants.${axis}`,
        message: `conflicts with variant "${variant}", which is a ${axis} option. Send one choice per axis.`
      });
      continue;
    }
    out[axis] = found.id;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A closed object with one optional choice per variant axis, or null for a component with fewer than two axes, where
 * `variant` already names any choice. `describe` adds the axis labels; the page tool leaves them out, as it repeats
 * this for every component and a small model's window has room for little else.
 */
export function variantsJsonSchema(def: ComponentDefinition, describe = false): JsonSchema | null {
  const axes = axesOf(def);
  if (axes.length < 2) return null;
  return {
    type: 'object',
    properties: Object.fromEntries(
      axes.map(([axis, a]) => [
        axis,
        { type: 'string', enum: Object.keys(a.options), ...(describe && a.label ? { description: a.label } : {}) }
      ])
    ),
    additionalProperties: false,
    ...(describe ? { description: 'One option per axis, such as tone and layout together. Axes left out keep their choice.' } : {})
  };
}

// ---------------------------------------------------------------------------
// Section checks
// ---------------------------------------------------------------------------

/** Whether a theme component is a block (a feature card, a stat card), which goes inside a layout rather than among a page's sections. */
const isThemeBlock = (def: ComponentDefinition | undefined): boolean => def?.owner === 'theme' && def.insertAs === 'element';

/**
 * The theme's design of `componentId` as the project has it: its installed copy, else the theme's own. Whether it is a
 * block is read from this one definition when the tool lists it, takes it and leaves it on a page, so a newer release
 * that changes the role cannot have one call refuse what another removes.
 */
function themeDesign(state: ProjectState, componentId: string, packId?: string): ComponentDefinition | undefined {
  // Another theme is looked up strictly: never the default theme in place of one this app doesn't have.
  const themed =
    packId === undefined
      ? catalogueComponent(state, componentId)
      : findTheme(packId)?.components.find((c) => c.componentId === componentId);
  return themed && Object.hasOwn(state.components, themed.id) ? state.components[themed.id] : themed;
}

/** The theme a call names, or undefined for the site theme's: naming the site theme outright reads as a bare ID does. */
const namedPack = (state: ProjectState, packId: string | undefined): string | undefined =>
  packId !== undefined && packId !== state.site.themeId ? packId : undefined;

type DefinitionRef = { componentId: string; packId?: string } | { definitionId: string };

/**
 * The definition a section's componentId names: a theme section, or a project component by definition ID. With
 * `packId`, only that installed theme's section, which the insert installs on first use (#3801).
 */
export function sectionDefinition(
  state: ProjectState,
  id: string,
  packId?: string
): { def: ComponentDefinition; ref: DefinitionRef } | null {
  const pack = namedPack(state, packId);
  const themed = themeDesign(state, id, pack);
  if (themed && themed.category !== 'shell' && !isThemeBlock(themed))
    return { def: themed, ref: { componentId: id, ...(pack ? { packId: pack } : {}) } };
  // A theme named, the site's included, is that theme's section: never a project component by its definition ID.
  if (packId !== undefined) return null;
  const own = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  if (own && own.owner === 'project' && own.category !== 'shell') return { def: own, ref: { definitionId: id } };
  return null;
}

/** The definition a slotted block's componentId names: a theme block, or a project component that inserts as an element. */
function blockDefinition(state: ProjectState, id: string, packId?: string): { def: ComponentDefinition; ref: DefinitionRef } | null {
  const pack = namedPack(state, packId);
  const themed = themeDesign(state, id, pack);
  if (themed && themed.category !== 'shell' && isThemeBlock(themed))
    return { def: themed, ref: { componentId: id, ...(pack ? { packId: pack } : {}) } };
  if (packId !== undefined) return null;
  const own = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  if (own && own.owner === 'project' && own.category !== 'shell' && definitionRole(state, own.id) === 'element')
    return { def: own, ref: { definitionId: id } };
  return null;
}

/** The blocks the page tool may place in slots: the theme's blocks it offers, and the project's element components. */
function slotBlocks(state: ProjectState, offered: (d: ComponentDefinition) => boolean = () => true): ComponentDefinition[] {
  return [
    ...catalogueEntries(state).flatMap((e) => {
      const d = themeDesign(state, e.componentId);
      return d && d.category !== 'shell' && isThemeBlock(d) && offered(d) ? [d] : [];
    }),
    ...Object.values(state.components).filter(
      (d) => d.owner === 'project' && d.category !== 'shell' && definitionRole(state, d.id) === 'element' && offered(d)
    )
  ];
}

/** What a request may call the blocks the page tool places: each one's name and componentId (see asksForBlocks). */
export const slotBlockNames = (state: ProjectState): string[] =>
  slotBlocks(state).flatMap((d) => [d.name, d.owner === 'project' ? d.id : (d.componentId ?? d.id)]);

/** A slot's declaration as it can be enforced: one damaged by hand decides nothing, as the engine reads it. */
const usableSlot = (def: ComponentDefinition, name: string): SlotDef | undefined => {
  const decl = def.slots && Object.hasOwn(def.slots, name) ? def.slots[name] : undefined;
  return decl && !slotDeclProblem(decl) ? decl : undefined;
};

/** Where a block goes instead of the page's sections. Shop blocks and ordinary blocks each prefer their own context. */
export function slotHome(
  state: ProjectState,
  block: ComponentDefinition,
  offered: (d: ComponentDefinition) => boolean = () => true
): { componentId: string; slot: string } | null {
  let fallback: { componentId: string; slot: string } | null = null;
  for (const e of catalogueEntries(state)) {
    const d = sectionDefinition(state, e.componentId)?.def;
    if (!d || !offered(d)) continue;
    const slot = Object.keys(d.slots ?? {}).find((name) => {
      const decl = usableSlot(d, name);
      return !decl || (decl.max !== 0 && takesComponent(decl, block));
    });
    if (!slot) continue;
    const home = { componentId: e.componentId, slot };
    if ((d.category === 'commerce') === (block.category === 'commerce')) return home;
    fallback ??= home;
  }
  return fallback;
}

/** Why a block cannot be one of the page's sections, and the section slot that takes it instead. */
function blockAsSection(state: ProjectState, block: ComponentDefinition, componentId: string, packId?: string): string {
  const home = slotHome(state, block);
  if (!home)
    return `"${componentId}" is a block, not a section: it goes inside a section's slot or a column, and no section of this theme has a slot that takes it.`;
  const pack = packId ? `, "packId": "${packId}"` : '';
  return `"${componentId}" is a block, not a section: it goes in a section's slots. Send it as { "componentId": "${home.componentId}", "slots": { "${home.slot}": [{ "componentId": "${componentId}"${pack}, "props": { ... } }] } } in its place, or in a slot of another section that has them.`;
}

/**
 * Why another theme named by a section or block has nothing under its componentId (#3801): the theme isn't installed,
 * or it ships no such section or block. Null when the theme has the component, so its role is what is wrong.
 */
function namedPackProblem(
  packId: string,
  componentId: string,
  block: boolean
): { field: 'packId' | 'componentId'; message: string } | null {
  const pack = findTheme(packId);
  if (!pack)
    return {
      field: 'packId',
      message: `the theme "${packId}" is not installed. Installed themes: ${listThemes()
        .map((t) => t.id)
        .join(', ')}`
    };
  if (pack.components.some((c) => c.componentId === componentId && c.category !== 'shell')) return null;
  const names =
    catalogueEntries(packId)
      .filter((e) => !!e.block === block)
      .map((e) => e.componentId)
      .join(', ') || 'none';
  return {
    field: 'componentId',
    message: `${pack.name} (${packId}) has no ${block ? 'block' : 'section'} "${componentId}". Its ${block ? 'blocks' : 'sections'}: ${names}`
  };
}

/** A lowercase address, in any script ("/about/", "/お問い合わせ/"); a capitalised word is a label, not an address. */
const ROUTE_LIKE =
  /^\/?[\p{Ll}\p{Lo}\p{Lm}\p{Nd}][\p{Ll}\p{Lo}\p{Lm}\p{M}\p{Nd}-]*(\/[\p{Ll}\p{Lo}\p{Lm}\p{Nd}][\p{Ll}\p{Lo}\p{Lm}\p{M}\p{Nd}-]*)*\/?$/u;

const pageAtRoute = (state: ProjectState, route: string): PageDoc | undefined => Object.values(state.pages).find((p) => p.route === route);

/**
 * An internal link written as a route. Returns the link to store, and the route when its page does not
 * exist yet. Anything that is not a route is left for the value normalizer.
 */
function resolveRouteLink(v: unknown, state: ProjectState): { value: unknown; pendingRoute?: string; query?: string } {
  const raw =
    typeof v === 'string'
      ? v
      : v && typeof v === 'object' && (v as LinkValue).type === 'page'
        ? String((v as LinkValue).target ?? '')
        : null;
  if (raw === null || !raw || Object.hasOwn(state.pages, raw) || raw === '/') {
    if (raw === '/') {
      const query = v && typeof v === 'object' ? (v as LinkValue).query : undefined;
      return { value: { type: 'page', target: state.site.homePageId, ...(query ? { query } : {}) } };
    }
    return { value: v };
  }
  if (!ROUTE_LIKE.test(raw)) return { value: v };
  const route = normalizeRoute(raw);
  if (validateRoute(route)) return { value: v };
  const page = pageAtRoute(state, route);
  if (page) {
    const { anchor, query, newTab } = (v && typeof v === 'object' ? v : {}) as Partial<LinkValue>;
    return {
      value: { type: 'page', target: page.id, ...(anchor ? { anchor } : {}), ...(query ? { query } : {}), ...(newTab ? { newTab } : {}) }
    };
  }
  // A collection's index (the blog at /blog/), or one of its terms' archive (#3140), is no page still to come: the link
  // goes to it. Neither has sections, so one sent with an anchor is left for the value normalizer to refuse.
  const { anchor, newTab } = (v && typeof v === 'object' ? v : {}) as Partial<LinkValue>;
  // An author's archive (#4333) has no link kind of its own yet: its address is never taken for the collection's index.
  const archive = archivePages(state).find((p) => p.page === 1 && !p.authorId && p.route.toLowerCase() === route.toLowerCase());
  if (archive && anchor) return { value: v };
  if (archive)
    return {
      value: {
        type: 'collection',
        target: archive.collectionId,
        ...(archive.term ? { term: { taxonomy: archive.term.taxonomy, id: archive.term.id } } : {}),
        ...(newTab ? { newTab } : {})
      }
    };
  // A page still to come keeps the query it was sent with (#6136) for when it is made: one that is no query is left for
  // the value normalizer to refuse now, never to fail the call that makes the page.
  const sent: unknown = v && typeof v === 'object' ? (v as LinkValue).query : undefined;
  const query = typeof sent === 'string' ? linkQuery(sent) : '';
  if (
    sent !== undefined &&
    sent !== '' &&
    (typeof sent !== 'string' || !sent.startsWith('?') || sent.includes('#') || query.length > MAX_LINK_QUERY)
  )
    return { value: v };
  return { value: { type: 'none', target: '' }, pendingRoute: route, ...(query ? { query } : {}) };
}

/** A required link can never wait for its page: an empty link is no value for it. */
const waitingRequired = (schema: ScalarPropSchema, route: string) =>
  `no page uses the route ${route} yet, and “${schema.label}” is required, so it cannot wait for one: create that page first, then set this link`;

export interface DeferredLink {
  route: string;
  prop: string;
  itemIndex?: number;
  field?: string;
  query?: string;
}

const same = (a: unknown, b: unknown) => a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b);
const isRow = (it: unknown): it is Record<string, unknown> => !!it && typeof it === 'object' && !Array.isArray(it);

/**
 * The stored value a sent one stands for when it is that value as it was read, or undefined. Besides an exact copy, a
 * link to a page that has since gone may come back as the page ID a string-typed tool field takes, and an image whose
 * file has gone as its assetId and alt text without its other settings.
 */
function storedIfUnchanged(schema: PropSchema, sent: unknown, stored: unknown, state: ProjectState): unknown {
  if (stored === undefined) return undefined;
  if (same(sent, stored)) return stored;
  const was = stored as Partial<LinkValue & ImageValue> | null;
  if (!was || typeof was !== 'object') return undefined;
  if (schema.type === 'link' && typeof sent === 'string' && was.type === 'page' && was.target === sent && !Object.hasOwn(state.pages, sent))
    return stored;
  // Only the settings it leaves out come from the stored image: one it sends is the one it means.
  if (
    schema.type === 'image' &&
    isRow(sent) &&
    typeof was.assetId === 'string' &&
    sent.assetId === was.assetId &&
    String(sent.alt ?? '') === String(was.alt ?? '') &&
    Object.keys(sent).every((k) => k === 'assetId' || k === 'alt' || same(sent[k], (was as Record<string, unknown>)[k])) &&
    !Object.hasOwn(state.assets.assets, was.assetId)
  )
    return stored;
  return undefined;
}

/**
 * Check a section's props with the engine's value normalizers, so every problem is reported with its exact
 * path. Returns the props to send, with routes resolved, and any links waiting for a page. `stored` is the
 * placement's own props when the section already exists: a value sent back unchanged is checked against it, as the
 * engine checks it, so one saved under older rules (a link to a page since removed, an icon since retired) never
 * blocks the rest of the update. A list item is the stored item it is merged with: by its id, or as `itemIds` matches it.
 */
export function checkProps(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  state: ProjectState,
  path: string,
  issues: FieldIssue[],
  stored?: Record<string, unknown>,
  /** The stored item id each sent item of a list stands for, as the write matches them (by id, else by title or page). */
  itemIds?: (prop: string, sent: unknown[]) => Array<string | undefined>
): { props: Record<string, unknown>; deferred: DeferredLink[] } {
  const out: Record<string, unknown> = {};
  const deferred: DeferredLink[] = [];
  const storedProp = (k: string) => (stored && Object.hasOwn(stored, k) ? stored[k] : undefined);
  for (const [k, v] of Object.entries(props)) {
    const schema: PropSchema | undefined = Object.hasOwn(def.properties, k) ? def.properties[k] : undefined;
    if (!schema) {
      issues.push({
        field: `${path}.${k}`,
        message: `"${def.name}" has no property "${k}". Properties: ${Object.keys(def.properties).join(', ')}`
      });
      continue;
    }
    if (schema.type === 'list' && schema.feed) {
      // Filled from a collection's entries: an empty list is what it stores anyway, and items are never kept.
      if (Array.isArray(v) && !v.length) continue;
      issues.push({
        field: `${path}.${k}`,
        message: `"${k}" fills itself from a collection's published entries. Leave it out; choose which with collection, category, tag and count (or pin one entry with entry, where the component has it) instead.`
      });
      continue;
    }
    if (schema.type === 'link') {
      // A stored link sent back as it was read stays as it is, even when its page has gone.
      const kept = storedIfUnchanged(schema, v, storedProp(k), state);
      const r = kept !== undefined ? { value: kept } : resolveRouteLink(v, state);
      if (r.pendingRoute && schema.required) {
        issues.push({ field: `${path}.${k}`, message: waitingRequired(schema, r.pendingRoute) });
        continue;
      }
      if (r.pendingRoute) deferred.push({ route: r.pendingRoute, prop: k, ...(r.query ? { query: r.query } : {}) });
      out[k] = r.value;
      checkValue(() => normalizeScalar(schema, r.value, state, schema.label, storedProp(k)), `${path}.${k}`, issues);
      continue;
    }
    if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v)) {
      // An object's link to a page made later in the run waits for it, as a list item's does.
      const copy: Record<string, unknown> = { ...(v as Record<string, unknown>) };
      let waiting = false;
      for (const [f, fs] of Object.entries(schema.fields)) {
        if (fs.type !== 'link' || !Object.hasOwn(copy, f)) continue;
        const r = resolveRouteLink(copy[f], state);
        if (r.pendingRoute && fs.required) {
          issues.push({ field: `${path}.${k}.${f}`, message: waitingRequired(fs, r.pendingRoute) });
          waiting = true;
          continue;
        }
        if (r.pendingRoute) deferred.push({ route: r.pendingRoute, prop: k, field: f, ...(r.query ? { query: r.query } : {}) });
        copy[f] = r.value;
      }
      out[k] = copy;
      // Checked as the engine merges it: fields left out keep the placement's own values.
      if (!waiting) checkValue(() => normalizeProp(schema, copy, state, schema.label, storedProp(k)), `${path}.${k}`, issues);
      continue;
    }
    if (schema.type === 'list' && Array.isArray(v)) {
      const before = issues.length;
      const kept = storedProp(k);
      const storedItems = Array.isArray(kept) ? (kept as unknown[]).filter((x): x is ListItem => isRow(x) && typeof x.id === 'string') : [];
      // An id two stored items share names neither of them.
      const storedItem = (id: unknown) =>
        typeof id === 'string' && storedItems.filter((x) => x.id === id).length === 1 ? storedItems.find((x) => x.id === id) : undefined;
      // Links written as routes resolve first, so items are matched to stored ones as the write matches them.
      const waiting = new Set<string>();
      const rows = v.map((it, i) => {
        if (!isRow(it)) return it;
        const copy: Record<string, unknown> = {};
        for (const [f, x] of Object.entries(it)) {
          const fs = f !== 'id' && Object.hasOwn(schema.fields, f) ? schema.fields[f] : undefined;
          if (fs?.type !== 'link') {
            copy[f] = x;
            continue;
          }
          const r = resolveRouteLink(x, state);
          if (r.pendingRoute && fs.required) {
            issues.push({ field: `${path}.${k}[${i}].${f}`, message: waitingRequired(fs, r.pendingRoute) });
            waiting.add(`${i}|${f}`);
          } else if (r.pendingRoute)
            deferred.push({ route: r.pendingRoute, prop: k, itemIndex: i, field: f, ...(r.query ? { query: r.query } : {}) });
          copy[f] = r.value;
        }
        return copy;
      });
      const matched = storedItems.length && itemIds ? itemIds(k, rows) : undefined;
      // Without a matcher, an id stands for its stored item once: a second item sending it again is a new item.
      const claimed = new Set<string>();
      const items = rows.map((row, i) => {
        const itemPath = `${path}.${k}[${i}]`;
        if (!isRow(row)) {
          issues.push({ field: itemPath, message: 'expected an object' });
          return row;
        }
        const ownId = typeof row.id === 'string' && !claimed.has(row.id) ? row.id : undefined;
        if (ownId !== undefined) claimed.add(ownId);
        const was = storedItem(matched ? matched[i] : ownId);
        const copy: Record<string, unknown> = {};
        for (const [f, x] of Object.entries(row)) {
          if (f === 'id') {
            copy.id = x;
            continue;
          }
          const fs = Object.hasOwn(schema.fields, f) ? schema.fields[f] : undefined;
          // A form field's mark the editor keeps for itself, read back with the row: settling the keys decides it again.
          if (!fs && f === PLACEHOLDER_NAME) continue;
          if (!fs) {
            issues.push({
              field: `${itemPath}.${f}`,
              message: `${schema.itemLabel} has no field "${f}". Fields: ${Object.keys(schema.fields).join(', ')}`
            });
            continue;
          }
          if (waiting.has(`${i}|${f}`)) continue;
          const keptValue = storedIfUnchanged(fs, (v[i] as Record<string, unknown>)[f], was?.[f], state);
          const value = keptValue !== undefined ? keptValue : x;
          copy[f] = value;
          checkValue(() => normalizeScalar(fs, value, state, fs.label, was?.[f]), `${itemPath}.${f}`, issues);
        }
        return copy;
      });
      out[k] = items;
      // List-wide rules (length) are checked once its items are sound, each as the stored item it will be merged with.
      const asStored = items.map((it, i) => (matched?.[i] && isRow(it) && it.id === undefined ? { ...it, id: matched[i] } : it));
      if (issues.length === before) checkValue(() => normalizeProp(schema, asStored, state, schema.label, kept), `${path}.${k}`, issues);
      continue;
    }
    const keptValue = storedIfUnchanged(schema, v, storedProp(k), state);
    out[k] = keptValue !== undefined ? keptValue : v;
    checkValue(() => normalizePlacedProp(def, k, schema, out[k], state, schema.label, storedProp(k)), `${path}.${k}`, issues);
  }
  return { props: out, deferred };
}

function checkValue(run: () => unknown, field: string, issues: FieldIssue[]) {
  try {
    run();
  } catch (e) {
    issues.push({ field, message: (e as Error).message });
  }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

/** The menu of the header or footer a page shows: in the page's language (shared/shell-languages.ts). */
function shellLinks(
  state: ProjectState,
  shell: 'header' | 'footer',
  pageId: string
): { node: InstanceNode; schema: Extract<PropSchema, { type: 'list' }>; items: ListItem[] } | null {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  const menu = shellMenu(state, shell, page ? pageLanguage(state.site, page) : undefined);
  // An unset list shows its default items, and an insertion starts from them.
  return (
    menu && { ...menu, items: (menu.node.props.links as ListItem[] | undefined) ?? (menu.schema.default as ListItem[] | undefined) ?? [] }
  );
}

function navOps(
  state: ProjectState,
  shell: 'header' | 'footer',
  pageId: string,
  label: string,
  isNew: boolean
): { ops: EditOperation[]; status: 'added' | 'present' | 'locked' | 'full' | 'unavailable' | 'only_page' } {
  const menu = shellLinks(state, shell, pageId);
  // A list filled from somewhere else shows no link put in it.
  if (!menu || !shellMenuRoom(state, shell, pageLanguage(state.site, state.pages[pageId]))) return { ops: [], status: 'unavailable' };
  if (menu.items.some((i) => (i.link as LinkValue | undefined)?.type === 'page' && (i.link as LinkValue).target === pageId))
    return { ops: [], status: 'present' };
  // A menu its author locked (#2404) takes no link, however much room it has: the lock is the reason to give.
  if (lockedAt(state.site.shell[shell], menu.node.id)) return { ops: [], status: 'locked' };
  // A site of one page has no use for a menu of Home alone (#6866): Home's link joins with the next page's.
  if (pageId === state.site.homePageId && !menu.items.length && homeIsOnlyPage(state)) return { ops: [], status: 'only_page' };
  // In the header, a page inside another goes under that page's link, as Add page puts it (see headerMenuSlot).
  const slot = shell === 'header' ? headerMenuSlot(state, menu.items, pageId, menu) : { index: menu.items.length, sub: false };
  // A full bar still takes a link in a submenu, and the other way round (#1931).
  const room = menuRoom(menu.schema, menu.items);
  if (!(slot.sub ? room.sub : room.top)) return { ops: [], status: 'full' };
  const item = { label, link: { type: 'page', target: pageId }, ...(slot.sub ? { sub: true } : {}) };
  const at = slot.index < menu.items.length ? { index: slot.index } : {};
  const insert = (row: Record<string, unknown>, where: { index?: number } = {}): EditOperation => ({
    type: 'instance.listInsert',
    owner: { kind: 'shell', id: shell },
    nodeId: menu.node.id,
    prop: 'links',
    ...where,
    item: row
  });
  // A new page brings Home's link into a menu with none, as Add page does.
  const home = isNew ? homeLinkFirst(state, menu.schema, menu.items, state.pages[pageId]) : null;
  return { status: 'added', ops: [...(home ? [insert(home)] : []), insert(item, at)] };
}

// ---------------------------------------------------------------------------
// Links waiting for a page
// ---------------------------------------------------------------------------

/** The value now stored where a pending link waits, or undefined if that place no longer exists. */
function pendingSlot(state: ProjectState, p: PendingLink): { value: unknown } | undefined {
  const node = Object.hasOwn(state.pages, p.pageId) ? state.pages[p.pageId].nodes[p.nodeId] : undefined;
  if (node?.kind !== 'instance') return undefined;
  // One field of an object property, or the whole property.
  if (!p.itemId) return { value: p.field !== undefined ? propBindingValue(node.props[p.prop], { field: p.field }) : node.props[p.prop] };
  const list = node.props[p.prop];
  const item = Array.isArray(list) ? (list as ListItem[]).find((i) => i?.id === p.itemId) : undefined;
  return item ? { value: item[p.field!] } : undefined;
}

/** A link is still waiting only while its place exists and holds the empty placeholder: a later edit wins. */
const stillWaiting = (state: ProjectState, p: PendingLink) => {
  // One in a section its author locked since (#2404) waits no longer: the author's lock wins too.
  const page = Object.hasOwn(state.pages, p.pageId) ? state.pages[p.pageId] : undefined;
  if (page && lockedAt(page, p.nodeId)) return false;
  const slot = pendingSlot(state, p);
  return !!slot && (slot.value as LinkValue | undefined)?.type === 'none';
};

/**
 * `skip` names links this call replaces with a value of its own: they are neither filled nor kept. A run limited to one
 * page (`limit`) fills only links on that page: one waiting on another page keeps waiting.
 */
function pendingLinkOps(
  state: ProjectState,
  memory: MacroMemory,
  route: string,
  pageId: string,
  skip?: (p: PendingLink) => boolean,
  limit?: string | null
): { ops: EditOperation[]; filled: PendingLink[] } {
  const ops: EditOperation[] = [];
  const filled: PendingLink[] = [];
  for (const p of memory.pendingLinks) {
    if (p.route !== route || skip?.(p) || (limit && p.pageId !== limit)) continue;
    filled.push(p);
    if (!stillWaiting(state, p)) continue;
    ops.push({
      type: 'instance.setProp',
      owner: { kind: 'page', id: p.pageId },
      nodeId: p.nodeId,
      prop: p.prop,
      ...(p.itemId ? { itemId: p.itemId, field: p.field } : p.field !== undefined ? { field: p.field } : {}),
      value: { type: 'page', target: pageId, ...(p.query ? { query: p.query } : {}) }
    });
  }
  return { ops, filled };
}

/** Connect links whose page now exists, however that page was made. Returns the routes still missing. */
/**
 * `deferred`: routes that exist, whose links wait on pages a run limited to one page may not change; a run that may
 * change those pages connects them.
 */
export async function connectPendingLinks(
  host: ToolHost,
  memory: MacroMemory,
  key: string
): Promise<{ outcome?: Extract<ToolOutcome, { ok: true }>; missing: string[]; deferred: string[]; error?: string }> {
  const state = host.state();
  memory.pendingLinks = memory.pendingLinks.filter((p) => stillWaiting(state, p));
  const ops: EditOperation[] = [];
  const filled: PendingLink[] = [];
  const limit = host.pageLimit?.()?.pageId ?? null;
  for (const route of new Set(memory.pendingLinks.map((p) => p.route))) {
    const page = pageAtRoute(state, route);
    if (!page) continue;
    const r = pendingLinkOps(state, memory, route, page.id, undefined, limit);
    ops.push(...r.ops);
    filled.push(...r.filled);
  }
  let outcome: Extract<ToolOutcome, { ok: true }> | undefined;
  if (ops.length) {
    const res = await host.apply(ops, host.revision(), 'Connect page links', key);
    if (!res.ok)
      return {
        missing: [...new Set(memory.pendingLinks.map((p) => p.route))],
        deferred: [],
        error: res.error?.message ?? 'The links could not be connected.'
      };
    outcome = { ok: true, mutated: true, ops, results: res.results, content: { revision: res.revision } };
  }
  memory.pendingLinks = memory.pendingLinks.filter((p) => !filled.includes(p));
  // Only a route no page has is missing: a link on another page that a run limited to one page leaves waiting is not.
  const routes = [...new Set(memory.pendingLinks.map((p) => p.route))];
  return {
    outcome,
    missing: routes.filter((r) => !pageAtRoute(state, r)),
    deferred: limit ? routes.filter((r) => pageAtRoute(state, r)) : []
  };
}

// ---------------------------------------------------------------------------
// Compiling a page
// ---------------------------------------------------------------------------

function titleFromRoute(route: string): string {
  const last = route.split('/').filter(Boolean).at(-1) ?? 'Home';
  return last
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function findPage(state: ProjectState, slug: string): { route: string; page?: PageDoc; error?: string } {
  if (!slug.trim()) return { route: '', error: 'the slug is empty' };
  // Bare "home" is always the current Home page; an explicit "/home/" is a route like any other.
  if (slug.trim().toLowerCase() === 'home') {
    const home = state.pages[state.site.homePageId];
    if (home) return { route: home.route, page: home };
  }
  const route = normalizeRoute(slug);
  const err = validateRoute(route);
  if (err) return { route, error: err };
  return { route, page: pageAtRoute(state, route) };
}

/**
 * Whether a root is a section the macro could place: a theme section, or a project section (a fork, a unique
 * copy, a custom or code component) the tool lists. Anything else, such as hand-built layout or a theme's block
 * placed there by hand, is never removed by it.
 */
function expressible(state: ProjectState, page: PageDoc, id: string): boolean {
  const n = page.nodes[id];
  if (n?.kind !== 'instance') return false;
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return (def?.owner === 'theme' && !isThemeBlock(def)) || (def?.owner === 'project' && def.category !== 'shell');
}

/**
 * Whether a slot's child is a block the macro could place there, so a slot sent without it removes it: a theme block or
 * a project element component. Anything else (text, an image, a container built by hand), and a block holding content
 * of its own in its slots, stays.
 */
function expressibleBlock(state: ProjectState, nodes: Record<string, GraphNode>, id: string): boolean {
  const n = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
  if (n?.kind !== 'instance' || Object.values(n.slots ?? {}).some((ids) => ids.length)) return false;
  return isBlock(state, n.definitionId);
}

/** Whether a definition is one the macro places in slots: a theme block, or a project component that inserts as an element. */
function isBlock(state: ProjectState, definitionId: string): boolean {
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  return (
    !!def && def.category !== 'shell' && (isThemeBlock(def) || (def.owner === 'project' && definitionRole(state, def.id) === 'element'))
  );
}

/**
 * A list sent for an existing section sets which items there are and their order, but an item keeps the stored
 * fields it leaves out. It is the stored item with its id or, when it has no id, the one item with the same
 * title (the list's titleField). Never by position: a reordered or replaced list must not move a portrait or
 * link to another item. An unmatched item is new: it starts from the field defaults with a fresh id, so it never
 * takes over a removed item's id or a link still waiting there. Returns the stored id each item kept, if any.
 */
/**
 * Move the email or phone links of a stored item to the visible text a sent copy of it changes, when the link
 * opened the old text and the sent copy leaves the link out (see followText). Returns the link fields it moved.
 */
export function followStoredLinks(
  def: ComponentDefinition | undefined,
  prop: string,
  stored: ListItem | undefined,
  sent: unknown,
  merged: unknown
): string[] {
  if (!def || !stored || !sent || typeof sent !== 'object' || !merged || typeof merged !== 'object') return [];
  const row = sent as Record<string, unknown>;
  const out = merged as Record<string, unknown>;
  const pairs = itemLinkPairs(def, prop);
  if (!pairs.length) return [];
  // Pairs exist only on a list property.
  const fields = (def.properties[prop] as Extract<PropSchema, { type: 'list' }>).fields;
  const moved: string[] = [];
  for (const { text, link } of pairs) {
    if (!Object.hasOwn(row, text) || Object.hasOwn(row, link)) continue;
    // Compare the text as it will be stored: a one-line field joins its lines.
    const field = fields[text];
    const shown = field.type === 'string' && !field.multiline ? joinedLines(row[text]) : row[text];
    const to = followText(stored[text], shown, stored[link]);
    if (!to) continue;
    out[link] = to;
    moved.push(link);
  }
  return moved;
}

/**
 * Merge sent list items with the stored ones they stand for, so fields the sender left out keep their values. `shown`
 * gives a stored item as it shows (a page list's empty fields filled from their pages), which is what the sender saw.
 */
export function withStoredFields(
  schema: Extract<PropSchema, { type: 'list' }>,
  sent: unknown[],
  stored: unknown[],
  shown: (item: ListItem) => Record<string, unknown> = (item) => item
): { items: unknown[]; ids: Array<string | undefined> } {
  const all = stored.filter((i): i is ListItem => !!i && typeof i === 'object' && typeof (i as ListItem).id === 'string');
  // An id two stored items share names neither of them.
  const items = all.filter((i) => all.filter((x) => x.id === i.id).length === 1);
  const byId = new Map(items.map((i) => [i.id, i]));
  const isRow = (it: unknown): it is Record<string, unknown> => !!it && typeof it === 'object' && !Array.isArray(it);
  const used = new Set<string>();
  // Items that name their id claim it first, so a title can never take an item another one asked for.
  const matched = sent.map((it) => {
    const id = isRow(it) && typeof it.id === 'string' ? it.id : undefined;
    if (id === undefined || !byId.has(id) || used.has(id)) return undefined;
    used.add(id);
    return byId.get(id);
  });
  /**
   * Match each item without an id to the one stored item with the same key, when only one sent item has that key
   * (with `unclaimed`, only one of those an id has not already matched).
   */
  const matchBy = (
    keyOf: (it: unknown) => string | undefined,
    eligible: (it: Record<string, unknown>) => boolean = () => true,
    storedKey: (it: ListItem) => string | undefined = keyOf,
    unclaimed = false
  ) => {
    const count = (k: string) => sent.filter((x, j) => keyOf(x) === k && !(unclaimed && matched[j])).length;
    const countStored = (k: string) => all.filter((x) => storedKey(x) === k).length;
    sent.forEach((it, i) => {
      if (matched[i] || !isRow(it) || typeof it.id === 'string' || !eligible(it)) return;
      const k = keyOf(it);
      if (k === undefined || count(k) !== 1 || countStored(k) !== 1) return;
      const old = items.find((x) => storedKey(x) === k);
      if (!old || used.has(old.id)) return;
      used.add(old.id);
      matched[i] = old;
    });
  };
  const teaser = schema.pageTeaser;
  // A page list's cards are told apart by the page they stand for: a card sent for another page is a new card, even
  // under the same title. Only one sent without a page is matched by its title, so it keeps the page it had.
  // A page link, or a page's ID sent as it is (which the engine also takes).
  const pageOf = (it: unknown) => {
    const l = teaser && isRow(it) ? (it[teaser.link] as Partial<LinkValue> | string | undefined) : undefined;
    if (typeof l === 'string') return l && !/[/:#@]/.test(l) ? l : undefined;
    return l && typeof l === 'object' && l.type === 'page' && typeof l.target === 'string' && l.target ? l.target : undefined;
  };
  // A card an id already claimed is that card, wherever it now points: it leaves the page it names to the others.
  if (teaser) matchBy(pageOf, undefined, undefined, true);
  const field = schema.titleField;
  if (field) {
    const titleOf = (it: unknown) => {
      const t = isRow(it) ? it[field] : undefined;
      return typeof t === 'string' && t.trim() ? t : undefined;
    };
    // A card is known by the title it shows, its page's own while it has none.
    matchBy(
      titleOf,
      (it) => !teaser || it[teaser.link] === undefined,
      (it) => titleOf(teaser ? shown(it) : it)
    );
  }
  // A card's field sent back as the page shows it stays empty, so it keeps following the page: only while the card
  // still stands for that page (a card pointed elsewhere keeps the text it was sent).
  const follows = teaser ? teaserFields(teaser).map(([f]) => f) : [];
  const unchanged = (old: ListItem, f: string, v: unknown) => {
    if (!followsPage(old[f])) return false;
    const now = shown(old)[f];
    if (typeof v === 'string') return typeof now === 'string' && v.trim() === now.trim();
    const img = v as Partial<ImageValue> | null;
    const was = now as Partial<ImageValue> | undefined;
    return (
      !!img &&
      typeof img === 'object' &&
      !!was &&
      typeof was === 'object' &&
      !!img.assetId &&
      img.assetId === was.assetId &&
      String(img.alt ?? '').trim() === String(was.alt ?? '').trim() &&
      !img.decorative
    );
  };
  return {
    items: sent.map((it, i) => {
      if (!isRow(it)) return it;
      const { id: _id, ...fields } = it;
      const old = matched[i];
      if (!old) return fields;
      const samePage = !teaser || !Object.hasOwn(fields, teaser.link) || (pageOf(fields) !== undefined && pageOf(fields) === pageOf(old));
      if (samePage) for (const f of follows) if (Object.hasOwn(fields, f) && unchanged(old, f, fields[f])) delete fields[f];
      return { ...structuredClone(old), ...fields, id: old.id };
    }),
    ids: matched.map((m) => m?.id)
  };
}

type Slot = { kind: 'keep'; id: string; section?: number } | { kind: 'new'; section: number };

/**
 * Decide a list's new order: the requested placements, with anything not requested left where it was. Used for a
 * page's sections and for the blocks in one slot of a section. A placement is matched to an existing instance of its
 * exact definition first; only a catalogue request (with a publicId) then falls back to any instance of that
 * component, such as a fork made by Edit everywhere. `removable` says which unrequested ones `removeOthers` takes.
 */
function planSections(
  state: ProjectState,
  nodes: Record<string, GraphNode>,
  roots: readonly string[],
  sections: Array<{ defId: string; publicId?: string; pack?: string }>,
  removeOthers: boolean,
  removable: (id: string) => boolean,
  /** Whether a placement of another definition of the component may stand for a catalogue request. */
  standsIn: (n: InstanceNode) => boolean = () => true
): { slots: Slot[]; removed: string[]; kept: string[] } {
  const used = new Set<string>();
  const claim = (test: (n: InstanceNode) => boolean) => {
    const id = roots.find((r) => {
      const n = Object.hasOwn(nodes, r) ? nodes[r] : undefined;
      return !used.has(r) && n?.kind === 'instance' && test(n);
    });
    if (id) used.add(id);
    return id;
  };
  const matches = sections.map((s) => claim((n) => n.definitionId === s.defId));
  sections.forEach((s, i) => {
    // Only a placement of the same theme's design: two themes may each ship one under the same componentId (#3801).
    if (!matches[i] && s.publicId)
      matches[i] = claim((n) => {
        const def = state.components[n.definitionId];
        return def?.componentId === s.publicId && definitionPack(state, def) === s.pack && standsIn(n);
      });
  });
  const wanted: Slot[] = matches.map((id, i) => (id ? { kind: 'keep', id, section: i } : { kind: 'new', section: i }));
  const others = roots.filter((id) => !used.has(id));
  const removed = removeOthers ? others.filter(removable) : [];
  const kept = others.filter((id) => !removed.includes(id));
  const slots = [...wanted];
  for (const id of kept) slots.splice(Math.min(roots.indexOf(id), slots.length), 0, { kind: 'keep', id });
  return { slots, removed, kept };
}

/** What a page call says of a menu its author locked (#2404), which took no link. */
const onlyPageWarning = (menus: string[]) =>
  `Home is the site's only page, so no link to it was added to the ${menus.join(' and ')}: the menu would lead only to the page it is on. Home's link joins by itself with the first other page added to the menu.`;
const lockedMenuWarning = (menus: string[]) =>
  `The ${menus.join(' and ')} is locked by the author, so no link was added to its menu. Tell the author they can unlock it in the editor.`;

/**
 * A page call whose arguments did not parse still replaces the draft its page holds: a repair must not build on the
 * draft before it, which would apply what this call meant to change.
 */
export function supersedeDraft(state: ProjectState, memory: MacroMemory, args: unknown) {
  const { slug, repair, sections } = (args && typeof args === 'object' ? args : {}) as {
    slug?: unknown;
    repair?: unknown;
    sections?: unknown;
  };
  // Only a call that sends the page's sections replaces their draft. A repair that did not parse changed nothing the
  // draft holds: the draft is still the page as last sent.
  if (typeof slug !== 'string' || sections === undefined || repair === true) return;
  const { route, error } = findPage(state, slug);
  if (!error && memory.drafts.has(route)) (memory.replaced ??= new Set()).add(route);
}

/** Sorted IDs of a page's linked translation peers, for checking whether a translation link changed. */
function translationPeerIds(state: ProjectState, pageId: string): string[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  return page
    ? translationPeers(state, page)
        .map((p) => p.id)
        .sort()
    : [];
}

/**
 * Keep only the fields on a validated `page.update` whose stored effect differed from `beforePage`, or null when the
 * update changed nothing. Runs after scratch apply so engine validation and normalization already ran on the full op.
 */
function prunePageUpdate(
  op: Extract<EditOperation, { type: 'page.update' }>,
  beforePage: PageDoc,
  afterPage: PageDoc,
  beforePeers: string[],
  afterPeers: string[]
): Extract<EditOperation, { type: 'page.update' }> | null {
  const malformedSeo = !beforePage.seo || typeof beforePage.seo !== 'object' || Array.isArray(beforePage.seo);
  const beforeSeo = malformedSeo ? undefined : beforePage.seo;
  const afterSeo = afterPage.seo && typeof afterPage.seo === 'object' && !Array.isArray(afterPage.seo) ? afterPage.seo : undefined;
  const kept: Partial<Omit<Extract<EditOperation, { type: 'page.update' }>, 'type' | 'pageId'>> = {};
  if (op.title !== undefined && afterPage.title !== beforePage.title) kept.title = op.title;
  if (op.navLabel !== undefined && afterPage.navLabel !== beforePage.navLabel) kept.navLabel = op.navLabel;
  if (op.description !== undefined && afterSeo?.description !== beforeSeo?.description) kept.description = op.description;
  if (op.seoTitle !== undefined && afterSeo?.title !== beforeSeo?.title) kept.seoTitle = op.seoTitle;
  if (op.socialImage !== undefined && afterSeo?.socialImage !== beforeSeo?.socialImage) kept.socialImage = op.socialImage;
  if (op.noindex !== undefined && Boolean(afterSeo?.noindex) !== Boolean(beforeSeo?.noindex)) kept.noindex = op.noindex;
  if (op.nofollow !== undefined && Boolean(afterSeo?.nofollow) !== Boolean(beforeSeo?.nofollow)) kept.nofollow = op.nofollow;
  if (op.searchHidden !== undefined && Boolean(afterSeo?.searchHidden) !== Boolean(beforeSeo?.searchHidden))
    kept.searchHidden = op.searchHidden;
  if (op.showHeader !== undefined && showsPart(afterPage, 'header') !== showsPart(beforePage, 'header')) kept.showHeader = op.showHeader;
  if (op.showFooter !== undefined && showsPart(afterPage, 'footer') !== showsPart(beforePage, 'footer')) kept.showFooter = op.showFooter;
  if (op.preferStaticHtml !== undefined && afterPage.preferStaticHtml !== beforePage.preferStaticHtml)
    kept.preferStaticHtml = op.preferStaticHtml;
  if (op.canonical !== undefined && afterSeo?.canonical !== beforeSeo?.canonical) kept.canonical = op.canonical;
  if (op.structuredData !== undefined && (malformedSeo || !sameValue(beforeSeo?.structuredData, afterSeo?.structuredData)))
    kept.structuredData = op.structuredData;
  if (op.draft !== undefined && (afterPage.draft === true) !== (beforePage.draft === true)) kept.draft = op.draft;
  if (op.language !== undefined && afterPage.language !== beforePage.language) kept.language = op.language;
  if (
    op.linkTranslationTo !== undefined &&
    (beforePage.translationGroup !== afterPage.translationGroup ||
      !sameValue(beforePage.translationReview, afterPage.translationReview) ||
      !sameValue(beforePeers, afterPeers))
  ) {
    kept.linkTranslationTo = op.linkTranslationTo;
  }
  return Object.keys(kept).length ? { type: 'page.update', pageId: op.pageId, ...kept } : null;
}

export async function runUpsert(
  rawArgs: UpsertArgs,
  host: ToolHost,
  callId: string,
  memory: MacroMemory
): Promise<ToolOutcome | ResultOutcome> {
  const fingerprint = JSON.stringify(rawArgs);
  const revision = host.revision();
  const prior = memory.replay.get(callId);
  if (prior) {
    if (prior.args === fingerprint) return replayed(prior.result);
    return toolError('INVALID_ARGUMENT', 'That tool call ID was already used for a different request.');
  }
  // Kept whole, with the revision it was made at, so a replay says exactly what the call said the first time.
  const outcome = stamp(await compileAndApply(rawArgs, host, callId, memory), revision);
  memory.replay.set(callId, { args: fingerprint, result: outcome.content });
  return outcome;
}

async function compileAndApply(rawArgs: UpsertArgs, host: ToolHost, callId: string, memory: MacroMemory): Promise<ToolOutcome> {
  const state = host.state();
  const found = findPage(state, rawArgs.slug);
  if (found.error) return fieldError([{ field: 'slug', message: found.error }], 'Nothing was applied.');
  const { route, page } = found;
  // A run limited to one page builds only that page: never another one, nor a new one.
  const limit = host.pageLimit?.() ?? null;
  if (limit && page?.id !== limit.pageId) {
    const own = Object.hasOwn(state.pages, limit.pageId) ? state.pages[limit.pageId].route : null;
    const message = own
      ? `This request is limited to ${limit.label} (${own}), so upsert_page_with_sections can only build that page, not ${route}. Nothing was applied. Use slug "${own}", or ask the user with request_clarification (widenScope: true) before changing other pages.`
      : `${limit.label} is no longer in the site. Nothing was applied.`;
    return toolError('SCOPE_MISMATCH', message);
  }

  // Each section's anchor, entrance and form tool go with it from here, by the index the call gave it.
  const sentAt = new Map<number, number>();
  if (rawArgs.placements) {
    const { placements, ...rest } = rawArgs;
    const sent = [...(rest.sections ?? [])];
    const bad: FieldIssue[] = [];
    placements.forEach(({ index, ...fields }, k) => {
      // A repair sending one index twice keeps the last, as the draft merge below does.
      const i = rest.repair ? sent.findLastIndex((s) => s.index === index) : index < sent.length ? index : -1;
      if (i < 0 || sentAt.has(index)) {
        bad.push({
          field: `placements[${k}].index`,
          message: sentAt.has(index)
            ? `another placement names section ${index}`
            : rest.repair
              ? `no section sent with this repair has index ${index}`
              : `sections has ${sent.length ? `indexes 0 to ${sent.length - 1}` : 'no sections'}`
        });
        return;
      }
      sentAt.set(index, k);
      sent[i] = { ...sent[i], placement: { ...sent[i].placement, ...fields } };
    });
    if (bad.length) return fieldError(bad, 'Nothing was applied.');
    rawArgs = { ...rest, ...(rest.sections ? { sections: sent } : {}) };
  }
  // The prices each section made up go with it from here too, by its index, as places within its props. A section
  // names them only through the call's samplePrices: what it holds of its own is the page tool's, from a draft.
  if (rawArgs.sections?.some((s) => s.samplePrices !== undefined))
    rawArgs = { ...rawArgs, sections: rawArgs.sections.map(({ samplePrices: _p, ...s }) => s) };
  if (rawArgs.samplePrices) {
    const { samplePrices, ...rest } = rawArgs;
    const sent = [...(rest.sections ?? [])];
    const bad: FieldIssue[] = [];
    samplePrices.forEach((place, k) => {
      const m = /^\s*sections\[(\d+)\]\.props\.(.+)$/.exec(place);
      const index = m ? Number(m[1]) : -1;
      const i = !m ? -1 : rest.repair ? sent.findLastIndex((s) => s.index === index) : index < sent.length ? index : -1;
      if (i < 0) {
        bad.push({
          field: `samplePrices[${k}]`,
          message: !m
            ? 'name a price by its place, such as "sections[2].props.plans[0].price"'
            : rest.repair
              ? `no section sent with this repair has index ${index}`
              : `sections has ${sent.length ? `indexes 0 to ${sent.length - 1}` : 'no sections'}`
        });
        return;
      }
      sent[i] = { ...sent[i], samplePrices: [...(sent[i].samplePrices ?? []), m![2].trim()] };
    });
    if (bad.length) return fieldError(bad, 'Nothing was applied.');
    rawArgs = { ...rest, ...(rest.sections ? { sections: sent } : {}) };
  }
  /** Where a section's placement fields are named in an error: in this call's placements, or else as its draft holds them. */
  const placementAt = (i: number) => (sentAt.has(i) ? `placements[${sentAt.get(i)}].` : `sections[${i}].placement.`);

  // Repairing: the rejected page is still held, so only the named sections come back.
  let args: UpsertArgs = rawArgs;
  if (rawArgs.repair) {
    const draft = memory.drafts.get(route);
    if (!draft)
      return fieldError(
        [{ field: 'repair', message: `there is no rejected draft of ${route}` }],
        'Send the whole page in sections, without repair.'
      );
    if (memory.outdated?.has(route))
      return fieldError(
        [{ field: 'repair', message: `the author saved edits of their own since that draft of ${route} was rejected` }],
        'Read the page again, then send it whole in sections, without repair.'
      );
    if (memory.replaced?.has(route))
      return fieldError(
        [{ field: 'repair', message: `a later call for ${route} replaced that draft, and it could not be read` }],
        'Send the whole page in sections, without repair.'
      );
    if (draft.pageId !== (page?.id ?? null)) {
      memory.drafts.delete(route);
      return fieldError(
        [{ field: 'repair', message: `${route} changed since that draft was rejected` }],
        'Send the whole page in sections, without repair.'
      );
    }
    const merged = [...draft.sections];
    const issues: FieldIssue[] = [];
    if (!rawArgs.sections?.length) issues.push({ field: 'sections', message: 'send the sections to repair, each with its index' });
    (rawArgs.sections ?? []).forEach(({ index, ...section }, n) => {
      if (index === undefined) issues.push({ field: `sections[${n}].index`, message: 'required with repair' });
      else if (index >= merged.length)
        issues.push({ field: `sections[${n}].index`, message: `the draft has sections 0 to ${merged.length - 1}` });
      // Its placement fields not sent again stay as the draft held them, as the sections not repaired keep theirs.
      else {
        // The prices it made up: those the repair names for it, or else those of the draft's still at the same place
        // with the same text in the section sent again.
        const draft = merged[index];
        const kept = (draft.samplePrices ?? []).filter((p) => {
          const was = priceTextIn(draft.props ?? {}, p);
          return typeof was === 'string' && priceTextIn(section.props ?? {}, p) === was;
        });
        const prices = section.samplePrices ?? kept;
        const { samplePrices: _p, ...rest } = section;
        merged[index] = {
          ...(draft.placement ? { ...rest, placement: { ...draft.placement, ...section.placement } } : rest),
          ...(prices?.length ? { samplePrices: prices } : {})
        };
      }
    });
    if (issues.length) return fieldError(issues, 'Nothing was applied.');
    const { repair: _r, sections: _s, ...meta } = rawArgs;
    const { pageId: _p, ...held } = draft;
    args = { ...held, ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)), sections: merged };
  }
  if (!args.sections && !page)
    return fieldError([{ field: 'sections', message: 'a new page needs at least one section' }], 'Nothing was applied.');
  if (args.language?.trim() && !isLanguageCode(args.language.trim()))
    return fieldError([{ field: 'language', message: 'use a language code such as "fr" or "en-GB"' }], 'Nothing was applied.');
  const image = args.socialImage?.trim();
  if (image && !(Object.hasOwn(state.assets.assets, image) && state.assets.assets[image].kind === 'image'))
    return fieldError(
      [
        {
          field: 'socialImage',
          message: `no library image has the assetId "${image}". Use an assetId search_assets returns, or "" for the site's image`
        }
      ],
      'Nothing was applied.'
    );
  let linkTranslationTo: string | null | undefined;
  if (args.translationOf !== undefined) {
    const other = args.translationOf.trim() ? findPage(state, args.translationOf) : null;
    if (other && (other.error || !other.page))
      return fieldError([{ field: 'translationOf', message: other.error ?? `there is no page at ${other.route}` }], 'Nothing was applied.');
    linkTranslationTo = other ? other.page!.id : null;
  }
  const sections = args.sections ?? [];
  const keepDraft = () => {
    const { repair: _r, sections: _s, ...meta } = args;
    if (!sections.length) return;
    memory.drafts.set(route, { ...meta, pageId: page?.id ?? null, sections: sections.map(({ index: _i, ...section }) => section) });
    memory.outdated?.delete(route);
    memory.replaced?.delete(route);
  };

  // Check against the project as it will be once the page exists, so a page can link to itself.
  const pageId = page?.id ?? newId('pg');
  const title = (args.title ?? page?.title ?? titleFromRoute(route)).trim();
  if (!title) return fieldError([{ field: 'title', message: 'the title is empty' }], 'Nothing was applied.');
  // A new draft is made one as it is created, so it never takes over an old address kept at its route (#1363).
  const createOp: EditOperation | null = page
    ? null
    : { type: 'page.create', pageId, title, route, ...(args.draft ? { draft: true } : {}) };
  const scratch = structuredClone(state);
  if (createOp) {
    try {
      applyOperation(scratch, createOp);
    } catch (e) {
      return fieldError([{ field: 'slug', message: (e as Error).message }], 'Nothing was applied.');
    }
  }

  const issues: FieldIssue[] = [];
  const owner = { kind: 'page' as const, id: pageId };
  const resolved = sections.map((s) => sectionDefinition(scratch, s.componentId, s.packId));
  type Resolved = NonNullable<(typeof resolved)[number]>;
  // Only a catalogue request may match another definition of the same component, of the same theme; a project one names its own.
  const wantOf = (r: Resolved | null) =>
    r
      ? 'componentId' in r.ref
        ? { defId: r.def.id, publicId: r.def.componentId, pack: definitionPack(scratch, r.def) }
        : { defId: r.def.id }
      : { defId: '' };
  const nodes = page?.nodes ?? {};
  // Where each section lands decides what its values are checked against: a placement it updates is checked
  // against its own stored values, as the engine checks them, so a value sent back unchanged is never refused.
  // A section that names no component matches nothing.
  // Locked sections and elements (#2404) stay as the author left them: one this call names is matched and left alone,
  // one it leaves out is never removed, and neither is moved. The rest of the page is built around them.
  /** The node is locked, or inside a locked one: nothing it holds may change. */
  const locked = (id: string) => !!page && !!lockedAt(page, id);
  /** The node, or something inside it, is locked: it may not be removed or moved. */
  const pinned = (id: string) => locked(id) || (!!page && !!lockedInside(page, id));
  /** The locked sections and blocks the call matched or would have taken, left as they are: said in the result. */
  const leftLocked = new Set<string>();
  const plan = planSections(
    scratch,
    nodes,
    page?.rootIds ?? [],
    resolved.map(wantOf),
    !!args.removeOtherSections && !!args.sections,
    (id) => expressible(scratch, page!, id) && !pinned(id)
  );
  if (args.removeOtherSections && args.sections)
    for (const id of plan.kept) if (pinned(id) && expressible(scratch, page!, id)) leftLocked.add(id);
  const updates = new Map<number, InstanceNode>();
  for (const slot of plan.slots)
    if (slot.kind === 'keep' && slot.section !== undefined) updates.set(slot.section, page!.nodes[slot.id] as InstanceNode);

  if (host.deviceSections?.canMove && page && !args.removeOtherSections) {
    // A local model may echo the whole page to move one section, changing
    // copy or restoring defaults in the process. Move existing IDs in a
    // separate step. New placements and explicit replacements still work.
    const retained = plan.slots.filter((slot) => slot.kind === 'keep');
    if (retained.some((slot, index) => slot.id !== page.rootIds[index]))
      return fieldError(
        [{ field: 'sections', message: 'This would also rearrange existing sections' }],
        'Nothing was applied. Read the whole page with read_page, then use move_section with nodeId and after. Make any content changes separately.'
      );
    // A partial page write cannot name which duplicate it means. Matching the
    // first silently edits the wrong placement. An edit by nodeId is exact.
    const targeted = new Set([...updates.values()].map((n) => n.id));
    for (const [i, node] of updates) {
      const want = wantOf(resolved[i]);
      const ambiguous = page.rootIds.some((id) => {
        const other = nodes[id];
        if (targeted.has(id) || other?.kind !== 'instance') return false;
        if (other.definitionId === node.definitionId) return true;
        const def = scratch.components[other.definitionId];
        return !!want.publicId && def?.componentId === want.publicId && definitionPack(scratch, def) === want.pack;
      });
      if (ambiguous)
        return fieldError(
          [{ field: `sections[${i}].componentId`, message: 'This design occurs more than once on the page' }],
          'Nothing was applied. Read the page and use edit_section with the intended nodeId, or add_section for a new section.'
        );
    }
    const read = host.sectionRead?.();
    for (const [i, node] of updates) {
      const def = scratch.components[node.definitionId];
      for (const [prop, sent] of Object.entries(sections[i].props ?? {})) {
        const schema = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
        if (schema?.type !== 'list' || schema.feed || !Array.isArray(sent) || Object.hasOwn(node.listSources ?? {}, prop)) continue;
        const stored = node.props[prop] ?? schema.default;
        if (!Array.isArray(stored) || sent.length >= stored.length) continue;
        const seen = read?.pageId === page.id && read.revision === host.revision() ? read.props.get(node.id)?.[prop] : undefined;
        if (!Array.isArray(seen) || seen.length !== stored.length || stored.some((row, index) => !row?.id || row.id !== seen[index]?.id))
          return fieldError(
            [{ field: `sections[${i}].props.${prop}`, message: 'This would remove items without reading the complete list' }],
            'Nothing was applied. Read this section by nodeId first and use edit_section to change one item.'
          );
      }
    }
  }

  /** One section or slotted block as it will be written: to the node it updates, or to a new node with this ID. */
  type Placement = {
    def: ComponentDefinition;
    ref: Resolved['ref'];
    props: Record<string, unknown>;
    deferred: DeferredLink[];
    variants?: Record<string, string>;
    /** The field path its problems are reported under, such as "sections[1].slots.primary[0]". */
    path: string;
    nodeId: string;
    node?: InstanceNode;
    /** The componentId it was sent with, and the other theme it named, if any. */
    sent: { componentId: string; packId?: string };
    /** The prices in its props the call made up, as places within them ("plans[0].price"). */
    samplePrices?: string[];
  };
  const place = (s: SectionInput | BlockInput, r: Resolved, path: string, node: InstanceNode | undefined): Placement => {
    // The options of the definition the placement writes to: an existing fork of a catalogue component may differ.
    const placed = node && Object.hasOwn(scratch.components, node.definitionId) ? scratch.components[node.definitionId] : r.def;
    const variants = chooseVariants(placed, s.variant, s.variants, `${path}.`, issues);
    const nodeProps = node ? (scratch.components[node.definitionId]?.properties ?? {}) : {};
    // A list's items stand for the stored items they are merged with below, by id or else by title.
    const itemIds = (prop: string, sent: unknown[]) => {
      const schema = Object.hasOwn(nodeProps, prop) ? nodeProps[prop] : undefined;
      const list = node?.props[prop];
      return schema?.type === 'list' && Array.isArray(list)
        ? withStoredFields(schema, sent, list, (item) => effectiveItem(scratch, schema, item)).ids
        : [];
    };
    for (const key of Object.keys(s.props ?? {})) {
      const hidden = connectedListIssue(node, key, `${path}.props.${key}`);
      if (hidden) issues.push(hidden);
    }
    const { props, deferred } = checkProps(placed, s.props ?? {}, scratch, `${path}.props`, issues, node?.props, itemIds);
    // A new placement's node ID is chosen here, so the blocks of a new section can go into it in the same batch.
    // The prices it made up are prices it sends, as text in a text field of the design it writes to.
    const named = 'samplePrices' in s ? (s as SectionInput).samplePrices : undefined;
    const prices = named?.length ? [...new Set(named)] : undefined;
    for (const place of prices ?? []) {
      const prop = parsePricePath(place)?.prop;
      // A list connected to a collection shows its entries: a price written to its own items is never seen.
      const connected = prop !== undefined && !!node?.listSources && Object.hasOwn(node.listSources, prop);
      const problem = connected
        ? `${prop} shows a collection's entries: write the price in the entry, or disconnect the list first`
        : pricePathProblem(placed, s.props ?? {}, place);
      if (problem) issues.push({ field: `${path}.samplePrices`, message: `"${place}": ${problem}` });
    }
    return {
      def: r.def,
      ref: r.ref,
      props,
      deferred,
      variants,
      path,
      nodeId: node?.id ?? newId('n'),
      node,
      sent: { componentId: s.componentId, ...('packId' in r.ref && r.ref.packId ? { packId: r.ref.packId } : {}) },
      ...(prices ? { samplePrices: prices } : {})
    };
  };

  /** The blocks a section's call sends for one of its slots, and where each lands among what the slot holds. */
  type SlotPlan = { name: string; plan: ReturnType<typeof planSections>; blocks: Placement[] };
  const placeSlots = (s: SectionInput, section: Placement, at: string): SlotPlan[] => {
    if (s.slots === undefined) return [];
    const holder =
      section.node && Object.hasOwn(scratch.components, section.node.definitionId)
        ? scratch.components[section.node.definitionId]
        : section.def;
    const names = Object.keys(holder.slots ?? {});
    if (!names.length) {
      issues.push({
        field: `${at}.slots`,
        message: `"${holder.name}" has no slots. Leave slots out, or use a section that has them, such as layout.section`
      });
      return [];
    }
    const out: SlotPlan[] = [];
    for (const [name, list] of Object.entries(s.slots)) {
      if (!names.includes(name)) {
        issues.push({ field: `${at}.slots.${name}`, message: `"${holder.name}" has no slot "${name}". Slots: ${names.join(', ')}` });
        continue;
      }
      const decl = usableSlot(holder, name);
      const blocks = list.map((b, j) => {
        const path = `${at}.slots.${name}[${j}]`;
        const extra = Object.keys(b).filter((k) => !BLOCK_KEYS.has(k));
        for (const k of extra)
          issues.push({ field: `${path}.${k}`, message: 'a block takes only componentId, packId, variant, variants and props' });
        if (extra.length) return null;
        const r = blockDefinition(scratch, b.componentId, b.packId);
        if (!r) {
          const pack = namedPack(scratch, b.packId);
          const missing = pack ? namedPackProblem(pack, b.componentId, true) : null;
          if (missing) {
            issues.push({ field: `${path}.${missing.field}`, message: missing.message });
            return null;
          }
          const section = sectionDefinition(scratch, b.componentId, b.packId);
          const fits =
            slotBlocks(scratch)
              .filter((d) => !decl || takesComponent(decl, d))
              .map((d) => (d.owner === 'project' ? d.id : d.componentId))
              .join(', ') || 'none';
          issues.push({
            field: `${path}.componentId`,
            message: section
              ? `"${b.componentId}" is a section, not a block: it goes among the page's sections. Blocks for a slot: ${fits}`
              : `unknown block "${b.componentId}". Blocks for a slot: ${fits}`
          });
          return null;
        }
        if (decl && !takesComponent(decl, r.def)) {
          issues.push({
            field: `${path}.componentId`,
            message: `the “${decl.label}” slot of “${holder.name}” takes ${slotAccepts(decl, scratch)}, not “${r.def.name}”`
          });
          return null;
        }
        return r;
      });
      // A slot sent sets its blocks: those it leaves out go, and what is no block (text, a container) stays where it is.
      const held = section.node ? slotChildren(section.node, name) : [];
      // A copy of the block made a section is no longer the block: it stays, and the block is added.
      const plan = planSections(
        scratch,
        nodes,
        held,
        blocks.map(wantOf),
        true,
        (id) => expressibleBlock(scratch, nodes, id) && !pinned(id),
        (n) => isBlock(scratch, n.definitionId)
      );
      for (const id of plan.kept) if (pinned(id) && expressibleBlock(scratch, nodes, id)) leftLocked.add(id);
      const matched = new Map<number, InstanceNode>();
      for (const slot of plan.slots)
        if (slot.kind === 'keep' && slot.section !== undefined) matched.set(slot.section, nodes[slot.id] as InstanceNode);
      out.push({
        name,
        plan,
        blocks: blocks.flatMap((r, j) => (r ? [place(list[j], r, `${at}.slots.${name}[${j}]`, matched.get(j))] : []))
      });
    }
    return out;
  };

  const refusedPlacements: number[] = [];
  const compiled = sections.map((s, i) => {
    const at = `sections[${i}]`;
    const r = resolved[i];
    if (!r) {
      const pack = namedPack(scratch, s.packId);
      const missing = pack ? namedPackProblem(pack, s.componentId, false) : null;
      if (missing) {
        issues.push({ field: `${at}.${missing.field}`, message: missing.message });
        return null;
      }
      const block = blockDefinition(scratch, s.componentId, s.packId);
      if (block) {
        issues.push({ field: `${at}.componentId`, message: blockAsSection(scratch, block.def, s.componentId, pack) });
        return null;
      }
      const names = catalogueEntries(state)
        .filter((e) => !e.block)
        .map((e) => e.componentId)
        .join(', ');
      issues.push({ field: `${at}.componentId`, message: `unknown component "${s.componentId}". Components: ${names}` });
      return null;
    }
    const section = place(s, r, at, updates.get(i));
    // Its anchor, entrance and form tool, set on the placement it updates or on the one it places, by the ID place chose.
    const holder =
      section.node && Object.hasOwn(scratch.components, section.node.definitionId) ? scratch.components[section.node.definitionId] : r.def;
    const beforePlacement = issues.length;
    const content = placementOps(
      owner,
      section.nodeId,
      s.placement ?? {},
      placementFields(scratch, holder, section.node),
      placementAt(i),
      issues
    );
    if (issues.length > beforePlacement) refusedPlacements.push(i);
    return { ...section, content, slots: placeSlots(s, section, at) };
  });
  const repairNote =
    'Nothing was applied. Call again with repair: true and only the named sections, each with its index; the other sections are kept.';
  if (issues.length) {
    keepDraft();
    // The row number in placements need not be the section index a repair must use.
    const which = refusedPlacements.length === 1 ? 'index' : 'indexes';
    const withdraw = refusedPlacements.length
      ? ' For section ' +
        which +
        ' ' +
        refusedPlacements.join(', ') +
        ', send "" to withdraw a placement field. Omitted fields stay in the draft.'
      : '';
    return fieldError(issues, repairNote + withdraw);
  }
  const good = compiled as Array<NonNullable<(typeof compiled)[number]>>;

  // Compile: page, removals, sections in their final order, navigation, then links waiting for this page.
  const ops: EditOperation[] = [];
  /** The field an op writes, so an engine error is reported against it, and the section a repair resends. */
  const opField: Array<{ field: string; section: number } | null> = [];
  const push = (op: EditOperation, at: { field: string; section: number } | null = null) => {
    ops.push(op);
    opField.push(at);
  };
  // A language and a translation are set together, so a new version can join its translations in its own language.
  const settings = {
    ...(!createOp && args.title && args.title.trim() !== page!.title ? { title: args.title.trim() } : {}),
    ...(args.navLabel !== undefined ? { navLabel: args.navLabel } : {}),
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.seoTitle !== undefined ? { seoTitle: args.seoTitle } : {}),
    ...(args.socialImage !== undefined ? { socialImage: image || null } : {}),
    ...(args.noindex !== undefined ? { noindex: args.noindex } : {}),
    ...(args.nofollow !== undefined ? { nofollow: args.nofollow } : {}),
    ...(args.searchHidden !== undefined ? { searchHidden: args.searchHidden } : {}),
    ...(args.showHeader !== undefined ? { showHeader: args.showHeader } : {}),
    ...(args.showFooter !== undefined ? { showFooter: args.showFooter } : {}),
    ...(args.preferStaticHtml !== undefined ? { preferStaticHtml: args.preferStaticHtml } : {}),
    ...(args.canonical !== undefined ? { canonical: args.canonical } : {}),
    ...(args.structuredData !== undefined ? { structuredData: args.structuredData } : {}),
    ...(args.draft !== undefined ? { draft: args.draft } : {}),
    ...(args.language !== undefined ? { language: args.language.trim() } : {}),
    ...(linkTranslationTo !== undefined ? { linkTranslationTo } : {})
  };
  if (createOp) push(createOp);
  const pageUpdateOp: Extract<EditOperation, { type: 'page.update' }> | null = Object.keys(settings).length
    ? { type: 'page.update', pageId, ...settings }
    : null;
  if (pageUpdateOp) push(pageUpdateOp);

  for (const id of plan.removed) push({ type: 'node.remove', owner, nodeId: id });
  /** Where an anchor, entrance or form tool the engine refuses is named: by its field, as a property is. */
  const contentAt = (op: EditOperation, section: number) => ({
    field: op.type === 'node.setContent' ? `${placementAt(section)}${op.field}` : `sections[${section}]`,
    section
  });
  // An anchor a kept section gives up is let go before any section takes one, so sections can trade theirs in one call.
  // It goes to a name of its own on the way, so the links to it follow the section rather than the one that takes its
  // anchor (#6023), and takes its new anchor, or is cleared, once every section's own values are written: a link
  // this call points elsewhere no longer holds a clear back, and one it writes to the new anchor stays there.
  /** The anchors kept sections are giving up, each with the name it holds on the way. */
  const moving = new Map<string, string>();
  /** Each such section's own anchor write, made last. */
  const settling: Array<{ op: EditOperation; at: { field: string; section: number } | null }> = [];
  const wantedAnchors = new Set(
    good.flatMap((c) =>
      c.content.flatMap((op) => (op.type === 'node.setContent' && op.field === 'anchor' ? [String(op.value ?? '').replace(/^#/, '')] : []))
    )
  );
  const free = (id: string) =>
    !wantedAnchors.has(id) && !anchorsInUse(scratch, owner).has(id) && !sectionLinkUses(scratch, null, id).length;
  const anchorOp = (c: (typeof good)[number]) =>
    c.content.find((op) => op.type === 'node.setContent' && op.field === 'anchor') as
      Extract<EditOperation, { type: 'node.setContent' }> | undefined;
  const wantedAt = (c: (typeof good)[number]) => String(anchorOp(c)?.value ?? '').replace(/^#/, '');
  good.forEach((c, i) => {
    if (locked(c.nodeId)) return;
    const held = updates.get(i)?.anchor;
    const next = anchorOp(c);
    const wanted = wantedAt(c);
    if (!held || !next || wanted === held) return;
    const at = contentAt(next, i);
    // Only an anchor another section takes is let go early; one that is simply cleared waits for the rest.
    const taken = good.some((o, j) => j !== i && wantedAt(o) === held);
    if (!wanted && !taken) {
      settling.push({ op: next, at });
      return;
    }
    // A section whose code no longer places its anchor can still drop it, but holds no other on the way.
    const def = c.node ? scratch.components[c.node.definitionId] : undefined;
    if (!wanted && !anchorCapable(scratch, def)) {
      push(next, at);
      settling.push({ op: next, at: null });
      return;
    }
    let temporary = `so-moving-${newId('a')}`;
    while (!free(temporary)) temporary = `so-moving-${newId('a')}`;
    moving.set(held, temporary);
    wantedAnchors.add(temporary);
    push({ type: 'node.setContent', owner, nodeId: c.nodeId, field: 'anchor', value: temporary }, at);
    settling.push({ op: next, at });
  });
  /** A section's own values, without the anchor write `settling` makes last. */
  const ownContent = (c: (typeof good)[number]) => c.content.filter((op) => !settling.some((s) => s.op === op));
  /**
   * The fields a list write keeps from what an item held (withStoredFields) were read before the anchors moved: a
   * link there to an anchor on its way goes there too, so it follows its section to its new anchor.
   */
  const followMoving = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(followMoving);
    if (!value || typeof value !== 'object') return;
    const link = value as Partial<LinkValue>;
    const via = (a: unknown) => (typeof a === 'string' && sectionLinkShape(value) ? moving.get(a.replace(/^#/, '')) : undefined);
    if (link.type === 'anchor' && typeof link.target === 'string' && via(link.target)) link.target = via(link.target)!;
    else if (link.type === 'page' && link.target === pageId && via(link.anchor)) link.anchor = via(link.anchor)!;
    Object.values(value).forEach(followMoving);
  };
  // Places this call gives a value of its own. A link still waiting there is replaced by that value, never
  // filled later; an item field left out keeps its waiting link.
  const written = new Set<string>();
  const slotKey = (nodeId: string, prop: string, itemId = '', field = '') => JSON.stringify([nodeId, prop, itemId, field]);
  const superseded = (p: PendingLink) => p.pageId === pageId && written.has(slotKey(p.nodeId, p.prop, p.itemId, p.field));

  /**
   * The prices a write of one of a placement's properties names as made up (#3961). Those it already had stay while
   * their text does: a price sent again as it was is still a sample, until the author replaces it or keeps it.
   */
  const pricesFor = (c: Placement, prop: string): { samplePrices?: string[] } => {
    const named = (c.samplePrices ?? []).filter((p) => parsePricePath(p)?.prop === prop);
    return named.length ? { samplePrices: named } : {};
  };

  /** Write a placement's props and variants to the node it updates. */
  const update = (c: Placement, node: InstanceNode, at: { field: string; section: number }) => {
    const props = scratch.components[node.definitionId]?.properties ?? {};
    for (const [prop, value] of Object.entries(c.props)) {
      const schema = Object.hasOwn(props, prop) ? props[prop] : undefined;
      const stored = node.props[prop];
      if (schema?.type === 'list' && Array.isArray(value) && Array.isArray(stored)) {
        const merged = withStoredFields(schema, value, stored, (item) => effectiveItem(scratch, schema, item));
        const def = scratch.components[node.definitionId];
        merged.ids.forEach((id, i) => {
          if (!id) return;
          if (moving.size)
            for (const [f, kept] of Object.entries(merged.items[i] as object))
              if (f !== 'id' && !Object.hasOwn(value[i] as object, f)) followMoving(kept);
          for (const f of Object.keys(value[i] as object)) if (f !== 'id') written.add(slotKey(node.id, prop, id, f));
          // An item whose visible email or phone changes carries the link that opened it, as an edit to it would.
          for (const link of followStoredLinks(
            def,
            prop,
            (stored as ListItem[]).find((x) => x.id === id),
            value[i],
            merged.items[i]
          ))
            written.add(slotKey(node.id, prop, id, link));
        });
        push({ type: 'instance.setProp', owner, nodeId: node.id, prop, value: merged.items, ...pricesFor(c, prop) }, at);
        continue;
      }
      // An object merges what is sent over what it holds: only the fields sent are written.
      if (schema?.type === 'object' && value && typeof value === 'object' && !Array.isArray(value))
        for (const f of Object.keys(value)) written.add(slotKey(node.id, prop, '', f));
      else written.add(slotKey(node.id, prop));
      push({ type: 'instance.setProp', owner, nodeId: node.id, prop, value, ...pricesFor(c, prop) }, at);
    }
    // One choice per axis, so tone and layout set together each keep the other.
    for (const [axis, variant] of Object.entries(c.variants ?? {}))
      push({ type: 'instance.setVariant', owner, nodeId: node.id, variant, axis }, at);
  };

  /** Place a section's blocks in the slots it sends: removals first, so a full slot can take their replacements. */
  const fillSlots = (c: (typeof good)[number], section: number) => {
    for (const { name, plan: slotPlan, blocks } of c.slots) {
      const at = { field: `${c.path}.slots.${name}`, section };
      for (const id of slotPlan.removed) push({ type: 'node.remove', owner, nodeId: id }, at);
      const order = (c.node ? slotChildren(c.node, name) : []).filter((id) => !slotPlan.removed.includes(id));
      slotPlan.slots.forEach((slot, position) => {
        // A locked block stays where it is, as it is: the blocks moved around it take their places.
        if (slot.kind === 'keep' && locked(slot.id)) {
          if (slot.section !== undefined) leftLocked.add(slot.id);
          return;
        }
        if (slot.kind === 'new') {
          const b = blocks[slot.section];
          push(
            {
              type: 'node.insert',
              newNodeId: b.nodeId,
              owner,
              parentId: c.nodeId,
              slot: name,
              index: position,
              ...b.ref,
              ...(b.variants ? { variants: b.variants } : {}),
              props: b.props
            },
            { field: b.path, section }
          );
          order.splice(position, 0, b.nodeId);
          return;
        }
        if (pinned(slot.id) && order[position] !== slot.id && slot.section !== undefined) leftLocked.add(slot.id);
        if (!pinned(slot.id) && order[position] !== slot.id) {
          order.splice(order.indexOf(slot.id), 1);
          order.splice(position, 0, slot.id);
          push(
            { type: 'node.move', owner, nodeId: slot.id, parentId: c.nodeId, slot: name, index: position },
            slot.section === undefined ? at : { field: blocks[slot.section].path, section }
          );
        }
        if (slot.section !== undefined)
          update(blocks[slot.section], blocks[slot.section].node!, { field: blocks[slot.section].path, section });
      });
    }
  };

  const order = (page?.rootIds ?? []).filter((id) => !plan.removed.includes(id));
  if (args.sections) {
    plan.slots.forEach((slot, position) => {
      if (slot.kind === 'new') {
        const c = good[slot.section];
        push(
          {
            type: 'node.insert',
            newNodeId: c.nodeId,
            owner,
            index: position,
            ...c.ref,
            ...(c.variants ? { variants: c.variants } : {}),
            props: c.props,
            ...(c.samplePrices ? { samplePrices: c.samplePrices } : {})
          },
          { field: c.path, section: slot.section }
        );
        for (const op of c.content) push(op, contentAt(op, slot.section));
        order.splice(position, 0, c.nodeId);
        fillSlots(c, slot.section);
        return;
      }
      // A locked section, or one holding a locked element, stays where it is: the sections moved around it take their places.
      if (locked(slot.id)) {
        if (slot.section !== undefined) leftLocked.add(slot.id);
        return;
      }
      // One holding a locked element stays where it is too, and only its own values change.
      if (pinned(slot.id) && order[position] !== slot.id && slot.section !== undefined) leftLocked.add(slot.id);
      if (!pinned(slot.id) && order[position] !== slot.id) {
        order.splice(order.indexOf(slot.id), 1);
        order.splice(position, 0, slot.id);
        push(
          { type: 'node.move', owner, nodeId: slot.id, parentId: null, index: position },
          slot.section === undefined ? null : { field: `sections[${slot.section}]`, section: slot.section }
        );
      }
      if (slot.section === undefined) return;
      const c = good[slot.section];
      update(c, c.node!, { field: c.path, section: slot.section });
      for (const op of ownContent(c)) push(op, contentAt(op, slot.section));
      fillSlots(c, slot.section);
    });
    // In a repair, index addresses a rejected section. Otherwise, a partial upsert keeps
    // unmentioned sections in place. Do not claim a successful insertion at a different position.
    if (!rawArgs.repair) {
      const misplaced: FieldIssue[] = [];
      rawArgs.sections?.forEach(({ index }, i) => {
        if (index === undefined) return;
        const actual = order.indexOf(good[i].nodeId);
        if (actual !== index)
          misplaced.push({
            field: 'sections[' + i + '].index',
            message:
              'index identifies a section in a repair. With the other sections kept, this would land at position ' +
              actual +
              '. To insert at a specific position, use node.insert with index and parentId: null. Request the structure group first if needed.'
          });
      });
      if (misplaced.length) return fieldError(misplaced, 'Nothing was applied.');
    }
  }
  // Written above already when `at` is null.
  for (const { op, at } of settling) if (at) push(op, at);

  // Everything compiled so far, on a draft: an engine error is reported against the section or block that made it.
  // Validate the full candidate page.update on a separate probe so pruning cannot leave side effects (such as header
  // menu reordering) in `scratch` that the host will not execute once unchanged fields or the op itself are dropped.
  let prunedUpdate: Extract<EditOperation, { type: 'page.update' }> | null | undefined;
  for (const [i, op] of ops.entries()) {
    if (op === createOp) continue;
    try {
      if (op === pageUpdateOp) {
        const probe = structuredClone(scratch);
        const beforePage = scratch.pages[pageId];
        const beforePeers = translationPeerIds(scratch, pageId);
        applyOperation(probe, op);
        prunedUpdate = prunePageUpdate(op, beforePage, probe.pages[pageId], beforePeers, translationPeerIds(probe, pageId));
        if (prunedUpdate) applyOperation(scratch, prunedUpdate);
      } else {
        applyOperation(scratch, op);
      }
    } catch (e) {
      const at = opField[i];
      keepDraft();
      return fieldError([{ field: at ? at.field : 'page', message: (e as Error).message }], at ? repairNote : 'Nothing was applied.');
    }
  }
  if (pageUpdateOp) {
    const at = ops.indexOf(pageUpdateOp);
    if (prunedUpdate) ops[at] = prunedUpdate;
    else {
      ops.splice(at, 1);
      opField.splice(at, 1);
    }
  }
  const label = args.navLabel || page?.navLabel || title;
  const nav: Record<string, string> = {};
  /** The menu links this call asked for: a run limited to the page may add these to the shared menus, and no more. */
  const navigation: EditOperation[] = [];
  for (const [shell, wanted] of [
    ['header', args.addToHeaderNav],
    ['footer', args.addToFooterNav]
  ] as const) {
    if (!wanted) continue;
    const r = navOps(scratch, shell, pageId, label, !!createOp);
    // A locked menu has no operations: the page is built without a link, and the result says why.
    nav[shell] = r.status;
    for (const op of r.ops) {
      try {
        applyOperation(scratch, op);
      } catch (e) {
        keepDraft();
        return fieldError(
          [{ field: shell === 'header' ? 'addToHeaderNav' : 'addToFooterNav', message: (e as Error).message }],
          'Nothing was applied. Use a shorter navLabel, or leave this page out of that menu.'
        );
      }
      push(op);
      navigation.push(op);
    }
  }
  const onlyPageNav = Object.entries(nav)
    .filter(([, s]) => s === 'only_page')
    .map(([k]) => k);
  const pending = pendingLinkOps(scratch, memory, route, pageId, superseded, limit?.pageId);
  for (const op of pending.ops) push(op);

  // A node identifier from read_page is not a public fragment. An edit on
  // this page cannot create a missing anchor on a different existing page.
  if (host.deviceSections && page) {
    for (const op of ops) {
      if (op.type !== 'instance.setProp' || op.owner.kind !== 'page' || op.owner.id !== page.id) continue;
      const n = page.nodes[op.nodeId];
      if (n?.kind !== 'instance' || state.components[n.definitionId]?.properties[op.prop]?.type !== 'link') continue;
      let link: LinkValue;
      try {
        link = normalizeLink(op.value, state, op.prop);
      } catch {
        // The regular edit pipeline reports malformed field values.
        continue;
      }
      if (link.type === 'page' && link.anchor && link.target !== page.id && !pageIds(state, link.target).has(link.anchor))
        return fieldError(
          [{ field: op.prop, message: 'This section link has no matching public ID on its destination page' }],
          'Nothing was applied. For a quoted section heading, read the full destination page in Whole site, then the source section. Use the destination offered by edit_section.'
        );
    }
  }

  // Small local models sometimes echo a section along with a draft toggle. An empty or
  // reconstructed property can silently replace the author's work. Even a draft
  // flag already satisfied (and pruned above) must leave the rest of the page alone.
  // New pages still need content in their first call.
  if (
    host.deviceSections &&
    page &&
    args.draft !== undefined &&
    ops.some((op) => op !== prunedUpdate || Object.keys(op).some((k) => !['type', 'pageId', 'draft'].includes(k)))
  )
    return fieldError(
      [{ field: 'draft', message: 'Change the draft status of an existing page on its own' }],
      'Nothing was applied. Send only slug and draft. Read the page again before any separate requested edits.'
    );

  /** The locked sections and blocks left as they were, for the run to tell the author about. */
  const lockedNote = () =>
    leftLocked.size
      ? {
          lockedSections: [...leftLocked].map((id) => ({
            nodeId: id,
            name: page && Object.hasOwn(page.nodes, id) ? displayName(state, page.nodes[id]) : id
          })),
          lockedNote:
            'The author locked these, so they were left exactly as they are. If the request asked to change them, tell the author they are locked and can be unlocked in the editor.'
        }
      : {};
  // A partial upsert's input order is not the page order. An entry at input
  // index zero can still be last, after every section the tool preserved.
  const placed = (current?: PageDoc) =>
    good.map((c, i) => ({
      ...(host.deviceSections
        ? { inputIndex: i, ...(current?.rootIds.includes(c.nodeId) ? { position: current.rootIds.indexOf(c.nodeId) + 1 } : {}) }
        : { index: i }),
      nodeId: c.nodeId,
      // As it was sent, so it names the same design when sent again: a fork by its definition ID, another theme's with packId.
      ...c.sent,
      // A locked section took nothing this call sent it, its blocks included.
      ...(locked(c.nodeId)
        ? { locked: true }
        : c.slots.length
          ? { slots: Object.fromEntries(c.slots.map((slot) => [slot.name, slot.blocks.map((b) => ({ ...b.sent, nodeId: b.nodeId }))])) }
          : {})
    }));
  const unchanged = () => {
    // A partial update can repeat the link already on an existing button. Only
    // confirm the destination if the unlocked placement really stores that link.
    if (host.deviceSections && page && good.length === 1 && !locked(good[0].nodeId)) {
      const node = page.nodes[good[0].nodeId];
      const props = Object.entries(sections[0].props ?? {});
      if (node?.kind === 'instance' && props.length === 1) {
        const [field, sent] = props[0];
        if (
          state.components[node.definitionId]?.properties[field]?.type === 'link' &&
          isRow(sent) &&
          sent.type === 'page' &&
          typeof sent.target === 'string' &&
          Object.hasOwn(state.pages, sent.target) &&
          sameValue(node.props[field], sent)
        ) {
          return { field, ...unchangedLink(sent.target, state.pages[sent.target].route) };
        }
      }
    }
    return {
      ...(host.deviceSections ? { changed: false } : {}),
      note:
        host.deviceSections?.canMove && good.length && page && page.rootIds.length > 1
          ? 'Nothing changed. To move a section, read_page with pageId only, then move_section with nodeId and after.'
          : 'Nothing needed to change.'
    };
  };
  if (!ops.length) {
    // A repair is merged into the whole rejected draft: with nothing to change, the page already is that draft.
    if (rawArgs.repair) {
      memory.drafts.delete(route);
      memory.outdated?.delete(route);
      memory.replaced?.delete(route);
    }
    const lockedMenus = Object.entries(nav)
      .filter(([, s]) => s === 'locked')
      .map(([k]) => k);
    const warnings = [
      ...(lockedMenus.length ? [lockedMenuWarning(lockedMenus)] : []),
      ...(onlyPageNav.length ? [onlyPageWarning(onlyPageNav)] : [])
    ];
    return {
      ok: true,
      content: {
        ok: true,
        pageId,
        route,
        created: false,
        revision: host.revision(),
        ...(good.length ? { sections: placed(page) } : {}),
        ...(Object.keys(nav).length ? { navigation: nav } : {}),
        ...lockedNote(),
        ...(warnings.length ? { warnings } : {}),
        ...unchanged()
      }
    };
  }

  const res = await host.apply(ops, host.revision(), createOp ? `Add page ${title}` : `Update ${title}`, callId, { navigation });
  if (!res.ok) {
    keepDraft();
    return applyFailure(res);
  }

  // Record any links waiting for pages not built yet, where each section and block landed.
  const after = host.state();
  const saved = after.pages[pageId];
  // Links this call replaced, and any on this page whose place is gone or holds a value now, wait no longer.
  memory.pendingLinks = memory.pendingLinks.filter(
    (p) => !pending.filled.includes(p) && !superseded(p) && (p.pageId !== pageId || stillWaiting(after, p))
  );
  // Not those in a locked section, or locked themselves, which took nothing (#2404).
  const placements = good.flatMap((c) =>
    locked(c.nodeId) ? [] : [c, ...c.slots.flatMap((slot) => slot.blocks.filter((b) => !locked(b.nodeId)))]
  );
  for (const { nodeId, deferred } of placements) {
    for (const d of deferred) {
      if (d.itemIndex === undefined) {
        memory.pendingLinks.push({
          route: d.route,
          pageId,
          nodeId,
          prop: d.prop,
          ...(d.field !== undefined ? { field: d.field } : {}),
          ...(d.query ? { query: d.query } : {})
        });
        continue;
      }
      // An item's ID as the saved page has it: a new item's is made as it is written.
      const list = (saved?.nodes[nodeId] as InstanceNode | undefined)?.props[d.prop] as ListItem[] | undefined;
      const itemId = list?.[d.itemIndex]?.id;
      if (itemId)
        memory.pendingLinks.push({
          route: d.route,
          pageId,
          nodeId,
          prop: d.prop,
          itemId,
          field: d.field,
          ...(d.query ? { query: d.query } : {})
        });
    }
  }
  memory.drafts.delete(route);
  memory.outdated?.delete(route);
  memory.replaced?.delete(route);

  const waiting = [...new Set(memory.pendingLinks.map((p) => p.route))].filter((r) => !pageAtRoute(after, r));
  const fullNav = Object.entries(nav)
    .filter(([, s]) => s === 'full')
    .map(([k]) => k);
  const lockedNav = Object.entries(nav)
    .filter(([, s]) => s === 'locked')
    .map(([k]) => k);
  // The prices this call made up, as the page now holds them, and what the reply owes the author about them (#3961).
  const samplesNote = () => {
    if (!saved) return {};
    const shown = good.flatMap((c) => {
      const n = c.samplePrices?.length ? saved.nodes[c.nodeId] : undefined;
      if (n?.kind !== 'instance') return [];
      const named = new Set(c.samplePrices!.map((p) => parsePricePath(p)?.prop));
      return liveSamplePrices(n, after.components[n.definitionId]).flatMap((m) => (named.has(m.prop) ? [m.value] : []));
    });
    return shown.length
      ? {
          samplePrices: { prices: shown, note: 'Say in your reply that these are sample prices for the author to replace with real ones.' }
        }
      : {};
  };
  const blocked = args.draft === true ? exportBlockers(host.diagnostics()) : undefined;
  const content = {
    ok: true,
    pageId,
    route,
    created: !page,
    ...(blocked ? { exportBlocked: blocked } : {}),
    revision: res.revision,
    sections: placed(saved),
    ...(host.deviceSections && sameValue(state, after) ? unchanged() : {}),
    ...(Object.keys(nav).length ? { navigation: nav } : {}),
    ...(plan.kept.length ? { keptSections: plan.kept } : {}),
    ...lockedNote(),
    ...(waiting.length ? { linksWaitingForPages: waiting } : {}),
    ...samplesNote(),
    ...(fullNav.length || lockedNav.length || onlyPageNav.length
      ? {
          warnings: [
            ...(fullNav.length ? [`The ${fullNav.join(' and ')} navigation is full, so no link was added.`] : []),
            ...(lockedNav.length ? [lockedMenuWarning(lockedNav)] : []),
            ...(onlyPageNav.length ? [onlyPageWarning(onlyPageNav)] : [])
          ]
        }
      : {})
  };
  return { ok: true, mutated: true, ops, results: res.results, content };
}

/**
 * A section as a small model's page tool offers it, or null when it is left out: the catalogue sections marked
 * `fullListingOnly` wait until the project has them installed, and the options marked so leave their axes (never an
 * axis default, which a placement may already show). `def` is the definition the tool would type the section by.
 */
export function focusedListing(state: ProjectState, def: ComponentDefinition): ComponentDefinition | null {
  if (def.fullListingOnly && def.owner === 'theme' && !Object.hasOwn(state.components, def.id)) return null;
  const axes = def.variantAxes;
  const dropped = (a: VariantAxis, id: string) => !!a.options[id]?.fullListingOnly && id !== a.default;
  if (!axes || !Object.values(axes).some((a) => a && Object.keys(a.options ?? {}).some((id) => dropped(a, id)))) return def;
  return {
    ...def,
    variantAxes: Object.fromEntries(
      Object.entries(axes).map(([axis, a]) => [
        axis,
        { ...a, options: Object.fromEntries(Object.entries(a.options).filter(([id]) => !dropped(a, id))) }
      ])
    )
  };
}

/** The page's structured data as a JSON schema, for the tool schema built by hand. */
function structuredDataSchema(): JsonSchema {
  const schema = fixedJsonSchema(STRUCTURED_DATA_PATCH_BRIEF, { unrepresentable: 'any', io: 'input' }) as JsonSchema;
  return { ...schema, description: STRUCTURED_DATA_DESCRIPTION };
}

/**
 * The theme's contact form's props with each service's setting named for the one `provider` that reads it (#2018), so a
 * model never sets an endpoint or key on a form that sends with something else. The form's name is read whatever sends
 * it: it names the form in the site's analytics too (#3613).
 */
function formServiceNotes(def: ComponentDefinition, props: JsonSchema): JsonSchema {
  // A project's own copy may read them some other way: only the theme's form is described.
  if (def.owner !== 'theme' || !readsFormServices(def)) return props;
  const properties = { ...(props.properties as Record<string, JsonSchema>) };
  const settings = [
    ...Object.entries(FORM_SERVICES).map(([provider, service]) => [provider, service.prop]),
    // A Signup form's newsletter providers: each of their settings, read only when it is chosen.
    ...NEWSLETTER_PROVIDERS.providers.flatMap((p) => p.settings.map((s) => [p.id, s.prop]))
  ];
  for (const [provider, prop] of settings) {
    if (!Object.hasOwn(properties, prop)) continue;
    properties[prop] = {
      ...properties[prop],
      description: `Set only when provider is "${provider}"; leave it out otherwise.`
    };
  }
  // The form's name also names its submissions in the site's analytics (#3613), whatever sends it.
  if (Object.hasOwn(properties, 'formName'))
    properties.formName = {
      ...properties.formName,
      description:
        'The form’s name: Netlify Forms lists its messages under it (required when provider is "netlify"), the built-in form handler heads each message with it (provider "builtin", which delivers by email or webhook as the host’s environment says), and the site’s analytics count its submissions by it.'
    };
  // A made-up key would leave the form unable to send.
  if (Object.hasOwn(properties, TURNSTILE_PROP))
    properties[TURNSTILE_PROP] = {
      ...properties[TURNSTILE_PROP],
      description: 'Set only to a Cloudflare Turnstile site key the user gave, never its secret key; leave it out otherwise.'
    };
  return { ...props, properties };
}

/** The slots of the compact form, which name no section: a layout it names may not be one the tool offers. */
const COMPACT_SLOTS_DESCRIPTION =
  'For a section with slots (read_component names them): the blocks in each slot, in order. A slot sent sets its blocks: one of the same componentId is updated in place, others are added, and blocks left out go. Slots left out keep what they hold.';

/**
 * The one shape every section takes in the page tool's compact form: its componentId from `ids`, its variant choices and
 * its props, open, and its slots' blocks (from `blockIds`) when the request calls for blocks.
 */
function compactSection(ids: string[], blockIds: string[]): JsonSchema {
  const variants = { variant: { type: 'string' }, variants: { type: 'object', additionalProperties: { type: 'string' } } };
  const props = { type: 'object', description: 'By prop name, as read_component lists them. An image is { "assetId", "alt" }.' };
  const block = {
    type: 'object',
    properties: { componentId: { type: 'string', enum: blockIds }, ...variants, props: { type: 'object' } },
    required: ['componentId'],
    additionalProperties: false
  };
  return {
    type: 'object',
    properties: {
      componentId: { type: 'string', enum: ids },
      index: { type: 'integer' },
      ...variants,
      props,
      ...(blockIds.length
        ? {
            slots: {
              type: 'object',
              description: COMPACT_SLOTS_DESCRIPTION,
              additionalProperties: { type: 'array', maxItems: MAX_BLOCKS, items: block }
            }
          }
        : {})
    },
    required: ['componentId'],
    additionalProperties: false
  };
}

/** The focused catalogue can omit uninstalled shop designs while keeping the project's own placements editable. */
export function shopComponentOffered(state: ProjectState, def: ComponentDefinition | undefined, offerShop: boolean): boolean {
  return offerShop || def?.category !== 'commerce' || Object.hasOwn(state.components, def.id);
}

/** What a large model's page tool says of another installed theme's sections (#3801). */
const OTHER_THEME_NOTE =
  "A section or block of another installed theme names it with packId, and its componentId in that theme; without packId, componentId is the site theme's. Its props are checked against that theme's design when the call arrives.";

/**
 * The one branch a large model's page tool takes another installed theme's section by (#3801): its theme and
 * componentId, with props, options and blocks checked against that theme's design when the call arrives. Listing every
 * theme's sections would send each theme's whole catalogue with every request. Null when no other theme is installed.
 */
function otherThemeSchemas(state: ProjectState, blocks: boolean): { section: JsonSchema; block: JsonSchema } | null {
  const others = listThemes()
    .map((t) => t.id)
    .filter((id) => id !== state.site.themeId);
  if (!others.length) return null;
  const options = {
    variant: { type: 'string' },
    variants: { type: 'object', additionalProperties: { type: 'string' } },
    props: { type: 'object', description: "Its properties, as that theme's design names them." }
  };
  // In its own slots, a block may be the site theme's (no packId) or any installed theme's.
  const anyBlock = {
    type: 'object',
    properties: { componentId: { type: 'string' }, packId: { type: 'string', enum: listThemes().map((t) => t.id) }, ...options },
    required: ['componentId'],
    additionalProperties: false
  };
  // In a typed section's slots, beside the site theme's typed blocks, which forbid packId.
  const block = {
    ...anyBlock,
    properties: { ...anyBlock.properties, packId: { type: 'string', enum: others } },
    required: ['componentId', 'packId']
  };
  const section = {
    type: 'object',
    properties: {
      componentId: { type: 'string', description: 'Its componentId in that theme, such as "hero.split".' },
      packId: { type: 'string', enum: others },
      index: { type: 'integer' },
      ...options,
      ...(blocks ? { slots: { type: 'object', additionalProperties: { type: 'array', maxItems: MAX_BLOCKS, items: anyBlock } } } : {})
    },
    required: ['componentId', 'packId'],
    additionalProperties: false
  };
  return { section, block };
}

/** Tool schema for one project: each section is typed by its component, with closed props. */
/** `only`: the route of the one page a run may build; the call then cannot link the page to a translation either. */
/** `focused`: a small model's run, whose tool lists only what focusedListing keeps. */
/**
 * `blocks`: the request calls for blocks (see asksForBlocks), so each section with slots types the blocks they take. Only
 * then: the blocks' schemas are sent with every request, and a run that asks for none keeps that room for the rest.
 */
/**
 * `compact`: every section (and block) takes one shape, its componentId named from the same catalogue, rather than its
 * own closed props (#3862, COMPACT_PAGE_TOOL_WINDOW_TOKENS). For a native call only: a grammar-constrained model needs
 * the closed shapes to write valid props. The page check refuses a prop or variant the section does not have.
 */
export function upsertToolSchema(
  state: ProjectState,
  only?: string,
  focused = false,
  blocks = false,
  offerShop = true,
  compact = false,
  firstSections?: { ids: readonly string[]; fields?: InitialFields }
): JsonSchema {
  // A section that lists a collection's posts is offered once the project has a collection.
  // Keep installed shop components addressable when the small tool set omits the rest of the shop catalogue.
  const offered = (d: ComponentDefinition) => (hasCollections(state) || !listsEntries(d)) && shopComponentOffered(state, d, offerShop);
  const listed = (d: ComponentDefinition): ComponentDefinition[] => {
    const kept = focused ? focusedListing(state, d) : d;
    return kept ? [kept] : [];
  };
  const defs: ComponentDefinition[] = [
    // A theme component already in the project is typed as installed, as the section check reads it: a newer
    // theme's properties (a heading level, say) are not there until Project health updates it.
    ...catalogueEntries(state).flatMap((e) => {
      const d = themeDesign(state, e.componentId);
      // A block goes inside a section, not among the page's sections.
      return d && offered(d) && !isThemeBlock(d) ? listed(d) : [];
    }),
    ...Object.values(state.components)
      .filter((d) => d.owner === 'project' && d.category !== 'shell')
      .flatMap(listed)
  ];
  /** A placement's closed branch: its componentId, variant choices and props. */
  const branch = (d: ComponentDefinition, index = false, slots: JsonSchema | null = null) => {
    const variants = firstSections?.fields ? [] : [...new Set(variantOptions(d).map((o) => o.id))];
    const byAxis = firstSections?.fields ? undefined : variantsJsonSchema(d);
    return {
      type: 'object',
      properties: {
        componentId: { type: 'string', enum: [d.owner === 'project' ? d.id : d.componentId] },
        // Bare, as in placements: it is repeated in every section's entry, and a negative index is refused by the parse.
        ...(index ? { index: { type: 'integer' } } : {}),
        ...(variants.length ? { variant: { type: 'string', enum: variants } } : {}),
        ...(byAxis ? { variants: byAxis } : {}),
        props: formServiceNotes(d, compactPropsSchema(d, firstSections?.fields)),
        ...(slots ? { slots } : {})
      },
      required: ['componentId'],
      additionalProperties: false
    };
  };
  // A full run names another installed theme's section or block by one branch of its own; a focused run, compact or not, by none.
  const foreign = focused || compact ? null : otherThemeSchemas(state, blocks);
  // Each block is written once, under $defs, however many slots take it.
  const typed = blocks ? slotBlocks(state, offered).flatMap(listed) : [];
  const blockDefs: Record<string, JsonSchema> = {};
  const blockRef = (d: ComponentDefinition) => {
    const key = `block${typed.indexOf(d)}`;
    blockDefs[key] ??= branch(d);
    return { $ref: `#/$defs/${key}` };
  };
  const slotsSchema = (d: ComponentDefinition): JsonSchema | null => {
    const properties: Record<string, JsonSchema> = {};
    for (const name of Object.keys(d.slots ?? {})) {
      const decl = usableSlot(d, name);
      const fits = typed.filter((b) => !decl || takesComponent(decl, b));
      // A slot no site block fits may still take another theme's, in a full run that asks for blocks; one that holds nothing takes none.
      if (!fits.length && (!blocks || !foreign || decl?.max === 0)) continue;
      // Only a slot's own limit is written: the call's cap on blocks is checked when it arrives, and every byte here is sent.
      // Another theme's block too, in a full run: the slot's rules are checked against its design when the call arrives.
      if (foreign) blockDefs.otherThemeBlock = foreign.block;
      const items = [...fits.map(blockRef), ...(foreign ? [{ $ref: '#/$defs/otherThemeBlock' }] : [])];
      properties[name] = {
        type: 'array',
        ...(decl?.max !== undefined ? { maxItems: Math.min(MAX_BLOCKS, decl.max) } : {}),
        items: { oneOf: items }
      };
    }
    return Object.keys(properties).length ? { type: 'object', properties, additionalProperties: false } : null;
  };
  // A grammar needs the closed shape of each section it can write. Start with a few useful ones,
  // ordered as in the catalogue. request_tools restores every branch without changing the page contract.
  const initial =
    firstSections && !compact && !blocks && defs.length > 8
      ? (() => {
          const id = (d: ComponentDefinition) => (d.owner === 'project' ? d.id : d.componentId);
          const available = new Set(defs.map(id));
          const shop = offerShop ? defs.filter((d) => d.category === 'commerce').map(id) : [];
          const keep = new Set([...firstSections.ids, ...available].filter((key) => available.has(key)));
          const chosen = new Set([...keep].slice(0, 8));
          for (const key of shop) chosen.add(key);
          return defs.filter((d) => chosen.has(id(d)));
        })()
      : defs;
  const section = compact
    ? compactSection(
        defs.map((d) => (d.owner === 'project' ? d.id : d.componentId)),
        typed.map((d) => (d.owner === 'project' ? d.id : d.componentId))
      )
    : {
        oneOf: [...initial.map((d) => branch(d, true, slotsSchema(d))), ...(foreign ? [foreign.section] : [])]
      };
  // Defined only where a required image refers to it: every byte here is sent with each constrained request.
  const requiredImage = JSON.stringify([section, blockDefs]).includes('"#/$defs/requiredImage"');
  return {
    type: 'object',
    // The compact sections refer to no image: their props are read with read_component.
    ...(compact
      ? {}
      : { $defs: { image: IMAGE_SCHEMA, ...(requiredImage ? { requiredImage: REQUIRED_IMAGE_SCHEMA } : {}), ...blockDefs } }),
    properties: {
      slug: {
        type: 'string',
        maxLength: SLUG_CHARS,
        description: only
          ? `This request may build only the page at ${only}: use "${only}".`
          : 'Page path such as "services". "home" is the home page.'
      },
      title: { type: 'string', maxLength: 80 },
      navLabel: { type: 'string', maxLength: 40 },
      description: { type: 'string', maxLength: 320, description: 'Search engine description.' },
      seoTitle: { type: 'string', maxLength: TEXT_LIMITS.seoTitle, description: SEO_TITLE_DESCRIPTION },
      socialImage: { type: 'string', maxLength: 200, description: SOCIAL_IMAGE_DESCRIPTION },
      noindex: { type: 'boolean', description: NOINDEX_DESCRIPTION },
      canonical: { type: 'string', maxLength: CANONICAL_URL_MAX, description: CANONICAL_DESCRIPTION },
      draft: { type: 'boolean', description: DRAFT_DESCRIPTION },
      // A large model sets these with page.update (#1950): only a focused run's tool offers them.
      ...(focused
        ? {
            nofollow: { type: 'boolean', description: NOFOLLOW_DESCRIPTION },
            searchHidden: { type: 'boolean', description: SEARCH_HIDDEN_DESCRIPTION },
            showHeader: { type: 'boolean', description: SHOW_HEADER_DESCRIPTION },
            showFooter: { type: 'boolean', description: SHOW_FOOTER_DESCRIPTION },
            preferStaticHtml: { type: 'boolean', description: STATIC_HTML_DESCRIPTION }
          }
        : {}),
      language: { type: 'string', maxLength: 20, description: LANGUAGE_DESCRIPTION },
      ...(only ? {} : { translationOf: { type: 'string', maxLength: 120, description: TRANSLATION_DESCRIPTION } }),
      structuredData: structuredDataSchema(),
      addToHeaderNav: {
        type: 'boolean',
        description:
          "true adds a header link if missing (a child page's goes under its parent's). false or omitted leaves navigation as it is."
      },
      addToFooterNav: { type: 'boolean', description: 'true adds a footer link if missing. false or omitted leaves navigation as it is.' },
      removeOtherSections: {
        type: 'boolean',
        description:
          'Remove existing sections (theme or project components) that are not in this list. Use it when a draft of the whole page replaces a title-only introduction or starter sample sections, or the user asks to replace the page; omit it to add to a page or to keep sections the author wrote. Hand-built layout stays.'
      },
      sections: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_SECTIONS,
        items: section,
        description: `The page, top to bottom.${compact ? " A section's props and variant axes are its component's: read_component shows them." : ''}${Object.keys(blockDefs).length || (compact && typed.length) ? " A block goes in a section's slots, never here." : ''}${foreign ? ` ${OTHER_THEME_NOTE}` : ''} variant picks one option; variants picks one per axis, such as { "tone": "muted", "layout": "two-columns" }, and axes left out keep their choice. Link props are strings: a route such as /contact/, an https:// URL, mailto:, tel:, #anchor, or "". Rich text is a string with blank lines between paragraphs.`
      },
      placements: { ...PLACEMENT_LIST_SCHEMA, maxItems: MAX_SECTIONS },
      samplePrices: {
        type: 'array',
        maxItems: MAX_SAMPLE_PRICES,
        items: { type: 'string', maxLength: SAMPLE_PRICE_PATH_CHARS },
        description: SAMPLE_PRICES_DESCRIPTION
      },
      repair: {
        type: 'boolean',
        description: 'After an error: sections holds only the failed sections, each with the index the error named.'
      }
    },
    required: ['slug'],
    additionalProperties: false
  };
}
