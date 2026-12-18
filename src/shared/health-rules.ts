/**
 * Project health's per-project rules (#4553): a team turns off an advisory check that keeps flagging something the site
 * means to do, or shows it as a problem, a warning or a note, and the choice is kept in the project's manifest
 * (`siteorigin.project.json`, ProjectManifest.healthRules) so everyone working on the project sees the same list.
 *
 * Only the checks listed here can be tuned, and only their advisory findings: a finding its check reports as an error
 * stays one whatever the project says, so nothing that stops the website being made can be hidden. Nor is a warning
 * that foretells a failed build (code that reads the browser while a page is prerendered), nor a fact about a
 * measurement (a page the export could not measure). A rule is a
 * finding's `code`, the same across the project's own checks, Search & AI readiness and Performance, so one choice
 * covers a check wherever it is reported (an image with no description, say).
 */
import type { PerformanceFinding, PerformanceStatus } from './performance';

export type HealthRuleLevel = 'off' | 'error' | 'warning' | 'info';
export const HEALTH_RULE_LEVELS: readonly HealthRuleLevel[] = ['off', 'error', 'warning', 'info'];

/** The project's choices, by rule. Absent: every check as it reports itself. */
export type HealthRules = Partial<Record<string, HealthRuleLevel>>;

/** Each check that can be tuned, by its code, with the name Project health gives it in Turned off. */
export const HEALTH_RULES: Readonly<Record<string, string>> = {
  // Pages, the site and its addresses.
  LANGUAGE_INVALID: 'Language codes that can’t be used',
  PAGE_DATE_INVALID: 'Page dates that can’t be read',
  CANONICAL_INVALID: 'Canonical addresses that can’t be used',
  TRANSLATION_LANGUAGE: 'Translations in the wrong language',
  TRANSLATION_REVIEW: 'Translations to review',
  REDIRECT_PATH_MISSING: 'Redirects to addresses the site doesn’t have',
  REDIRECT_CHAIN: 'Redirects that lead to another redirect',
  REDIRECT_SHADOWED: 'Redirects a page’s address hides',
  REDIRECT_TOO_LONG: 'Redirect addresses too long for the host',
  REDIRECT_TOO_MANY_RULES: 'More redirects than the host takes',
  REDIRECT_OUTSIDE_FOLDER: 'Old addresses outside the website’s folder',
  REDIRECT_UNWRITTEN: 'Redirects the host won’t be told about',
  STOREFRONT_PAGE_REPLACED: 'Shop pages replaced by the site’s own',
  SITE_CODE_INVALID: 'Site code that can’t be used',
  INTEGRATION_INVALID: 'Integrations that aren’t set up right',
  VERIFICATION_INVALID: 'Site verification codes that can’t be used',
  SHOPIFY_CONNECTION_INVALID: 'Shopify connections that can’t be used',
  SHOPIFY_UNCONNECTED: 'Shopify sections with no store connected',
  SHOPIFY_BINDING_INVALID: 'Shopify products that can’t be shown',
  SHOPIFY_BINDING_UNRESOLVED: 'Shopify products the store doesn’t have',
  SHOP_SAMPLES_INVALID: 'Sample shops that can’t be shown',
  // Content, forms and the library.
  PART_LIST: 'Lists with items in the wrong shape',
  FILTER_INVALID: 'Filters that can’t be used',
  OBJECT_DAMAGED: 'Content that can’t be read',
  TABLE_DAMAGED: 'Tables that can’t be read',
  NODE_DETACHED: 'Elements not placed on any page',
  ARTICLE_BLOCK: 'Post content that can’t be shown',
  ALT_MISSING: 'Images with no description',
  BUTTON_UNLINKED: 'Buttons with no link',
  LINK_SECTION_HIDDEN: 'Links to sections hidden at some screen sizes',
  MENU_LINK_UNLINKED: 'Menu links with nowhere to go',
  SECTION_EMPTY: 'Empty sections',
  PAGE_EMPTY: 'Empty pages',
  IMAGE_UNFILLED: 'Images with no picture',
  FORM_FIELD_KEYS: 'Form fields with the same name',
  FORM_NO_CHOICES: 'Form choices with nothing to choose',
  FORM_NAME_DUPLICATE: 'Forms with the same name',
  FORM_UNCONNECTED: 'Forms that send nowhere',
  FORM_TURNSTILE_KEY: 'Forms missing their spam protection key',
  AUTHOR_MISSING: 'Posts by authors the site doesn’t have',
  ASSET_ALT_UNCHECKED: 'AI image descriptions to check',
  ASSET_PIXEL_LIMIT: 'Images too large to make web copies of',
  ASSET_LARGE: 'Large files',
  ASSET_MISSING: 'Library files the project doesn’t have',
  ASSET_NOT_IMAGE: 'Files used as images that aren’t pictures',
  ASSET_FILE_MISSING: 'Library files missing from the folder',
  CODE_PROP_LOCAL_URL: 'Code components linking to this computer',
  CONTACT_LINK_MISMATCH: 'Buttons that call or email something other than their words',
  PAYMENT_LINK: 'Payment links to check before publishing',
  PAGE_PASSWORD_UNCHECKED: 'Password protected pages the website can’t check',
  // Collections and posts.
  STRUCTURED_DATA_INVALID: 'Structured data that can’t be used',
  COLLECTION_COMMENTS_INVALID: 'Comments that can’t be shown',
  ENTRY_ORDER_INVALID: 'Collection order that can’t be read',
  SLUG_DUPLICATE: 'Entries with the same address',
  ENTRY_TEXT_HIDDEN: 'Entry text the layout doesn’t show',
  ENTRY_AUTHORS_INVALID: 'Entry authors that can’t be read',
  ENTRY_SOURCE_INVALID: 'Entry sources that can’t be read',
  ENTRY_LINKS_TO_SOURCE: 'Links to the site a detached collection was synced from',
  ENTRY_DATE_INVALID: 'Entry dates that can’t be read',
  TERM_UNKNOWN: 'Entries filed under unknown terms',
  FIELD_VALUE_INVALID: 'Entry fields with values that can’t be used',
  ARCHIVE_ADDRESS_TAKEN: 'Archive addresses another page uses',
  SOURCE_CONVERTER_MISSING: 'Collection sources with no converter',
  SOURCE_MAPPING: 'Collection sources mapped to missing fields',
  // Accessibility, layout and design.
  COLOR_CONTRAST_LOW: 'Colors too close to read',
  TEXT_CONTRAST_LOW: 'Text too close to its background',
  TEXT_CONTRAST_UNVERIFIED: 'Text contrast that can’t be checked',
  HTML_ID_DUPLICATE: 'Elements with the same HTML ID',
  EMPTY_HEADING: 'Empty headings',
  LINK_NAME_MISSING: 'Links with no name',
  BUTTON_NAME_MISSING: 'Buttons with no name',
  VIDEO_TITLE_MISSING: 'Videos with no title',
  VIDEO_AUTOPLAY_UNSAFE: 'Videos that start by themselves without muted or controls',
  LINK_NOOPENER_MISSING: 'New-tab links without noopener',
  VIDEO_URL_UNSUPPORTED: 'Video addresses that can’t be played',
  EMBED_TITLE_MISSING: 'Embeds with no title',
  EMBED_URL_UNSUPPORTED: 'Embed addresses that can’t be shown',
  MAP_PLACE_UNSUPPORTED: 'Map places that can’t be shown',
  HEADING_MISSING_H1: 'Pages with no main heading',
  HEADING_MULTIPLE_H1: 'Pages with more than one main heading',
  HEADING_LEVEL_SKIP: 'Headings that skip a level',
  LAYOUT_STICKY_CLIPPED: 'Sticky elements that can’t stick',
  LAYOUT_ABSOLUTE_UNANCHORED: 'Positioned elements with nothing to hold them',
  LAYOUT_SPAN_OVERFLOW: 'Grid items wider than their grid',
  FONT_USAGE_UNVERIFIED: 'Fonts whose use can’t be checked',
  FONT_FAMILY_MISSING: 'Fonts the site doesn’t load',
  STYLE_GROUP_MISSING: 'Styles from groups the site doesn’t have',
  STYLE_VALUE_INVALID: 'Style values that can’t be used',
  TOKEN_MISSING: 'Site styles the site doesn’t have',
  TOKEN_TEXT_LINK: 'Text styles used as link colors',
  CONTAINER_COLLAPSE: 'Boxes that can squeeze down to nothing',
  TAG_NESTING: 'Elements placed where HTML doesn’t allow them',
  VARIANT_UNKNOWN: 'Component variants that don’t exist',
  VARIANT_ID_INVALID: 'Component variant IDs that can’t be used',
  SLOT_UNPLACED: 'Component slots not placed',
  COMPONENT_UNBOUND_CONTENT: 'Component text not connected to a property',
  COMPONENT_LITERAL_STYLE: 'Component styles not from the site’s styles',
  COMPONENT_PART_MISSING: 'Component parts that are missing',
  // Sample content and notices.
  HEADER_NOTICE_EXPIRED: 'Header notices past their end date',
  SAMPLE_CONTACT: 'Sample contact details',
  SAMPLE_DEFAULT: 'Sample words left in place',
  SAMPLE_ELEMENT_STUB: 'Placeholder elements',
  SAMPLE_STARTER_COPY: 'The starter’s sample words',
  SAMPLE_STARTER_PHOTO: 'The starter’s sample photos',
  SAMPLE_STARTER_ALT: 'The starter’s sample image descriptions',
  SAMPLE_PRICE: 'Sample prices',
  SAMPLE_STARTER_ENTRY: 'The starter’s sample entries',
  // Search & AI readiness.
  SEO_BASE_URL_INVALID: 'Public URL that can’t be used',
  SEO_BASE_URL_MISSING: 'No public URL',
  SEO_BASE_URL_PLACEHOLDER: 'Placeholder public URL',
  SEO_SITE_NOINDEX: 'Site hidden from search engines',
  SEO_HOME_NOINDEX: 'Home page hidden from search engines',
  SEO_TITLE_MISSING: 'Pages with no search title',
  SEO_TITLE_DUPLICATE: 'Pages with the same search title',
  SEO_TITLE_LENGTH: 'Search titles too short or long',
  SEO_DESCRIPTION_MISSING: 'Pages with no search description',
  SEO_DESCRIPTION_DUPLICATE: 'Pages with the same search description',
  SEO_DESCRIPTION_LENGTH: 'Search descriptions too short or long',
  SEO_DESCRIPTION_INHERITED: 'Pages using the site’s search description',
  SEO_SOCIAL_IMAGE_MISSING: 'No social sharing image',
  SEO_FAVICON_MISSING: 'No site icon',
  SEO_PAGE_UNLINKED: 'Pages nothing links to',
  SEO_LINK_TEXT_GENERIC: 'Links that say only “click here”',
  SEO_LINK_OWN_MISSING: 'Links to pages the site doesn’t have',
  SEO_ENTRY_HEADING_SKIP: 'Post headings that skip a level',
  SEO_LLMS_TXT_EMPTY: 'Empty llms.txt',
  SEO_SEARCH_CRAWLERS_BLOCKED: 'Search engines blocked',
  SEO_AI_SEARCH_CRAWLERS_BLOCKED: 'AI search blocked',
  SEO_ENTITY_IDENTITY_MISSING: 'No business or person named',
  SEO_ENTITY_SAME_AS_MISSING: 'No profiles linked to the business',
  SEO_PAGE_STRUCTURED_DATA_UNUSABLE: 'Page structured data that can’t be used',
  SEO_PAGE_STRUCTURED_DATA_INCOMPLETE: 'Page structured data missing details',
  SEO_ENTRY_STRUCTURED_DATA_UNUSABLE: 'Entry structured data that can’t be used',
  SEO_ENTRY_STRUCTURED_DATA_INCOMPLETE: 'Entry structured data missing details',
  SEO_LINK_PLACEHOLDER: 'Placeholder links',
  SEO_PUBLISHER_URL_PLACEHOLDER: 'Placeholder publisher address',
  SEO_PUBLISHER_PROFILE_PLACEHOLDER: 'Placeholder publisher profiles',
  SEO_LOCAL_BUSINESS_DETAILS_MISSING: 'Local business details missing',
  SEO_CANONICAL_INVALID: 'Canonical addresses that can’t be used',
  SEO_CANONICAL_INSECURE: 'Canonical addresses not on https',
  SEO_CANONICAL_TARGET_NOINDEX: 'Canonical addresses to hidden pages',
  SEO_CANONICAL_TARGET_DRAFT: 'Canonical addresses to drafts',
  SEO_CANONICAL_TARGET_MISSING: 'Canonical addresses to missing pages',
  SEO_ARCHIVE_EMPTY: 'Empty archive pages',
  SEO_ARCHIVE_UNLINKED: 'Archive pages nothing links to',
  // Performance, as the last website export measured it.
  PERF_OVER_BUDGET: 'Pages over their download budget',
  PERF_HERO_NOT_PRELOADED: 'Main pictures not preloaded',
  PERF_PRELOAD_UNUSED: 'Preloaded files the page doesn’t use',
  PERF_SIZES_MISMATCH: 'Pictures sized differently from their space',
  PERF_IMAGE_OVERSIZED: 'Pictures larger than shown',
  PERF_IMAGE_UNDERSIZED: 'Pictures smaller than shown',
  PERF_CACHE_NO_RULE: 'Files the host doesn’t cache',
  PERF_CACHE_SHORT: 'Files the host caches briefly',
  PERF_CACHE_UNKNOWN: 'Caching that couldn’t be checked'
};

