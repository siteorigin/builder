/**
 * Fix with AI (#599) and Write or Improve with AI (#3109): the request the AI chat opens with for a Search & AI readiness
 * finding or a Project health warning (Project health, the SEO view), or for a page's or an entry's search title or
 * description in Search & sharing, and how far it reaches. The request goes into the message box, never straight to the
 * AI: the author reads it, changes it if they like, and sends it. It names its page or entry as the chat's own starters do (lib/chatSuggestions), so it
 * keeps its target once edited.
 *
 * One is offered only when the AI has an edit that settles it and this knows how to ask for it: a page's search
 * settings and headings go to that page, an element's words to that element, an entry's to that entry alone, and the
 * site's settings, shared header and footer, and archives to the whole site. What only the author knows or chooses (a
 * public address, a form's endpoint, a photo, a link's destination) is never one.
 */
import type { ElementRef, ProjectState } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import { archiveRoute, groupingName, type ArchiveTerm } from '@shared/archives';
import type { SeoFinding, SeoSubject } from '@shared/seo';
import { seoText } from '@shared/seo';
import { hasArchivePages } from '@shared/collections';
import { contentModeOn } from '@shared/content-mode';
import { isRichBlock, richTextToPlain } from '@shared/richtext';
import { SEO_DESCRIPTION_RANGE, SEO_TITLE_RANGE } from '@pipeline/seo-rules';
import { samplePlace } from '@pipeline/sample-content';
import { headingQuote } from '@pipeline/validate';
import { pageName, quoted } from '@shared/chatSuggestions';
import { entryNounLower, isReadOnlyCollection } from '@shared/content';
import { pageOutline, type OutlineRow } from '@shared/outline';
import { ownerLabel, refLabel, treeFor } from '@shared/model';
import { hasDarkPalette } from '@shared/color-scheme';

export type SeoHandoff =
  /** An edit of one page: its own sections and settings, on the canvas when the chat opens. */
  | { mode: 'edit'; scope: 'page'; pageId: string; text: string }
  /** An edit of one element of a page, selected on the canvas when the chat opens. */
  | { mode: 'edit'; scope: 'selection'; pageId: string; ref: ElementRef; text: string }
  /** An edit of one collection entry, which is open when the chat opens. */
  | { mode: 'edit'; scope: 'entry'; collectionId: string; entryId: string; text: string }
  /** An edit that may change the whole site; the page on screen stays. `hostOnly`: of settings no guest may change. */
  | { mode: 'edit'; scope: 'site'; text: string; hostOnly?: true }
  /** A question, which changes nothing. */
  | { mode: 'ask'; text: string };

/**
 * Whether a live session's guest can send it (#1854): the host's AI takes a guest's requests about a page or the whole
 * site. A guest is offered no request about one element, none that changes an entry, and none of the site's settings or
 * collections, which only the host changes (shared/live/capabilities.ts).
 */
export const guestCanSend = (h: SeoHandoff): boolean => h.mode === 'ask' || h.scope === 'page' || (h.scope === 'site' && !h.hostOnly);

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);

const FIELD_WORDS = { title: 'search title', description: 'meta description' } as const;
const RANGE = { title: SEO_TITLE_RANGE, description: SEO_DESCRIPTION_RANGE } as const;

/**
 * The range a length finding asks for, as its message states it in the document's own characters (a Japanese title's
 * is 8 to 30, not 15 to 60), or the field's range when the message doesn't say.
 */
function rangeOf(f: SeoFinding, field: 'title' | 'description'): { min: number; max: number } {
  const m = /; (\d+) to (\d+) reads best\.$/.exec(f.message);
  return m ? { min: Number(m[1]), max: Number(m[2]) } : RANGE[field];
}

/** The words of the link a generic-link finding names, as its message quotes them. */
function linkWords(message: string): string | null {
  const m = /^A link says only “([\s\S]*)”(?: in the shared [a-z]+)?\.$/.exec(message);
  return m && m[1].trim() ? m[1] : null;
}

