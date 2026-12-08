/**
 * How a page and the whole site are found, shared and read by search engines and AI agents, each in one call: a
 * page's search settings, and the site's public address, language, sharing image, favicon, publisher identity, crawler
 * policy, llms.txt settings and which search its Site search runs. Each call compiles to one validated `page.update` or `site.update`, so it goes through the
 * same scope check, validation and undo group as any other edit, and its schema has nothing a grammar-constrained
 * local model cannot express: no open record (crawlers are rows), every object closed.
 */
import { z } from 'zod';
import type { ProjectState } from '@shared/types';
import { STRUCTURED_DATA_PATCH_BRIEF, type EditOperation } from '@shared/ops';
import { TEXT_LIMITS } from '@shared/text-limits';
import { CANONICAL_URL_MAX } from '@shared/seo';
import { archiveGroupings, groupingName } from '@shared/archives';
import { CRAWLER_LIMITS, CRAWLER_PRESETS, FIXED_CRAWLER_PRESETS, foldToken } from '@shared/crawler-policy';
import { ENTITY_KIND_UNSET_LABEL, IDENTITY_LIMITS } from '@shared/site-identity';
import { SEARCH_ENDPOINT_MAX, SEARCH_PATH_PREFIX_MAX } from '@shared/site-search';
import { VERIFICATION_INPUT_MAX, VERIFICATION_SERVICES, type VerificationServiceId } from '@shared/site-verification';
import { FATHOM_ID_MAX } from '@shared/integrations';
import { pageIdFor } from './context';
import { fieldError, STRUCTURED_DATA_DESCRIPTION, type FieldIssue } from './macros';
import { applySelected } from './selection';
import type { JsonSchema } from './propschema';
import type { ToolHost, ToolOutcome } from './tools';
import { applyFailure } from './result';

/** A library image by its assetId. "" removes it, as the operation's null does, which keeps a union out of the grammar. */
const image = (description = 'assetId') => z.string().max(200).optional().describe(description);
const text = (limit: number) => z.string().max(limit).optional();
const list = (limit: number, items: number) => z.array(z.string().max(limit)).max(items).optional();
const LOCAL = 'LocalBusiness only.';
const CUSTOM = 'Custom only.';

/** A page's own search settings, as page.update takes them, with "" for every clear. Shared rules are in the description. */
export const PAGE_SEO_ARGS = z
  .object({
    pageId: z.string().min(1).describe('ID or route.'),
    seoTitle: text(TEXT_LIMITS.seoTitle),
    description: text(TEXT_LIMITS.pageDescription),
    noindex: z.boolean().optional(),
    searchHidden: z.boolean().optional().describe("Out of the site's own search."),
    socialImage: image(),
    canonical: text(CANONICAL_URL_MAX),
    language: text(20),
    structuredData: STRUCTURED_DATA_PATCH_BRIEF.optional().describe(STRUCTURED_DATA_DESCRIPTION)
  })
  .strict();
export type PageSeoArgs = z.infer<typeof PAGE_SEO_ARGS>;

/** Who publishes the site. Text clears with "" and a list with [], as the operation takes them, so only geo is nullable. */
const IDENTITY_ARG = z
  .object({
    kind: z.enum(['Organization', 'LocalBusiness', 'Person', '']).optional().describe(`"" unsets it (“${ENTITY_KIND_UNSET_LABEL}”).`),
    name: text(IDENTITY_LIMITS.name),
    url: text(IDENTITY_LIMITS.url),
    logo: image(),
    sameAs: list(IDENTITY_LIMITS.url, IDENTITY_LIMITS.profiles).describe('Profile URLs (Wikidata, LinkedIn, X…).'),
    twitterSite: text(IDENTITY_LIMITS.twitterSite),
    address: text(IDENTITY_LIMITS.address).describe('One line, as the site shows it'),
    telephone: text(IDENTITY_LIMITS.telephone),
    email: text(IDENTITY_LIMITS.email),
    streetAddress: text(IDENTITY_LIMITS.streetAddress).describe(`${LOCAL} Address parts for search engines only; the site shows address`),
    addressLocality: text(IDENTITY_LIMITS.addressLocality).describe(`${LOCAL} City or town`),
    addressRegion: text(IDENTITY_LIMITS.addressRegion).describe(`${LOCAL} State or province`),
    postalCode: text(IDENTITY_LIMITS.postalCode).describe(LOCAL),
    addressCountry: text(IDENTITY_LIMITS.addressCountry).describe(`${LOCAL} Two-letter code, "US"`),
    areaServed: list(IDENTITY_LIMITS.areaLine, IDENTITY_LIMITS.areas).describe(`${LOCAL} Service areas, "Cape Town Southern Suburbs"`),
    openingHours: list(IDENTITY_LIMITS.hoursTyped, IDENTITY_LIMITS.hours).describe(`${LOCAL} "Mo-Fr 09:00-17:00" or "Mon-Fri 9am-5pm"`),
    hoursNote: text(IDENTITY_LIMITS.hoursNote).describe(`${LOCAL} Shown with the hours, never in structured data: "By appointment only"`),
    priceRange: text(IDENTITY_LIMITS.priceRange).describe(LOCAL),
    geo: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .strict()
      .nullable()
      .optional()
      .describe(LOCAL)
  })
  .strict();

