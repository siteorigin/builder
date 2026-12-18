import { axesOf, selectedVariants } from '@shared/variants';
import { collectionIndexAt, publishedEntryAt } from '@shared/inspect-target';
import { collectionEntryType } from '@shared/entry-structured-data';
import { storedBrowse } from '@shared/collection-browse';
import { archiveDatesOf, archiveSortOf } from '@shared/archive-sort';
import { archiveLoopIds } from '@generator/collection-browse';
import { agentDiscovery, oneLine } from '@shared/llms';
import { toolOverrides, webMcpOn } from '@shared/webmcp';
import { liveSamplePrices, pricePathOf } from '@shared/sample-prices';
import { SEARCH_SERVICE_NAME, searchService } from '@shared/site-search';
import { hasCode } from '@shared/site-code';
import { inspectPageStructuredData } from '@shared/page-structured-data';
import { asksConsent, usableIntegrations } from '@shared/integrations';
import { verificationCodes } from '@shared/site-verification';
import { crawlerRules, storedCrawlerPolicy } from '@shared/crawler-policy';
import type {
  CollectionFieldSchema,
  ComponentDefinition,
  ElementRef,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  PropSchema,
  SlotDef
} from '@shared/types';
import { isBinding, slotChildren } from '@shared/types';
import { partStyleControls } from '@shared/styles';
import { isRichBlock, richTextToMarkdown, spansToText, type RichPages } from '@shared/richtext';
import { cellSpans, groupColumnOf } from '@shared/table-cells';
import { childLists, displayName, enclosingRepeatProp, getTree, subtreeIds } from '@engine/tree';
import { lockedAt, lockedInside } from '@engine/locks';
import { slotDecl } from '@engine/slots';
import { shownSlots } from '@engine/theme-updates';
import { TABLE_LIMITS } from '@engine/table';
import { notFoundLanguageSections } from '@generator/index';
import { isDraftPage } from '@engine/published-state';
import { publishedState } from '@engine/published-state';
import { effectiveTokens } from '@engine/effective-tokens';
import { staticHtmlReason, staticHtmlVerdict } from '@generator/static-pages';
import { hasDarkPalette } from '@shared/color-scheme';
import { familyUses, projectFontFamilies } from '@shared/fonts';
import { catalogueEntries, findTheme, getTheme, siteTheme, type OnTheme } from '@catalogue/index';
import { hasCollections } from '@shared/entry-feed';
import {
  collectionHasBody,
  collectionKind,
  hasArchivePages,
  hasDetailPages,
  inSiteFeed,
  isDraftEntry,
  isSyncedCollection,
  keptPublishedAddresses,
  pagesPrefix,
  siteEntries
} from '@shared/collections';
import {
  libraryFileAt,
  loopText,
  isTemporaryRedirect,
  redirectDocument,
  redirectRecord,
  VIA_SHOWN,
  redirectSourceProblem,
  isParkedRedirect,
  parkedReason,
  redirectTargetKey,
  resolveRedirects,
  type RedirectProblem
} from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { MAX_RESULT_CHARS } from './result';
import { archivePages } from '@shared/archives';
import { teaserFields } from '@shared/page-teasers';
import { pageParents } from '@shared/page-tree';
import { notFoundCopy, notFoundLinks, notFoundSearch } from '@shared/not-found';
import { searchPageRoute } from '@generator/structured-data';
import { itemStylesOf, liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { isLanguageCode, pageLanguage, siteDirection, siteLanguage, translationPeers } from '@shared/languages';
import { reviewRecords } from '@shared/translation-review';
import { builtInLanguage } from '@shared/built-in-language';
import {
  ownVisitorTextFor,
  resolveVisitorText,
  visitorTextLanguage,
  VISITOR_TEXT_KEYS,
  VISITOR_TEXT_LANGUAGES,
  type VisitorTextKey
} from '@shared/visitor-text';
import { normalizeRoute } from '@shared/routes';
import { seoText, siteNoindex } from '@shared/seo';
import { holdingMode, holdingNoindex, holdingText, passwordProtected, sitePassword } from '@shared/site-visibility';
import { themeUpdateNote, themeUpdatesSummary } from './theme-update';
import { codePartReach, type CodePartTexts } from './scope';
import { selectionScrollMotionPlace } from './selection';
import type { Diagnostic } from '@pipeline/validate';
import { directDependencies } from '@engine/definitions';
import { showsPart, SHELL_PARTS } from '@shared/page-shell';
import { resolveSiteMotion } from '@catalogue/motion';
import { resolveEntrance } from '@engine/entrance';
import { requiredHint } from '@shared/required';
import { offeredVariables, partVariables, variableStep } from '@shared/part-variables';
import { photoVariants } from '@generator/photo-tone';

const clip = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const isEntry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Characters of cell text a table summary shows in all; each cell is cut to its share (4 to 220). */
const TABLE_TEXT_BUDGET = 9000;
/** A table at most this long (as JSON) is shown whole, IDs and all, wherever full props are shown: within a tool result. */
const TABLE_FULL_CHARS = 18000;

/**
 * A table as its column IDs, names and alignments, then every row's ID and cells in column order (and a group heading's
 * groupColumnId), each in the text form setCell takes (**bold**, *italic*, [label](/route/)), so any row or column can be addressed by ID. Long cells
 * are cut to fit; a summary that cuts anything says so, and the engine refuses it if it is written back as the whole
 * table.
 */
export function summarizeTable(t: unknown, pages: RichPages, budget = TABLE_TEXT_BUDGET) {
  if (!isEntry(t)) return t;
  const plain = (v: unknown) =>
    typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? spansToText(cellSpans(v), pages) : '';
  const columns = (Array.isArray(t.columns) ? t.columns : [])
    .filter(isEntry)
    .map((c) => ({ id: c.id, label: plain(c.label), ...(c.align === 'center' || c.align === 'end' ? { align: c.align } : {}) }));
  const rowsIn = (Array.isArray(t.rows) ? t.rows : []).filter(isEntry);
  const share = Math.max(4, Math.min(220, Math.floor(budget / Math.max(1, rowsIn.length * columns.length))));
  let clipped = false;
  // Cut by the length the text has in the tool result (quotes and backslashes are escaped there).
  const sized = (s: string) => JSON.stringify(s).length - 2;
  const text = (v: unknown) => {
    let s = plain(v);
    if (sized(s) <= share) return s;
    clipped = true;
    s = clip(s, share);
    while (s.length > 1 && sized(s) > share) s = clip(s, s.length - 1);
    return s;
  };
  // A group heading says which column's cell holds its words (TableRow.groupColumnId).
  const rows = rowsIn.map((r) => {
    const g = groupColumnOf(r, columns);
    return { id: r.id, cells: columns.map((c) => text(isEntry(r.cells) ? r.cells[String(c.id)] : '')), ...(g ? { groupColumnId: g } : {}) };
  });
  if (!clipped) return { columns, rows };
  return {
    columns,
    rows,
    cellsClipped: true,
    note: 'Long cells are shortened here. Change cells, rows or columns by ID with instance.editTable; writing this back as the whole table is refused.'
  };
}

/**
 * A placement's props as the AI reads them. Every value it shows is included, its definition's default when the
 * placement has none of its own, so a table's rows can be addressed by ID. `full` keeps other values whole and a table whole
 * unless it is very large. A targeted 'section' read expands strings and list rows while keeping rich text in markdown.
 */
export function agentProps(
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  pages: RichPages,
  full: boolean | 'section' = false,
  defaults = true
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const schemas = def?.properties ?? {};
  // Every table the placement shows shares one allowance, so together they fit in a tool result.
  const tables = Object.values(schemas).filter((s) => s.type === 'table').length;
  let room = TABLE_FULL_CHARS;
  const table = (v: unknown) => {
    const size = JSON.stringify(v ?? null).length;
    if (full === true && size <= room) return ((room -= size), v);
    return summarizeTable(v, pages, TABLE_TEXT_BUDGET / Math.max(1, tables));
  };
  const shown = (v: unknown) => (full === true ? v : summarizeValue(v, pages, 1, full === 'section'));
  for (const [k, v] of Object.entries(props))
    out[k] = Object.hasOwn(schemas, k) && schemas[k].type === 'table' && !isBinding(v) ? table(v) : shown(v);
  // A placement without a value of its own shows its component's current default (#2831). A design read as stored
  // (`defaults` false) leaves them out, so writing it back keeps them following the default.
  for (const [k, schema] of Object.entries(schemas)) {
    if (Object.hasOwn(props, k) || (schema.type === 'list' && schema.feed)) continue;
    if (schema.type === 'table') out[k] = table(schema.default);
    else if (defaults) out[k] = shown(schema.default);
  }
  return out;
}

/** A collection replaces manual rows until disconnected. Never describe the
 * dormant rows as page content or suggestion targets. */
export function placementProps(
  def: ComponentDefinition | undefined,
  node: InstanceNode,
  pages: RichPages,
  full: boolean | 'section' = false
): Record<string, unknown> {
  const result = agentProps(def, node.props, pages, full);
  for (const key of Object.keys(node.listSources ?? {})) delete result[key];
  return result;
}

/** The properties a placement shows its component's default for, and follows when it changes (#2831). */
export function inheritedProps(
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  sources?: InstanceNode['listSources']
): string[] {
  if (!def) return [];
  return Object.entries(def.properties)
    .filter(([k, schema]) => !Object.hasOwn(props, k) && !(schema.type === 'list' && (schema.feed || Object.hasOwn(sources ?? {}, k))))
    .map(([k]) => k);
}

/** Rich text longer than this is summarized as a preview; inspect_element with a prop reads it whole. */
const RICH_SUMMARY_CHARS = 1200;

function summarizeValue(v: unknown, pages: RichPages, depth = 0, expand = false): unknown {
  if (typeof v === 'string') return expand ? v : clip(v, 220);
  if (Array.isArray(v)) {
    // Rich text reads as the same short text form the tools accept.
    if (v.length && v.every(isRichBlock)) {
      const text = richTextToMarkdown(v, pages);
      // Never a shortened string that could be written back as the whole value.
      return text.length <= RICH_SUMMARY_CHARS
        ? text
        : {
            truncated: true,
            chars: text.length,
            preview: clip(text, 400),
            note: 'Shortened here. Read it whole with inspect_element, naming its prop (with itemId and field for a list item), before changing it; never write the preview back.'
          };
    }
    // A form field's choices are read whole, ids and all: a shortened set written back would drop the rest.
    const choices = v.every(
      (x) => !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.label === 'string' && typeof x.value === 'string'
    );
    if (choices || (expand && depth === 1)) return v.map((x) => summarizeValue(x, pages, depth + 1, expand));
    if (depth > 2) return `[${v.length} items]`;
    return v.slice(0, 12).map((x) => summarizeValue(x, pages, depth + 1));
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = summarizeValue(x, pages, depth + 1, expand);
    return out;
  }
  return v;
}

/** A page's own language and the IDs of its translations, when it has them: pages without use the site language. */
function pageLanguageSummary(state: ProjectState, p: PageDoc): { language?: string; translations?: string[] } {
  const peers = translationPeers(state, p);
  return {
    ...(isLanguageCode(p.language) ? { language: p.language } : {}),
    ...(peers.length ? { translations: peers.map((t) => t.id) } : {})
  };
}

/** What the not-found page says in the site's language, and in each language section it changes to (see notFoundLanguageSections). */
function notFoundPageSummary(state: ProjectState) {
  const sections = notFoundLanguageSections(state).map((s) => ({
    under: s.route,
    language: s.language,
    ...notFoundCopy(state.site, s.language)
  }));
  return { ...notFoundCopy(state.site), ...(sections.length ? { sections } : {}) };
}

/** The pieces of visitor text with the author's own wording, by language, or nothing when there are none. */
function visitorTextSummary(state: ProjectState): { visitorTextSet?: Record<string, string[]> } {
  const all = state.site.visitorText;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
  const set = Object.fromEntries(
    Object.keys(all)
      .filter(isLanguageCode)
      .map((code) => [code.toLowerCase(), Object.keys(ownVisitorTextFor(state.site, code))] as const)
      .filter(([, keys]) => keys.length)
  );
  return Object.keys(set).length ? { visitorTextSet: set } : {};
}

/** How much visitor wording one read_project result holds before it leaves the rest to a read of its own. */
const VISITOR_TEXT_READ_CHARS = 16500;
/** The longest language code the read names, as the tool's `language` argument takes it. */
export const VISITOR_TEXT_CODE_LIMIT = 100;
/** How many characters of left-out language codes one result names; past that it counts the rest. */
const VISITOR_TEXT_LISTED_CHARS = 6000;

/**
 * The wording visitors see from the site itself, by language, for read_project's visitorText section. With no
 * `language`: the site's language, each page's, and every language the author has wording for. For each, `custom` is
 * the author's wording stored under exactly that code (what site.update visitorText changes; "" there clears a piece)
 * and `defaults` what every piece shows without it: the author's wording for the primary language, or the built-in
 * wording. A piece shows custom[key] when it has one, else defaults[key]. `builtIn` names the wording a language has
 * built in; null means its defaults are English. `keys` narrows the pieces. What does not fit one result is named:
 * `notShown` languages and, within the first, `moreKeys`.
 */
export function visitorTextRead(state: ProjectState, language?: string, keys?: readonly VisitorTextKey[]): Record<string, unknown> {
  const site = state.site;
  const all = site.visitorText && typeof site.visitorText === 'object' && !Array.isArray(site.visitorText) ? site.visitorText : undefined;
  // Only languages the author has said something in: a hand-edited entry with no usable wording is no language here.
  const stored =
    all && !language
      ? Object.keys(all).filter((code) => isLanguageCode(code) && Object.keys(ownVisitorTextFor(site, code)).length > 0)
      : [];
  const wanted = language
    ? [language]
    : [
        siteLanguage(site),
        ...site.pageOrder
          .map((id) => state.pages[id])
          .filter(Boolean)
          .map((p) => pageLanguage(site, p)),
        ...stored
      ];
  const codes = new Map<string, string>();
  for (const code of wanted)
    if (code.length <= VISITOR_TEXT_CODE_LIMIT && !codes.has(visitorTextLanguage(code))) codes.set(visitorTextLanguage(code), code);
  const pieces = keys?.length ? VISITOR_TEXT_KEYS.filter((k) => keys.includes(k)) : [...VISITOR_TEXT_KEYS];
  const entries: Array<Record<string, unknown>> = [];
  const left: string[] = [];
  let size = 0;
  for (const [key, code] of codes) {
    const own = ownVisitorTextFor(site, key);
    // What the language says without the author's wording for exactly this code, which is what clearing it restores.
    const without = all ? Object.fromEntries(Object.entries(all).filter(([k]) => visitorTextLanguage(k) !== key)) : undefined;
    const words = resolveVisitorText({ visitorText: without }, key).words;
    const shown = [...pieces];
    const more: VisitorTextKey[] = [];
    const entry = () => ({
      language: code,
      builtIn: builtInLanguage(key),
      custom: Object.fromEntries(shown.filter((k) => k in own).map((k) => [k, own[k]])),
      defaults: Object.fromEntries(shown.map((k) => [k, words[k]])),
      ...(more.length ? { moreKeys: [...more].reverse() } : {})
    });
    if (entries.length) {
      // Later languages come whole or wait for a read of their own.
      if (size + JSON.stringify(entry()).length > VISITOR_TEXT_READ_CHARS) {
        left.push(code);
        continue;
      }
    } else {
      // The first comes as far as it fits, the rest of its pieces named for a read with keys.
      while (shown.length > 1 && JSON.stringify(entry()).length > VISITOR_TEXT_READ_CHARS) more.push(shown.pop()!);
    }
    const done = entry();
    size += JSON.stringify(done).length;
    entries.push(done);
  }
  let room = VISITOR_TEXT_LISTED_CHARS;
  const named = left.filter((code) => (room -= code.length + 3) >= 0);
  const cut = left.length > 0 || entries.some((e) => e.moreKeys);
  return {
    builtInLanguages: VISITOR_TEXT_LANGUAGES,
    languages: entries,
    ...(left.length ? { notShown: named, ...(named.length < left.length ? { notShownMore: left.length - named.length } : {}) } : {}),
    ...(cut
      ? {
          note: 'Not everything fits one result. Read each notShown language with read_project sections ["visitorText"] and language, and each moreKeys list with keys.'
        }
      : {})
  };
}

/** Whether a site setting names an image the library has, as the website's icon and sharing image must. */
const libraryHasImage = (state: ProjectState, id: unknown) =>
  typeof id === 'string' && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id]?.kind === 'image';

