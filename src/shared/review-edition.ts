/**
 * A review edition (#1133): an immutable, dated record of what a client was shown. Selected pages of a review build
 * (#1132) are photographed at each requested viewport width, and the pictures are kept in the project's private
 * folder beside a manifest naming the edition, when it was made, the pages and widths, and a digest of everything
 * it holds, so a review round or a sign-off can point at exactly the pages it saw. A page that could not be pictured
 * faithfully (a font that never settled, an image or stylesheet that failed to load) is recorded as unavailable at
 * that width, never kept as a blank or half-drawn picture.
 */
import type { EntryDoc, ProjectState } from './types';
import { archivePages, archiveWords } from './archives';
import { findEntry, isDraftEntry, siteEntries, type SiteEntry } from './collections';

/** Where a project keeps its review editions, relative to its folder: private, never exported or built. */
export const REVIEWS_DIR = '.siteorigin/reviews';
/** The step an AI request shows while it captures the client review edition it asked for (#1984): Stop then stops the capture, and undoes nothing. */
export const REVIEW_CAPTURE_STEP = 'review_capture';
/** Each edition's manifest, inside its folder. */
export const REVIEW_MANIFEST = 'manifest.json';

/**
 * A page of the review build that can be captured: its address and the title it had in the build, and whether it is a
 * draft the author chose to show the client (#1848), which the edition and its offline sheet say.
 */
export interface ReviewPage {
  route: string;
  title: string;
  draft?: true;
}

/**
 * A page the author can choose to capture; a draft carries its page's ID (#1848) or its collection entry's (#2327), by
 * which the capture asks for it.
 */
export interface ReviewChoice extends ReviewPage {
  pageId?: string;
  entryId?: string;
}

/** Drafts of each kind, by ID (#1848, #2327): kept apart, as nothing says a page and an entry cannot share one. */
export interface ReviewDrafts {
  pages: readonly string[];
  entries: readonly string[];
}

/** The drafts a review shows, of each kind, by ID. */
export interface ReviewShown {
  pages: ReadonlySet<string>;
  entries: ReadonlySet<string>;
}

/** A viewport width to capture at, in CSS pixels, with the name it is shown by ("Desktop", "Phone"). */
export interface ReviewWidth {
  label: string;
  width: number;
}

/** A title as text: a damaged document's title that is not text names nothing (the page is shown by its address). */
const titleText = (t: unknown): string => (typeof t === 'string' ? t : '');

/** An entry the site has a page for, as one that can be captured. */
const entryPage = (e: SiteEntry, drafts?: ReviewShown): ReviewPage => ({
  route: e.route,
  title: titleText(e.entry.title),
  ...(drafts?.entries.has(e.entry.id) ? { draft: true as const } : {})
});

/**
 * Every page the published site `live` has, with the title the edition names it by: its pages in the site's order,
 * then each collection's entries, then the archive pages listing them. Drafts, old addresses kept working and the
 * not-found page are not pages of the site, and are not offered. A page or entry named in `drafts` is a draft shown for
 * the review alone (reviewState), and is marked as one.
 */
export function reviewPages(live: ProjectState, drafts?: ReviewShown): ReviewPage[] {
  return [
    ...live.site.pageOrder
      .filter((id) => Object.hasOwn(live.pages, id))
      .map((id) => ({
        route: live.pages[id].route,
        title: titleText(live.pages[id].title),
        ...(drafts?.pages.has(id) ? { draft: true as const } : {})
      })),
    ...siteEntries(live).map((e) => entryPage(e, drafts)),
    ...archivePages(live).map((a) => ({ route: a.route, title: archiveWords(live, a).name }))
  ];
}

/** Whether page `id` of `state` is a draft: kept out of the website (Home never is). As the generator's isDraftPage. */
const isDraft = (state: ProjectState, id: string): boolean => state.pages[id]?.draft === true && id !== state.site.homePageId;