/**
 * Sample content (pipeline/sample-content.ts SAMPLE_CODES), which Project health lists in a section of its own as the
 * author's to replace or keep rather than as a fault: turned off or not, never shown as a problem, warning or note.
 */
export const OFF_ONLY_RULES: ReadonlySet<string> = new Set([
  'SAMPLE_DEFAULT',
  'SAMPLE_ELEMENT_STUB',
  'SAMPLE_STARTER_COPY',
  'SAMPLE_STARTER_PHOTO',
  'SAMPLE_STARTER_ALT',
  'SAMPLE_PRICE',
  'SAMPLE_STARTER_ENTRY'
]);

/** The levels a rule can be set to: off alone for sample content, any for the rest. */
export const ruleLevels = (code: string): readonly HealthRuleLevel[] => (OFF_ONLY_RULES.has(code) ? ['off'] : HEALTH_RULE_LEVELS);

/** Whether a code names a check the project can tune. */
export const isHealthRule = (code: unknown): code is string => typeof code === 'string' && Object.hasOwn(HEALTH_RULES, code);

/** The name a rule is listed by: its own, or its code for one no longer tunable that a project still names. */
export const healthRuleLabel = (code: string): string => (isHealthRule(code) ? HEALTH_RULES[code] : code);

const LEVELS = new Set<unknown>(HEALTH_RULE_LEVELS);