/**
 * The site's own sharing image and icon (whether it has them), how many old addresses it keeps, and the host their
 * redirect rules are written for, once it keeps any or the author chose one (read_project sections ["redirects"] lists
 * them). What the audit makes of them, and of everything else, is audit_seo's to say.
 */
function siteSeoSummary(state: ProjectState) {
  // Counted as the redirects section lists them: a damaged one is no redirect.
  const redirects =
    (Array.isArray(state.site.redirects) ? state.site.redirects.filter((r) => redirectRecord(r)).length : 0) +
    keptPublishedAddresses(state).length;
  return {
    socialImageSet: libraryHasImage(state, state.site.socialImage),
    faviconSet: libraryHasImage(state, state.site.favicon),
    ...(redirects ? { redirectCount: redirects } : {})
  };
}

/** The most old addresses one read of read_project's redirects section lists; the next read goes on from nextOffset. */
export const REDIRECTS_LISTED = 100;

/** Why an old address sends visitors nowhere, in words. */
function redirectProblemText(p: Exclude<RedirectProblem, { kind: 'chain' | 'pending' }>): string {
  if (p.kind === 'loop') {
    // A loop of however many old addresses takes as little room as a chain does: its first few are named.
    const round = loopText(p.cycle, p.from).split(' → ');
    return `goes round in a loop: ${round.length > VIA_SHOWN + 1 ? `${round.slice(0, VIA_SHOWN).join(' → ')} → … (${p.cycle.length} addresses in all)` : round.join(' → ')}`;
  }
  if (p.kind === 'missing') return `leads to ${p.to}, which the site does not have`;
  if (p.kind === 'self') return 'leads to itself';
  return 'leads to something that is not an address of the site';
}

/**
 * Every old address the site keeps, as read_project's redirects section gives it: the author's and the ones moves
 * recorded (site.redirects), then each address an export delivered for a page or entry that has left it since, each
 * with what it names (pageId, entryId, assetId or to), `temporary` when it is a 302, and where it sends visitors on the website now, worked out as the website
 * does (resolveRedirects, publishedState): a draft holds no address there, and a redirect ending at one is left out
 * until it is published. One that sends visitors nowhere says why; one the website leaves out says that instead. Each
 * is changed or removed by its from, whichever kind it is. A long list comes a part at a time, from `offset`, each part
 * at most REDIRECTS_LISTED and as much as one result holds.
 */
export function redirectsRead(state: ProjectState, offset = 0, room = MAX_RESULT_CHARS - 1000) {
  const stored = Array.isArray(state.site.redirects) ? state.site.redirects.flatMap((r) => redirectRecord(r) ?? []) : [];
  const published = keptPublishedAddresses(state);
  const { live, problems } = resolveRedirects(state, 'website');
  const liveAt = new Map(live.map((l) => [l.from.toLowerCase(), l]));
  const problemAt = new Map(problems.flatMap((p) => (p.kind === 'chain' ? [] : [[p.from.toLowerCase(), p] as const])));
  // The places that hold their addresses on the website, as resolveRedirects has them there: no draft page among them.
  const holders = Object.values(state.pages).filter((p) => !isDraftPage(state, p));
  const pageAt = new Set(holders.map((p) => p.route.toLowerCase()));
  const entries = siteEntries({ ...state, pages: Object.fromEntries(holders.map((p) => [p.id, p])) });
  const entryAt = new Map(entries.map((e) => [e.route.toLowerCase(), e]));
  const entryIds = new Set(entries.map((e) => e.entry.id));
  // What an export serves when the site has drafts: publishedState works the redirects out again without them, and
  // can leave out one the first pass kept (an archive page back at its address once a draft's redirect is gone).
  const site = publishedState(state);
  const exported = site === state ? null : new Set(resolveRedirects(site, 'website').live.map((l) => l.from.toLowerCase()));
  const held = new Set<string>();
  // A collection's archive pages, by address, worked out only when a redirect to another address might be at one.
  let archiveAt: Set<string> | undefined;
  const all = [...stored.map((rule) => ({ rule, kept: false })), ...published.map((rule) => ({ rule, kept: true }))];
  const rows = all.map(({ rule, kept }) => {
    const key = rule.from.toLowerCase();
    const row: Record<string, unknown> = {
      from: rule.from,
      ...(rule.pageId !== undefined
        ? { pageId: rule.pageId }
        : rule.entryId !== undefined
          ? { entryId: rule.entryId }
          : rule.assetId !== undefined
            ? { assetId: rule.assetId, ...(rule.suffix ? { suffix: rule.suffix } : {}) }
            : { to: rule.to }),
      source: kept ? 'published' : rule.oldUrl !== undefined ? 'import' : rule.custom ? 'author' : 'move',
      ...(isTemporaryRedirect(rule) ? { temporary: true } : {}),
      ...(rule.archiveOf !== undefined ? { archiveOf: rule.archiveOf } : {})
    };
    // Left out as resolveRedirects leaves it out, in its order: the first one it keeps at an address wins it, so one
    // before it that leads to nothing leaves the address to the next.
    const parked = isParkedRedirect(rule);
    const bad = parked ? null : redirectSourceProblem(rule.from);
    const inactive = parked
      ? `an address of the imported WordPress site the website can't answer now: ${parkedReason(state.site, rule)}. It works again by itself once the website can`
      : bad
        ? `not an old address the website can keep: ${bad}`
        : libraryFileAt(state, rule.from)
          ? 'a file in Assets has this address, so visitors get the file'
          : pageAt.has(key)
            ? 'a page has this address now, so visitors get the page'
            : entryAt.has(key)
              ? isDraftEntry(entryAt.get(key)!.entry)
                ? 'a draft entry has this address, and the website leaves this redirect out with it'
                : 'an entry has this address now, so visitors get the entry'
              : held.has(key)
                ? 'an earlier redirect has this address (update and remove change the first one kept at an address)'
                : rule.pageId !== undefined && !Object.hasOwn(state.pages, rule.pageId)
                  ? 'the page it leads to is gone'
                  : rule.entryId !== undefined && !entryIds.has(rule.entryId)
                    ? 'the entry it leads to is gone or has no page of its own'
                    : rule.assetId !== undefined && !redirectDocument(state, rule.assetId)
                      ? 'the document it leads to is no longer in Assets'
                      : (rule.to !== undefined || rule.assetId !== undefined) &&
                          (archiveAt ??= new Set(archivePages(state).map((p) => p.route.toLowerCase()))).has(key)
                        ? "a collection's archive page has this address, so visitors get that page"
                        : null;
    if (inactive) row.inactive = inactive;
    else {
      held.add(key);
      const at = liveAt.get(key);
      const problem = problemAt.get(key);
      if (at) {
        // A permanent redirect that leads through a temporary one is sent as temporary.
        Object.assign(row, {
          leadsTo: at.to + at.query + at.hash,
          title: at.title,
          ...(at.hops ? { via: at.via } : {}),
          ...(at.temporary && !isTemporaryRedirect(rule) ? { sentAsTemporary: true } : {})
        });
        if ((at.page && isDraftPage(state, at.page)) || (at.entry && isDraftEntry(at.entry.entry)))
          row.inactive = 'it leads to a draft, so the website leaves it out until that is published';
        else if (exported && !exported.has(key))
          row.inactive = 'the published website has something else at this address, so it leaves this redirect out';
      } else if (problem?.kind === 'pending')
        row.inactive =
          redirectTargetKey(problem.to) === RSS_HREF
            ? `it leads to the site's feed (${problem.to}), which the website has only with a public URL and a published post in its feed, so it leaves this redirect out until then`
            : `it leads to ${problem.to}, the archive of a term none of the entries its index lists is filed under yet, so the website leaves it out until one is`;
      else if (problem) row.problem = redirectProblemText(problem);
    }
    return row;
  });
  const start = Math.min(Math.max(0, Math.floor(offset)), rows.length);
  const part: Array<Record<string, unknown>> = [];
  let size = 0;
  for (let i = start; i < rows.length && part.length < REDIRECTS_LISTED; i++) {
    const len = JSON.stringify(rows[i]).length + 1;
    // Always at least one, however long, so a read never stops short of where it was sent.
    if (part.length && size + len > room) break;
    size += len;
    part.push(rows[i]);
  }
  const next = start + part.length;
  return {
    count: rows.length,
    ...(start ? { offset: start } : {}),
    redirects: part,
    ...(next < rows.length
      ? {
          nextOffset: next,
          note: `Shows ${start + 1}-${next} of ${rows.length}: read the rest with read_project sections ["redirects"] and offset ${next}.`
        }
      : {})
  };
}

/**
 * A page's own search settings, only those it has: a browser title or description of its own (else the defaults are
 * used), and whether it is kept from search engines or from the site's own search. Nothing when it has none, so a
 * site with many pages stays small; read_page shows the words.
 */
function pageSeoSummary(p: PageDoc): { seo?: Record<string, true | string> } {
  const seo = p.seo && typeof p.seo === 'object' ? p.seo : {};
  // Read as the website reads them (generator/seo-metadata.ts): any value that is set keeps the page out.
  const flags = {
    titleSet: !!seoText(seo.title),
    descriptionSet: !!seoText(seo.description),
    noindex: !!seo.noindex,
    nofollow: !!seo.nofollow,
    searchHidden: !!seo.searchHidden
  };
  const set: Record<string, true | string> = Object.fromEntries(Object.entries(flags).filter(([, on]) => on)) as Record<string, true>;
  // What the page is for search engines, when it is more than a web page: its type; read_page gives the facts.
  const kind = inspectPageStructuredData(seo.structuredData).type;
  if (seo.structuredData !== undefined && seo.structuredData !== null) set.structuredData = kind === 'WebPage' ? 'unusable' : kind;
  return Object.keys(set).length ? { seo: set } : {};
}

/** Models often pass a route ("/about/") where a page ID is expected; both find the page. */
export function pageIdFor(state: ProjectState, ref: string): string | null {
  if (Object.hasOwn(state.pages, ref)) return ref;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  // "/about", "about/" or an address in another script as a browser shows it, spelled as routes are stored.
  const route = normalizeRoute(trimmed);
  return Object.values(state.pages).find((p) => p?.route === route)?.id ?? null;
}

/**
 * The page a preview tool can measure. A published entry or index uses its public route for
 * measurements and the collection's layout for diagnostics. Where an index occupies a draft
 * page's route, the address means the index and the page ID still means the draft.
 */
export function previewTargetFor(state: ProjectState, ref: string): { pageId: string; owner: OwnerRef; entryId?: string } | null {
  const index = collectionIndexAt(state, ref);
  const page = pageIdFor(state, ref);
  if (page && !(index && state.pages[page].route.toLowerCase() === index.route.toLowerCase()))
    return { pageId: page, owner: { kind: 'page', id: page } };
  const entry = publishedEntryAt(state, ref);
  if (entry) return { pageId: entry.route, owner: { kind: 'template', id: entry.collection.settings.id }, entryId: entry.entry.id };
  return index ? { pageId: index.route, owner: { kind: 'archive', id: index.collectionId } } : null;
}

/**
 * The not-found page's search box and recovery links, once the author has set either: whether the box was asked for
 * and the page it sends words to (null while no published page runs the site's search, so the box is left out), and
 * each link's label and target.
 */
function notFoundRecoverySummary(state: ProjectState): {
  search?: { on: true; searchPage: string | null };
  links?: Array<{ label: string; link: { type: string; target: string } }>;
} {
  const links = notFoundLinks(state.site);
  return {
    ...(notFoundSearch(state.site) ? { search: { on: true as const, searchPage: searchPageRoute(state) } } : {}),
    ...(links.length ? { links } : {})
  };
}

/**
 * The site's agentic discovery settings, only while they differ from the defaults (llms.txt on unless Crawlers keeps AI
 * search and AI assistants out, the full text and
 * Markdown copies off, the summary taken from the description), so a site that left them alone stays small.
 */
function agentDiscoverySummary(site: ProjectState['site']): { agentDiscovery?: Record<string, unknown> } {
  const { llmsTxt, llmsFull, markdownMirrors } = agentDiscovery(site);
  const summary = oneLine(site.llmsSummary);
  const webmcp = webMcpOn(site);
  // The index's default follows Crawlers (off while it keeps AI search and AI assistants out), so an author's own choice
  // is told even where it matches that default: it decides what a later change of policy does.
  if (typeof site.llmsTxt !== 'boolean' && !llmsFull && !markdownMirrors && !summary && !webmcp) return {};
  return { agentDiscovery: { llmsTxt, llmsFull, markdownMirrors, ...(summary ? { summary } : {}), ...(webmcp ? { webmcp } : {}) } };
}

/**
 * The site's own code, only while it has some: how long each piece is (read_project with the siteCode section gives it
 * in full).
 */
function siteCodeSummary(site: ProjectState['site']): { siteCode?: Record<string, unknown> } {
  const out: Record<string, unknown> = {};
  if (hasCode(site.headCode)) out.headCode = { characters: site.headCode.length };
  if (hasCode(site.globalCss)) out.globalCss = { characters: site.globalCss.length };
  return Object.keys(out).length ? { siteCode: out } : {};
}