/** The addresses the published site `live` answers with a page, in lowercase: a draft at one is not offered. */
const takenRoutes = (live: ProjectState): Set<string> => new Set(reviewPages(live).map((p) => p.route.toLowerCase()));

const draftPageIds = (state: ProjectState, taken: ReadonlySet<string>): string[] =>
  state.site.pageOrder.filter(
    (id) =>
      Object.hasOwn(state.pages, id) &&
      isDraft(state, id) &&
      typeof state.pages[id].route === 'string' &&
      !taken.has(state.pages[id].route.toLowerCase())
  );

/** Of `entries` (siteEntries of the whole project, so each address is one entry's), the drafts a review can show. */
const draftEntriesOf = (entries: readonly SiteEntry[], taken: ReadonlySet<string>): SiteEntry[] =>
  entries.filter((e) => isDraftEntry(e.entry) && !taken.has(e.route.toLowerCase()));

/**
 * The draft pages and draft collection entries of `state` a review can show (#1848, #2327), each in the site's order:
 * each one the published site `live` has no page at the address of. One whose address the website answers with a page
 * of its own (a collection's archive, a published entry) would be built over it, and the review would show the client
 * something the website never does there. Of two drafts at one address, only the one the site gives it to.
 */
export function reviewDraftIds(state: ProjectState, live: ProjectState): ReviewDrafts {
  const taken = takenRoutes(live);
  return { pages: draftPageIds(state, taken), entries: draftEntriesOf(siteEntries(state), taken).map((e) => e.entry.id) };
}

/** The collections of `state` with only the entries `keep` says; a damaged entry or collection is left as siteEntries reads it: without. */
const keepEntries = (state: ProjectState, keep: (e: EntryDoc) => boolean): ProjectState['collections'] =>
  Object.fromEntries(
    Object.entries(state.collections ?? {}).map(([id, c]) => [
      id,
      c?.entries && typeof c.entries === 'object'
        ? { ...c, entries: Object.fromEntries(Object.entries(c.entries).filter(([, e]) => !!e && typeof e === 'object' && keep(e))) }
        : c
    ])
  );

/**
 * The pages the author can choose to capture (#1848, #2327): every page the published site `live` has, and every draft
 * page and draft entry of `state` a review can show, each among its kind in the site's order and marked as a draft with
 * its ID.
 */
export function reviewChoices(state: ProjectState, live: ProjectState): ReviewChoice[] {
  const taken = takenRoutes(live);
  const drafts = new Set(draftPageIds(state, taken));
  const published = reviewPages(live);
  const pageCount = live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).length;
  const pages = state.site.pageOrder.flatMap((id): ReviewChoice[] =>
    drafts.has(id)
      ? [{ route: state.pages[id].route, title: titleText(state.pages[id].title), draft: true, pageId: id }]
      : Object.hasOwn(live.pages, id)
        ? [{ route: live.pages[id].route, title: titleText(live.pages[id].title) }]
        : []
  );
  const offered = new Set(draftEntriesOf(siteEntries(state), taken).map((e) => e.entry));
  // In the order the website would list them with every draft offered published: no other draft takes part, so one at a
  // published entry's address moves nothing.
  const entries = siteEntries({
    ...state,
    pages: live.pages,
    collections: keepEntries(state, (e) => !isDraftEntry(e) || offered.has(e))
  }).map((e): ReviewChoice =>
    offered.has(e.entry) ? { route: e.route, title: titleText(e.entry.title), draft: true, entryId: e.entry.id } : entryPage(e)
  );
  return [...pages, ...entries, ...published.slice(pageCount + siteEntries(live).length)];
}

/**
 * The site a review edition is built from (#1848, #2327): `state` with each draft page and draft entry `drafts` names
 * that a review can show (reviewDraftIds) published, for the review build alone; and the IDs of those it shows. Only
 * the draft flag changes, as publishing changes it: dates stay as written. Nothing of it is kept: the project, its
 * website export and what it records still have them as drafts.
 */