/**
 * The project's choices as they can be used: only rules that can be tuned, at a level there is. Anything else a
 * hand-edited file holds is left out rather than refused, since it can't change what is reported.
 */
export function healthRulesOf(manifest: { healthRules?: unknown } | null | undefined): HealthRules {
  const raw = manifest?.healthRules;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NONE;
  let out: Record<string, HealthRuleLevel> | null = null;
  for (const [code, level] of Object.entries(raw as Record<string, unknown>))
    if (isHealthRule(code) && LEVELS.has(level) && ruleLevels(code).includes(level as HealthRuleLevel))
      (out ??= {})[code] = level as HealthRuleLevel;
  return out ?? NONE;
}

const NONE: HealthRules = Object.freeze({});

/** The rules the project has turned off, by name. */
export function turnedOffRules(manifest: { healthRules?: unknown } | null | undefined): string[] {
  const rules = healthRulesOf(manifest);
  return Object.keys(rules)
    .filter((code) => rules[code] === 'off')
    .sort((a, b) => healthRuleLabel(a).localeCompare(healthRuleLabel(b)));
}

/** A finding as a rule sees it: its code, the severity shown, and the one its check gave it when the project changed that. */
export interface RuledFinding {
  code: string;
  severity: 'error' | 'warning' | 'info';
  /** The severity its check reported, when the project's rule shows it as another. */
  ruled?: 'warning' | 'info';
}