/**
 * The site's integrations and search engine verification codes as the website uses them, each only while it has some,
 * in the shape site.update takes them (update_site_seo takes Fathom's as fathomSiteId, GoatCounter's as goatcounterSite).
 */
function integrationsSummary(site: ProjectState['site']): {
  integrations?: Record<string, unknown>;
  privacyConsent?: true;
  verification?: Record<string, string>;
} {
  const integrations = usableIntegrations(site);
  const verification = verificationCodes(site);
  return {
    ...(integrations.length
      ? { integrations: Object.fromEntries(integrations.map(({ integration, settings }) => [integration.id, settings])) }
      : {}),
    // Whether visitors are asked before the integrations and the head code's scripts and outside resources load (site.update privacyConsent).
    ...(asksConsent(site) ? { privacyConsent: true as const } : {}),
    ...(verification ? { verification: { ...verification } } : {})
  };
}

/** The site's crawler policy as the website follows it, only while it differs from the default (every crawler let in). */
function crawlerPolicySummary(site: ProjectState['site']): { crawlerPolicy?: ReturnType<typeof storedCrawlerPolicy> } {
  const policy = storedCrawlerPolicy(crawlerRules(site));
  return policy ? { crawlerPolicy: policy } : {};
}

/**
 * The fonts uploaded to the project (#2021), by family: each file's asset ID, weight and style, and the font tokens
 * and text styles that use the family now (an empty list: none does yet). Absent while the project has none.
 */
export function projectFontsSummary(state: ProjectState) {
  const families = projectFontFamilies(state);
  if (!families.length) return {};
  const fontTokens = new Set(
    siteTheme(state)
      .tokens.filter((t) => t.group === 'font')
      .map((t) => t.id)
  );
  return {
    projectFonts: families.map(({ family, faces, category }) => {
      const uses = familyUses(state, family, fontTokens);
      const tokens = uses.flatMap((u) => (u.kind === 'token' ? [u.tokenId] : []));
      return {
        family,
        ...(category ? { category } : {}),
        faces: faces.map((a) => ({ assetId: a.id, weight: a.font!.weight, style: a.font!.style })),
        used: uses.length > 0,
        ...(tokens.length ? { usedByTokens: tokens } : {}),
        ...(uses.length > tokens.length ? { otherUses: uses.length - tokens.length } : {})
      };
    })
  };
}

/** Page titles and routes are enough to find a destination or read one page. Keep Home and the open
 * page even when they are at the end of Pages. All slices of the directory use the editor's order. */
const PAGE_SAMPLE = 16;

function pageSample(state: ProjectState, current?: string) {
  const order = state.site.pageOrder;
  if (order.length <= PAGE_SAMPLE) return { ids: order };
  const pinned = new Set([state.site.homePageId, ...(current && Object.hasOwn(state.pages, current) ? [current] : [])]);
  for (const id of order) {
    if (pinned.size >= PAGE_SAMPLE) break;
    pinned.add(id);
  }
  return {
    ids: order.filter((id) => pinned.has(id)),
    morePages: { total: order.length, section: 'pageIndex', searchBy: 'pageQuery' }
  };
}

export const hasMorePages = (state: ProjectState) => state.site.pageOrder.length > PAGE_SAMPLE;

function pageRef(state: ProjectState, id: string) {
  const p = state.pages[id];
  return { id, title: p.title, route: p.route, ...(isDraftPage(state, p) ? { draft: true } : {}) };
}

/** Read on by offset, or find a page the model knows by title or route without reading the intervening pages. */
export function pageIndex(state: ProjectState, offset = 0, query = '') {
  const q = query.trim().toLowerCase();
  const ids = q
    ? state.site.pageOrder.filter((id) => {
        const page = state.pages[id];
        return page.title.toLowerCase().includes(q) || page.route.toLowerCase().includes(q);
      })
    : state.site.pageOrder;
  const items: ReturnType<typeof pageRef>[] = [];
  let room = 6000;
  for (const id of ids.slice(offset, offset + 30)) {
    const page = pageRef(state, id);
    room -= JSON.stringify(page).length + 1;
    if (room < 0 && items.length) break;
    items.push(page);
  }
  const next = offset + items.length;
  // Collection routes are outside pageOrder. Repeating this search can never find them.
  return {
    total: ids.length,
    offset,
    items,
    ...(next < ids.length ? { nextOffset: next } : {}),
    ...(hasCollections(state)
      ? {
          scope:
            'Ordinary pages only. For collection routes use read_project without sections. For an entry’s own route, when available, use read_collection_entry.'
        }
      : {})
  };
}

export function projectSummary(state: ProjectState, revision: number, current?: string) {
  const theme = siteTheme(state);
  const { ids, morePages } = pageSample(state, current);
  // The page each page is inside, by route (see shared/page-tree.ts).
  const parents = pageParents(Object.values(state.pages));
  const motion = resolveSiteMotion(state);
  return {
    revision,
    site: {
      name: state.site.name,
      description: state.site.description,
      language: state.site.language,
      // The site's name and description in its other languages, by lower-case code (site.update siteText).
      ...(state.site.siteText && typeof state.site.siteText === 'object' && Object.keys(state.site.siteText).length
        ? { siteText: state.site.siteText }
        : {}),
      // Which way its text runs, and whether that is the author's choice or follows the language.
      direction: { runs: siteDirection(state.site), automatic: state.site.direction !== 'ltr' && state.site.direction !== 'rtl' },
      // Whether pages with linked translations show visitors a language selector (site.update languageSelector).
      ...(state.site.languageSelector === true ? { languageSelector: true } : {}),
      // The site's motion style (update_site_brand motionEntrance, motionSpeed, pageTransition): the entrance the
      // top-level sections of its pages and collection layouts take unless they or their designs choose one, how quickly
      // every entrance plays, and whether pages cross-fade into one another (absent: they change at once); `source` says
      // whether it is the site's own or its theme's default.
      ...(motion ? { motion: { ...motion.motion, source: motion.source } } : {}),
      baseUrl: state.site.baseUrl ?? null,
      seo: siteSeoSummary(state),
      // Who publishes the site, as its pages tell search engines (site.update identity changes it).
      ...(state.site.identity ? { identity: state.site.identity } : {}),
      // The header menu's links to the site's other languages, while on (site.update languageSwitcher).
      ...(state.site.languageSwitcher === true ? { languageSwitcher: true } : {}),
      // The not-found page's wording (visitor text notFoundHeading, notFoundMessage, notFoundLinkLabel) in the site's
      // language, and in each language section's: at a missing address under a translated Home it reads in that Home's
      // language and leads to it.
      // Its ways on (site.update notFoundSearch, notFoundLinks): the search box shows only while a published page runs the site's search.
      notFoundPage: { ...notFoundPageSummary(state), ...notFoundRecoverySummary(state) },
      // The whole site hidden from search engines (site.update noindex): every page says noindex whatever its own setting.
      ...(siteNoindex(state.site) ? { hiddenFromSearchEngines: true } : {}),
      // Who can see the site (site.update visibility, holdingTitle, holdingMessage): while held, the exported and
      // published website is only the holding page; the project keeps every page.
      ...(holdingMode(state.site)
        ? {
            visibility: holdingMode(state.site),
            holdingPage: { ...holdingText(state.site), hiddenFromSearchEngines: holdingNoindex(state.site) }
          }
        : {}),
      // Password protected (#2618): the whole website behind a password, its lock page's text, and whether the author
      // has set the password (never the password or its hash).
      ...(passwordProtected(state.site)
        ? { visibility: 'password', lockPage: holdingText(state.site), passwordSet: sitePassword(state.site) !== null }
        : {}),
      // What the website offers AI agents beside its pages (site.update llmsTxt, llmsFull, markdownMirrors, llmsSummary, webmcp).
      ...agentDiscoverySummary(state.site),
      // Which search Site search runs, once it is not the site's own index (site.update search).
      ...(searchService(state.site)
        ? { search: { provider: 'searchsocket', name: SEARCH_SERVICE_NAME, ...searchService(state.site) } }
        : {}),
      // Which crawlers robots.txt keeps out, as the website reads the policy, once it differs from the default (site.update crawlerPolicy).
      ...crawlerPolicySummary(state.site),
      // Which pieces of visitor text have the author's own wording, by language; their words are not repeated here (read_project sections ["visitorText"] has them).
      ...visitorTextSummary(state),
      // Its integrations and search engine verification codes (update_site_seo or site.update integrations, verification).
      ...integrationsSummary(state.site),
      // The site's own head code and CSS (site.update headCode, globalCss: Developer mode).
      ...siteCodeSummary(state.site)
    },
    theme: { id: theme.id, name: theme.name },
    homePageId: state.site.homePageId,
    ...(morePages ? { morePages } : {}),
    pages: ids.map((id) => {
      const p = state.pages[id];
      const parent = parents.get(id);
      return {
        id,
        title: p.title,
        route: p.route,
        ...(parent ? { parentPageId: parent } : {}),
        sections: p.rootIds.length,
        showHeader: p.showHeader,
        showFooter: p.showFooter,
        ...(p.preferStaticHtml !== undefined ? { preferStaticHtml: p.preferStaticHtml } : {}),
        ...(isDraftPage(state, p) ? { draft: true } : {}),
        ...pageLanguageSummary(state, p),
        ...pageSeoSummary(p)
      };
    }),
    shell: {
      header: state.site.shell.header.rootIds.map((id) => compactNode(state, state.site.shell.header, id)),
      footer: state.site.shell.footer.rootIds.map((id) => compactNode(state, state.site.shell.footer, id))
    },
    projectComponents: Object.values(state.components)
      .filter((d) => d.owner === 'project')
      .map((d) => ({ definitionId: d.id, name: d.name, kind: d.kind, description: d.description })),
    // Installed theme components the theme has a newer version of: what each adds, and whether this project can take it.
    ...withThemeUpdates(state),
    // The fonts uploaded to Assets, beside the theme's: which families they are and whether a style uses them (#2021).
    ...projectFontsSummary(state),
    // What each collection holds and how it is shaped: what a post section, a connected list or a loop can name.
    ...(hasCollections(state) ? { collections: collectionsSummary(state) } : {}),
    // The external sources the author connected, by ID: what the source tools read and write (#680).
    ...(Object.keys(state.sources ?? {}).length ? { sources: sourcesSummary(state) } : {}),
    assets: Object.keys(state.assets.assets).length
  };
}

/**
 * The theme updates of the components placed inside a selected node, other than its own (which it is told about apart),
 * under themeUpdatesInside: a selected wrapper's update note says nothing of the section it holds.
 */
function updatesInside(
  state: ProjectState,
  tree: NodeTree,
  nodeId: string,
  own: string | undefined
): { themeUpdatesInside?: Record<string, unknown> } {
  if (!Object.hasOwn(tree.nodes, nodeId)) return {};
  const placed = new Set(
    subtreeIds(tree, nodeId).flatMap((id) =>
      tree.nodes[id]?.kind === 'instance' ? [(tree.nodes[id] as { definitionId: string }).definitionId] : []
    )
  );
  placed.delete(own ?? '');
  if (!placed.size) return {};
  const u = themeUpdatesSummary(state, (id) => placed.has(id));
  return u ? { themeUpdatesInside: u } : {};
}

/** The project's theme updates, under themeUpdates, while it has any; `only` narrows them to some definitions. */
export function withThemeUpdates(
  state: ProjectState,
  only?: (definitionId: string) => boolean
): { themeUpdates?: Record<string, unknown> } {
  const u = themeUpdatesSummary(state, only);
  return u ? { themeUpdates: u } : {};
}

function numberLimits({ min, max }: { min?: number; max?: number }) {
  return min !== undefined || max !== undefined
    ? { numberRange: { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) } }
    : {};
}

/** A collection's custom field as the assistant reads it: its type, label, and what it takes (options, the collection it names). */
function collectionFieldSummary(name: string, f: CollectionFieldSchema) {
  // A document edited by hand can hold anything: what cannot be read is left out, never read as a field.
  if (!f || typeof f !== 'object') return null;
  return {
    name,
    type: f.type,
    label: f.label,
    ...(f.required ? { required: true } : {}),
    ...(f.type === 'enum'
      ? {
          options: (Array.isArray(f.options) ? f.options : []).flatMap((o) =>
            o && typeof o === 'object' && typeof o.value === 'string' ? [o.value] : []
          )
        }
      : {}),
    ...(f.type === 'reference' ? { collection: f.collection, ...(f.multiple ? { multiple: true } : {}) } : {}),
    ...(f.type === 'number' ? numberLimits(f) : {}),
    // A date that holds a time of day too (#4228): "YYYY-MM-DDTHH:MM", and helpers.dateTime in a converter.
    ...(f.type === 'date' && f.time === true ? { time: true } : {}),
    // A list's rows: what one is called, its limits, and each cell by name (its entry's rows are read with read_collection_entry).
    ...(f.type === 'list'
      ? {
          itemLabel: f.itemLabel,
          ...(f.titleField ? { titleField: f.titleField } : {}),
          ...(f.min !== undefined ? { min: f.min } : {}),
          ...(f.max !== undefined ? { max: f.max } : {}),
          cells: Object.entries(f.fields && typeof f.fields === 'object' ? f.fields : {}).flatMap(([cell, c]) =>
            c && typeof c === 'object'
              ? [
                  {
                    name: cell,
                    type: c.type,
                    label: c.label,
                    ...(c.type === 'number' ? numberLimits(c) : {}),
                    ...(c.required ? { required: true } : {}),
                    ...(c.type === 'enum'
                      ? {
                          options: (Array.isArray(c.options) ? c.options : []).flatMap((o) =>
                            o && typeof o === 'object' && typeof o.value === 'string' ? [o.value] : []
                          )
                        }
                      : {})
                  }
                ]
              : []
          )
        }
      : {})
  };
}

/**
 * Each collection by ID: what it holds (kind, what one entry is called), the pages the site has for it and its address,
 * how many entries it has and publishes, its custom fields, and every grouping with its terms' IDs and names. One synced
 * from an external source says so: its entries are read-only until it is detached in the editor.
 */
