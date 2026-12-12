import type { GraphNode, ProjectState, TokensDoc } from './types';
import { richTextToPlain, type RichText } from './richtext';

/**
 * Get started (#951): the short list a new Business site opens with under its pages, of what a first-time author does
 * first. Each step is ticked by what the project actually has, measured against the site as the starter made it,
 * never by the author ticking it: a list that can be ticked without doing the thing says nothing.
 */
export type FirstStepId = 'style' | 'heading' | 'page' | 'preview' | 'publish';

/** The order the list shows them in: a quick win on the page first, then the site, then seeing and shipping it. */
export const FIRST_STEPS: FirstStepId[] = ['heading', 'style', 'page', 'preview', 'publish'];

/** The site as its starter made it: what each step is measured against. */
export interface FirstStepsStart {
  themeId: string;
  /** The theme's colour tokens, and their light and dark values and palette mode as JSON (see colorsOf). */
  colorIds: string[];
  colors: string;
  pages: string[];
  /** The home page's main heading: the first section on it with one. */
  heading?: { pageId: string; nodeId: string; prop: string; value: string };
  /** Every section heading the starter wrote, on any page, so one of them moving up is not a heading written. */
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

type Heading = NonNullable<FirstStepsStart['heading']>;

/**
 * The home page's main heading: the first top-level section on it, in its current order, whose `heading` property has
 * words (an empty optional heading above it never leads), or, for a section with no such property, the first heading
 * element placed straight in its slots, as Insert's Heading arrives in a Section of its own (#3768). With `first`, the
 * first section with a heading at all, emptied or not: where the step goes, so an emptied heading can be written
 * again. Values are the text a visitor reads (see headingText).
 */
export function homeHeading(state: ProjectState, first = false): Heading | undefined {
  const pageId = state.site.homePageId;
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return undefined;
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
 * A heading as a visitor reads it: its words with the spacing evened out, so a stray space is no change while case and
 * punctuation are. Rich text reads as its plain text.
 */
export function headingText(value: unknown): string {
  let text = '';
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value)) {
    try {
      text = richTextToPlain(value as RichText);
    } catch {
      text = '';
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** What the colour of the site is made of: the colour tokens' own values, the dark palette and which palettes it has. */
function colorsOf(tokens: TokensDoc, ids: string[]): string {
  const own = Object.fromEntries(ids.filter((id) => Object.hasOwn(tokens.overrides, id)).map((id) => [id, tokens.overrides[id]]));
  // Dark colours an imported component brought, kept until the site first has a dark palette, are not the site's colour.
  return JSON.stringify({ own, dark: tokens.darkPending ? {} : (tokens.darkOverrides ?? {}), mode: tokens.colorSchemeMode ?? 'single' });
}

/** The site as it is now, to measure later changes against. `colorIds` are its theme's colour tokens. */
export function firstStepsStart(state: ProjectState, colorIds: string[], baseTokens: TokensDoc = state.tokens): FirstStepsStart {
  return {
    themeId: state.site.themeId,
    colorIds,
    colors: colorsOf(baseTokens, colorIds),
    pages: [...state.site.pageOrder],
    heading: homeHeading(state),
    headings: [
      ...new Set(
        Object.values(state.pages).flatMap((p) =>
          Object.values(p.nodes).flatMap((n) =>
            headingElement(n) ? [headingText(n.text)] : shownHeading(state, n) === undefined ? [] : [headingText(shownHeading(state, n))]
          )
        )
      )
    ].filter(Boolean)
  };
}

/**
 * Where the heading step goes: the section that leads the home page now, in its current order (the author may have
 * added one above the starter's hero, replaced it, or chosen another home page), even with its heading emptied.
 */
export function headingTarget(state: ProjectState): Heading | undefined {
  return homeHeading(state, true);
}

/** Which steps the project has done. */
export function firstStepsDone(state: ProjectState, record: FirstStepsRecord): Record<FirstStepId, boolean> {
  const { start } = record;
  // Written: the home page's main heading has words, and they are none of the headings the starter wrote.
  const now = homeHeading(state);
  const heading = !!now && !!now.value && now.value !== start.heading?.value && !start.headings.includes(now.value);
  const known = new Set(start.pages);
  return {
    heading,
    style: state.site.themeId !== start.themeId || colorsOf(state.tokens, start.colorIds) !== start.colors,
    page: Object.keys(state.pages).some((id) => !known.has(id)),
    preview: !!record.previewed,
    publish: !!record.online
  };
}

/** How many pages past the starter's a site has before Get started folds itself (#5315). */
export const FIRST_STEPS_GROWN_BY = 3;

/**
 * Whether the list shows folded to its heading (#5315): as the author last left it, and until they choose, once the
 * site is past starting out (online, or several pages beyond the starter's), so a growing site's pages keep the room.
 * One page added for the step leaves it open, and removing pages again before going online opens it again.
 */
export function firstStepsFolded(state: ProjectState, record: FirstStepsRecord): boolean {
  if (record.folded !== undefined) return record.folded;
  return !!record.online || Object.keys(state.pages).length >= record.start.pages.length + FIRST_STEPS_GROWN_BY;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : null);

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
    hidden: v.hidden === true
  };
}