/**
 * The request for one finding, or null when the AI cannot fix it, it is not one this knows, or what it names has gone.
 * It is worked out while Project health and the export dialog draw: a project document with something unexpected in it
 * (a page with no title) offers no request rather than taking the dialog down.
 */
export function findingHandoff(state: ProjectState, f: SeoFinding): SeoHandoff | null {
  try {
    return forFinding(state, f);
  } catch {
    return null;
  }
}

const site = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'site', text });
const siteSettings = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'site', text, hostOnly: true });

/** A collection of the project's own that the AI may change: never one synced from an external source. */
function writable(state: ProjectState, collectionId: string) {
  const collection = own(state.collections, collectionId);
  return collection && !isReadOnlyCollection(collection) ? collection : undefined;
}

/** An entry the AI may change, and how a request names it: “post “Spring classes””. */
function entryTarget(state: ProjectState, collectionId: string, entryId: string) {
  const collection = writable(state, collectionId);
  const entry = own(collection?.entries, entryId);
  if (!collection || !entry) return null;
  const title = clip(typeof entry.title === 'string' ? entry.title : '', POST_LINE);
  const noun = entryNounLower(collection);
  return {
    entry,
    name: title ? `the ${noun} ${quoted(title)}` : `this ${noun}`,
    edit: (text: string): SeoHandoff => ({ mode: 'edit', scope: 'entry', collectionId, entryId, text })
  };
}

/** The request about an entry's search title, meta description, heading levels or link words. */
function forEntryFinding(state: ProjectState, f: SeoFinding, collectionId: string, entryId: string, field: string): SeoHandoff | null {
  const at = entryTarget(state, collectionId, entryId);
  if (!at) return null;
  if (f.code === 'SEO_ENTRY_HEADING_SKIP') {
    // Read from the end: the entry's own title, quoted at the start, may hold any words.
    const m = /: the heading(?: “([\s\S]*)”)? is a Heading (\d) after a Heading (\d), skipping a level\.$/.exec(f.message);
    if (!m) return null;
    const words = m[1] ? `the heading ${quoted(clip(m[1], POST_LINE))}` : `the Heading ${m[2]}`;
    return at.edit(`Make ${words} in the text of ${at.name} a Heading ${Number(m[3]) + 1}, so its headings skip no level`);
  }
  if (f.code === 'SEO_LINK_TEXT_GENERIC') {
    const words = linkWords(f.message);
    const link = words ? `the ${quoted(words)} link` : 'the link that says only “read more” or the like';
    return at.edit(`Reword ${link} in ${at.name} so its words say where it leads`);
  }
  // The finding's field is where the author would change it (the title or excerpt that shows, without an override of its
  // own): the request is for the entry's own search setting, which leaves those words as they are.
  const what =
    f.code.startsWith('SEO_TITLE_') && (field === 'title' || field === 'seoTitle')
      ? 'title'
      : f.code.startsWith('SEO_DESCRIPTION_') && (field === 'excerpt' || field === 'seoDescription')
        ? 'description'
        : null;
  if (!what) return null;
  const words = FIELD_WORDS[what];
  const { min, max } = rangeOf(f, what);
  if (f.code.endsWith('_MISSING')) return at.edit(`Write a ${words} for ${at.name}`);
  if (f.code.endsWith('_DUPLICATE') || f.code.endsWith('_INHERITED'))
    return at.edit(`Give ${at.name} a ${words} of its own that no other page shares`);
  if (f.code.endsWith('_LENGTH'))
    return at.edit(`Write a ${words} of ${min} to ${max} characters for ${at.name}, in its Search & sharing settings`);
  return null;
}

