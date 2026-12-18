import type { DarkColorValue, GraphNode, ProjectState, TokensDoc } from './types';
import { headingText, pageTitles, type PageTitle } from './page-title';
import type { FirstStepsRecord, FirstStepsStart } from './first-steps-record';

export * from './first-steps-record';

/**
 * Get started (#951): the short list a new Business site opens with under its pages, of what a first-time author does
 * first. Each step is ticked by what the project actually has, measured against the site as the starter made it,
 * never by the author ticking it: a list that can be ticked without doing the thing says nothing.
 */
export type FirstStepId = 'style' | 'heading' | 'contact' | 'page' | 'visitors' | 'preview' | 'publish';

/**
 * The order the list shows them in: a quick win on the page first, then the site, then seeing and shipping it. A site
 * that shows a contact or signup form has making it work (`visitors`, #5878) in place of adding a page, which a kit
 * that came with its pages doesn't need; a site with none has the page. A site whose starter came with sample contact
 * details has its own to add (`contact`, #6855), also in place of a page: until then nobody can reach the business.
 */
export const FIRST_STEPS: FirstStepId[] = ['heading', 'style', 'contact', 'page', 'visitors', 'preview', 'publish'];

/** The home page's main heading, and where its words are written (see PageTitle). */
export type Heading = { pageId: string } & PageTitle;

/**
 * The home page's main heading: the first H1 its content shows that has words, wherever the page holds it (pageTitles,
 * #6420), so a section with a smaller heading, or a label, above it never leads. A page with no H1 at all leads with the
 * first top-level section, in its current order, whose `heading` property has words (an empty optional heading above it
 * never leads), or, for a section with no such property, the first heading element placed straight in its slots, as
 * Insert's Heading arrives in a Section of its own (#3768). With `first`, one emptied counts too: where the step goes,
 * so it can be written again. Values are the text a visitor reads (see headingText).
 */
export function homeHeading(state: ProjectState, first = false): Heading | undefined {
  const pageId = state.site.homePageId;
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return undefined;
  let emptied: PageTitle | undefined;
  for (const title of pageTitles(state, page)) {
    if (title.value) return { pageId, ...title };
    emptied ??= title;
  }
  // The page has a title to write: no smaller heading stands in for it.
  if (emptied) return first ? { pageId, ...emptied } : undefined;
  for (const id of page.rootIds) {
    const node = page.nodes[id];
    const shown = shownHeading(state, node);
    const value = shown === undefined ? '' : headingText(shown);
    if (value) return { pageId, nodeId: id, prop: 'heading', value };
    // A section whose own heading is empty, or that has none, leads with a heading placed in it that has words.
    const inner = slotHeading(page.nodes, node, first);
    if (inner?.value) return { pageId, nodeId: inner.id, prop: 'text', value: inner.value };
    if (!first) continue;
    if (shown !== undefined) return { pageId, nodeId: id, prop: 'heading', value: '' };
    if (inner) return { pageId, nodeId: inner.id, prop: 'text', value: '' };
  }
  return undefined;
}

/** Whether a node is a heading element (h1 to h6) with text of its own, not text an entry's field fills. */
function headingElement(n: GraphNode | undefined): n is Extract<GraphNode, { kind: 'text' }> {
  return n?.kind === 'text' && typeof n.tag === 'string' && /^h[1-6]$/.test(n.tag) && (typeof n.text === 'string' || Array.isArray(n.text));
}

/** The first heading element placed straight in a placement's slots that has words, in slot order; with `any`, the
 *  first one at all when none has. */
function slotHeading(nodes: Record<string, GraphNode>, n: GraphNode | undefined, any = false): { id: string; value: string } | undefined {
  if (n?.kind !== 'instance') return undefined;
  let empty: { id: string; value: string } | undefined;
  for (const ids of Object.values(n.slots ?? {}))
    for (const id of ids) {
      const child = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
      if (!headingElement(child)) continue;
      const value = headingText(child.text);
      if (value) return { id, value };
      empty ??= { id, value };
    }
  return any ? empty : undefined;
}

/**
 * The heading a placement shows: its own, or the default of its component's `heading` property, which it follows
 * while it has none (#2831). Undefined when the placement has no heading property at all.
 */
function shownHeading(state: ProjectState, n: GraphNode | undefined): unknown {
  if (n?.kind !== 'instance') return undefined;
  if (Object.hasOwn(n.props, 'heading')) return n.props.heading;
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return def && Object.hasOwn(def.properties, 'heading') ? (def.properties.heading.default ?? '') : undefined;
}

/**
 * What the colour of the site is made of, with tokens document `tokens`: the theme colours' own light values, and the
 * dark colours someone chose (the author, or a variation, shown or waiting for the dark palette). A dark colour as
 * Studio makes it from the starter's light colours (any of `madeDark`, one per theme release), when visitors are first
 * given a dark palette, is no colour chosen, and nor is which palettes visitors see (#6758). A colour of an imported
 * component's is its own.
 */