export function collectionsSummary(state: ProjectState) {
  return Object.keys(state.collections)
    .sort()
    .map((id) => {
      const c = state.collections[id];
      const s = c.settings;
      const entries = Object.values(c.entries ?? {});
      const taxonomies = Object.fromEntries(
        Object.entries(s?.taxonomies && typeof s.taxonomies === 'object' ? s.taxonomies : {}).map(([t, tax]) => [
          t,
          {
            label: tax?.label,
            terms: Object.fromEntries(
              Object.entries(tax?.terms && typeof tax.terms === 'object' ? tax.terms : {}).map(([k, v]) => [k, v?.label])
            )
          }
        ])
      );
      const fields = Object.entries(s?.fields && typeof s.fields === 'object' ? s.fields : {}).flatMap(
        ([name, f]) => collectionFieldSummary(name, f) ?? []
      );
      return {
        id,
        name: s?.name,
        kind: collectionKind(s),
        ...(s?.singularName ? { singularName: s.singularName } : {}),
        pages: { detail: hasDetailPages(s), archive: hasArchivePages(s) },
        // Its index has a layout of its own (read_layout reads it), in place of the ready-made cards.
        ...(hasArchivePages(s) && s?.archiveTemplate && typeof s.archiveTemplate === 'object' ? { indexLayout: 'custom' } : {}),
        ...(pagesPrefix(c) !== undefined ? { route: pagesPrefix(c) } : {}),
        ...(!collectionHasBody(s) ? { hasBody: false } : {}),
        // Its entries are in the site's RSS feed: they have pages, and it says so or its kind does.
        inRss: hasDetailPages(s) && inSiteFeed(s),
        // What its feed items carry: a summary, or the whole article as well (#2128).
        rssContent: s?.rssContent === 'full' ? 'full' : 'summary',
        // Its entries come from an external source: they are read-only until the author detaches it in the editor.
        ...(isSyncedCollection(s) ? { sourceId: s.sourceId, readOnly: true } : {}),
        entries: entries.length,
        published: entries.filter((e) => e?.draft === false).length,
        // Its entries in an order of their own (reorder_collection_entries sets it, or its source's sync, #2245), and its
        // index's settings when not the default.
        ...(Array.isArray(s?.entryOrder) ? { order: isSyncedCollection(s) ? 'source' : 'manual' } : {}),
        ...(typeof s?.pageSize === 'number' ? { pageSize: s.pageSize } : {}),
        ...(s?.termArchives === false ? { termArchives: false } : {}),
        ...(typeof s?.authorArchives === 'boolean' ? { authorArchives: s.authorArchives } : {}),
        ...(typeof s?.description === 'string' && s.description ? { description: s.description } : {}),
        ...(fields.length ? { fields } : {}),
        // The facts its record cards show, where it chooses them (define_collection's cardFields).
        ...(Array.isArray(s?.cardFields) ? { cardFields: s.cardFields } : {}),
        // What its entries' pages are about for search engines, and the fields that state each type's facts
        // (define_collection's structuredData replaces it whole).
        ...(s ? { entryType: collectionEntryType(s) } : {}),
        ...(s?.structuredData && typeof s.structuredData === 'object' ? { structuredData: s.structuredData } : {}),
        taxonomies,
        // The ready-made layout its index takes, when chosen (define_collection's archivePreset replaces it whole).
        ...(hasArchivePages(s) && s?.archivePreset ? { archivePreset: s.archivePreset } : {}),
        // The field its index lists entries by, when chosen (define_collection's archiveSort; null goes back to its own order).
        ...(hasArchivePages(s) && s && archiveSortOf(s) ? { archiveSort: s.archiveSort } : {}),
        // Which entries it lists by a date field, when chosen (define_collection's archiveDates; null lists every entry).
        ...(hasArchivePages(s) && s && archiveDatesOf(s) ? { archiveDates: archiveDatesOf(s) } : {}),
        // What visitors can do on its index and in the listings that browse it (define_collection's browse replaces it
        // whole), and whether the index's own design keeps it from the index: one with no loop over the page's entries.
        ...(s && storedBrowse(s)
          ? {
              browse: storedBrowse(s),
              ...(s.archiveTemplate && !archiveLoopIds(s.archiveTemplate).length
                ? { browseOff: "the index's own design has no loop over the page's entries" }
                : {})
            }
          : {})
      };
    });
}

/**
 * The external sources the project has, by ID: which collection each is synced into and how it reads its records now.
 * Never where a source is read or which secrets it signs in with, nor its name (settings edited outside the app can
 * hold anything there): inspect_source_sample gives that once its settings are checked.
 */
export function sourcesSummary(state: ProjectState) {
  return Object.keys(state.sources ?? {})
    .sort()
    .map((id) => {
      const s = state.sources![id];
      return {
        sourceId: id,
        kind: s.adapter,
        collectionId: s.collectionId,
        readsWith: s.converter ? 'converter' : s.mapping ? 'mapping' : 'its kind of source’s own reading'
      };
    });
}

/** For a selection edit: what the run needs to know about the site, without the header and footer trees. */
export function compactProjectSummary(state: ProjectState, revision: number, current?: string) {
  const { ids, morePages } = pageSample(state, current);
  return {
    revision,
    site: { name: state.site.name },
    ...(morePages ? { morePages } : {}),
    pages: ids.map((id) => pageRef(state, id))
  };
}

/** One slot of a placement as the AI reads it, under the name to send as `slot`. */
interface SlotInfo {
  label: string;
  description?: string;
  /** How many children the placement put there; a design's fallback may show while there are none. */
  count: number;
  childIds?: string[];
  /** Only for a restricted slot: it takes any of its categories, componentIds or primitives, at most `max`. */
  contract?: Pick<SlotDef, 'categories' | 'componentIds' | 'primitives' | 'max'> & { moreComponentIds?: number };
}

/** Most component IDs a contract lists here: a slot may name 50, and `moreComponentIds` counts the rest. */
const SLOT_COMPONENT_IDS_SHOWN = 8;

function slotContract({ categories, componentIds, primitives, max }: SlotDef): SlotInfo['contract'] {
  const more = (componentIds?.length ?? 0) - SLOT_COMPONENT_IDS_SHOWN;
  // An empty list is a restriction too (with the others empty, the slot takes nothing).
  const set = Object.entries({
    categories,
    componentIds: componentIds?.slice(0, SLOT_COMPONENT_IDS_SHOWN),
    moreComponentIds: more > 0 ? more : undefined,
    primitives,
    max
  }).filter(([, v]) => v !== undefined);
  return set.length ? Object.fromEntries(set) : undefined;
}

/**
 * Every declared slot a placement shows, empty ones included, which the placement itself stores nothing for. A design
 * shows the slots it places (see shownSlots); code renders its own, so all it declares. A declaration damaged by hand
 * is left out, as everywhere else: validation reports it.
 */
function placementSlots(state: ProjectState, tree: NodeTree, n: InstanceNode): Array<[string, SlotInfo & { childIds: string[] }]> {
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  const names = Object.keys(def?.slots ?? {});
  if (!def || !names.length) return [];
  const shown = def.kind === 'code' ? null : def.tree ? shownSlots(def, n, tree) : new Set<string>();
  return names.flatMap((name): Array<[string, SlotInfo & { childIds: string[] }]> => {
    const decl = !shown || shown.has(name) ? slotDecl(state, n, name) : undefined;
    if (!decl) return [];
    const childIds = slotChildren(n, name);
    const description = decl.description?.trim();
    const contract = slotContract(decl);
    return [
      [
        name,
        {
          label: decl.label,
          ...(description ? { description: clip(description) } : {}),
          count: childIds.length,
          childIds,
          ...(contract ? { contract } : {})
        }
      ]
    ];
  });
}

/** The `slotInfo` objects compactNode has made, told apart from anything an author named that. */
const slotSummaries = new WeakSet<object>();

/** A JSON.stringify replacer that leaves those out, and nothing else. */
export const withoutSlotInfo = (_key: string, value: unknown) =>
  value && typeof value === 'object' && slotSummaries.has(value) ? undefined : value;

/**
 * The entrance a section or container gets as the website shows it (engine/entrance.ts), and where it comes from: its
 * own choice (`appear`, "none" included), its design's or the site's motion style. With `staggeredList`, a list in its
 * design starts its items' entrances one after another.
 */
export function entranceSummary(state: ProjectState, owner: OwnerRef, n: GraphNode): Record<string, unknown> {
  if (n.kind !== 'element' && n.kind !== 'instance') return {};
  const r = resolveEntrance(state, owner, n.id);
  const def = n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  const staggered =
    def?.kind === 'managed' && !!def.tree && Object.values(def.tree.nodes).some((d) => d?.kind === 'repeat' && d.appearStagger === true);
  return {
    ...(r.source ? { entrance: { preset: r.preset ?? 'none', source: r.source === 'node' || r.source === 'off' ? 'own' : r.source } } : {}),
    ...(staggered ? { staggeredList: true } : {})
  };
}

/**
 * A node as the assistant reads it. With `owner`, the document `tree` is, a section read on its own also says the
 * entrance it gets (entranceSummary); the sections inside it, and summaries that list many, leave that out.
 */
export function compactNode(state: ProjectState, tree: NodeTree, id: string, depth = 0, owner?: OwnerRef): Record<string, unknown> {
  const n = tree.nodes[id];
  if (!n) return { id, missing: true };
  const base: Record<string, unknown> = { id: n.id, name: displayName(state, n) };
  // Locked by the author (#2404): it and everything inside it stay as they are.
  if (n.locked === true) base.locked = true;
  // A language's own header or footer (shell.localize): its top-level nodes show on that language's pages alone.
  if (typeof n.language === 'string' && n.language) base.language = n.language;
  // The ID links jump to (node.setContent anchor; a section's or element's anchor in the selection and page tools).
  if ('anchor' in n && n.anchor) base.anchor = n.anchor;
  // The style presets it links, weakest first (node.setStylePresets sends the whole list).
  if (Array.isArray(n.stylePresets) && n.stylePresets.length) base.stylePresets = n.stylePresets;
  // Its own data-* attributes (#5390), which scripts and tests find it by.
  if (n.dataAttributes && Object.keys(n.dataAttributes).length) base.dataAttributes = n.dataAttributes;
  // A bound field can also decide whether a card or part of it is shown.
  if (n.when) base.when = n.when;
  if (n.unless) base.unless = n.unless;
  switch (n.kind) {
    case 'instance': {
      const def = state.components[n.definitionId];
      base.kind = 'instance';
      base.component = def?.name;
      base.componentId = def?.componentId;
      base.definitionId = n.definitionId;
      if (def?.owner === 'project') base.projectOwned = true;
      if (def?.variantAxes) base.variants = selectedVariants(def, n.variants);
      base.props = placementProps(def, n, state.pages);
      if (n.listSources) base.listSources = n.listSources;
      // Shown from the component's default: instance.resetProp puts a property the placement set back on it.
      const inherits = inheritedProps(def, n.props, n.listSources);
      if (inherits.length) base.inheritsDefault = inherits;
      if (n.overrides) base.styleOverrides = n.overrides;
      if (n.itemOverrides) base.itemStyleOverrides = n.itemOverrides;
      if (n.appear) base.appear = n.appear;
      if (n.appearFrom) base.appearFrom = n.appearFrom;
      if (n.appearDelay !== undefined) base.appearDelay = n.appearDelay;
      // A contact form's questions whose choices are a collection's entries (instance.setChoiceSource), by question ID:
      // their own options wait unused while connected.
      if (n.choiceSources && typeof n.choiceSources === 'object' && Object.keys(n.choiceSources).length)
        base.choiceSources = n.choiceSources;
      // A contact form's own WebMCP tool name and description (node.setContent webmcpToolName / webmcpToolDescription).
      const tool = toolOverrides(n);
      if (tool.toolName || tool.toolDescription) base.webmcp = Object.fromEntries(Object.entries(tool).filter(([, v]) => v));
      // The prices in its props made up as placeholders and not replaced yet (upsert_page_with_sections samplePrices).
      const prices = liveSamplePrices(n, def).flatMap((m) => pricePathOf(n, def!, m) ?? []);
      if (prices.length) base.samplePrices = prices;
      const nested = depth < 4;
      const info = placementSlots(state, tree, n);
      // Where the children follow in `slots` they name themselves; past that depth their IDs are listed here.
      if (info.length) {
        const summary = Object.fromEntries(info.map(([name, { childIds, ...slot }]) => [name, nested ? slot : { ...slot, childIds }]));
        slotSummaries.add(summary);
        base.slotInfo = summary;
      }
      if (n.slots && nested)
        base.slots = Object.fromEntries(
          Object.keys(n.slots).map((k) => [k, slotChildren(n, k).map((c) => compactNode(state, tree, c, depth + 1))])
        );
      break;
    }
    case 'element':
      base.kind = 'element';
      base.tag = n.tag;
      if (n.link !== undefined) base.link = n.link;
      if (n.collapseEmpty) base.collapseEmpty = true;
      if (n.carousel) base.carousel = true;
      if (n.interactionGroup) base.interactionGroup = true;
      if (n.overlay) base.overlay = n.overlay;
      if (n.stateEnter) base.stateEnter = n.stateEnter;
      if (n.styles) base.styles = n.styles;
      if (n.appear) base.appear = n.appear;
      // Rises into place with the page's scroll (node.setScrollMotion, #5051).
      if (n.scrollMotion) base.scrollMotion = n.scrollMotion;
      if (n.appearFrom) base.appearFrom = n.appearFrom;
      if (n.appearDelay !== undefined) base.appearDelay = n.appearDelay;
      break;
    case 'repeat':
      base.kind = 'repeat';
      base.list = n.list;
      if (n.filter) base.filter = n.filter;
      if (n.appearStagger === true) base.appearStagger = true;
      break;
    case 'text':
      base.kind = 'text';
      base.tag = n.tag;
      base.text = isBinding(n.text) ? n.text : summarizeValue(n.text, state.pages);
      if (n.datetime !== undefined) base.datetime = n.datetime;
      if (n.rich) base.rich = true;
      // Where its words lead as a whole (a linked heading): set or cleared with node.setContent or node.setBinding "link".
      if (n.link !== undefined) base.link = n.link;
      if (n.appear) base.appear = n.appear;
      if (n.appearDelay !== undefined) base.appearDelay = n.appearDelay;
      if (n.stateEnter) base.stateEnter = n.stateEnter;
      if (n.styles) base.styles = n.styles;
      break;
    case 'image':
      base.kind = 'image';
      base.image = n.image;
      if (n.styles) base.styles = n.styles;
      if (n.appear) base.appear = n.appear;
      if (n.appearDelay !== undefined) base.appearDelay = n.appearDelay;
      break;
    case 'icon':
    case 'divider':
      base.kind = n.kind;
      if (n.icon !== undefined) base.icon = n.icon;
      if (n.kind === 'icon' && n.ariaLabel !== undefined) base.ariaLabel = n.ariaLabel;
      if (n.kind === 'divider' && n.shape) base.shape = n.shape;
      if (n.styles) base.styles = n.styles;
      break;
    case 'link':
      base.kind = 'button';
      if (n.styles) base.styles = n.styles;
      if (n.icon !== undefined) base.icon = n.icon;
      if (n.iconPosition !== undefined) base.iconPosition = n.iconPosition;
      if (n.ariaLabel !== undefined) base.ariaLabel = n.ariaLabel;
      base.label = n.label;
      base.link = n.link;
      base.appearance = n.appearance;
      // A button that changes the component's UI state works without a destination.
      if (n.stateAction) base.stateAction = n.stateAction;
      // So does one that copies text or calls one of the site's endpoints (#5392).
      if (n.clickAction) base.clickAction = n.clickAction;
      break;
    default:
      base.kind = n.kind;
  }
  // A repeat has one row template, regardless of list size. Follow it just like a container,
  // keeping the IDs at the depth limit for a focused read_layout or read_page.
  if (n.kind === 'element' || n.kind === 'repeat') {
    if (depth < 5) base.children = n.children.map((c) => compactNode(state, tree, c, depth + 1));
    else if (n.children.length) base.childIds = n.children;
  }
  return owner && depth === 0 ? { ...base, ...entranceSummary(state, owner, n) } : base;
}