function forFinding(state: ProjectState, f: SeoFinding): SeoHandoff | null {
  if (!f.aiFixable) return null;
  // Nothing links to a collection: no one place fixes that, but a link anywhere else on the site does.
  if (f.code === 'SEO_ARCHIVE_UNLINKED') {
    const collection = f.owner?.kind === 'collection' ? own(state.collections, f.owner.id) : undefined;
    if (!collection || !hasArchivePages(collection.settings)) return null;
    return site(
      `Add a link to the ${quoted(seoText(collection.settings.name) || collection.settings.id)} index in the site’s menu or on a page, so visitors and search engines can find it`
    );
  }
  // An archive with another page's title, and a collection's index showing another's description (or the site's), are
  // written in the SEO view, where the AI writes them too.
  if (f.owner?.kind === 'collection' && f.code === 'SEO_TITLE_DUPLICATE') return archiveHandoff(state, f.owner.id, f.term, 'title');
  if (f.owner?.kind === 'collection' && f.code.startsWith('SEO_DESCRIPTION_')) return archiveHandoff(state, f.owner.id, undefined);
  if (!f.destination) return null;
  const d = f.destination;
  if (d.kind === 'entry') return forEntryFinding(state, f, d.collectionId, d.entryId, d.field);
  if (d.kind === 'pageSeo') {
    const page = own(state.pages, d.pageId);
    if (!page) return null;
    const on = pageName(state, page);
    const edit = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'page', pageId: page.id, text });
    if (d.field === 'noindex') return f.code === 'SEO_HOME_NOINDEX' ? edit(`Let search engines list the ${on} page again`) : null;
    if (d.field !== 'title' && d.field !== 'description') return null;
    const what = FIELD_WORDS[d.field];
    const { min, max } = rangeOf(f, d.field);
    if (f.code.endsWith('_MISSING')) return edit(`Write a ${what} for the ${on} page`);
    if (f.code.endsWith('_DUPLICATE') || f.code.endsWith('_INHERITED'))
      return edit(`Give the ${on} page a ${what} of its own that no other page shares`);
    if (f.code.endsWith('_LENGTH')) return edit(`Rewrite the ${what} of the ${on} page in ${min} to ${max} characters`);
    return null;
  }
  if (d.kind === 'site') {
    if (f.code === 'SEO_SEARCH_CRAWLERS_BLOCKED')
      return siteSettings('Let search engines crawl the whole website again in robots.txt, keeping the other crawler rules');
    // Only the AI search engines the audit names: whether AI training crawlers are let in is the author's choice, kept as it is.
    if (f.code === 'SEO_AI_SEARCH_CRAWLERS_BLOCKED')
      return siteSettings('Let AI search engines crawl the whole website again in robots.txt, keeping the other crawler rules');
    return null;
  }
  if (d.kind === 'element' && f.code === 'SEO_LINK_TEXT_GENERIC') {
    const words = linkWords(f.message);
    const link = words ? `the ${quoted(words)} link` : 'the link that says only “read more” or the like';
    if (d.owner.kind === 'page') {
      const page = own(state.pages, d.owner.id);
      if (!page || !own(page.nodes, d.nodeId)) return null;
      return {
        mode: 'edit',
        scope: 'page',
        pageId: page.id,
        text: `Reword ${link} on the ${pageName(state, page)} page so its words say where it leads`
      };
    }
    // The shared header and footer are on every page that shows them: changing them is a change to the whole site.
    if (d.owner.kind === 'shell' && (d.owner.id === 'header' || d.owner.id === 'footer')) {
      if (!own(state.site.shell[d.owner.id].nodes, d.nodeId)) return null;
      return { mode: 'edit', scope: 'site', text: `Reword ${link} in the site ${d.owner.id} so its words say where it leads` };
    }
  }
  return null;
}