/** Crawlers named in a custom policy, as rows: a grammar cannot describe a record keyed by product token. */
const CRAWLER_ROW = z
  .object({ token: z.string().min(1).max(CRAWLER_LIMITS.token), access: z.enum(['allow', 'disallow', 'default']) })
  .strict();

/** A whole kind of listed crawler let in or kept out, or left to the base. */
const CRAWLER_GROUP = z.enum(['allow', 'disallow', 'default']).optional();

const CRAWLER_POLICY_ARG = z
  .object({
    preset: z.enum(CRAWLER_PRESETS).optional(),
    base: z.enum(FIXED_CRAWLER_PRESETS).optional().describe(CUSTOM),
    groups: z
      .object({ search: CRAWLER_GROUP, 'ai-search': CRAWLER_GROUP, 'ai-assistant': CRAWLER_GROUP, 'ai-training': CRAWLER_GROUP })
      .strict()
      .optional()
      .describe(`${CUSTOM} Whole kinds of listed crawler; "default" leaves one to the base. A crawler in overrides still wins.`),
    overrides: z
      .array(CRAWLER_ROW)
      .max(CRAWLER_LIMITS.overrides)
      .optional()
      .describe(`${CUSTOM} By robots.txt token ("GPTBot"); "default" leaves it to its group, else the base.`),
    alsoBlock: list(CRAWLER_LIMITS.token, CRAWLER_LIMITS.overrides).describe(`${CUSTOM} Unlisted crawlers to keep out.`),
    disallowPaths: list(CRAWLER_LIMITS.path, CRAWLER_LIMITS.paths).describe(`${CUSTOM} Paths no crawler may fetch ("/private/").`),
    noAiMeta: z.boolean().nullable().optional().describe('noai robots meta; null follows the preset.')
  })
  .strict();

/** Which search the site's own Site search runs: its index, or Upstash search (a SearchSocket deployment). */
const SEARCH_ARG = z
  .object({
    provider: z.enum(['builtin', 'searchsocket']).optional(),
    endpoint: text(SEARCH_ENDPOINT_MAX).describe('SearchSocket https://…/api/search address.'),
    pathPrefix: text(SEARCH_PATH_PREFIX_MAX).describe('Only results under it ("/docs/").'),
    scrollToText: z.boolean().optional()
  })
  .strict();

