import type { GraphNode, ProjectState, TokensDoc } from './types';
import { headingText, pageTitles, type PageTitle } from './page-title';

/**
 * Get started (#951): the short list a new Business site opens with under its pages, of what a first-time author does
 * first. Each step is ticked by what the project actually has, measured against the site as the starter made it,
 * never by the author ticking it: a list that can be ticked without doing the thing says nothing.
 */
export type FirstStepId = 'style' | 'heading' | 'page' | 'visitors' | 'preview' | 'publish';

/**
 * The order the list shows them in: a quick win on the page first, then the site, then seeing and shipping it. A site
 * that shows a contact or signup form has making it work (`visitors`, #5878) in place of adding a page, which a kit
 * that came with its pages doesn't need; a site with none, or whose owner put that step away, has the page.
 */
export const FIRST_STEPS: FirstStepId[] = ['heading', 'style', 'page', 'visitors', 'preview', 'publish'];

/** What the main visitor action on the site is (#5878): sending the owner a message, or signing up to their list. */
export type VisitorGoal = 'contact' | 'signup';

/** What a project keeps about making its main visitor action work (#5878). */
export interface VisitorActionRecord {
  /** The goal the owner chose, for a site that shows both kinds of form. */
  goal?: VisitorGoal;
  /** Put away by the owner: the list offers Add a page in its place. */
  dismissed?: boolean;
  /** The goal's destinations (pipeline/visitor-action visitorPrint) when a practice send in Preview last finished. */
  rehearsed?: string;
  /**
   * Each goal's destinations as the live site has them: noted whenever the host is up to date with the project, so a
   * test is only asked for, and only taken, while the live site sends where the forms do now.
   */
  live?: Partial<Record<VisitorGoal, string>>;
  /** The owner's word that a real one reached them, by the destination it went through (VisitorPlace print): when (ISO 8601). */
  confirmed?: Record<string, string>;
}

/** The site as its starter made it: what each step is measured against. */
export interface FirstStepsStart {
  themeId: string;
  /** The theme's colour tokens, and their light and dark values and palette mode as JSON (see colorsOf). */
  colorIds: string[];
  colors: string;
  pages: string[];
  /** The home page's main heading (homeHeading). */
  heading?: { pageId: string; nodeId: string; prop: string; value: string };
  /** Every heading the starter wrote, on any page or as an entry's title, so one of them moving up is not a heading written. */
  headings: string[];
}

/** What a project keeps about its list, in its workspace state (never in the site). */
export interface FirstStepsRecord {
  start: FirstStepsStart;
  /** The author has seen the site in Preview, ready. */
  previewed?: boolean;
  /** The publish step is done: a publish to a host or a Git repository, or a website export (not the editable project). */
  online?: boolean;
  /** How far the site got, the furthest outcome yet (FirstStepsOutcome): the finished list says what is left. */
  outcome?: FirstStepsOutcome;
  /** Folded to its heading by the author (true) or opened by them (false); unset, it folds itself as the site grows
   *  (firstStepsFolded). */
  folded?: boolean;
  /** Hidden for good: the list never shows in this project again. */
  hidden?: boolean;
  /** Making the main visitor action work (#5878). */
  visitor?: VisitorActionRecord;
}

/**
 * What finished the publish step, each a different promise: a website export still has its files to upload, a push to
 * a Git repository still waits for a host to build it, and only a publish to a host that went live puts the site where
 * visitors can reach it.
 */
export type FirstStepsOutcome = 'exported' | 'pushed' | 'live';

const OUTCOMES: FirstStepsOutcome[] = ['exported', 'pushed', 'live'];

/** The further of two outcomes: a later export never takes back a site already live, nor a push. */
export function furtherOutcome(was: FirstStepsOutcome | undefined, now: FirstStepsOutcome): FirstStepsOutcome {
  return was && OUTCOMES.indexOf(was) > OUTCOMES.indexOf(now) ? was : now;
}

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