/** A page that asks for plain HTML (see generator/static-pages.ts), and what keeps its scripts while something does. */
function staticHtmlDetail(state: ProjectState, pageId: string): { preferStaticHtml: true; loadsScriptsBecause?: string } {
  const verdict = staticHtmlVerdict(state, pageId);
  return verdict.static ? { preferStaticHtml: true } : { preferStaticHtml: true, loadsScriptsBecause: staticHtmlReason(verdict) };
}

export function pageDetail(state: ProjectState, pageId: string) {
  const p = state.pages[pageId];
  if (!p) return null;
  return {
    id: p.id,
    title: p.title,
    route: p.route,
    // Its structured data is shown once, below, as the website reads it.
    seo: p.seo?.structuredData === undefined ? p.seo : Object.fromEntries(Object.entries(p.seo).filter(([k]) => k !== 'structuredData')),
    // What the page's structured data says as the website reads it: its type, facts, and what is missing.
    ...(p.seo?.structuredData ? { structuredData: inspectPageStructuredData(p.seo.structuredData) } : {}),
    ...(p.updatedAt !== undefined ? { updatedAt: p.updatedAt } : {}),
    showHeader: p.showHeader,
    showFooter: p.showFooter,
    // Asked for plain HTML: while something on the page needs scripts, what keeps them.
    ...(p.preferStaticHtml === true ? staticHtmlDetail(state, p.id) : p.preferStaticHtml === false ? { preferStaticHtml: false } : {}),
    ...(isDraftPage(state, p) ? { draft: true } : {}),
    language: pageLanguage(state.site, p),
    // A version that changed since this page was last updated is marked: this page may need its changes (#2127).
    ...(translationPeers(state, p).length
      ? {
          translations: translationPeers(state, p).map((t) => ({
            id: t.id,
            title: t.title,
            route: t.route,
            language: pageLanguage(state.site, t),
            ...(reviewRecords(p)[t.id] === 'pending' ? { changedSinceThisPage: true } : {})
          }))
        }
      : {}),
    owner: { kind: 'page', id: p.id },
    sections: p.rootIds.map((id) => compactNode(state, p, id, 0, { kind: 'page', id: p.id }))
  };
}

/** A document's words, when they are words: a hand-edited file can hold anything. */
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A collection's layout as a run reads it: its entry pages' layout (template) or its index layout (archive). */
export function layoutTree(state: ProjectState, owner: { kind: 'template' | 'archive'; id: string }): NodeTree | null {
  const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
  const tree = owner.kind === 'archive' ? c?.settings.archiveTemplate : c?.settings.template;
  return tree && Array.isArray(tree.rootIds) && tree.nodes ? tree : null;
}

/**
 * A collection's layout as read_layout and a layout run's context show it: its owner, what it is for, and its sections
 * as read_page shows a page's (with `nodeId`, that node's subtree alone). Null when the layout or node is gone.
 */
export function layoutDetail(
  state: ProjectState,
  owner: { kind: 'template' | 'archive'; id: string },
  nodeId?: string
): Record<string, unknown> | null {
  const tree = layoutTree(state, owner);
  if (!tree) return null;
  if (nodeId !== undefined) return Object.hasOwn(tree.nodes, nodeId) ? { owner, node: compactNode(state, tree, nodeId, 0, owner) } : null;
  const c = state.collections[owner.id];
  return {
    owner,
    collectionId: owner.id,
    // The entry layout shows one entry, which its elements read with { $entry: field }; the index lists entries.
    layout:
      owner.kind === 'archive'
        ? `The index of ${text(c.settings.name) || owner.id}. Studio supplies the H1 and any enabled browse controls above these sections. Controls require entries and usable options. A collection loop over { "$archive": true } repeats once per listed entry. With no entries a custom loop renders nothing. Only a ready-made index adds the archiveEmpty message.`
        : `every ${text(c.settings.singularName) || text(c.settings.name) || owner.id} entry's page`,
    sections: tree.rootIds.map((id) => compactNode(state, tree, id, 0, owner))
  };
}

/**
 * A layout run's first look at its layout (#679): the layout whole, with the collection whose entries it shows, while it
 * fits `maxChars`; else each section by its ID, kind and name, and the collection's groupings by ID, which read_layout
 * (with a nodeId) and read_project read whole.
 */
export function layoutGlance(
  state: ProjectState,
  owner: { kind: 'template' | 'archive'; id: string },
  label: string,
  maxChars: number,
  indent?: number
): Record<string, unknown> {
  const collection = collectionsSummary(state).find((c) => c.id === owner.id) ?? null;
  const whole = { ...layoutDetail(state, owner), label, collection };
  if (JSON.stringify(whole, null, indent).length <= maxChars) return whole;
  const tree = layoutTree(state, owner);
  const sections = (tree?.rootIds ?? []).map((id) => {
    const n = tree!.nodes[id];
    if (!n) return { id, missing: true };
    return {
      id,
      kind: n.kind,
      name: displayName(state, n),
      ...(n.kind === 'instance' ? { componentId: state.components[n.definitionId]?.componentId } : {})
    };
  });
  const shortened = "Too long to show whole here: read_layout with a section's nodeId reads it whole, and read_project its collection.";
  const brief = collection
    ? {
        id: collection.id,
        name: collection.name,
        kind: collection.kind,
        fields: (collection.fields ?? []).map((f) => `${f.name}:${f.type}`),
        taxonomies: Object.keys(collection.taxonomies)
      }
    : null;
  // Still too long: as many sections as fit, the rest counted, so the request always fits beside its tools.
  const glance = (shown: number) => ({
    owner,
    collectionId: owner.id,
    label,
    ...(brief ? { collection: brief } : {}),
    sections: sections.slice(0, shown),
    ...(sections.length > shown ? { omittedSections: sections.length - shown } : {}),
    shortened
  });
  let shown = sections.length;
  while (shown > 0 && JSON.stringify(glance(shown), null, indent).length > maxChars) shown = Math.floor(shown / 2);
  const fitted = glance(shown);
  // A collection with too many fields for even that: the owner alone, and how many sections there are.
  if (JSON.stringify(fitted, null, indent).length <= maxChars) return fitted;
  return { owner, collectionId: owner.id, label, sectionCount: sections.length, shortened };
}

/** Most sections a request's first look at its page lists; the rest are counted. */
const GLANCE_SECTIONS = 12;
/** Characters of the text a section's glance shows. */
const GLANCE_TEXT_CHARS = 64;
/** Props read first for a section's text: the words that name it. */
const GLANCE_TEXT_FIRST = ['heading', 'title', 'headline', 'eyebrow', 'lead', 'subheading', 'text', 'body'];

/** Characters of `<editor_context>` a page's sections may take for a model with this window: an eighth of it, at most 4096. */
export const pageGlanceChars = (contextWindowTokens: number) => Math.max(0, Math.min(4096, Math.floor(contextWindowTokens / 8)));

/** A placement as a glance names it, as the page tool does: a theme component by its catalogue ID, a project's own by its definition. */
function glanceInstance(state: ProjectState, id: string, n: InstanceNode): { id: string; componentId: string; name?: string } {
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return def && def.owner !== 'project' && def.componentId
    ? { id, componentId: def.componentId }
    : { id, componentId: n.definitionId, ...(def ? { name: def.name } : {}) };
}

/** One root of a page, briefly: what it is, the words that name it and how many items its lists hold. */
function sectionGlance(state: ProjectState, tree: NodeTree, id: string, texts: boolean): Record<string, unknown> {
  const n = tree.nodes[id];
  if (!n) return { id, missing: true };
  // Locked by the author (#2404), or holding something locked: left as it is.
  const lock = n.locked === true ? { locked: true } : lockedInside(tree, id) ? { holdsLocked: true } : {};
  if (n.kind !== 'instance') {
    const text =
      texts && n.kind === 'text' && typeof n.text === 'string' && n.text.trim()
        ? { text: clip(n.text.trim().replace(/\s+/g, ' '), GLANCE_TEXT_CHARS) }
        : {};
    return { id, kind: n.kind, name: displayName(state, n), ...lock, ...text };
  }
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  const out: Record<string, unknown> = { ...glanceInstance(state, id, n), ...lock };
  if (!texts || !def) return out;
  const value = (prop: string) => (Object.hasOwn(n.props, prop) ? n.props[prop] : def.properties[prop]?.default);
  const props = Object.keys(def.properties);
  const ordered = [...GLANCE_TEXT_FIRST.filter((p) => props.includes(p)), ...props.filter((p) => !GLANCE_TEXT_FIRST.includes(p))];
  const words = ordered
    .filter((p) => def.properties[p].type === 'string')
    .map((p) => value(p))
    .find((v): v is string => typeof v === 'string' && !!v.trim());
  // A computed list (a feed of posts, say) fills itself from a collection: what it stores says nothing of what it shows.
  const lists = props
    .filter((p) => {
      const schema = def.properties[p];
      return schema.type === 'list' && !schema.feed && Array.isArray(value(p));
    })
    .slice(0, 2)
    .map((p) => ({ prop: p, items: (value(p) as unknown[]).length }));
  return {
    ...out,
    ...(words ? { text: clip(words.trim().replace(/\s+/g, ' '), GLANCE_TEXT_CHARS) } : {}),
    ...(lists.length ? { lists } : {})
  };
}

/** A placement with slots among a page's shown sections: a section itself, or one anywhere inside it. */
interface SlottedPlacement {
  section: number;
  /** 0 for the section itself. */
  depth: number;
  /** What a nested one's row says: which placement it is, and what holds it. */
  row: Record<string, unknown>;
  slots: ReturnType<typeof placementSlots>;
}

/** The placements with slots in a page's first `shown` sections, in document order. */
function slottedPlacements(state: ProjectState, tree: NodeTree, rootIds: readonly string[]): SlottedPlacement[] {
  const out: SlottedPlacement[] = [];
  const seen = new Set<string>();
  const walk = (id: string, section: number, depth: number, holder: Record<string, unknown>) => {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n || seen.has(id)) return;
    seen.add(id);
    if (n.kind === 'instance') {
      const slots = placementSlots(state, tree, n);
      if (slots.length) out.push({ section, depth, row: { ...glanceInstance(state, id, n), ...holder }, slots });
    }
    for (const list of childLists(n))
      list.ids.forEach((c) => walk(c, section, depth + 1, { parentId: id, ...(list.slot !== undefined ? { slot: list.slot } : {}) }));
  };
  rootIds.forEach((id, section) => walk(id, section, 0, {}));
  return out;
}

/** How much a glance says of each slot, most first. */
const SLOT_DETAIL = ['all', 'noDescriptions', 'noIds'] as const;

function glanceSlots(slots: SlottedPlacement['slots'], detail: (typeof SLOT_DETAIL)[number]): Record<string, unknown> {
  return Object.fromEntries(
    slots.map(([name, { description, childIds, ...slot }]) => [
      name,
      { ...slot, ...(detail === 'all' && description ? { description } : {}), ...(detail !== 'noIds' ? { childIds } : {}) }
    ])
  );
}

/** `sections` with the slots of `placements`: a section's own on it, those inside it in its `instances`. */
function sectionsWithSlots(
  sections: Array<Record<string, unknown>>,
  placements: SlottedPlacement[],
  detail: (typeof SLOT_DETAIL)[number]
): Array<Record<string, unknown>> {
  const out = sections.map((s) => ({ ...s }));
  const nested = out.map((): unknown[] => []);
  for (const p of placements) {
    const slotInfo = glanceSlots(p.slots, detail);
    if (!p.depth) out[p.section].slotInfo = slotInfo;
    else nested[p.section].push({ ...p.row, slotInfo });
  }
  nested.forEach((rows, i) => {
    if (rows.length) out[i].instances = rows;
  });
  return out;
}

/** Placements tried one by one when not all fit: far more than the largest glance can hold. */
const SLOT_PLACEMENTS_TRIED = 100;

/**
 * The page a request starts on, as a short list of its sections in order: enough to tell an empty page, a starter
 * banner and a built page apart, and to name a section by ID, without reading the page first. It fits in `maxChars`
 * of JSON (as `indent` writes it): each section's text and list sizes go first, then sections from the end, which
 * `omittedSections` counts. read_page shows any of it whole.
 *
 * With `withSlots`, each placement in those sections also reports the slots it shows, empty ones too, in whatever
 * room there is: never at the cost of a section listed without them. To fit, the texts go first, then the slots'
 * descriptions, then their child IDs (the counts stay), then whole placements, the deepest first; anything left out
 * of the slots is flagged by `slotDetailsOmitted`.
 */
export function pageGlance(
  state: ProjectState,
  pageId: string,
  maxChars: number,
  indent?: number,
  withSlots = true
): Record<string, unknown> | null {
  const p = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : null;
  if (!p) return null;
  const head = { id: p.id, title: p.title, route: p.route };
  const build = (shown: number, texts: boolean) => ({
    ...head,
    sections: p.rootIds.slice(0, shown).map((id) => sectionGlance(state, p, id, texts)),
    ...(p.rootIds.length > shown ? { omittedSections: p.rootIds.length - shown } : {})
  });
  const fits = (v: unknown) => JSON.stringify(v, null, indent).length <= maxChars;
  let shown = Math.min(GLANCE_SECTIONS, p.rootIds.length);
  let plain = build(shown, true);
  let bare = plain;
  if (!fits(plain)) {
    plain = bare = build(shown, false);
    while (!fits(plain) && shown > 0) plain = bare = build(--shown, false);
    if (!fits(plain)) return null;
  } else bare = build(shown, false);
  const placements = withSlots ? slottedPlacements(state, p, p.rootIds.slice(0, shown)) : [];
  if (!placements.length) return plain;
  const enriched = (base: ReturnType<typeof build>, some: SlottedPlacement[], detail: (typeof SLOT_DETAIL)[number], omitted: boolean) => ({
    ...base,
    sections: sectionsWithSlots(base.sections, some, detail),
    ...(omitted ? { slotDetailsOmitted: true } : {})
  });
  /** The fullest way these placements fit, or null: the words and everything, then less. */
  const fullest = (some: SlottedPlacement[], partial: boolean) => {
    for (const [base, detail] of [[plain, 'all'], ...SLOT_DETAIL.map((d) => [bare, d] as const)] as const) {
      const out = enriched(base, some, detail, partial || detail !== 'all');
      if (fits(out)) return out;
    }
    return null;
  };
  const whole = fullest(placements, false);
  if (whole) return whole;
  // A placement lists all its slots or none, so a list never passes for complete when it is not.
  const kept = new Set<SlottedPlacement>();
  for (const next of [...placements].sort((a, b) => a.depth - b.depth).slice(0, SLOT_PLACEMENTS_TRIED)) {
    if (
      fits(
        enriched(
          bare,
          placements.filter((x) => x === next || kept.has(x)),
          'noIds',
          true
        )
      )
    )
      kept.add(next);
  }
  if (kept.size)
    return fullest(
      placements.filter((x) => kept.has(x)),
      true
    );
  return [plain, bare].map((base) => ({ ...base, slotDetailsOmitted: true })).find(fits) ?? plain;
}