/** The site's search, sharing and AI-agent settings, as site.update takes them, with "" for a clear. */
export const SITE_SEO_ARGS = z
  .object({
    description: text(TEXT_LIMITS.siteDescription),
    siteText: z
      .object({ language: z.string().min(1).max(20), name: text(TEXT_LIMITS.siteName), description: text(TEXT_LIMITS.siteDescription) })
      .strict()
      .optional()
      .describe(
        'The site name and description for pages in another language (not the site\'s). "" falls back to its primary language\'s ("ar" for "ar-EG"), else the site\'s.'
      ),
    baseUrl: text(200).describe('Public URL or /folder.'),
    language: z.string().min(1).max(20).optional(),
    socialImage: image(),
    favicon: image('Browser tab icon assetId.'),
    noindex: z
      .boolean()
      .optional()
      .describe(
        'Hide the whole site from search engines (staging, an intranet): every page asks not to be listed; no sitemap, llms.txt or Markdown copies. Pages keep their own setting. Never keeps visitors out.'
      ),
    llmsTxt: z
      .boolean()
      .optional()
      .describe('llms.txt index. Default on; off while crawlerPolicy keeps AI search and AI assistant crawlers out.'),
    llmsFull: z.boolean().optional(),
    markdownMirrors: z.boolean().optional(),
    llmsSummary: text(TEXT_LIMITS.siteDescription),
    webmcp: z
      .boolean()
      .optional()
      .describe("WebMCP: contact and signup forms and site search as tools AI agents in visitors' browsers can use."),
    identity: IDENTITY_ARG.nullable()
      .optional()
      .describe(
        'The publisher, for search and AI answer engines. Its email, telephone, address and hours also show in every section, link and footer row that shows the old value or a sample.'
      ),
    crawlerPolicy: CRAWLER_POLICY_ARG.nullable().optional().describe('robots.txt.'),
    search: SEARCH_ARG.nullable().optional().describe('Site search: own index (builtin) or Upstash search.'),
    verification: z
      .object(
        Object.fromEntries(VERIFICATION_SERVICES.map(({ id }) => [id, text(VERIFICATION_INPUT_MAX)])) as Record<
          VerificationServiceId,
          ReturnType<typeof text>
        >
      )
      .strict()
      .optional(),
    fathomSiteId: text(FATHOM_ID_MAX),
    goatcounterSite: text(200)
  })
  .strict();
export type SiteSeoArgs = z.infer<typeof SITE_SEO_ARGS>;

export const PAGE_SEO_DESCRIPTION =
  'Set one page\'s search title and description, noindex (out of search engines and AI answers), link preview image (a library assetId), canonical address and language, and its structuredData (Service, Product or Event, only from facts the author gave). Send only what changes; "" restores a default.';
export const PAGE_SEO_BRIEF =
  'Send only what changes; "" restores a default. structuredData only from facts the author gave; type WebPage clears it.';

/**
 * A large model's description: it sets the favicon and Site search with apply_operations (site.update), so only a focused
 * run's tool offers them (#1950), and the general tool set stays inside the room its window keeps for reads.
 */
export const SITE_SEO_DESCRIPTION =
  'Set how search engines and AI agents find and read the whole site: whether search engines may list it at all (noindex), description, public address, language, link preview image (a library assetId), llms.txt (llmsFull: every page in one file; markdownMirrors: a Markdown copy of each page), WebMCP tools (webmcp), publisher identity, robots.txt crawler policy, verification codes, Fathom, GoatCounter, none needing Developer mode. Send only what changes; "" or [] clears a field, null resets identity or crawlerPolicy, and inside them only the fields given change. Identity only from facts the user gave.';
/** A focused run's description, with the favicon and Site search its tool also sets (#1950). */
export const SITE_SEO_FOCUSED_DESCRIPTION =
  'Set how search engines and AI agents find and read the whole site: whether search engines may list it at all (noindex), description, public address, language, link preview image and favicon (library assetIds), llms.txt (llmsFull: every page in one file; markdownMirrors: a Markdown copy of each page), WebMCP tools (webmcp), publisher identity, robots.txt crawler policy, which search the site\'s Site search runs (search: its own index, or Upstash search), verification codes, Fathom, GoatCounter, none needing Developer mode. Send only what changes; "" or [] clears a field, null resets identity, crawlerPolicy or search, and inside them only the fields given change. Identity only from facts the user gave.';
export const SITE_SEO_BRIEF =
  '"" or [] clears; null resets identity, crawlerPolicy or search. favicon is a library image assetId. Identity only from facts the user gave.';

/** The page tool's schema; `onlyPageId` is the one page a run limited to it may change. */
export function pageSeoToolSchema(onlyPageId?: string): JsonSchema {
  const schema = z.toJSONSchema(PAGE_SEO_ARGS, { unrepresentable: 'any', io: 'input' }) as JsonSchema & {
    properties: Record<string, unknown>;
  };
  delete schema.$schema;
  if (!onlyPageId) return schema;
  return {
    ...schema,
    properties: {
      ...schema.properties,
      pageId: { type: 'string', enum: [onlyPageId], description: 'This request may change only this page.' }
    }
  };
}

/** The site tool's schema; the favicon and Site search only in a focused run's (see SITE_SEO_DESCRIPTION). */
export function siteSeoToolSchema(focused = false): JsonSchema {
  const schema = z.toJSONSchema(SITE_SEO_ARGS, { unrepresentable: 'any', io: 'input' }) as JsonSchema & {
    properties: Record<string, unknown>;
  };
  delete schema.$schema;
  if (focused) return schema;
  const properties = { ...schema.properties };
  delete properties.favicon;
  delete properties.search;
  return { ...schema, properties };
}