/** The page-wide warnings about elements, by code: what the request asks of the element named. */
const ELEMENT_REQUESTS: Record<string, (where: string) => string> = {
  ALT_MISSING: (where) =>
    `Add alternative text to each image without it in ${where}, saying what the picture shows. Ask me about any picture you can’t tell from its name and private note`,
  EMPTY_HEADING: (where) => `Give the empty heading in ${where} words that describe what follows it`,
  LINK_NAME_MISSING: (where) => `Give the link with no name in ${where} words, or an accessible name, that say where it goes`,
  BUTTON_NAME_MISSING: (where) => `Give the button with no name in ${where} a label, or an accessible name, that says what it does`,
  VIDEO_TITLE_MISSING: (where) => `Give the video in ${where} a title that says what it shows`,
  EMBED_TITLE_MISSING: (where) => `Give the embedded content in ${where} a title that says what it is`
};

/**
 * The design warnings about an element (#5307): text too close to what is behind it, and the layout guardrails. What
 * settles one may be the element or something around it (the colour of the section behind the text, the container that
 * clips a sticky element, the grid a column span overflows), so the request is about the element, made of its page.
 * Its own words follow, which name the element by what it shows and say how to fix it as its check found it (a wrapper
 * for a page's own section, a text colour where a stronger overlay would not help).
 */
const DESIGN_REQUESTS: Record<string, (where: string) => string> = {
  TEXT_CONTRAST_LOW: (where) => `Make the text in ${where} readable against what is behind it, with the site’s own colors`,
  TEXT_CONTRAST_UNVERIFIED: (where) => `Make sure the text in ${where} reads well over its background picture`,
  LAYOUT_STICKY_CLIPPED: (where) => `Let the sticky element in ${where} stick while the page scrolls`,
  LAYOUT_ABSOLUTE_UNANCHORED: (where) =>
    `Place the absolutely positioned element in ${where} against a container rather than the whole page`,
  LAYOUT_SPAN_OVERFLOW: (where) => `Make the grid item in ${where} fit the columns of its grid without squeezing the other items`,
  CONTAINER_COLLAPSE: (where) =>
    `Give ${where} the room its parent has for it, so its text is never squeezed out, and keep its Query container setting`
};

/** A design warning's own words without the name of its page or part it opens with (“About: …”). */
const designDetail = (state: ProjectState, d: Diagnostic): string => {
  // The label is the owner's own name, as the checks name it (a page or collection title can hold a colon); else up to
  // the first colon.
  const owner = d.owner as ElementRef['owner'] | undefined;
  const labels = owner ? [ownerLabel(state, owner)] : [];
  if (owner?.kind === 'archive') labels.push(`${state.collections[owner.id]?.settings.name ?? 'Collection'} archive layout`);
  const label = labels.map((l) => `${l}: `).find((l) => d.message.startsWith(l));
  return (label ? d.message.slice(label.length) : d.message.replace(/^[^:]+: /, '')).trim();
};

/**
 * A theme colour pair too faint to read (pipeline/accessibility's COLOR_CONTRAST_LOW): the site's colours are changed,
 * in the palette its place names (`contrast:<scheme>:<pair>`), for the pair and the contrast its message says.
 */
function forPalette(state: ProjectState, d: Diagnostic): SeoHandoff | null {
  if (d.owner) return null;
  const scheme = d.site ? /^contrast:(light|dark):./.exec(d.site)?.[1] : undefined;
  // Read from the message's fixed ending: a pair's own name may hold any words, a colon or a contrast included.
  const said = /^[^:]+: ([\s\S]+) has a contrast of [\d.]+:1, below the ([\d.]+):1 that keeps it readable \(WCAG 2\.2 AA\)\./.exec(
    d.message
  );
  if (!scheme || !said) return null;
  const palette = hasDarkPalette(state.tokens) ? ` in the ${scheme} palette` : '';
  return site(
    `Change the site’s colors so ${quoted(said[1])} is readable${palette}, reaching a contrast of at least ${said[2]}:1, keeping the site’s look as close as it can`
  );
}

const SAMPLE_TEXT_CODES: ReadonlySet<string> = new Set(['SAMPLE_STARTER_COPY', 'SAMPLE_DEFAULT', 'SAMPLE_ELEMENT_STUB']);