/** What the colour of the site is made of: the colour tokens' own values, the dark palette and which palettes it has. */
function colorsOf(tokens: TokensDoc, ids: string[]): string {
  const own = Object.fromEntries(ids.filter((id) => Object.hasOwn(tokens.overrides, id)).map((id) => [id, tokens.overrides[id]]));
  // Dark colours an imported component brought, kept until the site first has a dark palette, are not the site's colour.
  return JSON.stringify({ own, dark: tokens.darkPending ? {} : (tokens.darkOverrides ?? {}), mode: tokens.colorSchemeMode ?? 'single' });
}

/** The site as it is now, to measure later changes against. `colorIds` are its theme's colour tokens. */
export function firstStepsStart(state: ProjectState, colorIds: string[], baseTokens: TokensDoc = state.tokens): FirstStepsStart {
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
    colors: colorsOf(baseTokens, colorIds),
    pages: [...state.site.pageOrder],
    heading: lead && { pageId: lead.pageId, nodeId: lead.nodeId, prop: lead.prop, value: lead.value },
    headings: [...new Set([...headings, ...entries])].filter(Boolean)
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
 * (pipeline/visitor-action), which only the website's forms can say.
 */
export function firstStepsDone(state: ProjectState, record: FirstStepsRecord, visitors = false): Record<FirstStepId, boolean> {
  const { start } = record;
  // Written: the home page's main heading has words, and they are none the starter wrote as a heading or a post's title.
  const now = homeHeading(state);
  const heading = !!now && !!now.value && now.value !== start.heading?.value && !start.headings.includes(now.value);
  const known = new Set(start.pages);
  return {
    heading,
    style: state.site.themeId !== start.themeId || colorsOf(state.tokens, start.colorIds) !== start.colors,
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
 * keeps it open while a live test of the site's form waits for the owner (#5878).
 */
export function firstStepsFolded(state: ProjectState, record: FirstStepsRecord, waiting = false): boolean {
  if (record.folded !== undefined) return record.folded;
  // A live test of the site's form still the owner's to send and confirm (#5878): the list stays open for it.
  if (waiting) return false;
  return !!record.online || Object.keys(state.pages).length >= record.start.pages.length + FIRST_STEPS_GROWN_BY;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : null);

/** The visitor action's record read back, keeping only what is one; undefined when nothing is. */
function readVisitor(value: unknown): VisitorActionRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const texts = (x: unknown, keys?: readonly string[]) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).filter(([k, t]) => typeof t === 'string' && (!keys || keys.includes(k))))
      : {};
  const live = texts(v.live, ['contact', 'signup']);
  const confirmed = texts(v.confirmed);
  const out: VisitorActionRecord = {
    ...(v.goal === 'contact' || v.goal === 'signup' ? { goal: v.goal } : {}),
    ...(v.dismissed === true ? { dismissed: true } : {}),
    ...(typeof v.rehearsed === 'string' ? { rehearsed: v.rehearsed } : {}),
    ...(Object.keys(live).length ? { live } : {}),
    ...(Object.keys(confirmed).length ? { confirmed } : {})
  };
  return Object.keys(out).length ? out : undefined;
}

/** A record read back from the workspace file, or null for anything that is not one. */
export function readFirstSteps(value: unknown): FirstStepsRecord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const s = v.start as Record<string, unknown> | undefined;
  const pages = strings(s?.pages);
  const colorIds = strings(s?.colorIds);
  const headings = strings(s?.headings);
  if (!s || typeof s !== 'object' || typeof s.themeId !== 'string' || typeof s.colors !== 'string' || !pages || !colorIds || !headings)
    return null;
  const h = s.heading as Record<string, unknown> | undefined;
  const heading =
    h &&
    typeof h === 'object' &&
    typeof h.pageId === 'string' &&
    typeof h.nodeId === 'string' &&
    typeof h.prop === 'string' &&
    typeof h.value === 'string'
      ? { pageId: h.pageId, nodeId: h.nodeId, prop: h.prop, value: h.value }
      : undefined;
  return {
    start: { themeId: s.themeId, colorIds, colors: s.colors, pages, heading, headings },
    previewed: v.previewed === true,
    online: v.online === true,
    outcome: OUTCOMES.find((o) => o === v.outcome),
    folded: typeof v.folded === 'boolean' ? v.folded : undefined,
    hidden: v.hidden === true,
    visitor: readVisitor(v.visitor)
  };
}