function colorsOf(tokens: TokensDoc, ids: string[], ...madeDark: Record<string, DarkColorValue>[]): string {
  const own = Object.fromEntries(ids.filter((id) => Object.hasOwn(tokens.overrides, id)).map((id) => [id, tokens.overrides[id]]));
  const kept = tokens.darkOverrides && typeof tokens.darkOverrides === 'object' ? tokens.darkOverrides : {};
  // Staged dark colours were never made: on the theme's colours, only a variation stages them.
  const chosen = (m: Record<string, DarkColorValue> | null) =>
    ids.filter((id) => Object.hasOwn(kept, id) && !(m && Object.hasOwn(m, id) && JSON.stringify(m[id]) === JSON.stringify(kept[id])));
  // One release made the palette: the colours that differ from the release it is nearest to were chosen, never a mix of
  // releases' colours, as a dark colour set to what another release would make is still set.
  const differs = (tokens.darkPending ? [null] : madeDark).map(chosen).reduce((a, b) => (b.length < a.length ? b : a), chosen(null));
  const dark = Object.fromEntries(differs.map((id) => [id, kept[id]]));
  return JSON.stringify({ own, dark });
}

/**
 * The site as it is now, to measure later changes against. `colorIds` are its theme's colour tokens, and `madeDark` the
 * dark palette Studio would make from `baseTokens` (engine madeDarkPalette), which only the engine can make.
 * `sampleContacts` is whether it shows sample contact details (shared/find-content's sampleContactMatches, whose scan the
 * caller loads).
 */
export function firstStepsStart(
  state: ProjectState,
  colorIds: string[],
  madeDark: Record<string, DarkColorValue>,
  baseTokens: TokensDoc = state.tokens,
  sampleContacts = false
): FirstStepsStart {
  const ownMade = Object.fromEntries(colorIds.filter((id) => Object.hasOwn(madeDark, id)).map((id) => [id, madeDark[id]]));
  const lead = homeHeading(state);
  const headings = Object.values(state.pages).flatMap((p) => [
    ...Object.values(p.nodes)
      .flatMap((n) => (headingElement(n) ? [n.text] : [shownHeading(state, n)]))
      .map(headingText),
    ...[...pageTitles(state, p)].map((t) => t.value)
  ]);
  const entries = Object.values(state.collections ?? {}).flatMap((c) => Object.values(c.entries).map((e) => headingText(e.title)));
  return {
    themeId: state.site.themeId,
    colorIds,
    colors: colorsOf(baseTokens, colorIds, ownMade),
    madeDark: ownMade,
    pages: [...state.site.pageOrder],
    heading: lead && { pageId: lead.pageId, nodeId: lead.nodeId, prop: lead.prop, value: lead.value },
    headings: [...new Set([...headings, ...entries])].filter(Boolean),
    ...(sampleContacts ? { sampleContacts: true } : {})
  };
}

/**
 * Where the heading step goes: the heading that leads the home page now (the author may have added one above the
 * starter's hero, replaced it, or chosen another home page), even emptied.
 */
export function headingTarget(state: ProjectState): Heading | undefined {
  return homeHeading(state, true);
}

/**
 * Which steps the project has done. `visitors` is whether every place showing the goal's form can send
 * (pipeline/visitor-action), which only the website's forms can say. `madeDark` is the dark palette Studio would make
 * from the site's light colours now (engine madeDarkPalette), from the theme release it has: a newer release than the
 * starter's may make another. A dark palette made by either release is a made one. `contact` is whether none of the
 * starter's contact details is left to review: each replaced, or kept on purpose, which the workspace remembers.
 */
export function firstStepsDone(
  state: ProjectState,
  record: FirstStepsRecord,
  visitors = false,
  madeDark?: Record<string, DarkColorValue>,
  contact = false
): Record<FirstStepId, boolean> {
  const { start } = record;
  // Written: the home page's main heading has words, and they are none the starter wrote as a heading or a post's title.
  const now = homeHeading(state);
  const heading = !!now && !!now.value && now.value !== start.heading?.value && !start.headings.includes(now.value);
  const known = new Set(start.pages);
  return {
    heading,
    style:
      state.site.themeId !== start.themeId ||
      colorsOf(state.tokens, start.colorIds, start.madeDark, ...(madeDark ? [madeDark] : [])) !== start.colors,
    contact,
    page: Object.keys(state.pages).some((id) => !known.has(id)),
    visitors,
    preview: !!record.previewed,
    publish: !!record.online
  };
}

/** How many pages past the starter's a site has before Get started folds itself (#5315). */
export const FIRST_STEPS_GROWN_BY = 3;

/**
 * Whether the list shows folded to its heading (#5315): as the author last left it, and until they choose, once the
 * site is past starting out (online, or several pages beyond the starter's), so a growing site's pages keep the room.
 * One page added for the step leaves it open, and removing pages again before going online opens it again. `waiting`
 * keeps it open while a live test of the site's form waits for the owner (#5878), or while a site already out still
 * shows the starter's contact details (#6855).
 */
export function firstStepsFolded(state: ProjectState, record: FirstStepsRecord, waiting = false): boolean {
  if (record.folded !== undefined) return record.folded;
  // A live test of the site's form (#5878), or contact details that reach no one (#6855): the list stays open for it.
  if (waiting) return false;
  return !!record.online || Object.keys(state.pages).length >= record.start.pages.length + FIRST_STEPS_GROWN_BY;
}