/** Whether a finding's rule can be tuned here: a listed check, reported by it as a warning or a note. */
export const canTuneFinding = (f: RuledFinding): boolean => isHealthRule(f.code) && (f.ruled ?? f.severity) !== 'error';

/** The level a finding's rule is at: the project's choice, else the severity its check reports. */
export const findingRuleLevel = (f: RuledFinding, rules: HealthRules): HealthRuleLevel => rules[f.code] ?? f.ruled ?? f.severity;

/**
 * Findings as the project's rules have them: those of a rule turned off left out, and those of a rule at another level
 * shown at it, each remembering the severity its check gave it (`ruled`). An error stays as it is, and so does every
 * finding of a check that can't be tuned. The same array when no rule changes anything, so what reads it stays stable.
 */
export function applyHealthRules<T extends { code: string; severity: string }>(findings: readonly T[], rules: HealthRules): T[] {
  let out: T[] | null = null;
  findings.forEach((f, i) => {
    const level = f.severity !== 'error' && isHealthRule(f.code) ? rules[f.code] : undefined;
    if (level === undefined || level === f.severity) {
      out?.push(f);
      return;
    }
    out ??= findings.slice(0, i);
    if (level !== 'off') out.push({ ...f, severity: level, ruled: f.severity } as T);
  });
  return out ?? (findings as T[]);
}