export function reviewState(state: ProjectState, live: ProjectState, drafts: ReviewDrafts): { state: ProjectState; shown: ReviewShown } {
  const offered = drafts.pages.length || drafts.entries.length ? reviewDraftIds(state, live) : { pages: [], entries: [] };
  const shownOf = (asked: readonly string[], can: readonly string[]) => {
    const set = new Set(can);
    return new Set(asked.filter((id) => set.has(id)));
  };
  const shown = { pages: shownOf(drafts.pages, offered.pages), entries: shownOf(drafts.entries, offered.entries) };
  if (!shown.pages.size && !shown.entries.size) return { state, shown };
  const pages = shown.pages.size
    ? Object.fromEntries(Object.entries(state.pages).map(([id, p]) => [id, shown.pages.has(id) ? { ...p, draft: false } : p]))
    : state.pages;
  // Each collection with an entry shown is copied once, however many of its entries are.
  const collections = { ...state.collections };
  const copied = new Set<string>();
  for (const id of shown.entries) {
    const { collection, entry } = findEntry(state, id)!;
    const key = collection.settings.id;
    if (!copied.has(key)) {
      collections[key] = { ...collections[key], entries: { ...collections[key].entries } };
      copied.add(key);
    }
    // Shown as published now, a scheduled one too (#5504): its time is the website's to wait for, not the review's.
    const { publishAt: _publishAt, ...shownEntry } = entry;
    void _publishAt;
    collections[key].entries[id] = { ...shownEntry, draft: false };
  }
  return { state: { ...state, pages, collections }, shown };
}

const idList = (asked: unknown): string[] | null =>
  asked === undefined
    ? []
    : Array.isArray(asked) && asked.every((id) => typeof id === 'string' && id)
      ? [...new Set(asked as string[])]
      : null;

/** The draft pages and draft entries asked for (#1848, #2327), by their IDs: absent means none. */
export function reviewDraftsAsked(pages: unknown, entries: unknown): ReviewDrafts | { error: string } {
  const found = { pages: idList(pages), entries: idList(entries) };
  if (!found.pages) return { error: 'Each draft must be given by its page’s ID.' };
  if (!found.entries) return { error: 'Each draft entry must be given by its ID.' };
  return { pages: found.pages, entries: found.entries };
}

/** Why one page could not be captured at one width. */
export type ReviewCaptureReason = 'navigation' | 'fonts' | 'assets' | 'too-tall' | 'timeout' | 'failed';

/**
 * One block of a pictured page's readable text (#1863), in the page's order: a heading at its level, an item of a
 * list (numbered or not, with the list it belongs to counted in the page's order, so two lists side by side stay
 * two), a label that groups what follows (the page's header, a tab's panel), or any other run of text the page shows. What the offline sheet gives a reader who cannot, or would rather
 * not, read the picture.
 */
export type ReviewCopyBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'item'; list: number; ordered: boolean; text: string }
  | { type: 'text'; text: string }
  | { type: 'group'; text: string };

/**
 * A picture's readable text, kept in a file of its own beside the picture (so an edition's manifest stays small
 * however much a page says): its blocks, and whether they are all of it (a page past the limits below keeps only its
 * first blocks).
 */
export interface ReviewCopy {
  blocks: ReviewCopyBlock[];
  complete: boolean;
}

/** The most blocks of text kept of one picture, and the most characters: far past a brochure page's copy. */
export const MAX_REVIEW_COPY_BLOCKS = 2000;
export const MAX_REVIEW_COPY_CHARS = 50_000;