const NO_FACTS = 'without inventing names, prices or other facts';

/**
 * The request for one Project health warning, or null when it isn't the AI's to settle: words it can write (a
 * description of a picture, a name for a control, a heading's words or level, copy in place of the sample's), and the
 * design it can change (colours too close to read, a layout guardrail, #5307). `places` is how many elements of its page
 * the same warning is about, when they are listed as one.
 */
export function diagnosticHandoff(state: ProjectState, d: Diagnostic, places = 1): SeoHandoff | null {
  try {
    return forDiagnostic(state, d, places);
  } catch {
    return null;
  }
}

function forDiagnostic(state: ProjectState, d: Diagnostic, places: number): SeoHandoff | null {
  const sample = SAMPLE_TEXT_CODES.has(d.code);
  const at = sample ? samplePlace(d) : null;
  if (at?.kind === 'site')
    return at.field === 'description'
      ? siteSettings(`Write a site description to replace the sample one, from what the site says about itself, ${NO_FACTS}`)
      : null;
  if (at?.kind === 'pageSeo') {
    const page = own(state.pages, at.pageId);
    return page && at.field === 'description'
      ? {
          mode: 'edit',
          scope: 'page',
          pageId: page.id,
          text: `Write a meta description for the ${pageName(state, page)} page to replace the sample one`
        }
      : null;
  }
  if (d.code.startsWith('HEADING_')) return forHeading(state, d);
  if (d.code === 'COLOR_CONTRAST_LOW') return forPalette(state, d);
  const design = own(DESIGN_REQUESTS, d.code);
  const request = design ?? own(ELEMENT_REQUESTS, d.code);
  if ((!request && !sample) || !d.owner || !d.nodeId) return null;
  // A card showing its page's own sharing image: what describes it is the library's, which the AI can't change.
  if (d.code === 'ALT_MISSING' && d.message.includes('card shows its page’s sharing image')) return null;
  const { kind, id } = d.owner;
  // A design warning in a project component's design or a collection's layout: a change to every place that shows it.
  if (design && (kind === 'component' || kind === 'template' || kind === 'archive'))
    return forDesignOwner(state, d, d.owner as ElementRef['owner'], d.nodeId, design, places);
  // Pages and the shared header and footer: a component's design and a collection's layouts are opened to be changed.
  const page = kind === 'page' ? own(state.pages, id) : undefined;
  const shell = kind === 'shell' && (id === 'header' || id === 'footer') ? state.site.shell[id] : undefined;
  const tree = page ?? shell;
  if (!tree || !own(tree.nodes, d.nodeId)) return null;
  const ref: ElementRef = { owner: d.owner as ElementRef['owner'], instancePath: [], nodeId: d.nodeId };
  const place = page ? `on the ${pageName(state, page)} page` : `in the site ${id}`;
  const where = places > 1 ? `${places} places ${place}` : `the ${refLabel(state, ref)} ${place}`;
  // With the rest of the sample a list item still shows: its price, say, which only the author can give.
  const rest = (d.sample?.also ?? []).map((a) => `, ${a.label} ${quoted(a.words)}`).join('');
  // Which of a list's items it is: two can show the same words.
  const item = at?.kind === 'prop' && at.itemId && d.sample ? ` (${d.sample.what})` : '';
  const words = d.sample?.words ? ` ${quoted(d.sample.words)}${rest}${item}` : '';
  const asked = request ? request(where) : `Replace the sample text${words} in ${where} with wording that fits this site, ${NO_FACTS}`;
  // One element's warning says which it is and how its check would fix it; several are said once, for the page.
  const detail = design && places === 1 ? designDetail(state, d) : '';
  const text = detail ? `${asked}. The check found: ${detail}` : asked;
  if (!page) return site(text);
  // A design warning may be settled around the element, so it is asked of the page, which the element is named on.
  return places > 1 || design
    ? { mode: 'edit', scope: 'page', pageId: page.id, text }
    : { mode: 'edit', scope: 'selection', pageId: page.id, ref, text };
}