/** The fields a call gave, leaving out the ones it did not. */
const given = <T extends object>(v: T): Partial<T> =>
  Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as Partial<T>;

/** An image in the project's library. */
const isImage = (state: ProjectState, id: string) => Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image';

/** An image field as the operation takes it: "" removes it, as null does there. */
function imageField(state: ProjectState, field: string, value: string, issues: FieldIssue[]): string | null {
  if (value.trim() === '') return null;
  if (!isImage(state, value.trim()))
    issues.push({ field, message: `no library image has the assetId "${value}". Use an assetId search_assets returns` });
  return value.trim();
}

const NOTHING = 'send at least one setting to change';

export async function runPageSeo(args: PageSeoArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const { pageId: ref, ...rest } = args;
  const pageId = pageIdFor(state, ref);
  if (!pageId)
    return fieldError(
      [
        {
          field: 'pageId',
          message: `there is no page "${ref}". Pages: ${state.site.pageOrder.map((id) => `${id} (${state.pages[id]?.route})`).join(', ')}`
        }
      ],
      'Nothing was applied.'
    );
  const settings: Record<string, unknown> = given(rest);
  if (!Object.keys(settings).length) return fieldError([{ field: 'arguments', message: NOTHING }], 'Nothing was applied.');
  const issues: FieldIssue[] = [];
  if (settings.socialImage !== undefined) settings.socialImage = imageField(state, 'socialImage', settings.socialImage as string, issues);
  if (issues.length) return fieldError(issues, 'Nothing was applied.');
  const op = { type: 'page.update', pageId, ...settings } as EditOperation;
  return applySelected([op], host, `Update ${state.pages[pageId].title} search settings`, callId);
}

export async function runSiteSeo(args: SiteSeoArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const { identity, crawlerPolicy, search, verification, fathomSiteId, goatcounterSite, ...rest } = args;
  const update: Record<string, unknown> = given(rest);
  // Only the services given change, so an empty set of them changes nothing; "" is a change (a removal).
  if (verification && Object.keys(given(verification)).length) update.verification = given(verification);
  // Fathom Analytics and GoatCounter by their one setting, flat to keep the tool small; "" removes one, as the
  // operation's null does.
  const integrations = {
    ...(fathomSiteId !== undefined ? { fathom: fathomSiteId.trim() ? { siteId: fathomSiteId } : null } : {}),
    ...(goatcounterSite !== undefined ? { goatcounter: goatcounterSite.trim() ? { site: goatcounterSite } : null } : {})
  };
  if (Object.keys(integrations).length) update.integrations = integrations;
  const issues: FieldIssue[] = [];
  if (update.socialImage !== undefined) update.socialImage = imageField(state, 'socialImage', update.socialImage as string, issues);
  if (update.favicon !== undefined) update.favicon = imageField(state, 'favicon', update.favicon as string, issues);
  if (search === null) update.search = null;
  else if (search && Object.keys(given(search)).length) {
    update.search = given(search);
    // Upstash search with no address to ask would leave the website's search answering nothing.
    const now = state.site.search;
    const provider = search.provider ?? (now?.provider === 'searchsocket' ? 'searchsocket' : 'builtin');
    const endpoint = search.endpoint !== undefined ? search.endpoint.trim() : (now?.endpoint ?? '');
    // Only a call that turns it on or clears its address: a path or option staged before the address is set is kept.
    if (provider === 'searchsocket' && !endpoint && (search.provider === 'searchsocket' || search.endpoint !== undefined))
      issues.push({
        field: 'search.endpoint',
        message:
          "Upstash search (SearchSocket) needs the public search address of the author's SearchSocket deployment (https://…/api/search): send endpoint with it"
      });
  }

  if (identity === null) update.identity = null;
  else if (identity) {
    const patch: Record<string, unknown> = given(identity);
    // An unset kind is the operation's null: back to an organization named after the site.
    if (patch.kind === '') patch.kind = null;
    if (patch.logo !== undefined) patch.logo = imageField(state, 'identity.logo', patch.logo as string, issues);
    if (Object.keys(patch).length) update.identity = patch;
  }

  if (crawlerPolicy === null) update.crawlerPolicy = null;
  else if (crawlerPolicy) {
    const { overrides, groups, ...policy } = crawlerPolicy;
    const patch: Record<string, unknown> = given(policy);
    // "default" hands a kind back to the base, as the operation's null does.
    const kinds = Object.entries(groups ?? {}).filter(([, access]) => access !== undefined);
    if (kinds.length) patch.groups = Object.fromEntries(kinds.map(([kind, access]) => [kind, access === 'default' ? null : access]));
    // The list changes only the crawlers it names, so an empty one would change nothing while the call reported success.
    if (overrides && !overrides.length)
      issues.push({
        field: 'crawlerPolicy.overrides',
        message: 'name each crawler to change; "default" leaves one to its group, else the base preset'
      });
    if (overrides?.length) {
      // One entry per crawler: robots.txt compares their names whatever the case, so two rows for one would leave
      // only the last, and the other would be lost without a word.
      const seen = new Map<string, number>();
      overrides.forEach((row, i) => {
        const key = foldToken(row.token.trim());
        if (seen.has(key))
          issues.push({
            field: `crawlerPolicy.overrides[${i}].token`,
            message: `"${row.token}" is already in overrides[${seen.get(key)}]: send each crawler once`
          });
        else seen.set(key, i);
      });
      // "default" takes a crawler off the list, as the operation's null does.
      patch.overrides = Object.fromEntries(overrides.map((row) => [row.token.trim(), row.access === 'default' ? null : row.access]));
    }
    if (Object.keys(patch).length) update.crawlerPolicy = patch;
  }

  if (issues.length) return fieldError(issues, 'Nothing was applied.');
  if (!Object.keys(update).length) return fieldError([{ field: 'arguments', message: NOTHING }], 'Nothing was applied.');
  return applySelected([{ type: 'site.update', ...update } as EditOperation], host, 'Update site search settings', callId);
}