export function propSchemaSummary(schema: Record<string, PropSchema>) {
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(schema)) {
    if (s.type === 'list' && s.feed)
      out[k] = {
        type: 'list',
        label: s.label,
        computed:
          "Filled automatically from a collection's published entries (in the collection's order when set, otherwise newest first by publication date); drafts never show, and on an entry's own page that entry is left out. Never send it: choose what shows with the placement's collection (collection ID, empty for the blog), category and tag (term ID or name, empty for all) and count properties."
      };
    else if (s.type === 'list')
      out[k] = {
        type: 'list',
        label: s.label,
        itemFields: Object.fromEntries(
          Object.entries(s.fields).map(([f, fs]) => {
            const shape =
              fs.type === 'enum'
                ? { type: 'enum', options: fs.options.map((o) => o.value) }
                : fs.type === 'richtext' && fs.codeForm
                  ? { type: 'richtext', codeForm: fs.codeForm }
                  : fs.type;
            // A field every item must fill: its type alone would read as optional.
            return [f, fs.required ? { ...(typeof shape === 'string' ? { type: shape } : shape), required: true } : shape];
          })
        ),
        max: s.max,
        // A menu with submenus: the most links at its top level; the rest go under a link above (sub: true).
        ...(s.maxTopLevel !== undefined ? { maxTopLevel: s.maxTopLevel } : {}),
        // A page list: these fields, left empty, show the linked page's own values and follow its later edits.
        ...(s.pageTeaser
          ? {
              fromLinkedPage: {
                link: s.pageTeaser.link,
                ...Object.fromEntries(teaserFields(s.pageTeaser).map(([f, what]) => [f, `page ${what} when empty`]))
              }
            }
          : {})
      };
    else if (s.type === 'enum') out[k] = { type: 'enum', label: s.label, options: s.options.map((o) => o.value) };
    else if (s.type === 'table') out[k] = { type: 'table', label: s.label, shape: TABLE_SIGNATURE };
    // How code receives rich text: what its source must be written for.
    else if (s.type === 'richtext' && s.codeForm) out[k] = { type: 'richtext', label: s.label, codeForm: s.codeForm };
    else if (s.type === 'object')
      out[k] = {
        type: 'object',
        label: s.label,
        fields: Object.fromEntries(Object.entries(s.fields).map(([f, fs]) => [f, propSignature(fs)])),
        note: 'Send only the fields to change; the others keep their values.'
      };
    else if (s.type === 'token')
      out[k] = {
        type: 'token',
        label: s.label,
        tokenGroup: s.tokenGroup,
        note: `The ID of a ${s.tokenGroup} token (read_project with sections ["tokens"] lists them).`
      };
    else if (s.type === 'shopify')
      out[k] = {
        type: 'shopify',
        label: s.label,
        bindingKind: s.bindingKind,
        note: `A ${s.bindingKind} of the site's Shopify store, as { kind, connectionId, id, handle }, or null. Never make one up: choose one with bind_shopify_${s.bindingKind} where it is offered (it looks it up in the store first), copy one another placement holds, or leave it for the author to choose in the Inspector.`
      };
    else out[k] = { type: s.type, label: s.label };
    // A value the component cannot render without: never sent empty (see shared/required.ts).
    if (s.required) out[k] = { ...(out[k] as object), required: true, requires: requiredHint(s) };
  }
  return out;
}

/**
 * The variables a code component's part declares (shared/part-variables.ts), as the assistant reads them: each set like
 * a style of the part (node.setStyle with partId and its key, `var:<id>`, as its property), a number within its bounds,
 * and the variant options it belongs to where it names them. For a placement (`chosen`, the options it renders with),
 * only those it offers there.
 */
function variablesOf(
  def: ComponentDefinition,
  partId: string,
  chosen?: InstanceNode['variants'] | null
): Record<string, Record<string, unknown>> | undefined {
  const vars = chosen === undefined ? partVariables(def, partId) : offeredVariables(def, partId, chosen ?? undefined);
  if (!vars.length) return undefined;
  return Object.fromEntries(
    vars.map(([name, v]) => [
      name,
      {
        label: v.label,
        ...(v.description ? { description: v.description } : {}),
        min: v.min,
        max: v.max,
        step: variableStep(v),
        default: v.default,
        ...(v.presets?.length ? { presets: v.presets } : {}),
        ...(v.variants ? { variants: v.variants } : {})
      }
    ])
  );
}

export function componentDetail(def: ComponentDefinition) {
  return {
    definitionId: def.id,
    componentId: def.componentId,
    name: def.name,
    description: def.description,
    kind: def.kind,
    owner: def.owner,
    properties: propSchemaSummary(def.properties),
    ...(def.kind === 'code'
      ? {
          styleLimit:
            'Use only the listed part IDs for placement styles. A property may have no part. Nested text can override inherited styles.'
        }
      : {}),
    parts: Object.fromEntries(
      Object.entries(def.parts).map(([k, p]) => {
        const list = repeatedPartList(def, k);
        // A part shown once per list item can be styled for one item alone (node.setStyle with itemId).
        const vars = variablesOf(def, k);
        return [
          k,
          {
            label: p.label,
            styleControls: partStyleControls(def, k) ?? [],
            ...(vars ? { variables: vars } : {}),
            ...(list ? { repeatsPerItemOf: list } : {})
          }
        ];
      })
    ),
    // Code takes each axis through the property its manifest names, which its source must take from $props().
    variantAxes: Object.fromEntries(
      axesOf(def).map(([axis, a]) => [
        axis,
        {
          label: a.label,
          ...(def.kind === 'code' && a.prop ? { prop: a.prop } : {}),
          default: a.default,
          options: Object.fromEntries(Object.entries(a.options).map(([k, v]) => [k, v.label]))
        }
      ])
    ),
    slots: def.slots ?? {},
    ...(def.owner === 'theme' && def.insertAs === 'element' ? { block: true } : {}),
    // UI state the design reads in conditions and variants and its buttons change; placements never set it.
    ...(def.state && Object.keys(def.state).length ? { state: def.state } : {}),
    examples: def.examples ?? []
  };
}

/** Characters of node records one structural read of a component returns; the rest follows from `next`. */
export const STRUCTURE_CHARS = 12000;

/** A tree's node IDs in document order: each node, then what it holds (children, repeated content, slot content). */
function documentOrder(tree: NodeTree): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    const n = tree.nodes[id];
    if (n) for (const l of childLists(n)) l.ids.forEach(walk);
  };
  tree.rootIds.forEach(walk);
  return out;
}

/** Every `{ token }` reference in style rules (one scope, a responsive set, or rules by part and item), at any depth. */
function collectTokens(v: unknown, out: Set<string>) {
  if (Array.isArray(v)) return v.forEach((x) => collectTokens(x, out));
  if (!v || typeof v !== 'object') return;
  const rec = v as Record<string, unknown>;
  if (typeof rec.token === 'string') out.add(rec.token);
  for (const x of Object.values(rec)) collectTokens(x, out);
}

/** Child IDs a node record lists; the rest follow it in the read's document order. */
const CHILD_IDS_SHOWN = 100;
const clipIds = (ids: unknown) =>
  Array.isArray(ids) && ids.length > CHILD_IDS_SHOWN
    ? [...ids.slice(0, CHILD_IDS_SHOWN), `…and ${ids.length - CHILD_IDS_SHOWN} more`]
    : ids;

/** A design's node as stored (its child lists are IDs), with long literal content shortened and the parts it names. */
function structureNode(
  state: ProjectState,
  n: GraphNode,
  parts: string[] | undefined,
  nested: (id: string) => ComponentDefinition | undefined
): Record<string, unknown> {
  const rec: Record<string, unknown> = { ...n };
  // Kept for the editor's reset (#4172): the model reads the styles in effect.
  delete rec.startStyles;
  // Whether a text follows its tag's default (#5386) is the editor's to keep: a rebuild that keeps the text keeps it.
  delete rec.followsDefault;
  // A container of thousands of elements would fill a read on its own: its first IDs say how it is built.
  if ('children' in n) rec.children = clipIds(n.children);
  if (n.kind === 'instance' && n.slots) rec.slots = Object.fromEntries(Object.entries(n.slots).map(([k, ids]) => [k, clipIds(ids)]));
  if (n.kind === 'text' && !isBinding(n.text)) rec.text = summarizeValue(n.text, state.pages);
  if (n.kind === 'instance') {
    const def = nested(n.definitionId);
    rec.component = def?.name;
    rec.componentId = def?.componentId;
    rec.props = agentProps(def, n.props, state.pages, false, false);
  }
  if (parts?.length) rec.parts = parts;
  return rec;
}

/**
 * How a managed component's design is built, for a model making one like it: its nodes in document order as stored
 * (kind, tag, name, child IDs, styles with their token references and phone/tablet/desktop rules, bindings to its
 * properties ($prop) and list items ($item), conditions, repeats, slots and the components placed in it), the parts
 * each node is styled through, and, on the first read, its property defaults, the style rules of each variant option
 * by node, and every token it uses. A long design comes a part at a time: read again from `next` until it is null.
 */
export function componentStructure(state: ProjectState, def: ComponentDefinition, offset = 0, room = STRUCTURE_CHARS) {
  if (def.kind !== 'managed' || !def.tree)
    return {
      definitionId: def.id,
      kind: def.kind,
      note:
        def.kind === 'code'
          ? 'A code component: its design is Svelte source, not a node tree. Its contract above is what placements use.'
          : 'This component has no design tree.'
    };
  const tree = def.tree;
  const order = documentOrder(tree);
  const partsOf = new Map<string, string[]>();
  for (const [pid, p] of Object.entries(def.parts)) partsOf.set(p.nodeId, [...(partsOf.get(p.nodeId) ?? []), pid]);
  // A design read from the catalogue places other theme components the project may not have installed yet: from the
  // theme the design comes from first, which may be another installed theme than the site's (#3800).
  const own = def.provenance?.pack && def.provenance.pack !== state.site.themeId ? (findTheme(def.provenance.pack)?.components ?? []) : [];
  const theme = siteTheme(state).components;
  const nested = (id: string) =>
    Object.hasOwn(state.components, id) ? state.components[id] : (own.find((c) => c.id === id) ?? theme.find((c) => c.id === id));
  // The first read also says what holds for the whole design, and its nodes share what room that leaves.
  const whole = offset > 0 ? null : designSummary(state, def, nested);
  const budget = Math.min(STRUCTURE_CHARS, room - (whole ? JSON.stringify(whole).length : 0));
  const nodes: Record<string, unknown>[] = [];
  let used = 0;
  let i = Math.min(offset, order.length);
  for (; i < order.length; i++) {
    const n = tree.nodes[order[i]];
    const rec = n ? structureNode(state, n, partsOf.get(n.id), nested) : { id: order[i], missing: true };
    const size = JSON.stringify(rec).length;
    // At least one node per read, so a read always moves on.
    if (nodes.length && used + size > budget) break;
    nodes.push(rec);
    used += size;
  }
  const page = { totalNodes: order.length, offset, next: i < order.length ? i : null };
  if (!whole) return { definitionId: def.id, nodes, ...page };
  return { definitionId: def.id, rootIds: tree.rootIds, nodes, ...page, ...whole };
}

/**
 * What holds for a whole design: its property defaults, the style rules of each variant option by node, and every
 * token it uses: in its styles, its variant rules, the styles and token properties of the components placed in it,
 * and its own token properties' defaults (a list's or object's token fields included).
 */
function designSummary(state: ProjectState, def: ComponentDefinition, nested: (id: string) => ComponentDefinition | undefined) {
  const tokens = new Set<string>();
  const tokenValue = (v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { token?: unknown }).token === 'string')
      tokens.add((v as { token: string }).token);
  };
  /** The tokens a property holds, by its schema: a token, or the token fields of an object or of each list item. */
  const propTokens = (sch: PropSchema, v: unknown) => {
    if (sch.type === 'token') return tokenValue(v);
    if (sch.type !== 'object' && sch.type !== 'list') return;
    const records = sch.type === 'object' ? [v] : Array.isArray(v) ? v : [];
    for (const r of records) if (isEntry(r)) for (const [f, fs] of Object.entries(sch.fields)) if (fs.type === 'token') tokenValue(r[f]);
  };
  for (const n of Object.values(def.tree?.nodes ?? {})) {
    collectTokens(n.styles, tokens);
    if (n.kind !== 'instance') continue;
    collectTokens(n.overrides, tokens);
    collectTokens(n.itemOverrides, tokens);
    for (const [k, sch] of Object.entries(nested(n.definitionId)?.properties ?? {}))
      if (Object.hasOwn(n.props, k) && !isBinding(n.props[k])) propTokens(sch, n.props[k]);
  }
  for (const sch of Object.values(def.properties)) {
    propTokens(sch, sch.default);
    // A list's or object's token field has a default of its own, which new items start with.
    if (sch.type === 'list' || sch.type === 'object')
      for (const f of Object.values(sch.fields)) if (f.type === 'token') tokenValue(f.default);
  }
  const variantStyles = Object.fromEntries(
    axesOf(def)
      .map(
        ([axis, a]) =>
          [
            axis,
            Object.fromEntries(
              Object.entries(a.options).flatMap(([o, v]) => (v.styles && Object.keys(v.styles).length ? [[o, v.styles]] : []))
            )
          ] as const
      )
      .filter(([, opts]) => Object.keys(opts).length)
  );
  for (const opts of Object.values(variantStyles)) collectTokens(opts, tokens);
  const defaults = Object.fromEntries(
    Object.entries(def.properties).flatMap(([k, sch]) =>
      'default' in sch && sch.default !== undefined ? [[k, summarizeValue(sch.default, state.pages)]] : []
    )
  );
  return {
    ...(Object.keys(defaults).length ? { propertyDefaults: defaults } : {}),
    ...(Object.keys(variantStyles).length ? { variantStyles } : {}),
    tokensUsed: [...tokens].sort()
  };
}

/** How a table is written whole, and its limits. */
const TABLE_SIGNATURE = `table{columns:string[], rows:(string[]|{heading:string})[]} max ${TABLE_LIMITS.columns} columns, ${TABLE_LIMITS.rows} rows; a cell may hold **bold**, *italic* and [label](/route/) links`;