/**
 * A design warning about an element of a project component's design, or of a collection's post or index layout
 * (#5307): changing it changes every placement, or every post or index page, so it is asked of the whole site, naming
 * the design. None for a theme's own component, which the project doesn't change, nor a collection synced from outside.
 */
function forDesignOwner(
  state: ProjectState,
  d: Diagnostic,
  owner: ElementRef['owner'],
  nodeId: string,
  request: (where: string) => string,
  places: number
): SeoHandoff | null {
  const tree = treeFor(state, owner);
  if (!tree || !own(tree.nodes, nodeId)) return null;
  let design: string;
  if (owner.kind === 'component') {
    const def = own(state.components, owner.id);
    if (!def || def.owner !== 'project') return null;
    design = `the design of the ${quoted(def.name)} component`;
  } else {
    const collection = writable(state, owner.id);
    if (!collection) return null;
    const name = quoted(seoText(collection.settings.name) || collection.settings.id);
    design = owner.kind === 'template' ? `the ${name} post layout` : `the ${name} index layout`;
  }
  const where = places > 1 ? `${places} places in ${design}` : `the ${refLabel(state, { owner, instancePath: [], nodeId })} in ${design}`;
  const asked = request(where);
  // A guest's grant changes pages, never a component's design or a collection's layout.
  return {
    mode: 'edit',
    scope: 'site',
    text: places === 1 ? `${asked}. The check found: ${designDetail(state, d)}` : asked,
    hostOnly: true
  };
}

/**
 * A page's heading levels, asked for only where the outline itself could set them: a level a section's design fixes, or
 * one several headings share, is not the AI's to change on the page either. One heading's level is asked of the element
 * that holds it, selected, whose run has the tool for it on every model; several are asked of the page.
 */
function forHeading(state: ProjectState, d: Diagnostic): SeoHandoff | null {
  const page = d.owner?.kind === 'page' ? own(state.pages, d.owner.id) : undefined;
  if (!page) return null;
  const outline = pageOutline(state, page.id);
  const edit = (text: string, ...headings: OutlineRow[]): SeoHandoff => {
    const h = headings.length === 1 ? headings[0].heading : null;
    return h?.owner.kind === 'page' && own(page.nodes, h.nodeId)
      ? { mode: 'edit', scope: 'selection', pageId: page.id, ref: { owner: h.owner, instancePath: [], nodeId: h.nodeId }, text }
      : { mode: 'edit', scope: 'page', pageId: page.id, text };
  };
  const on = `on the ${pageName(state, page)} page`;
  const named = (text: string) => (text ? `the heading ${quoted(clip(text, POST_LINE))}` : 'the empty heading');
  if (d.code === 'HEADING_MISSING_H1')
    return outline.titleFix ? edit(`Make ${named(outline.titleFix.heading.text)} ${on} its Heading 1`, outline.titleFix) : null;
  if (d.code === 'HEADING_MULTIPLE_H1') {
    const extra = outline.rows.filter((r) => r.extraTitle);
    return extra.length && extra.every((r) => r.fix)
      ? edit(
          // Titles shown at different sizes: each size keeps its own, which the changes offered leave it.
          outline.rows.some((r) => (r.title || r.extraTitle) && r.heading.sizes)
            ? `Make ${extra.map((r) => named(r.heading.text)).join(' and ')} ${on} Heading 2, so no screen size shows more than one Heading 1`
            : `Keep one Heading 1 ${on} and make ${extra.map((r) => named(r.heading.text)).join(' and ')} Heading 2`,
          ...extra
        )
      : null;
  }
  if (d.code !== 'HEADING_LEVEL_SKIP') return null;
  // One warning per skip: of an element's flagged headings, the one it quotes (as validation quotes it), never a guess.
  const skips = outline.rows.filter((r) => r.skip && r.heading.nodeId === d.nodeId);
  const says = (quote: (text: string) => string) =>
    skips.filter((r) => d.message.includes(`: ${quote(r.heading.text)} is a Heading ${r.heading.level} `));
  // Whole words before clipped ones: a short heading can read as a longer one cut short.
  const whole = says((text) => `“${text}”`);
  const quoting = whole.length ? whole : says(headingQuote);
  const row = skips.length === 1 ? skips[0] : quoting[0];
  return row?.fix ? edit(`Make ${named(row.heading.text)} ${on} a Heading ${row.fix}, so its headings skip no level`, row) : null;
}

