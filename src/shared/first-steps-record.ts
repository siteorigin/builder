/** The saved Get started record. Restoring it needs only the record, before any page is examined. */
import type { DarkColorValue } from './types';

/** What the main visitor action on the site is (#5878): sending the owner a message, or signing up to their list. */
export type VisitorGoal = 'contact' | 'signup';

/** Where the website's forms of each goal send, as fingerprints (pipeline/visitor-action visitorPrints). */
export type VisitorPrints = Partial<Record<VisitorGoal, string>>;

/**
 * Where the forms in a website export send, by goal (pipeline/visitor-action exportedPrints): only of goals whose every
 * place can send from those files. `host` is there for files made for Cloudflare Pages, which run the built-in form
 * handler and can't take Netlify Forms.
 */
export interface ExportedForms extends VisitorPrints {
  host?: 'cloudflare';
  /** Each page the files show a shared header's or footer's form on (visitor-action reachOf). */
  reach?: string[];
}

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
  live?: VisitorPrints;
  /** The owner's word that a real one reached them, by the destination it went through (VisitorPlace print): when (ISO 8601). */
  confirmed?: Record<string, string>;
}

/** The site as its starter made it: what each step is measured against. */
export interface FirstStepsStart {
  themeId: string;
  /** The theme's colour tokens, and their own light values and chosen dark ones as JSON (see first-steps colorsOf). */
  colorIds: string[];
  colors: string;
  /**
   * The dark palette Studio would make from the starter's light colours, of the theme's colour tokens, as the theme's
   * release then made it (the editor makes it afresh from the release the site has, see firstStepsDone).
   */
  madeDark: Record<string, DarkColorValue>;
  pages: string[];
  /** The home page's main heading (homeHeading). */
  heading?: { pageId: string; nodeId: string; prop: string; value: string };
  /** Every heading the starter wrote, on any page or as an entry's title, so one of them moving up is not a heading written. */
  headings: string[];
  /** The starter came with sample contact details (shared/sample-contact), so the list asks for the site's own (#6855). */
  sampleContacts?: boolean;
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
  /**
   * The owner's word that the site's pages are enough (#6819), a one-page site most often: the list leaves out Add a
   * page, which this project doesn't need, without ticking it. Pages can still be added from the Pages view, and Show
   * Get started offers the step again.
   */
  skipPage?: boolean;
  /**
   * Adding the site's contact details put away by the owner (#6855): the list leaves the step out without ticking it, and
   * asks for no page in its place. Project health and the export still review the starter's details.
   */
  skipContact?: boolean;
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
  const madeDark = s?.madeDark;
  if (
    !s ||
    typeof s !== 'object' ||
    typeof s.themeId !== 'string' ||
    typeof s.colors !== 'string' ||
    !madeDark ||
    typeof madeDark !== 'object' ||
    Array.isArray(madeDark) ||
    !pages ||
    !colorIds ||
    !headings
  )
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
    start: {
      themeId: s.themeId,
      colorIds,
      colors: s.colors,
      madeDark: madeDark as Record<string, DarkColorValue>,
      pages,
      heading,
      headings,
      ...(s.sampleContacts === true ? { sampleContacts: true } : {})
    },
    previewed: v.previewed === true,
    online: v.online === true,
    outcome: OUTCOMES.find((o) => o === v.outcome),
    folded: typeof v.folded === 'boolean' ? v.folded : undefined,
    hidden: v.hidden === true,
    ...(v.skipPage === true ? { skipPage: true } : {}),
    ...(v.skipContact === true ? { skipContact: true } : {}),
    visitor: readVisitor(v.visitor)
  };
}