/**
 * A collection's index, or one term's archive (a category's, a tag's, or a term of another grouping: #1962, #1874), as
 * the SEO view shows it: the words search results and link previews give it come from its collection or term, so these
 * are what change. Its search title is its name and the site's; its description its own, else the wording the website
 * writes. A term's archive can also be left out of search engines (`noindex`).
 */
export const ARCHIVE_SEO_ARGS = z
  .object({
    collectionId: z.string().min(1).max(60),
    taxonomy: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe("With termId: its grouping's ID, needed when two share the term ID. Leave both out for the index."),
    termId: z.string().min(1).max(60).optional(),
    description: text(TEXT_LIMITS.pageDescription).describe('"" restores the wording the website writes.'),
    noindex: z
      .boolean()
      .optional()
      .describe(
        "A term's archive only: true asks search engines not to list the archive (visitors still reach it, and the sitemap leaves it out); false allows listing."
      ),
    name: z.string().min(1).max(80).optional().describe("The collection's or term's name, which its search title shows. The address stays.")
  })
  .strict();
export type ArchiveSeoArgs = z.infer<typeof ARCHIVE_SEO_ARGS>;

export const ARCHIVE_SEO_DESCRIPTION =
  "Set what a collection's index, or one term's archive, says in search results and link previews: its description (\"\" restores the wording the website writes), for a term's archive whether search engines may list it (noindex), and the name its search title shows (the collection's or the term's; its address stays). Leave taxonomy and termId out for the index. Send only what changes.";
export const ARCHIVE_SEO_BRIEF = 'Index: no termId. "" restores the written description. A term may also set noindex.';

export function archiveSeoToolSchema(): JsonSchema {
  const schema = z.toJSONSchema(ARCHIVE_SEO_ARGS, { unrepresentable: 'any', io: 'input' }) as JsonSchema;
  delete schema.$schema;
  return schema;
}