/**
 * An index's or a term's archive's description, or the search title it shares with another page, which the AI writes
 * with its archive tool. A tag's description isn't offered, nor anything in Content mode, which withholds that tool.
 */
export function archiveHandoff(
  state: ProjectState,
  collectionId: string,
  term: ArchiveTerm | undefined,
  field: SeoTextField = 'description'
): SeoHandoff | null {
  const collection = contentModeOn(state) ? undefined : writable(state, collectionId);
  if (!collection || (field === 'description' && term?.taxonomy === 'tags')) return null;
  const name = quoted(seoText(collection.settings.name) || collection.settings.id);
  const found = term ? own(own(collection.settings.taxonomies, term.taxonomy)?.terms, term.id) : undefined;
  if (term && !found) return null;
  const kind =
    term?.taxonomy === 'categories'
      ? 'category'
      : term?.taxonomy === 'tags'
        ? 'tag'
        : `${groupingName(collection, term?.taxonomy ?? '')} term`;
  const what = found ? `the ${quoted(found.label)} ${kind} of ${name}` : `the ${name} index`;
  // By its address too: two archives can have one name.
  const at = archiveRoute(seoText(collection.settings.route), term, 1);
  if (field === 'title')
    return siteSettings(
      `Give the archive page of ${found ? what : name} at ${at} a search title of its own that no other page shares, keeping its name and address`
    );
  return siteSettings(`Write a meta description of ${SEO_DESCRIPTION_RANGE.min} to ${SEO_DESCRIPTION_RANGE.max} characters for ${what}`);
}

/** How much of a post the question quotes, in characters: enough to write from, short enough to read before sending. */
const POST_LINE = 300;
const POST_OPENING = 600;

/** One line of at most `max` characters, counted by code point, so a cut never splits an emoji in two. */
function clip(text: string, max: number): string {
  const chars = [...seoText(text)];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : chars.join('');
}

function plainBody(body: unknown): string {
  if (!Array.isArray(body) || !body.every(isRichBlock)) return '';
  try {
    return richTextToPlain(body);
  } catch {
    return '';
  }
}

/** A document's search title or meta description: the two fields Search & sharing offers the AI for, each alone. */
export type SeoTextField = 'title' | 'description';

/** Whether a Search & sharing field holds the author's own text (typed or saved), not its default: what its AI action is called. */
export const seoFieldAction = (shown: string | undefined): 'write' | 'improve' => (shown?.trim() ? 'improve' : 'write');

/** The label of a Search & sharing field's AI action, as the app's other AI actions word the same two requests. */
export const seoFieldActionLabel = (shown: string | undefined) =>
  seoFieldAction(shown) === 'improve' ? 'Improve with AI' : 'Write with AI';

/**
 * The request for one of a document's Search & sharing fields (#3109), from `state`: write its own search title or
 * meta description while the field shows the default, or improve the author's. Each changes only its field. Its text
 * is read from `typed` when given: the project with the text typed into the fields laid over it (lib/seo-preview's
 * `withTypedSeo`), so a description changed a moment ago, or one refused for being too long, is the one asked about,
 * and quoted when it is not saved. `ask`: a question about a post instead of an edit, for a live session's guest, whose
 * host takes no edit of one. `intent`: what the action said when it was pressed, so a save landing meanwhile (a post the
 * writer held) never turns a Write into an Improve; by default, what the field shows now.
 */