const keysAre = (o: object, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** Whether `v` is a picture's readable text as an edition records it, with nothing else in it. */
export function isReviewCopy(v: unknown): v is ReviewCopy {
  const o = v as { blocks?: unknown; complete?: unknown } | null;
  if (
    !o ||
    typeof o !== 'object' ||
    !keysAre(o, ['blocks', 'complete']) ||
    typeof o.complete !== 'boolean' ||
    !Array.isArray(o.blocks) ||
    o.blocks.length > MAX_REVIEW_COPY_BLOCKS
  )
    return false;
  let chars = 0;
  for (const b of o.blocks as Array<Record<string, unknown> | null>) {
    if (!b || typeof b !== 'object' || typeof b.text !== 'string' || !b.text) return false;
    chars += b.text.length;
    const ok =
      b.type === 'heading'
        ? keysAre(b, ['type', 'level', 'text']) && Number.isInteger(b.level) && (b.level as number) >= 1 && (b.level as number) <= 6
        : b.type === 'item'
          ? keysAre(b, ['type', 'list', 'ordered', 'text']) &&
            Number.isInteger(b.list) &&
            (b.list as number) >= 0 &&
            typeof b.ordered === 'boolean'
          : (b.type === 'text' || b.type === 'group') && keysAre(b, ['type', 'text']);
    if (!ok) return false;
  }
  return chars <= MAX_REVIEW_COPY_CHARS;
}

/**
 * One page at one width: its picture in the edition's folder, and the file of the text it shows (null when the page's
 * text could not be read: the picture is kept all the same), or why there is none.
 */
export type ReviewCapture =
  | {
      route: string;
      width: number;
      status: 'captured';
      file: string;
      height: number;
      sha256: string;
      copy: { file: string; sha256: string } | null;
    }
  | { route: string; width: number; status: 'unavailable'; reason: ReviewCaptureReason; detail: string };

/** What an edition's manifest.json says. */
export interface ReviewEditionManifest {
  editionId: string;
  /** When the edition was made (ISO 8601, UTC). */
  createdAt: string;
  /** The site's name when the edition was made: what its offline sheet is titled, whatever the site is called since. */
  siteName: string;
  /** The author's name for the review round ("Round 2: Updated pricing"), on one line; absent when none was given. */
  round?: string;
  /** The author's note to the reviewer, its lines kept; absent when none was given. */
  note?: string;
  /** The project revision the review build was made from. */
  revision: number;
  /** The site's base path the build was served under ('' at the root). */
  basePath: string;
  /** The pages captured, in the order asked for, with their titles in the build. */
  routes: ReviewPage[];
  /** The widths captured, in the order asked for. */
  widths: ReviewWidth[];
  /** Every page at every width, page by page. */
  captures: ReviewCapture[];
  /** SHA-256 of the built website the pictures were taken of (reviewSiteDigest). */
  siteDigest: string;
  /** SHA-256 of what the edition holds: the site's name and digest, the pages, the widths and every capture (reviewDigestInput). */
  contentDigest: string;
}

/** Why a picture is missing, in a client's words: what the offline sheet says in its place. */
export const REVIEW_REASON_WORDS: Record<ReviewCaptureReason, string> = {
  navigation: 'The page did not open.',
  fonts: 'A font did not load.',
  assets: 'An image, stylesheet or other file did not load.',
  'too-tall': 'The page is too tall to picture.',
  timeout: 'The page took too long to load.',
  failed: 'The page could not be pictured.'
};

/** One picture an edition does not hold: the page by its title and address, the width by its name, and why. */
export interface ReviewMissingPicture {
  route: string;
  title: string;
  label: string;
  width: number;
  reason: ReviewCaptureReason;
  /** What capturing found, for the author: the page's height, the file that did not load. */
  detail: string;
}

/**
 * The pictures edition `m` could not take, in its order (#1849), so the author sees which page at which width is
 * missing, and why, before the edition is saved or shared. A capture is matched to its page and width by address and
 * width; one the edition no longer lists by those is named by its address and width alone.
 */
export function reviewMissingPictures(m: Pick<ReviewEditionManifest, 'routes' | 'widths' | 'captures'>): ReviewMissingPicture[] {
  return m.captures.flatMap((c) => {
    if (c.status === 'captured') return [];
    const page = m.routes.find((p) => p.route === c.route);
    const width = m.widths.find((w) => w.width === c.width);
    const detail =
      typeof c.detail === 'string' && c.detail.trim() ? c.detail.trim() : (REVIEW_REASON_WORDS[c.reason] ?? REVIEW_REASON_WORDS.failed);
    return [{ route: c.route, title: page?.title ?? '', label: width?.label ?? '', width: c.width, reason: c.reason, detail }];
  });
}

/** One missing picture as the author reads it (#1849): the page, the width, and what kept it from being taken. */
export function missingPictureWords(p: ReviewMissingPicture): string {
  const page = p.title && p.title !== p.route ? `${p.title} (${p.route})` : p.route;
  return `${page} at ${p.label ? `${p.label} (${p.width} px)` : `${p.width} px`}: ${p.detail}`;
}

/** What capturing an edition came to: the edition kept and where, or why there is none. */
/** What capturing an edition came to; `stopped` when the author stopped it, so nothing was kept and nothing went wrong (#1413). */
export type ReviewEditionResult =
  | { ok: true; edition: ReviewEditionManifest; path: string; message: string }
  | { ok: false; message: string; details?: string; stopped?: true };

/**
 * Where the edition being captured has got to (#1413), sent as `review:progress` while it is captured: the website
 * being built, a picture about to be taken (`done` of `total` tried so far, taken or not), or every picture taken and
 * the edition being kept. `id` is the one its capture was asked with: an event can arrive after its capture's answer
 * (it travels apart from it), so the editor shows only those of the capture it is waiting for.
 */
export type ReviewCaptureProgress = { id: string } & ReviewCaptureStep;
export type ReviewCaptureStep =
  | { phase: 'build' }
  | { phase: 'capture'; done: number; total: number; route: string; title: string; label: string }
  | { phase: 'saving'; done: number; total: number };

/** What saving an edition's offline sheet (#1134) came to: the file written, or why there is none (no message: the chooser was closed). */
export type ReviewSheetResult = { ok: true; path: string; message: string } | { ok: false; message?: string };

/** A tablet's width, offered beside the defaults. */
export const TABLET_REVIEW_WIDTH: ReviewWidth = { label: 'Tablet', width: 834 };

/** The widths captured when none are asked for: a desktop browser and a phone. */
export const DEFAULT_REVIEW_WIDTHS: readonly ReviewWidth[] = [
  { label: 'Desktop', width: 1440 },
  { label: 'Phone', width: 390 }
];
export const MIN_REVIEW_WIDTH = 320;
export const MAX_REVIEW_WIDTH = 2560;
const MAX_LABEL = 64;
const MAX_WIDTHS = 8;

/** The widths asked for, checked and tidied (labels trimmed), or what is wrong with them. Absent means the defaults. */
export function reviewWidths(asked: unknown): ReviewWidth[] | { error: string } {
  if (asked === undefined) return DEFAULT_REVIEW_WIDTHS.map((w) => ({ ...w }));
  if (!Array.isArray(asked) || !asked.length) return { error: 'Choose at least one width to capture.' };
  if (asked.length > MAX_WIDTHS) return { error: `Choose at most ${MAX_WIDTHS} widths to capture.` };
  const out: ReviewWidth[] = [];
  for (const w of asked as Array<Partial<ReviewWidth> | null>) {
    const width = w?.width;
    if (typeof width !== 'number' || !Number.isInteger(width) || width < MIN_REVIEW_WIDTH || width > MAX_REVIEW_WIDTH)
      return { error: `Each width must be a whole number of pixels from ${MIN_REVIEW_WIDTH} to ${MAX_REVIEW_WIDTH}.` };
    const label = typeof w?.label === 'string' ? w.label.trim() : '';
    if (!label || label.length > MAX_LABEL) return { error: `Each width needs a name of up to ${MAX_LABEL} characters.` };
    if (out.some((o) => o.width === width)) return { error: `${width} px is asked for twice.` };
    out.push({ label, width });
  }
  return out;
}

/** The most characters of a round's name and of the note to the reviewer. */
export const MAX_REVIEW_ROUND = 80;
export const MAX_REVIEW_NOTE = 600;

/** A review round's name and the note to the reviewer, each absent when there is none. */
export type ReviewRoundWords = Pick<ReviewEditionManifest, 'round' | 'note'>;

/**
 * The round name and note asked for, checked and tidied: the name on one line, the note with its own lines kept and
 * no more than one blank line between them. Blank or absent means none.
 */
export function reviewRoundWords(round: unknown, note: unknown): ReviewRoundWords | { error: string } {
  if (round !== undefined && typeof round !== 'string') return { error: 'The round name must be text.' };
  if (note !== undefined && typeof note !== 'string') return { error: 'The note to the reviewer must be text.' };
  const name = (round ?? '').replace(/\s+/g, ' ').trim();
  const words = (note ?? '')
    .replace(/\r\n?/g, '\n')
    // A line of spaces alone is a blank line. Line by line: one expression over a long run of spaces takes quadratic time.
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (name.length > MAX_REVIEW_ROUND) return { error: `The round name can be up to ${MAX_REVIEW_ROUND} characters.` };
  if (words.length > MAX_REVIEW_NOTE) return { error: `The note to the reviewer can be up to ${MAX_REVIEW_NOTE} characters.` };
  return { ...(name ? { round: name } : {}), ...(words ? { note: words } : {}) };
}

/** What deleting an edition came to: done, or why it is still there. */
export type ReviewDeleteResult = { ok: true; message: string } | { ok: false; message: string };

/** The routes asked for, as a list of distinct addresses, or what is wrong with them. */
export function reviewRoutes(asked: unknown): string[] | { error: string } {
  if (!Array.isArray(asked) || !asked.length) return { error: 'Choose at least one page to capture.' };
  const out: string[] = [];
  for (const r of asked) {
    if (typeof r !== 'string' || !r.startsWith('/')) return { error: 'Each page must be given by its address, such as /about/.' };
    if (out.includes(r)) return { error: `${r} is asked for twice.` };
    out.push(r);
  }
  return out;
}

/**
 * The pages asked for, each with its title, from the pages the build has; or the first address the build has no
 * page at (a draft, an old address kept working, the not-found page, a file of the site's own).
 */
export function pickReviewPages(available: readonly ReviewPage[], routes: readonly string[]): ReviewPage[] | { error: string } {
  const out: ReviewPage[] = [];
  for (const route of routes) {
    const page = available.find((p) => p.route === route);
    if (!page) return { error: `The website has no page at ${route} to capture.` };
    out.push({ route: page.route, title: page.title, ...(page.draft ? { draft: true as const } : {}) });
  }
  return out;
}

/** What the content digest is taken of, in a fixed order with nothing that differs between two runs of the same capture. */
export function reviewDigestInput(
  m: Pick<ReviewEditionManifest, 'siteName' | 'round' | 'note' | 'siteDigest' | 'basePath' | 'routes' | 'widths' | 'captures'>
): string {
  return JSON.stringify([
    'siteorigin-review-edition',
    m.siteName,
    m.round ?? '',
    m.note ?? '',
    m.siteDigest,
    m.basePath,
    m.routes.map((p) => [p.route, p.title, p.draft === true]),
    m.widths.map((w) => [w.width, w.label]),
    m.captures.map((c) =>
      c.status === 'captured'
        ? [c.route, c.width, c.status, c.height, c.file, c.sha256, c.copy && [c.copy.file, c.copy.sha256]]
        : [c.route, c.width, c.status, c.reason]
    )
  ]);
}

/** An edition's ID: when it was made (UTC, to the second, safe in a file name) and a random suffix. */
export function reviewEditionId(createdAt: Date, suffix: string): string {
  return `${createdAt.toISOString().slice(0, 19).replace(/:/g, '-')}Z-${suffix}`;
}

/** Whether `name` could be an edition's folder (reviewEditionId), so nothing else in the reviews folder is read as one. */
export const isReviewEditionId = (name: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{8}$/.test(name);