/** One property as a short type signature: "string", "link", "enum(a|b)", "list<title:required string, icon:icon>". */
function propSignature(s: PropSchema): string {
  return s.required ? `required ${propType(s)}` : propType(s);
}

function propType(s: PropSchema): string {
  if (s.type === 'enum') return `enum(${s.options.map((o) => o.value).join('|')})`;
  if (s.type === 'table') return TABLE_SIGNATURE;
  if (s.type === 'list' && s.feed)
    return "computed from a collection's published entries, chosen by collection, category, tag and count, or the one entry its entry property pins: never send";
  if (s.type === 'list')
    return `list<${Object.entries(s.fields)
      .map(([f, fs]) => `${f}:${propSignature(fs)}`)
      .join(', ')}>${s.max ? ` max ${s.max}` : ''}${s.maxTopLevel !== undefined ? ` (top level max ${s.maxTopLevel})` : ''}`;
  if (s.type === 'object')
    return `object{${Object.entries(s.fields)
      .map(([f, fs]) => `${f}:${propSignature(fs)}`)
      .join(', ')}}`;
  if (s.type === 'token') return `token(${s.tokenGroup})`;
  if (s.type === 'shopify') return `shopify(${s.bindingKind}), chosen by the author`;
  return s.type;
}

/**
 * The theme catalogue with compact property signatures, style parts and variants, so the model can plan a
 * whole page from one read instead of calling read_component for every component.
 */
export function catalogueIndex(theme: string | OnTheme) {
  const defs = new Map((typeof theme === 'string' ? getTheme(theme) : siteTheme(theme)).components.map((c) => [c.componentId, c]));
  return catalogueEntries(theme).map((e) => {
    const def = defs.get(e.componentId);
    return {
      componentId: e.componentId,
      name: e.name,
      category: e.category,
      variants: e.axes,
      props: def ? Object.fromEntries(Object.entries(def.properties).map(([k, s]) => [k, propSignature(s)])) : {},
      parts: def ? Object.keys(def.parts) : [],
      ...(def?.slots && Object.keys(def.slots).length ? { slots: Object.keys(def.slots) } : {}),
      // A block goes inside a section, a column or a slot with node.insert, never among a page's sections.
      ...(e.block ? { block: true } : {})
    };
  });
}

/**
 * The site's tokens as the assistant reads them. On a site with a dark palette, each colour also says its value
 * there (`darkValue`) and whether that is its own (`darkOverridden`) or its light value shown again.
 */
export function tokensSummary(state: ProjectState) {
  const dual = hasDarkPalette(state.tokens);
  const dark = dual ? new Map(effectiveTokens(state, 'dark').map((t) => [t.id, t.value])) : null;
  const own = state.tokens.darkOverrides ?? {};
  return effectiveTokens(state).map((t) => ({
    id: t.id,
    label: t.label,
    value: t.value,
    overridden: t.id in state.tokens.overrides,
    ...(dark && t.group === 'color' ? { darkValue: dark.get(t.id), darkOverridden: Object.hasOwn(own, t.id) } : {})
  }));
}

/** The selected element's own content is shown whole up to this size (as JSON), and summarized beyond it. */
const SELECTED_FULL_CHARS = 6000;

/** The selected element's own content, in full unless it is very large: this is what the edit works from. */
function selectedProps(def: ComponentDefinition | undefined, node: InstanceNode, pages: RichPages): unknown {
  const shown = placementProps(def, node, pages, true);
  return JSON.stringify(shown).length <= SELECTED_FULL_CHARS ? shown : placementProps(def, node, pages);
}

/**
 * Whether what a run is told about the selected element shortens its content, so the run needs a way to read a
 * field whole (inspect_element with a prop) before it changes it.
 */
export function selectionAbridged(state: ProjectState, target: { owner: OwnerRef; nodeId: string }): boolean {
  let tree: NodeTree;
  try {
    tree = getTree(state, target.owner);
  } catch {
    return false;
  }
  const n = Object.hasOwn(tree.nodes, target.nodeId) ? tree.nodes[target.nodeId] : undefined;
  if (n?.kind === 'instance') {
    const def = state.components[n.definitionId];
    // Text the placement inherits from its definition's default is not shown at all, and may be long too.
    const long = (s: PropSchema) =>
      (s.type === 'richtext' &&
        Array.isArray(s.default) &&
        richTextToMarkdown(s.default as never, state.pages).length > RICH_SUMMARY_CHARS) ||
      (s.type === 'string' && typeof s.default === 'string' && s.default.length > 220);
    if (Object.entries(def?.properties ?? {}).some(([k, s]) => !Object.hasOwn(n.props, k) && long(s))) return true;
    return JSON.stringify(placementProps(def, n, state.pages, true)).length > SELECTED_FULL_CHARS;
  }
  if (n?.kind === 'text' && !isBinding(n.text)) return JSON.stringify(summarizeValue(n.text, state.pages)) !== JSON.stringify(n.text);
  return false;
}

/** A field read whole, a part at a time: the most characters (as they are escaped in a tool result) in one part. */
const FIELD_PART_CHARS = 8000;

