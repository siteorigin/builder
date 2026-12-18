/**
 * What a request typed into the chat asks for, read from its words: each opens the tools for it, and a run that does not
 * ask keeps its window for the rest.
 */
import type { ProjectState } from '@shared/types';
import { GO_TO, namedIn } from './editor-nav';
import { normalizeRoute } from '@shared/routes';
import { slotBlockNames } from './macros';
import { collectionRouteOwner } from '@shared/collections';

const SEARCH_METADATA = /\bsearch\s+(?:settings|titles?|descriptions?|results?|engines?|visibility|snippets?)\b/gi;
export const asksForSeo = (text: string): boolean =>
  !!text.match(SEARCH_METADATA) || /\b(?:seo|meta (?:titles?|descriptions?)|redirects?|sitemap)\b/i.test(text);

/** A direct deletion of a named page can expose delete_page to the local
 * editor. This grants no permission. The page review still checks the actual
 * operations and waits for confirmation before making a complete backup. */
export function namedPageRemoval(text: string, state: ProjectState): string | undefined {
  const tidy = (s: string) =>
    s
      .replace(/["“”«»]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
      .toLowerCase();
  const request = tidy(text);
  const remove =
    /^(?:(?:could|can|would|will) you )?(?:please )?(?:delete|remove) (?:the |our |my )?([^.!?,;:]+?)(?=[.!?,;:]|$| (?:and|then)\b)/u.exec(
      request
    );
  if (!remove || /\b(?:draft|unpublish|instead of|rather than)\b/u.test(request)) return;
  const matches = Object.values(state.pages).filter((page) => {
    const title = tidy(page.title);
    return title && (remove[1] === title + ' page' || remove[1] === 'page ' + title);
  });
  if (matches.length === 1) return matches[0].id;
}

/** Offer page management for a page-level action. Editing something *on* the home page is an ordinary edit. */
export function asksToManagePages(text: string): boolean {
  if (/\b(?:header menu|change the route|(?:switch|change|set) (?:the |our |my )?home\s?page to)\b/i.test(text)) return true;
  const actions = text.match(
    /\b(?:rename|delete|remove|duplicate|reorder|move|copy)\b[^.!?]{0,64}?\bpages?\b|\b(?:make|set|choose)\b[^.!?]{0,64}?\bhome\s?page\b(?! (?:search|title|heading|description|image|text)\b)/gi
  );
  return !!actions?.some((phrase) => !/\b(?:on|from|in|to|for|of)\b/i.test(phrase));
}

/**
 * Whether a request typed into the chat asks to find words or change them wherever they are (#1948): a run that may
 * change the site is offered search_site_content and replace_site_text only then, keeping its window for the rest otherwise.
 */
export const asksToFindText = (text: string): boolean =>
  /\b(?:find|search|look(?:ing)? for|occurrences?|instances?|mentions?|mentioned|appears?|appearing|replace[sd]?|replacing|rename[sd]?|renaming|swap|everywhere|throughout|wherever|(?:across|on) (?:the (?:whole |entire )?(?:site|website)|all pages|every page)|every (?:page|mention|place|time)|all (?:pages|mentions|places|instances|occurrences)|(?:change|update|correct|fix) (?:all|every)|now (?:called|named|known as))\b/i.test(
    // A search title or a search box doesn't ask to search the site. A separate request to find words still counts.
    text.replace(SEARCH_METADATA, ' ').replace(/\bsearch\s+(?:box|bar|field|form|button)\b/gi, ' ')
  ) ||
  // Where words are used ("Where is ‘Old Name’ used?").
  /\bwhere\b.{0,80}\b(?:used|appears?|mentioned|says?|said|written|shown)\b/i.test(text) ||
  // A detail the site repeats in many places: its phone number, email, address or name, changed.
  /\b(?:change|update|correct|fix|set)\b.{0,40}\b(?:phone(?: number)?|email(?: address)?|address|(?:site|company|business|brand|studio|shop|store|product) name)\b/i.test(
    text
  );

/**
 * Whether a request asks to remove a source (#1964): remove_external_source is offered. A word for removing, in the same
 * clause as a word for a source or one of the project's sources named ("Delete the API badge" removes no source).
 */
export function asksToRemoveSource(text: string, state?: ProjectState): boolean {
  const names = Object.entries(state?.sources ?? {}).flatMap(([id, s]) =>
    [id, s?.name]
      .filter((n): n is string => typeof n === 'string' && n.trim().length > 1)
      .map((n) => n.normalize('NFKC').toLowerCase().trim())
  );
  return text
    .split(/[,;.!?\n]+|\b(?:and\s+)?then\b/iu)
    .some(
      (clause) =>
        /\b(?:remove|delete|disconnect|unlink|get\s+rid\s+of|drop)\b/i.test(clause) &&
        (/\b(?:sources?|feeds?|connections?|integrations?)\b/i.test(clause) ||
          names.some((n) => clause.normalize('NFKC').toLowerCase().includes(n)))
    );
}

/**
 * Whether a request typed into the chat asks about an external source (#680): how its records are read or mapped, in
 * so many words, or by naming one of the project's sources.
 */
export function asksForSource(text: string, state?: ProjectState): boolean {
  if (
    /\b(?:sources?|converters?|mapping|map|api|cms|feeds?|rss|atom|syndicat\w*|podcasts?|json|payload|contentful|sanity|strapi|storyblok|directus|wordpress|ghost|notion|airtable|graphql|rest|sync)\b/i.test(
      text
    )
  )
    return true;
  const words = text.normalize('NFKC').toLowerCase();
  return Object.entries(state?.sources ?? {}).some(([id, s]) =>
    [id, s?.name].some((n) => typeof n === 'string' && n.trim().length > 1 && words.includes(n.normalize('NFKC').toLowerCase().trim()))
  );
}

/**
 * Whether a request asks for a page of its own for each of several things ("add a page for each one of these", "create
 * a new page for every team member", "give each one its own page"), never one page per language: that is a translation.
 */
export function asksForPagePerItem(text: string): boolean {
  const languages = String.raw`(?:languages?|locales?|translations?)\b`;
  // "for each language", "for each of our supported languages", "per target language".
  const notLanguages = String.raw`(?!(?:(?:one\s+)?of\s+)?(?:the\s+|our\s+|my\s+|your\s+)?(?:(?:target|supported|other|available|site'?s?|website'?s?)\s+)?${languages})`;
  const kind = String.raw`(?:a|an|one|new|own|separate|individual|custom|dedicated|detail|profile|single)`;
  // "add a page for each one of these", "create pages for every member", "a page per service", "separate pages for all our
  // services" (never one page "for all" of them).
  const perItem = new RegExp(
    String.raw`\b(?:(?:add|create|make|build|generate|set\s+up|give)\s+(?:(?:me|us|them)\s+)?(?:${kind}\s+){0,4}|${kind}\s+(?:${kind}\s+){0,3})(?:pages?\s+(?:for\s+(?:each|every)\s+|per\s+)|pages\s+for\s+all\s+)${notLanguages}[\p{L}\p{N}]`,
    'iu'
  );
  // "give each one its own page", "each member a page of their own".
  const own = new RegExp(
    String.raw`\b(?:each|every)\b(?:(?!\b${languages})[^.?!\n]){0,40}?\b(?:(?:its|their)\s+own\s+(?:(?:detail|profile|separate|individual)\s+)?pages?|pages?\s+of\s+(?:its|their)\s+own)\b`,
    'iu'
  );
  // "turn these cards into individual pages".
  const into = /\b(?:into|as)\s+(?:(?:their|its)\s+own|separate|individual|detail|profile)\s+pages\b/i;
  return perItem.test(text) || own.test(text) || into.test(text);
}

const INDEX_LAYOUT = String.raw`(?:masonry|grid|alternating|featured[- ]first|full[- ]posts?|text[- ]only|image[- ](?:left|right))`;
const INDEX_WORD = String.raw`(?<![-\w])index\b`;
const INDEX_LAYOUT_ASKED = new RegExp(
  String.raw`\b${INDEX_LAYOUT}\b[^.?!\n]{0,40}${INDEX_WORD}|${INDEX_WORD}[^.?!\n]{0,40}\b${INDEX_LAYOUT}\b`,
  'i'
);

/**
 * Whether a request typed into the chat asks for a collection or its entries, which a small site or page run is then
 * offered the tools for: in so many words, by asking for a blog, news or announcements, or to write posts (the ready-made "posts" collection,
 * #1423; a post office or fence posts are no blog), by naming one of the project's collections (its ID, its name or
 * what one entry is called, "Add a Role field to Team"), or by an address one of them holds ("/properties/", #1408).
 */
export function asksForCollection(text: string, state?: ProjectState): boolean {
  // News and announcements are posts too.
  if (/\b(?:collections?|entries|entry|team members?|staff|directory|records?|loop|blogs?|blogging|news|announcements?)\b/i.test(text))
    return true;
  if (/\b(?:write|draft|publish)\s+(?:\S+\s+){0,3}?posts?\b/i.test(text)) return true;
  // A page for each item of a list (#2536): a collection is one of its two answers, so a small run is offered one.
  if (asksForPagePerItem(text)) return true;
  // A collection's index settings and terms (#1953), in a project that has one to change.
  // Named as such, never a bare word: "meta tags" or "archive this page" is no collection's.
  if (
    Object.keys(state?.collections ?? {}).length &&
    /\b(?:(?:tag|category) archives?|archive pages?|index (?:page )?layout|layout (?:of|for|on) (?:the |our |my )?(?:\S+ )?index|pagination|(?:per|each) (?:index |archive )?page|(?:rename|remove|delete|merge)\s+(?:the\s+)?(?:\S+\s+){0,2}(?:categor(?:y|ies)|tags?))\b/i.test(
      text
    )
  )
    return true;
  // A ready-made index layout asked for by name, of an index (#2621): "Use Masonry on the index", never a "z-index".
  if (Object.keys(state?.collections ?? {}).length && INDEX_LAYOUT_ASKED.test(text)) return true;
  const fold = (s: string) => s.normalize('NFKC').toLowerCase();
  const words = fold(text);
  const named = (n: unknown) => {
    const w = typeof n === 'string' ? fold(n.trim()) : '';
    if (!w) return false;
    // A name in a script written without spaces (チーム, 团队) is found anywhere in the request; a Latin one as a word, or its plural.
    if (!/^[\p{Script=Latin}\p{N}\s\p{P}]+$/u.test(w)) return words.includes(w);
    return (
      w.length > 1 && new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s)?($|[^\\p{L}\\p{N}])`, 'u').test(words)
    );
  };
  if (
    Object.entries(state?.collections ?? {}).some(
      ([id, c]) => named(id) || named(id.replace(/-/g, ' ')) || named(c?.settings?.name) || named(c?.settings?.singularName)
    )
  )
    return true;
  // A field, choice or grouping of one, named as such ("Remove the Fax field", #1909).
  if (
    /\b(?:fields?|choices?|options?|groupings?)\b/i.test(text) &&
    Object.values(state?.collections ?? {}).some((c) =>
      [
        ...Object.entries(c?.settings?.fields ?? {}).flatMap(([n, f]) => [n, f?.label]),
        ...Object.entries(c?.settings?.taxonomies ?? {}).flatMap(([n, t]) => [n, t?.label])
      ].some(named)
    )
  )
    return true;
  // An address one of them holds: its index, an entry's page or an archive page ("/properties/", #1408).
  return (
    !!state &&
    [...text.matchAll(/(?:^|[\s"'(“‘`*[<])(\/[^\s"'()”’,;!?`*<>\]]+)/gu)].some((m) => {
      // An address as written, without its #fragment or ?query; //host/... names another site.
      const path = m[1].replace(/[#?].*$/, '').replace(/[.:]+$/, '');
      if (path.startsWith('//')) return false;
      const route = normalizeRoute(path);
      return route !== '/' && !!collectionRouteOwner(state, route);
    })
  );
}

/**
 * Whether a request asks about the site's shop (#3222): Shopify, Mock.shop, a storefront, a shop's catalogue or checkout
 * in so many words; or, once the site sells from a store, its products, collections, cart or the shop itself.
 */
export function asksForShopify(text: string, state?: ProjectState): boolean {
  if (
    /\b(?:shopify|mock\.shop|storefronts?|e-?commerce|online\s+(?:shop|store)|web\s?shop|shopping\s+cart|checkout|product\s+catalog(?:ue)?s?)\b/i.test(
      text
    )
  )
    return true;
  return (
    !!state?.site.shopify &&
    /\b(?:products?|collections?|catalog(?:ue)?s?|shop|store|cart|merch(?:andise)?|sell(?:s|ing)?|buy(?:ing)?)\b/i.test(text)
  );
}

/** Whether a request asks about the site's own API endpoints, their code, or the variables they read. */
export const asksForEndpoint = (text: string): boolean =>
  /\/api\/|\+server\.(?:ts|js)\b|\b(?:api\s+)?endpoints?\b|\bapi\s+routes?\b|\bserver\s+(?:routes?|code|handlers?)\b|\.env\b|\benv(?:ironment)?\s+var(?:iable)?s?\b|\bdeploy(?:ment)?\s+target\b|\bnode(?:\.js)?\s+server\b/i.test(
    text
  );

/** Whether a request asks to see the preview another way: at a device's width or a number of pixels, in light or dark colors, or in Edit or Preview. */
export const asksForPreview = (text: string): boolean =>
  /\b(?:phones?|mobiles?|smartphones?|iphones?|android|tablets?|ipads?|desktops?|laptops?|viewport|widths?|\d{3,4}\s?px|pixels?|dark|light|colou?r scheme|night mode|preview|edit mode|screen sizes?|small screens?|wide screens?|samples?|long (?:copy|text)|empty (?:optional )?fields|starting content|ui states?)\b/i.test(
    text
  );
/** Whether a request asks to undo or redo a change. */
export const asksForHistory = (text: string): boolean =>
  /\b(?:undo|undid|redo|redid|revert|roll\s?back|put (?:it |that |this )?back|take (?:it |that |this )?back|(?:go|step) back (?:a |one )?(?:step|change)|last (?:change|edit)s?|previous (?:change|edit|version))\b/i.test(
    text
  );

/**
 * Whether the author's own words ask for this History step (#3863): an Undo or a Redo by name, outside quoted copy. A
 * step the model chose for itself, in any other words or language, asks the author first.
 */
export const asksToStep = (text: string, direction: 'undo' | 'redo'): boolean => {
  // Quoted copy and @mentions name things, never ask for a step; nor does a step the request says not to take.
  const said = text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|(?<![\w])'[^'\n]*'(?![\w])|@\[[^\]]*\]\([^)]*\)/g, ' ');
  const step =
    direction === 'undo'
      ? String.raw`(?:undo|undid|revert|roll\s?back|take (?:it |that |this )?back|(?:go|step) back (?:a |one )?(?:step|change))`
      : String.raw`(?:redo|redid|put (?:it |that |this )?back)`;
  if (new RegExp(String.raw`\b(?:don['’]?t|do not|never|not|no need to)\s+(?:\w+\s+){0,2}${step}\b`, 'i').test(said)) return false;
  return new RegExp(String.raw`\b${step}\b`, 'i').test(said);
};

/**
 * Whether a request asks how stopping or recovering works (#2751): a question's words with one of those verbs. A small
 * model hears how only then, keeping its window for the rest. Words in quotes (site copy) and in @mentions don't count.
 */
export const asksAboutStopping = (text: string): boolean => {
  const said = text.replace(/"[^"]*"|“[^”]*”|@\[[^\]]*\]\([^)]*\)/g, ' ');
  return (
    /\b(?:how|what|can|could|will|would|does|did|is|if|why|where|when|explain|tell me)\b/i.test(said) &&
    /\b(?:stop(?:s|ped|ping)?|cancel(?:s|l?ed|l?ing|lation)?|abort(?:s|ed|ing)?|interrupt(?:s|ed|ing)?|recover(?:s|ed|ing|y)?|restor(?:e|es|ed|ing)|undo(?:es|ne|ing)?|revert(?:s|ed|ing)?|roll(?:s|ed|ing)?\s?back)\b/i.test(
      said
    )
  );
};

const NAMES_A_PAGE = /\b(?:pages?|home\s?page|home)\b|(?:^|[\s"'“‘(])\/(?:[\p{L}\p{N}._~-]|\/|$|["'”’)])/iu;

/**
 * Whether a request typed into the chat asks to go to a page (#1357): a word for going there ("take me to", "open",
 * "show me") with a page named, as a page, by its route (with or without its slashes), or by a title one of the
 * project's pages has.
 */
export function asksToOpenPage(text: string, state?: ProjectState): boolean {
  if (!GO_TO.test(text)) return false;
  if (NAMES_A_PAGE.test(text)) return true;
  const named = namedIn(text);
  return Object.values(state?.pages ?? {}).some(
    (p) => (typeof p?.title === 'string' && named(p.title)) || (typeof p?.route === 'string' && named(p.route.replace(/^\/+|\/+$/g, '')))
  );
}

/** Words a page title shares with ordinary requests, which name no page on their own. */
const COMMON_TITLE_WORDS = new Set([
  'the',
  'and',
  'our',
  'your',
  'you',
  'for',
  'with',
  'from',
  'about',
  'page',
  'pages',
  'home',
  'new',
  'all',
  'more',
  'list',
  'what',
  'who',
  'how',
  'why',
  'this',
  'that',
  'here',
  'open',
  'show',
  'view'
]);

/**
 * Whether a request asks to go to a page, also by one word of a page's title or the last part of its address ("Open
 * Sofia's profile" for Sofia Rossi at /team/sofia/, #2747): a run that keeps its tools to what is asked for is then
 * offered set_preview, whose page the model names in full. Hearing one where there is none only offers a tool that
 * changes nothing on the site.
 */
export function asksToShowPage(text: string, state?: ProjectState): boolean {
  if (asksToOpenPage(text, state)) return true;
  if (!GO_TO.test(text)) return false;
  const named = namedIn(text);
  if (Object.keys(state?.pages ?? {}).some((id) => text.includes(id))) return true;
  const words = (v: unknown) =>
    typeof v === 'string' ? v.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !COMMON_TITLE_WORDS.has(w.toLowerCase())) : [];
  return Object.values(state?.pages ?? {}).some(
    (p) => !!p && [...words(p.title), ...words(typeof p.route === 'string' ? p.route.split('/').filter(Boolean).at(-1) : '')].some(named)
  );
}

/** Whether a request typed into the chat asks about how fast the website loads, which a small run then gets audit_performance for. */
export const asksForPerformance = (text: string): boolean =>
  /\b(?:speed|faster|slow(?:er)?|performance|load(?:s|ing)?|page weight|heavy|bundles?|preload(?:s|ed|ing)?|lcp|cach(?:e|es|ed|ing)|lighthouse|web vitals)\b/i.test(
    text
  );

/**
 * Whether a request typed into the chat calls for blocks in a section's slots (#2033): a feature card, a callout, key
 * facts, a signup form or another block in so many words, one the theme or project has by its name, or the columns that
 * hold them. Only then does the page tool type the blocks each slot takes, whose schemas would otherwise fill a small
 * model's window on every request.
 */
export function asksForBlocks(text: string, state?: ProjectState): boolean {
  if (
    /\b(?:blocks?|slots?|columns?|side[- ]by[- ]side|call-?outs?|facts|stats?|statistics?|(?:feature|stat|info) cards?|sign[- ]?ups?|newsletters?|subscribe|testimonials?|videos?|maps?|embeds?|audio|podcasts?|downloads?)\b/i.test(
      text
    )
  )
    return true;
  if (!state) return false;
  const words = text.normalize('NFKC').toLowerCase();
  return slotBlockNames(state).some((n) => {
    const w = n.normalize('NFKC').toLowerCase().trim();
    return (
      w.length > 1 && new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s)?($|[^\\p{L}\\p{N}])`, 'u').test(words)
    );
  });
}

/** Whether a request typed into the chat asks for a component, which a small site run then builds whole. */
export const asksForComponent = (text: string): boolean =>
  /\b(?:components?|re-?usable|composants?|componentes?|réutilisables?|reutilizables?)\b/iu.test(text.normalize('NFKC'));