export async function runArchiveSeo(args: ArchiveSeoArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const id = args.collectionId.trim();
  const collections = state.collections ?? {};
  const c = Object.hasOwn(collections, id) ? collections[id] : undefined;
  if (!c) {
    const ids = Object.keys(collections).sort();
    return fieldError(
      [
        {
          field: 'collectionId',
          message: ids.length ? `there is no collection "${id}". Collections: ${ids.join(', ')}` : 'this project has no collections'
        }
      ],
      'Nothing was applied.'
    );
  }
  const issues: FieldIssue[] = [];
  let term: { taxonomy: string; id: string; label: string } | undefined;
  if (args.termId !== undefined) {
    const termId = args.termId.trim();
    const taxonomies = c.settings.taxonomies ?? {};
    // The groupings whose terms have archives, in the order they come (see archiveGroupings).
    const groupings = archiveGroupings(c);
    const kind = (t: string) => (t === 'categories' ? 'category' : t === 'tags' ? 'tag' : `${groupingName(c, t)} term`);
    const has = (t: string) => {
      const terms = Object.hasOwn(taxonomies, t) ? taxonomies[t]?.terms : undefined;
      return terms && Object.hasOwn(terms, termId) ? terms[termId] : undefined;
    };
    const taxonomy = args.taxonomy?.trim();
    if (taxonomy !== undefined && !groupings.includes(taxonomy)) {
      issues.push({
        field: 'taxonomy',
        message: `${c.settings.name} has no grouping "${taxonomy}"${groupings.length ? `. Its groupings: ${groupings.join(', ')}` : ''}`
      });
    } else {
      const found = (taxonomy !== undefined ? [taxonomy] : groupings).filter((t) => has(t));
      if (found.length > 1)
        issues.push({
          field: 'taxonomy',
          message: `"${termId}" is a term of more than one grouping of ${c.settings.name} (${found.join(', ')}): say which`
        });
      else if (!found.length) {
        const listed = (taxonomy !== undefined ? [taxonomy] : groupings).flatMap((t) =>
          Object.keys((Object.hasOwn(taxonomies, t) ? taxonomies[t]?.terms : undefined) ?? {}).map((x) => `${x} (${t})`)
        );
        issues.push({
          field: 'termId',
          message: `${c.settings.name} has no ${taxonomy !== undefined ? kind(taxonomy) : 'term'} "${termId}"${listed.length ? `. Terms: ${listed.slice(0, 60).join(', ')}` : ''}`
        });
      } else term = { taxonomy: found[0], id: termId, label: has(found[0])!.label };
    }
  } else if (args.taxonomy !== undefined)
    issues.push({ field: 'termId', message: 'name the term whose archive to change, or leave taxonomy out for the index' });
  // An index has no such setting: only a term named (even one still to be told apart by its grouping) has it.
  if (args.noindex !== undefined && args.termId === undefined)
    issues.push({ field: 'noindex', message: "only a term's archive can ask search engines not to list it, not a collection's index" });
  if (args.name !== undefined && !args.name.trim())
    issues.push({ field: 'name', message: 'a name has words: leave name out to keep the one it has' });
  if (args.description === undefined && args.name === undefined && args.noindex === undefined)
    issues.push({ field: 'arguments', message: NOTHING });
  if (issues.length) return fieldError(issues, 'Nothing was applied.');

  const ops: EditOperation[] = [];
  const name = args.name?.trim();
  if (!term) {
    const update: Record<string, unknown> = {};
    if (args.description !== undefined) update.description = args.description;
    if (name && name !== c.settings.name) update.name = name;
    if (Object.keys(update).length) ops.push({ type: 'collection.update', collectionId: id, ...update } as EditOperation);
  } else {
    if (args.description !== undefined || args.noindex !== undefined)
      ops.push({
        type: 'collection.update',
        collectionId: id,
        termSearch: {
          taxonomyId: term.taxonomy,
          termId: term.id,
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.noindex !== undefined ? { noindex: args.noindex } : {})
        }
      });
    // The term keeps its ID, so its archive keeps its address and every link to it.
    if (name && name !== term.label)
      ops.push({
        type: 'collection.renameTerm',
        collectionId: id,
        taxonomyId: term.taxonomy,
        termId: term.id,
        label: name,
        newTermId: term.id
      });
  }
  if (!ops.length)
    return { ok: true, content: { ok: true, revision: host.revision(), note: 'Nothing to change: it already has that name.' } };
  const label = term ? `Change the “${term.label}” archive search settings` : `Change the ${c.settings.name} index search settings`;
  const res = await host.apply(ops, host.revision(), label.slice(0, 120), callId, {
    collectionWrite: { kind: 'archive', collectionId: id, ...(term ? { term: { taxonomy: term.taxonomy, id: term.id } } : {}) }
  });
  if (!res.ok) return applyFailure(res);
  return { ok: true, mutated: true, ops, results: res.results, content: { ok: true, revision: res.revision } };
}