/** A page owns sections directly. Guessing a DOM root repeatedly cannot find a style target. */
export function missingNodeMessage(tree: NodeTree, owner: OwnerRef, nodeId: string): string {
  const missing = `No node "${nodeId}".`;
  if (owner.kind !== 'page') return missing;
  if (/[.:#]/.test(nodeId))
    return `${missing} For a component use its placement nodeId from read_page. Read a list field with prop, itemId and field. Only listed parts can be styled by partId. Do not combine IDs.`;
  const roots = tree.rootIds.slice(0, 8);
  const sections = roots.length ? `Section IDs include ${roots.join(', ')}.` : 'This page has no sections yet.';
  return `${missing} There is no editable page or body node. ${sections} Use read_page without nodeId to find the page's elements. Style sections individually. Site tokens affect other pages too.`;
}

export interface FieldRef {
  owner: OwnerRef;
  nodeId: string;
  /** A property of a placed component, or "text" for a text element. */
  prop: string;
  itemId?: string;
  field?: string;
  offset?: number;
}

/**
 * One content field as text, whole or a part at a time from `offset`: rich text as the same Markdown the tools accept,
 * plain text as it is, anything else as JSON. A placement without a value of its own shows its definition's default,
 * so that is what is read. Read every part (until `next` is null) before writing the field back whole.
 */
export function readField(
  state: ProjectState,
  ref: FieldRef
): { ok: true; content: Record<string, unknown> } | { ok: false; message: string } {
  let tree: NodeTree;
  try {
    tree = getTree(state, ref.owner);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  const node = Object.hasOwn(tree.nodes, ref.nodeId) ? tree.nodes[ref.nodeId] : undefined;
  if (!node) return { ok: false, message: missingNodeMessage(tree, ref.owner, ref.nodeId) };
  const def = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  if (ref.prop === 'styles' && !Object.hasOwn(def?.properties ?? {}, 'styles'))
    return {
      ok: false,
      message:
        'For saved styles, call inspect_element with owner and nodeId alone. Check node.styles where present. This does not include inherited values.'
    };
  let value: unknown;
  let schema: PropSchema | undefined;
  if (node.kind === 'instance') {
    const props = def?.properties ?? {};
    const top = Object.hasOwn(props, ref.prop) ? props[ref.prop] : undefined;
    if (!top) {
      const [list, field, ...extra] = ref.prop.split('.');
      const schema = Object.hasOwn(props, list) ? props[list] : undefined;
      if (!extra.length && field && schema?.type === 'list' && Object.hasOwn(schema.fields, field))
        return {
          ok: false,
          message: `To inspect this field, use prop "${list}", the item's itemId and field "${field}" separately with the placement nodeId. A content field does not imply a style part.`
        };
      return {
        ok: false,
        message: `"${def?.name ?? 'This component'}" has no property "${ref.prop}". Properties: ${Object.keys(props).join(', ')}`
      };
    }
    if (Object.hasOwn(node.listSources ?? {}, ref.prop))
      return { ok: false, message: `"${ref.prop}" shows collection entries. Read the entries for their current values.` };
    value = Object.hasOwn(node.props, ref.prop) ? node.props[ref.prop] : (top as { default?: unknown }).default;
    schema = top;
    if (ref.itemId !== undefined || ref.field !== undefined) {
      if (top.type !== 'list') return { ok: false, message: `"${ref.prop}" is not a list, so it has no items.` };
      if (ref.itemId === undefined || ref.field === undefined)
        return { ok: false, message: 'Name both itemId and field to read one field of a list item.' };
      const items = (Array.isArray(value) ? value : []) as Array<Record<string, unknown>>;
      const item = items.find((i) => i?.id === ref.itemId);
      if (!item) return { ok: false, message: `No item "${ref.itemId}" in ${top.label}. Items: ${items.map((i) => i?.id).join(', ')}` };
      if (!Object.hasOwn(top.fields, ref.field))
        return { ok: false, message: `${top.itemLabel} has no field "${ref.field}". Fields: ${Object.keys(top.fields).join(', ')}` };
      schema = top.fields[ref.field];
      value = item[ref.field];
    }
  } else {
    const fields: Record<string, unknown> = node.kind === 'text' ? { text: node.text } : node.kind === 'link' ? { label: node.label } : {};
    if (!Object.hasOwn(fields, ref.prop))
      return {
        ok: false,
        message: `This ${node.kind} has no text field "${ref.prop}".${Object.keys(fields).length ? ` Fields: ${Object.keys(fields).join(', ')}` : ''}`
      };
    value = fields[ref.prop];
  }
  if (isBinding(value))
    return { ok: false, message: 'This field shows a property of the component it is inside; read that component instead.' };
  // Rich text, empty included, reads as Markdown: an empty value written back stays empty.
  const rich =
    Array.isArray(value) &&
    (schema?.type === 'richtext' || (node.kind === 'text' && node.rich) || (value.length > 0 && value.every(isRichBlock)));
  const format = rich ? 'markdown' : typeof value === 'string' ? 'text' : 'json';
  const text = rich
    ? richTextToMarkdown(value as never, state.pages, schema?.type === 'richtext' ? schema.plainAs : undefined)
    : typeof value === 'string'
      ? value
      : JSON.stringify(value ?? null);
  let start = Math.min(Math.max(0, ref.offset ?? 0), text.length);
  // Never between the two halves of one character, at either end of a part.
  if (start > 0 && start < text.length && /[\uDC00-\uDFFF]/.test(text.charAt(start)) && /[\uD800-\uDBFF]/.test(text.charAt(start - 1)))
    start--;
  let end = Math.min(text.length, start + FIELD_PART_CHARS);
  // Measured as the tool result carries it, where quotes, backslashes and line breaks are escaped.
  while (end > start + 1 && JSON.stringify(text.slice(start, end)).length - 2 > FIELD_PART_CHARS)
    end = start + Math.floor((end - start) * 0.9);
  if (end < text.length && end > start + 1 && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  const next = end < text.length ? end : null;
  return {
    ok: true,
    content: {
      owner: ref.owner,
      nodeId: ref.nodeId,
      prop: ref.prop,
      ...(ref.itemId !== undefined ? { itemId: ref.itemId, field: ref.field } : {}),
      format,
      total: text.length,
      start,
      end,
      next,
      text: text.slice(start, end),
      note:
        next !== null
          ? `Part of the value. Call inspect_element again with offset ${next} for the rest, and join the parts in order before writing the field back whole.`
          : start > 0
            ? 'The last part of the value.'
            : 'The whole value.'
    }
  };
}

/**
 * `operations: false`: the run edits through the selection's own tools, so the note names only those. `texts`: for a
 * part of a code component, the text its code shows there, as the run's authority read it (scope.ts codePartReach).
 */
export function describeSelection(
  state: ProjectState,
  ref: ElementRef | null,
  opts: { operations?: boolean; texts?: CodePartTexts; textFields?: Record<string, string> } = {}
): Record<string, unknown> | null {
  if (!ref) return null;
  const tree: NodeTree | undefined =
    ref.owner.kind === 'page'
      ? state.pages[ref.owner.id]
      : ref.owner.kind === 'shell'
        ? state.site.shell[ref.owner.id as 'header' | 'footer']
        : state.components[ref.owner.id]?.tree;
  if (!tree) return null;
  // The selection sits inside a section the author locked (#2404): nothing in it may change.
  const lock = lockedAt(tree, ref.instancePath[0] ?? ref.nodeId);
  const insideLocked =
    lock && (ref.instancePath.length || lock.id !== ref.nodeId)
      ? { insideLocked: { nodeId: lock.id, name: displayName(state, lock) } }
      : {};
  // The small model sees the same field names in the selection and the tool. Keep the IDs and full read path
  // for long values so it can still request the rest before rewriting them.
  if (opts.textFields && JSON.stringify(opts.textFields).length <= SELECTED_FULL_CHARS) {
    const node = tree.nodes[ref.instancePath[0] ?? ref.nodeId];
    const part = ref.partId;
    const styles = node?.kind === 'instance' ? node.overrides?.[part ?? 'root'] : node && 'styles' in node ? node.styles : null;
    return {
      ...(part ? { partId: part } : {}),
      ...(ref.itemPath?.length ? { itemId: ref.itemPath.at(-1) } : {}),
      text: opts.textFields,
      ...(styles ? { styles } : {}),
      ...(lock ? { locked: true, ...insideLocked } : {})
    };
  }
  if (!ref.instancePath.length) {
    const node = compactNode(state, tree, ref.nodeId, 0, ref.owner);
    const selected = tree.nodes[ref.nodeId];
    if (selected?.kind === 'instance') node.props = selectedProps(state.components[selected.definitionId], selected, state.pages);
    const update = selected?.kind === 'instance' ? themeUpdateNote(state, state.components[selected.definitionId]) : undefined;
    // A selected container that can move with the scroll says what it does now and how it is set (#5055): only then, so
    // nothing is added for any other selection.
    const place = opts.operations !== false ? selectionScrollMotionPlace(state, { owner: ref.owner, nodeId: ref.nodeId }) : undefined;
    const motion = place
      ? {
          scrollMotion: {
            current: selected?.kind === 'element' ? (selected.scrollMotion ?? null) : null,
            note:
              place === 'page'
                ? 'Set or clear it with node.setScrollMotion (motion null clears): rise, slide-left or slide-right with a distance, or fade or scale without one. A container with an entrance (appear) takes it only once that is cleared.'
                : 'Set or clear it with node.setScrollMotion (motion null clears): rise with a distance, or fade or scale without one; no slide inside a list or a slot. Every item or copy it is drawn as moves as it scrolls into view itself. A container with an entrance (appear) takes it only once that is cleared.'
          }
        }
      : {};
    // The layout variables its parts declare, with what this placement sets for each (a code section's, see below).
    const variables = selected?.kind === 'instance' ? placedVariables(state, state.components[selected.definitionId], selected) : undefined;
    return {
      owner: ref.owner,
      nodeId: ref.nodeId,
      node,
      ...(variables ? { variables } : {}),
      ...motion,
      ...insideLocked,
      ...(update ? { themeUpdate: update } : {}),
      ...updatesInside(state, tree, ref.nodeId, selected?.kind === 'instance' ? selected.definitionId : undefined)
    };
  }
  const instId = ref.instancePath[0];
  const inst = tree.nodes[instId];
  const def = inst?.kind === 'instance' ? state.components[inst.definitionId] : undefined;
  const selectedItem = ref.itemPath?.[ref.itemPath.length - 1];
  // When this part can be styled per item: the style every item shares, the items with styles of their own, and the
  // selected item's own styles while it is still in the list.
  const repeatList =
    inst?.kind === 'instance' && def && ref.partId && ref.instancePath.length === 1 && ref.owner.kind !== 'component'
      ? repeatedPartList(def, ref.partId)
      : undefined;
  let itemReach: Record<string, unknown> | undefined;
  if (repeatList && inst?.kind === 'instance' && def && ref.partId) {
    const present = selectedItem !== undefined && placementItems(def, inst, repeatList).some((i) => i.id === selectedItem);
    itemReach = {
      list: repeatList,
      sharedStyles: inst.overrides?.[ref.partId] ?? null,
      itemStyles: liveItemStyles(def, inst, ref.partId)?.items ?? {},
      ...(present ? { itemId: selectedItem, itemOwnStyles: itemStylesOf(def, inst, ref.partId, selectedItem!) ?? null } : {})
    };
  }
  const defNode: GraphNode | undefined = def?.tree?.nodes[ref.nodeId];
  let binding: unknown = null;
  if (defNode) {
    if (defNode.kind === 'text') binding = defNode.text;
    else if (defNode.kind === 'image') binding = defNode.image;
    else if (defNode.kind === 'link') binding = { link: defNode.link, label: defNode.label };
  }
  // A card in a list of posts shows an entry's details, which change in that entry, never here.
  const repeated = def ? enclosingRepeatProp(def, ref.nodeId) : undefined;
  const fromRow = (b: unknown) => isBinding(b) && '$item' in b;
  const shown =
    defNode?.kind === 'text'
      ? defNode.text
      : defNode?.kind === 'link'
        ? defNode.label
        : defNode?.kind === 'image'
          ? defNode.image
          : undefined;
  const feed =
    repeated && fromRow(shown) && def?.properties[repeated]?.type === 'list'
      ? (def.properties[repeated] as { feed?: string }).feed
      : undefined;
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  // What a newer theme version of the selected component adds, and whether this project can take it.
  const update = themeUpdateNote(state, def);
  // The text a code component's part shows, which is all of the placement's content it may change.
  const codeReach =
    def && !def.tree && ref.instancePath.length === 1
      ? codePartReach(def, { partId: ref.partId, itemId: selectedItem }, opts.texts, inst)
      : null;
  // A property shown in a part repeated per item shows in every item: not the selected item's to change.
  const codeTexts = codeReach
    ? [
        ...(selectedItem !== undefined && codeReach.repeated ? [] : codeReach.props),
        ...[...codeReach.itemFields].flatMap(([list, fields]) => [...fields].map((f) => `${list}.${f}`))
      ]
    : [];
  // The layout variables its parts declare, with what this placement sets for each, set like one of the part's styles.
  const partLayoutVariables = def && inst?.kind === 'instance' ? placedVariables(state, def, inst) : undefined;
  // The parts its code shows only inside it, which it may style too (#2739).
  const innerStyles = codeReach?.parts?.size ? ` and those of the parts inside it (${[...codeReach.parts].sort().join(', ')})` : '';
  return {
    owner: ref.owner,
    instanceNodeId: instId,
    component: def?.name,
    definitionId: def?.id,
    ...insideLocked,
    ...(update ? { themeUpdate: update } : {}),
    ...updatesInside(state, tree, instId, def?.id),
    partId: ref.partId ?? null,
    innerNodeId: ref.nodeId,
    itemId: ref.itemPath?.[ref.itemPath.length - 1] ?? null,
    boundTo: binding,
    ...(inst?.kind === 'instance'
      ? { currentProps: selectedProps(def, inst, state.pages), ...(inst.listSources ? { listSources: inst.listSources } : {}) }
      : {}),
    ...(partLayoutVariables ? { variables: partLayoutVariables } : {}),
    ...(itemReach ? { styleReach: itemReach } : {}),
    ...(feed === 'entries'
      ? {
          note: `This shows a collection entry's details (a blog post's title, date, author, excerpt, picture or categories), filled in from entry ${itemId ?? '(the post)'}: they change in that entry, not here. Which entries show is chosen by the placement's collection, category, tag and count properties, or its entry property where it pins one entry.${opts.operations === false ? ' Style the part with style_selected_element.' : ' Style the part with node.setStyle using partId.'}`
        }
      : opts.operations === false
        ? itemReach
          ? {
              note: 'Add itemId to style one item only: the others keep the shared style. To return an item to the shared style, use style_selected_element with itemId and resetItem.'
            }
          : {}
        : {
            note: `Edit bound content with instance.setProp on the instance (use itemId and field for repeated items). Style the part with node.setStyle using partId; it changes every item.${itemReach ? ' Add itemId to style one item only: the others keep the shared style. To return an item to the shared style, use style_selected_element with itemId and resetItem, or node.resetStyles with partId and itemId.' : ''}`
          }),
    // What the run may change: the app refuses anything else until the user approves a wider change. The definition's
    // root is the whole placement.
    ...(def &&
    !(def.tree ? def.tree.rootIds[0] === (ref.instancePath[1] ?? ref.nodeId) : ref.instancePath.length === 1 && ref.partId === 'root')
      ? {
          scope:
            ref.instancePath.length > 1
              ? 'Nothing on its own: this part is inside another component placed here. Any change needs the user to approve a wider change first.'
              : !def.tree
                ? codeTexts.length
                  ? `Only this part: the text it shows (${codeTexts.join(', ')}${selectedItem !== undefined && codeReach!.itemFields.size ? `, for the selected item "${selectedItem}"` : ''}) and its own styles${innerStyles}. Anything else in the component (other parts, its variants${selectedItem !== undefined ? ', other items' : ''}) needs the user to approve a wider change first.`
                  : `Only this part's own styles${innerStyles}: its code marks no text inside it that only it shows. Anything else needs the user to approve a wider change first.`
                : `Only this part: the content it shows${selectedItem !== undefined ? ` for the selected item "${selectedItem}"` : ''} and its own styles. Anything else in the component (other parts, its variants${selectedItem !== undefined ? ', other items' : ''}) needs the user to approve a wider change first.`
        }
      : {})
  };
}

/**
 * Each part's variables (variablesOf) that `inst` offers for the variant options it renders with, and the values it sets
 * for each, by scope; undefined when it offers none.
 */
function placedVariables(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  inst: InstanceNode
): Record<string, unknown> | undefined {
  if (!def) return undefined;
  const out: Record<string, unknown> = {};
  const chosen = photoVariants(state, def, inst) ?? null;
  for (const partId of Object.keys(def.parts)) {
    const vars = variablesOf(def, partId, chosen);
    if (!vars) continue;
    const styles = inst.overrides?.[partId] ?? {};
    out[partId] = Object.fromEntries(
      Object.entries(vars).map(([name, v]) => {
        const set = Object.fromEntries(
          Object.entries(styles).flatMap(([scope, s]) =>
            s && typeof s === 'object' && Object.hasOwn(s, name) ? [[scope, (s as Record<string, unknown>)[name]]] : []
          )
        );
        return [name, Object.keys(set).length ? { ...v, set } : v];
      })
    );
  }
  return Object.keys(out).length ? out : undefined;
}

export function ownerLabel(state: ProjectState, owner: OwnerRef): string {
  if (owner.kind === 'page') return state.pages[owner.id]?.title ?? 'Page';
  if (owner.kind === 'shell') return owner.id === 'header' ? 'Header' : 'Footer';
  return state.components[owner.id]?.name ?? 'Component';
}

/**
 * What a request is about, for putting the project's diagnostics in order: its target (a selected element, a component
 * edited everywhere or a post), and the page it was sent from.
 */
export interface DiagnosticFocus {
  pageId?: string;
  /** The selected element: its owner, the node, and the placements entered to reach it. */
  selection?: { owner: OwnerRef; nodeId: string; instancePath?: string[] } | null;
  definitionId?: string;
  post?: { collectionId: string; entryId: string } | null;
}

/**
 * How near a diagnostic sits to what the request is about: 0 on the selected element, 1 on the rest of its target (the
 * component edited everywhere, the post), 2 on the page it was sent from or what that page shows (its header and footer
 * while it shows them, and every component placed there, however deep), 3 anywhere else.
 */
export function diagnosticRank(state: ProjectState, focus: DiagnosticFocus): (d: Diagnostic) => 0 | 1 | 2 | 3 {
  const key = (o: { kind: string; id: string }) => `${o.kind}:${o.id}`;
  /** Owners the request is about as a whole. */
  const target = new Set<string>();
  /** The selected element, in each tree it is reached through: its placement in the owner, each component's own placement inside the next, and the element itself in the innermost. */
  const selected = new Map<string, string>();
  const near = new Set<string>();
  const trees: NodeTree[] = [];
  const page = focus.pageId && Object.hasOwn(state.pages, focus.pageId) ? state.pages[focus.pageId] : undefined;
  if (page) {
    near.add(key({ kind: 'page', id: page.id }));
    trees.push(page);
    for (const part of SHELL_PARTS)
      if (showsPart(page, part)) {
        near.add(key({ kind: 'shell', id: part }));
        trees.push(state.site.shell[part]);
      }
  }
  if (focus.selection) {
    const path = focus.selection.instancePath ?? [];
    let owner = key(focus.selection.owner);
    let tree: NodeTree | undefined;
    try {
      tree = getTree(state, focus.selection.owner);
    } catch {
      tree = undefined;
    }
    for (const id of path) {
      selected.set(`${owner}|${id}`, id);
      const n = tree?.nodes[id];
      const def = n?.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      if (!def) break;
      owner = key({ kind: 'component', id: def.id });
      tree = def.tree;
    }
    selected.set(`${owner}|${focus.selection.nodeId}`, focus.selection.nodeId);
  }
  const defs: string[] = [];
  if (focus.definitionId) {
    target.add(key({ kind: 'component', id: focus.definitionId }));
    defs.push(focus.definitionId);
  }
  if (focus.post) {
    target.add(key({ kind: 'entry', id: focus.post.entryId }));
    near.add(key({ kind: 'template', id: focus.post.collectionId }));
    const c = Object.hasOwn(state.collections ?? {}, focus.post.collectionId) ? state.collections[focus.post.collectionId] : undefined;
    if (c?.settings.template && typeof c.settings.template === 'object') trees.push(c.settings.template);
  }
  for (const t of trees) for (const n of Object.values(t?.nodes ?? {})) if (n.kind === 'instance') defs.push(n.definitionId);
  // Every component shown there, through the components they place in turn (a cycle is walked once).
  const seen = new Set<string>();
  while (defs.length) {
    const id = defs.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    near.add(key({ kind: 'component', id }));
    const def = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
    if (def) defs.push(...directDependencies(def));
  }
  return (d) => {
    const owner = d.owner ? key(d.owner) : '';
    if (d.nodeId !== undefined && selected.has(`${owner}|${d.nodeId}`)) return 0;
    if (target.has(owner)) return 1;
    return near.has(owner) ? 2 : 3;
  };
}

/** The room the project's diagnostics take in a request, in characters, from the model's window. */
export const diagnosticsChars = (contextWindowTokens: number) => Math.max(0, Math.min(2048, Math.floor(contextWindowTokens / 16)));

/** The longest message one listed diagnostic keeps, so a single long one cannot fill the list. */
const DIAGNOSTIC_MESSAGE_MAX = 280;

interface DiagnosticEntry {
  code: string;
  message: string;
  owner: string | null;
  nodeId?: string;
}

/**
 * The project's errors and warnings as a request starts, for <editor_context>: errors first, then warnings, those on
 * what the request is about (`rank`) before the rest, within `maxChars` as `indent` writes them. A cut list says how
 * many of each it leaves out and where they are all listed (`more`). A project with none has no section (undefined).
 */
export function diagnosticsContext(
  diags: readonly Diagnostic[],
  rank: (d: Diagnostic) => number,
  maxChars: number,
  more: string,
  indent?: number
) {
  const severity = (d: Diagnostic) => (d.severity === 'error' ? 0 : 1);
  const listed = diags
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => d.severity === 'error' || d.severity === 'warning')
    .map((x) => ({ ...x, r: rank(x.d) }))
    .sort((a, b) => severity(a.d) - severity(b.d) || a.r - b.r || a.i - b.i)
    .map(({ d }) => d);
  if (!listed.length) return undefined;
  const totals = {
    errors: listed.filter((d) => d.severity === 'error').length,
    warnings: listed.filter((d) => d.severity === 'warning').length
  };
  const entry = (d: Diagnostic): DiagnosticEntry => ({
    code: d.code,
    message:
      d.message.length > DIAGNOSTIC_MESSAGE_MAX
        ? `${d.message.slice(0, DIAGNOSTIC_MESSAGE_MAX - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
        : d.message,
    owner: d.owner ? `${d.owner.kind}:${d.owner.id}` : null,
    ...(d.nodeId !== undefined ? { nodeId: d.nodeId } : {})
  });
  const section = (n: number) => {
    const shown = listed.slice(0, n);
    const errors = shown.filter((d) => d.severity === 'error').map(entry);
    const warnings = shown.filter((d) => d.severity === 'warning').map(entry);
    const left = { errors: totals.errors - errors.length, warnings: totals.warnings - warnings.length };
    return {
      note: 'Problems already in the project as this request started, not caused by it.',
      errors,
      warnings,
      ...(left.errors || left.warnings
        ? {
            notListed: {
              ...left,
              note: `${left.errors} error${left.errors === 1 ? '' : 's'} and ${left.warnings} warning${left.warnings === 1 ? '' : 's'} are not listed here: ${more}.`
            }
          }
        : {})
    };
  };
  // Measured as it sits in the context, one level in.
  const size = (n: number) =>
    JSON.stringify({ diagnostics: section(n) }, null, indent).length - JSON.stringify({ diagnostics: null }, null, indent).length + 4;
  // The whole list, when it fits: it says nothing of what is left out, so it can be shorter than a cut one.
  if (size(listed.length) <= maxChars) return section(listed.length);
  // Otherwise the most that fit, by halving: a cut list only grows longer with each entry.
  let lo = 0;
  let hi = listed.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(mid) <= maxChars) lo = mid;
    else hi = mid - 1;
  }
  // Not even the counts fit: no section.
  if (lo === 0 && size(0) > maxChars) return undefined;
  return section(lo);
}