export function previewHandoff(
  state: ProjectState,
  subject: SeoSubject,
  field: SeoTextField,
  typed: ProjectState = state,
  ask = false,
  intent?: 'write' | 'improve'
): SeoHandoff | null {
  try {
    return forPreview(state, subject, field, typed, ask, intent);
  } catch {
    return null;
  }
}

const textOf = (seo: unknown, field: SeoTextField): string => {
  const v = seo && typeof seo === 'object' ? (seo as Record<string, unknown>)[field] : undefined;
  return typeof v === 'string' ? v : '';
};

function forPreview(
  state: ProjectState,
  subject: SeoSubject,
  field: SeoTextField,
  typed: ProjectState,
  ask: boolean,
  intent: 'write' | 'improve' | undefined
): SeoHandoff | null {
  const words = FIELD_WORDS[field];
  const saved =
    subject.kind === 'page'
      ? own(state.pages, subject.pageId)?.seo
      : own(own(state.collections, subject.collectionId)?.entries, subject.entryId)?.seo;
  const shownSeo =
    subject.kind === 'page'
      ? own(typed.pages, subject.pageId)?.seo
      : own(own(typed.collections, subject.collectionId)?.entries, subject.entryId)?.seo;
  // What the field shows: typed and not saved, or saved. It decides between writing one and improving the author's.
  const raw = textOf(shownSeo ?? saved, field);
  const shown = clip(raw, POST_LINE);
  const improve = (intent ?? seoFieldAction(shown)) === 'improve';
  const purpose = 'for search results, link previews and AI answers';
  const only = `Change only its ${words}.`;
  // What is typed and not saved (a value refused for being too long) is what the author means to have improved.
  // Compared whole: a change past the quoted length is still a change.
  const unsaved =
    shown && raw.trim() !== textOf(saved, field).trim()
      ? [`${field === 'title' ? 'Search title' : 'Meta description'} typed but not saved: ${shown}`]
      : [];
  const request = (name: string) =>
    improve
      ? `Read ${name} and improve its ${words} ${purpose}, in its Search & sharing settings. ${only}`
      : `Read ${name} and write a ${words} of its own ${purpose}, in its Search & sharing settings. ${only}`;
  if (subject.kind === 'page') {
    const page = own(state.pages, subject.pageId);
    if (!page) return null;
    return { mode: 'edit', scope: 'page', pageId: page.id, text: [request(`the ${pageName(state, page)} page`), ...unsaved].join('\n') };
  }
  const collection = own(state.collections, subject.collectionId);
  const entry = own(collection?.entries, subject.entryId);
  if (!collection || !entry) return null;
  if (!ask) {
    const at = entryTarget(state, subject.collectionId, subject.entryId);
    if (!at) return null;
    return at.edit([request(at.name), ...unsaved].join('\n'));
  }
  const title = clip(typeof entry.title === 'string' ? entry.title : '', POST_LINE);
  const range = RANGE[field];
  const post = `my post ${title ? quoted(title) : 'below'}`;
  const lines = [
    improve
      ? `Suggest a better ${words} (${range.min} to ${range.max} characters) for ${post} than the one it has now, for me to paste into its Search & sharing settings.`
      : `Suggest a ${words} (${range.min} to ${range.max} characters) for ${post}, for me to paste into its Search & sharing settings.`,
    ['Post title', title],
    [`${field === 'title' ? 'Search title' : 'Meta description'} now`, shown],
    ['Excerpt', clip(typeof entry.excerpt === 'string' ? entry.excerpt : '', POST_LINE)],
    ['Opening', clip(plainBody(entry.body), POST_OPENING)]
  ];
  return { mode: 'ask', text: lines.flatMap((l) => (typeof l === 'string' ? [l] : l[1] ? [`${l[0]}: ${l[1]}`] : [])).join('\n') };
}