/**
 * Findings with only the rules turned off applied: what the AI's own checks report (validate_project, audit_seo,
 * audit_performance), so it is never sent after a check the team turned off, while every finding it is told about keeps
 * the severity its check gave it. The same array when nothing is off.
 */
export function withoutTurnedOff<T extends { code: string; severity: string }>(findings: readonly T[], rules: HealthRules): T[] {
  const off = Object.keys(rules).filter((code) => rules[code] === 'off');
  if (!off.length) return findings as T[];
  const offRules: HealthRules = Object.fromEntries(off.map((code) => [code, 'off' as const]));
  return applyHealthRules(findings, offRules);
}

/** Whether the project has turned a check off (for a note that is said in words rather than as a finding). */
export const isRuleOff = (manifest: { healthRules?: unknown } | null | undefined, code: string): boolean =>
  healthRulesOf(manifest)[code] === 'off';

/**
 * A performance measurement as the project's rules have it: its site and page findings turned off or at another
 * level, or with `offOnly` only those turned off left out. The same object when the rules change nothing.
 */
export function performanceAsRuled(status: PerformanceStatus | null, rules: HealthRules, offOnly = false): PerformanceStatus | null {
  if (!status || !Object.keys(rules).length) return status;
  const apply = (list: PerformanceFinding[]) => (offOnly ? withoutTurnedOff(list, rules) : applyHealthRules(list, rules));
  const { report } = status;
  const findings = apply(report.findings);
  let pagesChanged = false;
  const pages = report.pages.map((p) => {
    const own = apply(p.findings);
    if (own === p.findings) return p;
    pagesChanged = true;
    return { ...p, findings: own };
  });
  return findings === report.findings && !pagesChanged ? status : { ...status, report: { ...report, findings, pages } };
}
