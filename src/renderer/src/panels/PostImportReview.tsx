import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CircleCheck, Download, FileDown, TriangleAlert } from 'lucide-react';
import type {
  ContentImportTarget,
  PostImportDestination,
  PostImportExisting,
  PostImportIntoHome,
  PostImportMenu,
  PostImportPreview,
  PostImportSetting,
  PostImportSettingKey,
  PostImportPreviewPage,
  PostImportPreviewPost,
  PostImportResult,
  PostImportReviewResult,
  PostReadProgress,
  PostReadProgressEvent
} from '@shared/api';
import { formatCalendarDate } from '@shared/dates';
import { RSS_HREF } from '@shared/rss-files';
import { indexMenuLabel, indexMenuOffer, indexMenuSaid } from '../lib/page-navigation';
import { api, getState, openPage, setState, toast, undoAction, useStore } from '../store';
import { openSiteSettings } from '../lib/site-settings';
import { contentMode } from '../lib/content-mode';
import { Facts, Modal, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { flushOpenPost, saveOpenPost } from '../lib/post-draft';
import { postReadProgressText } from '../lib/post-read';
import { enterToggles, ReviewDisclosure, ReviewHeading, ReviewJump, ReviewSummary, summaryGroups } from './ImportReview';
import { openImport } from './ImportDialog';
import './ImportReview.css';

/** The post types a review brings, in the order it lists them (#2132). */
const chosenTypes = (p: PostImportPreview) => (p.postTypes ?? []).filter((t) => t.chosen).map((t) => t.type);
/** `types` in the order the review lists them, so the same choice always reads the same. */
const ordered = (p: PostImportPreview, types: string[]) => (p.postTypes ?? []).map((t) => t.type).filter((t) => types.includes(t));
/** The custom fields a review brings, by meta key, in the order it lists them (#3879). */
const chosenFields = (p: PostImportPreview) => (p.customFields ?? []).filter((f) => f.chosen).map((f) => f.key);
/** `keys` in the order the review lists its custom fields. */
const orderedFields = (p: PostImportPreview, keys: string[]) => (p.customFields ?? []).map((f) => f.key).filter((k) => keys.includes(k));
/** What each kind of custom field holds, as the review names it. */
const FIELD_KINDS: Record<NonNullable<PostImportPreview['customFields']>[number]['type'], string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
  link: 'Link'
};
/** A post type as the review names it: WordPress's own posts by their name, a custom type by its key read as words. */
const typeLabel = (type: string) => (type === 'post' ? 'Posts' : type.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()));

/** The titles a reason names, in brackets after its count: "3 pages (“About”, “Contact” and “Team”): …". */
const NAMES = / \((?:“[^”]*”|\d+ untitled)(?:,? (?:and )?(?:“[^”]*”|\d+ untitled))*\)/;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What the new posts and pages bring of their SEO plugin's search settings (#1514, #2775): `posts` of `newPosts` and
 * `pages` of `newPages`.
 */
function searchSettingsSaid(posts: number, pages: number, newPosts: number, newPages: number, from = 'the export'): string {
  if (posts && pages)
    return `${plural(posts, 'post', 'posts')} and ${plural(pages, 'page', 'pages')} bring their own, from an SEO plugin on the old site`;
  if (posts) return `${plural(posts, 'post brings its', 'posts bring their')} own, from an SEO plugin on the old site`;
  if (pages) return `${plural(pages, 'page brings its', 'pages bring their')} own, from an SEO plugin on the old site`;
  return `None in ${from} for the new ${newPosts && newPages ? 'posts or pages' : newPosts ? 'posts' : 'pages'}`;
}

/** Names past this many are counted rather than listed in the summary: a large blog's tags would bury its choices. */
const TERMS_SHOWN = 8;
const someOf = (names: string[]) =>
  names.length > TERMS_SHOWN
    ? `${names.slice(0, TERMS_SHOWN).join(', ')} and ${(names.length - TERMS_SHOWN).toLocaleString()} more`
    : names.join(', ');

/** Routine posts past this many are folded behind a counted disclosure, so the posts to check stay in view. */
const ROUTINE_SHOWN = 8;

/** A post the author should read before importing: kept as a draft, given another address, or changed on the way. */
const needsCheck = (p: PostImportPreviewPost) => !!(p.draftReason || p.wantedSlug || p.notes.length);

/** The old addresses a post keeps: the one the old site gave it, or those its settings give. */
const oldOf = (p: PostImportPreviewPost) => [...(p.redirectFrom ? [p.redirectFrom] : []), ...(p.addressRedirects ?? [])];

type MenuPart = 'header' | 'footer';

/** What putting a WordPress menu in a part of the site does (#3706), or leaving it out, said before it is chosen. */
function menuNote(m: PostImportMenu, part: MenuPart | 'none'): string {
  if (part === 'none') return 'The site’s own menu stays as it is.';
  const offer = m[part];
  if ('refused' in offer) return offer.refused;
  const where = part === 'header' ? 'header menu’s' : 'footer’s';
  const said = [`Its ${plural(offer.links, 'link replaces', 'links replace')} the ${where} links.`];
  if (offer.flattened)
    said.push(
      part === 'header'
        ? `${plural(offer.flattened, 'link nested deeper shows', 'links nested deeper show')} one level up, as the header holds one level under each link.`
        : `${plural(offer.flattened, 'nested link joins', 'nested links join')} the one list.`
    );
  if (offer.shortened) said.push(`${plural(offer.shortened, 'label is', 'labels are')} shortened to fit.`);
  if (offer.ownOrder) said.push('The header menus then keep their own order, in every language, rather than following Pages.');
  return said.join(' ');
}

/** What became of the WordPress menus chosen (#3706): "The header menu is now “Main menu”." Empty when none was. */
function wpMenusSaid(r: Pick<PostImportResult, 'menus'>): string {
  const { header, footer } = r.menus ?? {};
  const said = [
    header !== undefined && `the header menu is now “${header}”`,
    footer !== undefined && `the footer links are now “${footer}”`
  ]
    .filter(Boolean)
    .join(', and ');
  return said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}.` : '';
}

function PostMeta({ p, language }: { p: PostImportPreviewPost; language?: string }) {
  return (
    <span className="import-review-meta">
      <Facts>
        {p.dateAssigned ? `Dated on import, ${formatCalendarDate(p.date, language)}` : formatCalendarDate(p.date, language)}
        {oldOf(p).length ? `${p.route} (was ${oldOf(p).join(', ')})` : p.route}
        {p.pictures ? plural(p.pictures, 'picture', 'pictures') : ''}
      </Facts>
    </span>
  );
}

const terms = (p: PostImportPreviewPost) => [...p.categories, ...p.tags.map((t) => `#${t}`)];

/** A post with something to read: its title and state, then each change on the way in, at reading size. */
function PostRow({ p, language }: { p: PostImportPreviewPost; language?: string }) {
  const filed = terms(p);
  const changes = [
    p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '',
    p.wantedSlug ? `Its address “${p.wantedSlug}” is taken, so it gets a numbered one.` : '',
    ...p.notes
  ];
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
      </div>
      <PostMeta p={p} language={language} />
      <ul className="post-import-notes">
        {changes.filter(Boolean).map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
      {filed.length > 0 && <p className="import-review-filed">Filed under {filed.join(', ')}</p>}
    </li>
  );
}

/**
 * A post that comes in as it is: one line, its title and state, then its date and new address. With `full`, the line
 * wraps to show everything a post to check shows: its whole address, its old one, its pictures and its terms.
 */
function PlainPostRow({ p, language, full }: { p: PostImportPreviewPost; language?: string; full: boolean }) {
  const filed = terms(p);
  return (
    <li className={`post-import-line${p.draft ? ' draft' : ''}${full ? ' full' : ''}`} data-testid="post-import-row">
      <span className="post-import-line-title">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
      </span>
      {full ? (
        <span className="post-import-line-more">
          <PostMeta p={p} language={language} />
          {filed.length > 0 && <span className="import-review-filed">Filed under {filed.join(', ')}</span>}
        </span>
      ) : (
        <span className="import-review-meta">
          {/* One line cut short at its end: the address in its own type, a comma only a screen reader hears. */}
          {p.dateAssigned ? `Dated on import, ${formatCalendarDate(p.date, language)}` : formatCalendarDate(p.date, language)}
          <span className="sr-only">,</span> <span className="mono">{p.route}</span>
        </span>
      )}
    </li>
  );
}

/** Routine posts this few are shown with their details, with no switch for so short a list. */
const FULL_UNDER = 4;

/**
 * The posts that come in as they are, one line each, with one switch that shows every line's details: offered when a
 * line has more to show (an old address, pictures, terms) or an address too long to show whole on one line.
 */
function PlainPosts({ posts, language }: { posts: PostImportPreviewPost[]; language?: string }) {
  const [on, setOn] = useState(false);
  const short = posts.length < FULL_UNDER;
  const more = posts.some((p) => oldOf(p).length || p.pictures || p.categories.length || p.tags.length || p.route.length > 48);
  const full = short || on;
  return (
    <>
      {more && !short && (
        <label className="post-import-details">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => setOn(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => setOn(!on))}
          />{' '}
          Show old addresses, pictures, categories and tags
        </label>
      )}
      <ul className={`post-import-lines${more ? '' : ' wrap'}`}>
        {posts.map((p, i) => (
          <PlainPostRow key={i} p={p} language={language} full={full} />
        ))}
      </ul>
    </>
  );
}

/** The posts and pages made, in a few words: "3 posts", "3 posts and 2 pages", "2 pages". */
const madeLabel = (made: number, pages: number) =>
  [made || !pages ? plural(made, 'post', 'posts') : '', pages ? plural(pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');

/** The posts and pages updated, in a few words: "2 posts", "2 posts and a page" (#2276). */
const updatedNames = (updated: number, pages: number) =>
  [updated ? plural(updated, 'post', 'posts') : '', pages ? plural(pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');

/**
 * What importing does, in a few words: "Import 3 posts", "Update 2 posts", "Import 3 posts and update 2", "Import 3 posts
 * and 2 pages", "Import 2 pages, and update 2 posts", "Update 2 posts and a page".
 */
/** What each of the old site's settings is called in the review (#3705). */
const SETTING_LABELS: Record<PostImportSettingKey, string> = {
  name: 'Site name',
  tagline: 'Tagline',
  language: 'Language',
  icon: 'Site icon',
  logo: 'Logo'
};
/** The settings an import fills in, as a phrase: "Site name, tagline and site icon". */
const settingsSaid = (labels: string[]) => {
  const said = labels.map((l, i) => (i ? l.charAt(0).toLowerCase() + l.slice(1) : l));
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : said.join('');
};
const isPicture = (key: PostImportSettingKey) => key === 'icon' || key === 'logo';
/** A setting's value as the review shows it: text in quotes, a language or a picture's file as it is. */
const settingShown = (key: PostImportSettingKey, value: string) => (key === 'name' || key === 'tagline' ? `“${value}”` : value);

/** What a setting's choice says of it, beside its box: what the project has now, or why it can't come as it is. */
function settingNote(x: PostImportSetting, offered: boolean): string {
  if (x.same) return 'The project has this already.';
  if (x.problem && isPicture(x.key)) return `It was not found: ${x.problem}.${offered ? ' Download it below to bring it.' : ''}`;
  if (x.problem) return `It can’t come: ${x.problem}`;
  const now = x.now ? settingShown(x.key, x.now) : 'none';
  return `${x.key === 'icon' ? 'It becomes the favicon. ' : x.key === 'logo' ? 'It becomes the publisher’s logo. ' : ''}Now: ${now}.`;
}

function importLabel(made: number, updated: number, pages = 0, updatedPages = 0): string {
  const make = made || pages ? `Import ${madeLabel(made, pages)}` : '';
  if (!updated && !updatedPages) return make;
  if (!make) return `Update ${updatedNames(updated, updatedPages)}`;
  return pages || updatedPages
    ? `${make}, and update ${updatedNames(updated, updatedPages)}`
    : `${make} and update ${updated.toLocaleString()}`;
}

/** What an import did, for its notice: "Imported 3 posts.", "Updated 2 posts.", "Imported 3 posts and updated 2.", "Imported 3 posts and 2 pages." */
function importedLabel(made: number, updated: number, pages = 0, updatedPages = 0): string {
  const make = made || pages || (!updated && !updatedPages) ? `Imported ${madeLabel(made, pages)}` : '';
  if (!updated && !updatedPages) return `${make}.`;
  if (!make) return `Updated ${updatedNames(updated, updatedPages)}.`;
  return pages || updatedPages
    ? `${make}, and updated ${updatedNames(updated, updatedPages)}.`
    : `${make} and updated ${updated.toLocaleString()}.`;
}

/** A page the author should read before importing: kept as a draft, its old address lost, or changed on the way. */
const pageNeedsCheck = (p: PostImportPreviewPage) => !!(p.draftReason || p.lostAddress || p.notes.length);

/** A page's new address, and the old one it keeps working when that is another. */
const pageMeta = (p: PostImportPreviewPage) => (p.redirectFrom ? `${p.route} (was ${p.redirectFrom})` : p.route);

/** A page with something to read: its title and state, its address, then each change on the way in. */
function PageRow({ p }: { p: PostImportPreviewPage }) {
  const changes = [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes];
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-page-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
      </div>
      <span className="import-review-meta">{pageMeta(p)}</span>
      <ul className="post-import-notes">
        {changes.filter(Boolean).map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </li>
  );
}

/** Pages that come in as they are, or are already here: one line each, their title, state and address. */
function PlainPages({ pages }: { pages: PostImportPreviewPage[] }) {
  return (
    <ul className="post-import-lines">
      {pages.map((p, i) => (
        <li key={i} className={`post-import-line${p.draft ? ' draft' : ''} full`} data-testid="post-import-page-row">
          <span className="post-import-line-title">
            <b>{p.title}</b>
            {p.draft && <span className="badge">Draft</span>}
          </span>
          {/* Its whole address and the one it had, wrapping rather than cut short. */}
          <span className="post-import-line-more">
            <span className="import-review-meta">{pageMeta(p)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Old-site addresses this few are listed open; more fold behind their count. */
const OLD_LINKS_SHOWN = 5;

/**
 * The old site's addresses the posts still link to, each once with how many posts link to it: they keep going to the
 * old site, which the new site may replace at the same address. One kept working says where it now sends visitors.
 */
function OldSiteLinks({ links, site }: { links: PostImportPreview['oldSiteLinks']; site?: string }) {
  // Named as the posts, the pages, or both, as they are the ones that link.
  const kinds =
    [links.some((l) => l.posts) ? 'posts' : '', links.some((l) => l.pages) ? 'pages' : ''].filter(Boolean).join(' and ') || 'posts';
  const label = `The ${kinds} link to ${plural(links.length, 'address', 'addresses')} of the old site`;
  const list = (
    <>
      <p className="import-review-what">
        The links are kept as they are. If this site is published at {site ?? 'the old site’s address'} without a page at one of them, that
        link shows Page not found, and Project health lists it.
      </p>
      <ul className="import-names single" data-testid="post-import-old-links">
        {links.map((l) => (
          <li key={l.url}>
            <b>{l.url}</b>, linked from{' '}
            {[l.posts ? plural(l.posts, 'post', 'posts') : '', l.pages ? plural(l.pages, 'page', 'pages') : '']
              .filter(Boolean)
              .join(' and ')}
            {l.to
              ? l.pending
                ? `, and sends visitors to ${l.to} once ${l.post ? 'that post' : `a post ${/\/tag\/[^/]+\/$/.test(l.to) ? 'with that tag' : /\/author\/[^/]+\/$/.test(l.to) ? 'crediting that author' : 'filed under that category'}`} is published`
                : `, kept working: it sends visitors to ${l.to}`
              : ''}
          </li>
        ))}
      </ul>
    </>
  );
  return links.length <= OLD_LINKS_SHOWN ? (
    <section className="import-review-group" aria-labelledby="post-import-old-links">
      <ReviewHeading id="post-import-old-links">{label}</ReviewHeading>
      {list}
    </section>
  ) : (
    <ReviewDisclosure className="import-review-group" summary={label}>
      {list}
    </ReviewDisclosure>
  );
}

/** The old archive addresses that can't keep working, by why: every one of a collection without archives has one reason. */
function lostByReason(lost: PostImportPreview['archiveRedirects']['lost']): Array<{ reason: string; froms: string[] }> {
  const out = new Map<string, string[]>();
  for (const l of lost) out.set(l.reason, [...(out.get(l.reason) ?? []), l.from]);
  return [...out].map(([reason, froms]) => ({ reason, froms }));
}

/** A few addresses by name, the rest counted ("/a/, /b/, /c/ and 4 more"). */
const LOST_NAMED = 3;
const listed = (froms: string[]) =>
  froms.length <= LOST_NAMED + 1
    ? froms.join(', ')
    : `${froms.slice(0, LOST_NAMED).join(', ')} and ${(froms.length - LOST_NAMED).toLocaleString()} more`;

/** What a website's import keeps in Assets beside its pages (#4562), as the review says it. */
function siteKept(files: NonNullable<PostImportPreview['siteFiles']>): string {
  const sheets = files.stylesheets.length;
  const uses = [
    files.fonts ? plural(files.fonts, 'font', 'fonts') : '',
    files.pictures ? plural(files.pictures, 'picture', 'pictures') : ''
  ]
    .filter(Boolean)
    .join(' and ');
  const kept = sheets
    ? `${plural(sheets, 'stylesheet', 'stylesheets')} (${files.stylesheets.slice(0, 3).join(', ')}${sheets > 3 ? ` and ${(sheets - 3).toLocaleString()} more` : ''}), together in “Website stylesheets.zip”. The pages take the theme’s design, so ${sheets === 1 ? 'it isn’t' : 'they aren’t'} applied.`
    : '';
  return [kept, uses ? `The ${uses} ${sheets === 1 ? 'it uses' : 'they use'}, each on its own.` : ''].filter(Boolean).join(' ');
}

/**
 * "From export.xml (https://riverside.example)" names a file; a folder, a database dump (#3701) and a published web
 * page (#5395) are named as one.
 */
const sourceOf = (p: PostImportPreview) =>
  `${p.kind === 'markdown' || p.kind === 'static-site' ? `The folder “${p.source}”` : p.kind === 'web-page' ? `The page “${p.source}”` : p.dump ? `The database dump “${p.source}”` : p.source}${p.site ? ` (${p.site})` : ''}`;

/**
 * What importing the chosen posts would do, before anything changes: the facts first (where they go, how many are
 * published and drafts, pictures found and missing, old addresses kept), then what stops it when anything does, then
 * every post, those with something to check before those that come in as they are. Importing makes one change the
 * author can undo; any other way out imports nothing. When some pictures could not be added, the dialog stays to list
 * each one, over the first imported post.
 */
export function PostImportReviewModal({
  preview: first,
  opening,
  target
}: {
  preview: PostImportPreview;
  opening: string;
  target?: ContentImportTarget;
}) {
  // The review shown: the first, or one read again with other post types chosen (#2132).
  const [preview, setPreview] = useState(first);
  const [busy, setBusy] = useState(false);
  // The post types ticked, which the review shown brings once it is read again with them.
  const [types, setTypes] = useState(() => chosenTypes(first));
  // The custom fields ticked (#3879), which the review brings once it is read again with them.
  const [fields, setFields] = useState(() => chosenFields(first));
  const [reading, setReading] = useState(false);
  // Read again for the ticked post types, rather than for a page choice or a download: only then does Post types say so.
  const [readingTypes, setReadingTypes] = useState(false);
  // Downloading the missing pictures from the old site, which the author asked for (#2131).
  const [downloading, setDownloading] = useState(false);
  // How far reading it again has got (#3691): null before the reader first reports, and once it has read.
  const [readProgress, setReadProgress] = useState<PostReadProgress | null>(null);
  const [readDone, setReadDone] = useState(false);
  // The read again being followed, let go of once it answers or the dialog goes.
  const following = useRef<(() => void) | null>(null);
  useEffect(() => () => following.current?.(), []);
  /** Follow the read again of review `id`, from before it is asked for, so its first report is never missed. */
  const follow = (id: string) => {
    following.current?.();
    setReadProgress(null);
    setReadDone(false);
    const off = api.on('posts:readProgress', (e: PostReadProgressEvent) => {
      if (e.requestId !== id) return;
      setReadProgress(e.progress);
      setReadDone(!e.progress);
    });
    following.current = () => {
      off();
      following.current = null;
    };
  };
  const typesChanged = types.join('\n') !== chosenTypes(preview).join('\n');
  const fieldsChanged = fields.join('\n') !== chosenFields(preview).join('\n');
  // Either waits for Update review.
  const choiceChanged = typesChanged || fieldsChanged;
  // The latest review this dialog holds, for a read that comes back after it closed.
  const shown = useRef(preview.id);
  shown.current = preview.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const typesRef = useRef<HTMLSpanElement>(null);
  const fieldsRef = useRef<HTMLSpanElement>(null);
  const frontRef = useRef<HTMLSpanElement>(null);
  const startersRef = useRef<HTMLDivElement>(null);
  // Read again, the control that had focus is gone or was disabled: focus goes back to the choice made, once it can take
  // it. A starter page's choice is named by its page's key (#3097).
  const refocus = useRef<'types' | 'front' | 'download' | `starter:${string}` | `settings:${string}` | null>(null);
  const settingsRef = useRef<HTMLSpanElement>(null);
  const typesApplyRef = useRef<HTMLButtonElement>(null);
  // Update review was for the custom fields alone: focus goes back to them, not the post types.
  const fieldsApplied = useRef(false);
  // Where each page of its own came in, by its old address: kept when a choice puts it at that address instead, so
  // the way back still says what it costs.
  const landed = useRef(new Map<string, string>());
  // Where the old front page went in the last review that showed it: kept while one shows none (homeChoice).
  const lastHomeChoice = useRef<PostImportIntoHome>(false);
  const downloadRef = useRef<HTMLButtonElement>(null);
  // Downloaded, the button that had focus is gone: focus goes to what came of it.
  const downloadedRef = useRef<HTMLElement | null>(null);
  const refocusDownload = useRef(false);
  useEffect(() => {
    if (!refocusDownload.current || reading) return;
    refocusDownload.current = false;
    downloadedRef.current?.focus();
  }, [preview.id, reading]);
  useEffect(() => {
    if (!refocus.current || reading) return;
    const was = refocus.current;
    refocus.current = null;
    // Moved on meanwhile (to Cancel, say): focus stays where the author put it. Still on the choice that was read for,
    // it goes to the option that stands, which a failed read leaves as it was.
    const at = document.activeElement as HTMLElement | null;
    const own =
      was === 'front'
        ? frontRef.current
        : was.startsWith('starter:')
          ? startersRef.current
          : was.startsWith('settings:')
            ? settingsRef.current
            : was === 'download'
              ? downloadRef.current
              : typesRef.current;
    if (
      at &&
      at !== document.body &&
      !(at as HTMLInputElement).disabled &&
      !own?.contains(at) &&
      !(was === 'types' && fieldsRef.current?.contains(at)) &&
      at !== typesApplyRef.current
    )
      return;
    if (was === 'front') return frontRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    // Not read again: focus goes back to the button pressed, which stays.
    if (was === 'download') return downloadRef.current?.focus();
    if (was === 'types' && typesApplyRef.current && !typesApplyRef.current.disabled) return typesApplyRef.current.focus();
    // A setting's box, by its key (#3705), or the first box left.
    if (was.startsWith('settings:')) {
      const key = was.slice('settings:'.length);
      const boxes = settingsRef.current;
      return (
        [...(boxes?.querySelectorAll<HTMLInputElement>('input[data-setting]') ?? [])].find(
          (b) => b.dataset.setting === key && !b.disabled
        ) ?? boxes?.querySelector<HTMLInputElement>('input:enabled')
      )?.focus();
    }
    if (was.startsWith('starter:')) {
      const key = was.slice('starter:'.length);
      const group = [...(startersRef.current?.querySelectorAll<HTMLElement>('[data-starter-key]') ?? [])].find(
        (g) => g.dataset.starterKey === key
      );
      // Its choice gone from the new review, focus goes to the first choice that is left.
      return (group ?? startersRef.current)?.querySelector<HTMLInputElement>('input:checked')?.focus();
    }
    const boxes = (fieldsApplied.current ? fieldsRef.current : typesRef.current) ?? fieldsRef.current ?? typesRef.current;
    (boxes?.querySelector<HTMLInputElement>('input:checked:enabled') ?? boxes?.querySelector<HTMLInputElement>('input:enabled'))?.focus();
  }, [preview.id, reading]);
  const [done, setDone] = useState<PostImportResult | null>(null);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  useEffect(() => {
    if (copied !== 'yes') return;
    const t = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(t);
  }, [copied]);
  const [own] = useState(() => getState().modal);
  const resultRef = useRef<HTMLParagraphElement>(null);
  // Places opened from the result (#3779), counted: the latest is the author's choice, and neither the first post
  // opening late nor an earlier choice still saving the writer takes them away from it.
  const chose = useRef(0);
  // Posts imported before are skipped unless the author chooses to update them from the source (#1519).
  const [existing, setExisting] = useState<PostImportExisting>('skip');
  // The Import button that had focus is gone once the result shows: focus goes to what the result says.
  useEffect(() => {
    if (done) resultRef.current?.focus();
  }, [done]);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const language = useStore((s) => s.snapshot?.state.site.language);
  // A blog the import makes is offered its link in the header menu and the footer's links, as the blog's starter card
  // is: ticked, while either has room at its top level, where the link goes (#1882, #1931).
  const toHeader = useStore((s) => !!s.snapshot && indexMenuOffer(s.snapshot.state).header);
  const toFooter = useStore((s) => !!s.snapshot && indexMenuOffer(s.snapshot.state).footer);
  const [toMenu, setToMenu] = useState(true);
  // The colors and fonts a website's stylesheets declare (#5513): offered, and applied only when ticked. A tick is for the
  // rows it was made on: a review read again with others offers them unticked, and Content mode leaves the design alone.
  const inContentMode = useStore((s) => contentMode(s.snapshot));
  const stylesKey = JSON.stringify(preview.brandTokens ?? []);
  const [stylesTicked, setStylesTicked] = useState('');
  const offersStyles = !!preview.brandTokens?.length && !inContentMode;
  const toStyles = offersStyles && stylesTicked === stylesKey;
  const setToStyles = (on: boolean) => setStylesTicked(on ? stylesKey : '');
  // A tick is forgotten when its rows go: they coming back later are not agreed to.
  useEffect(() => {
    if (stylesTicked && stylesTicked !== stylesKey) setStylesTicked('');
  }, [stylesKey, stylesTicked]);
  // The old site's menus (#3706), each put in place of the header's or footer's links, or left out: the part its theme
  // location suggests until the author chooses, while it can go there. One menu goes in each part.
  const [menuChoice, setMenuChoice] = useState<Record<string, MenuPart | 'none'>>({});
  // Focus goes back to what asked for Import (#3695), handed over from the dialog this one took the place of.
  const close = () => {
    if (getState().modal === own) setState({ modal: null });
  };
  const cancel = () => {
    // Reading again is no reason to stay: the review goes, and the one read for it is canceled when it comes.
    if (busy) return;
    if (!done) void api.project.cancelPostImport(preview.id);
    close();
  };
  // The project it was made for has closed: the review goes with it.
  useEffect(() => {
    if (workspaceKey !== opening && !busy) {
      if (!done) void api.project.cancelPostImport(preview.id);
      close();
    }
  });
  const updating = existing === 'update' && preview.update ? preview.update : null;
  // A post or page already here shows as the chosen way leaves it: as it is now, or as updating it makes it (#2276).
  const asChosen = <T extends { draft: boolean; draftHere?: boolean; unread?: boolean; kept?: boolean }>(p: T): T =>
    !updating || p.unread || p.kept ? { ...p, draft: p.draftHere ?? p.draft } : p;
  const fresh = preview.posts.filter((p) => !p.existing);
  // Skipped, one already here takes none of the old addresses its settings give since.
  const already = preview.posts
    .filter((p) => p.existing)
    .map((p) => asChosen(updating && !p.unread ? p : { ...p, addressRedirects: undefined }));
  // A WordPress export's pages (#1847): those imported before are skipped or updated with the posts (#2276).
  const newPages = preview.pages.filter((p) => !p.existing);
  const pagesHere = preview.pages.filter((p) => p.existing).map(asChosen);
  const pageDrafts = newPages.filter((p) => p.draft).length;
  const withPosts = preview.posts.length > 0;
  // What the chosen way of importing brings: the new posts, and the posts already here when they are updated.
  const chosen = updating ?? preview;
  const menus = chosen.menus ?? [];
  const canGo = (m: PostImportMenu, part: MenuPart) => !('refused' in m[part]);
  // Each part holds one menu: the one chosen for it, else the one its theme location suggests, if that part can take it.
  const placed = new Map<string, MenuPart>();
  const taken = new Set<MenuPart>();
  for (const explicit of [true, false])
    for (const m of menus) {
      const want = explicit ? menuChoice[m.id] : menuChoice[m.id] === undefined ? m.suggested : undefined;
      if (!want || want === 'none' || placed.has(m.id) || taken.has(want) || !canGo(m, want)) continue;
      placed.set(m.id, want);
      taken.add(want);
    }
  const menuPart = (m: PostImportMenu): MenuPart | 'none' => placed.get(m.id) ?? 'none';
  const headerMenu = menus.find((m) => menuPart(m) === 'header');
  const footerMenu = menus.find((m) => menuPart(m) === 'footer');
  // A menu chosen for a part takes the place of the one there before, which is then left out.
  const chooseMenu = (m: PostImportMenu, part: MenuPart | 'none') =>
    setMenuChoice((was) => {
      // Every other menu placed there, or chosen for it before (on the other way of importing, say), is left out.
      const others =
        part === 'none'
          ? []
          : [...menus.filter((o) => menuPart(o) === part).map((o) => o.id), ...Object.keys(was).filter((id) => was[id] === part)];
      return { ...was, ...Object.fromEntries(others.filter((id) => id !== m.id).map((id) => [id, 'none'])), [m.id]: part };
    });
  // The new blog's link goes only in a part no menu replaces: a chosen menu supersedes it there.
  const offer = { header: toHeader && !headerMenu, footer: toFooter && !footerMenu };
  const offersMenu = preview.collection.create && (offer.header || offer.footer);
  // The posts' old addresses: the new posts' own, and those updating the posts already here adds.
  const postAddresses = {
    kept: preview.redirects + (updating?.addresses.kept ?? 0),
    pending: preview.redirectsPending + (updating?.addresses.pending ?? 0),
    lost: (preview.redirectsLost ?? 0) + (updating?.addresses.lost ?? 0)
  };
  const n = fresh.length;
  const updates = updating?.posts ?? 0;
  const pageUpdates = updating?.pages ?? 0;
  const drafts = fresh.filter((p) => p.draft).length;
  // Kept as drafts here for a reason, each said in its row: from WordPress, only those published on the old site (#3646).
  const heldBack = fresh.filter((p) => p.draft && (preview.kind === 'wordpress' ? p.wasLive : p.draftReason)).length;
  const problems = chosen.problems;
  const blocked = problems.length > 0;
  // The old site's settings (#3705): those that change something, and pictures chosen that come once downloaded.
  const settingRows = preview.settings ?? [];
  const settingsReady = settingRows.filter((x) => x.chosen && !x.same && !x.problem);
  const settingsWaiting = settingRows.some((x) => x.chosen && !x.same && x.problem && isPicture(x.key));
  // The collection's newest posts go on Home, as the old site's front page showed its latest posts.
  const homePosts = !!preview.frontPage?.posts && preview.frontPage.into;
  // Settings alone: nothing of the posts and pages comes, and the import is named for them.
  const settingsOnly = !n && !updates && !pageUpdates && !newPages.length && (settingsReady.length > 0 || homePosts);
  // Every post and page is already here, and the posts are skipped, with no setting or menu to bring (#3706): importing
  // would do nothing.
  const nothing =
    !blocked && !n && !updates && !pageUpdates && !newPages.length && !settingsOnly && !headerMenu && !footerMenu && !toStyles;
  // With nothing else to bring, Import brings the settings, or else the menus chosen.
  const confirmLabel =
    importLabel(n, updates, newPages.length, pageUpdates) ||
    (settingsOnly
      ? 'Import site settings'
      : toStyles && !headerMenu && !footerMenu
        ? 'Apply the site’s colors and fonts'
        : headerMenu && footerMenu && headerMenu !== footerMenu
          ? 'Import the WordPress menus'
          : 'Import the WordPress menu');
  // Only what is already here is updated: Import says it updates.
  const updatesOnly = !n && !newPages.length && !settingsOnly && !!(updates || pageUpdates);
  // A few missing pictures are listed open, since each is a loss to check; many fold behind their count.
  const missing = chosen.missing.filter((m) => !m.file);
  // The files the posts link to that are not imported (#3876): their links go to the old site's addresses.
  const filesLeft = chosen.missing.filter((m) => m.file);
  // The rows are the places a picture goes; every total counts each picture once (#3647).
  const lostCount = chosen.missingCount;
  const fileLostCount = chosen.missingFileCount ?? 0;
  // Missing pictures the old site may still have, offered to download only when the author asks (#2131), and files.
  const offered = chosen.downloads?.offered ?? 0;
  const offeredFiles = chosen.downloads?.files ?? 0;
  /** What `k` of those offered are: pictures, files, or both. */
  const offeredWhat = (k: number) =>
    !offeredFiles
      ? plural(k, 'picture', 'pictures')
      : offeredFiles === offered
        ? plural(k, 'file', 'files')
        : `${k.toLocaleString()} pictures and files`;
  const dlNoun: [string, string] = offeredFiles || filesLeft.length ? ['file', 'files'] : ['picture', 'pictures'];
  const hosts = chosen.downloads?.hosts ?? [];
  const downloaded = chosen.downloads?.downloaded ?? 0;
  const downloadFailed = chosen.downloads?.failed ?? 0;
  const missingList = (
    <ul className="import-names single">
      {missing.map((m, i) => (
        <li key={i}>
          {m.ref.split('/').pop() || m.ref} in <b>{m.post}</b>: {m.problem}.<span className="import-review-ref">{m.ref}</span>
        </li>
      ))}
    </ul>
  );
  const fileList = (
    <ul className="import-names single">
      {filesLeft.map((m, i) => (
        <li key={i}>
          {m.ref.split(/[?#]/)[0].split('/').pop() || m.ref} in <b>{m.post}</b>: {m.problem}.
          <span className="import-review-ref">{m.ref}</span>
        </li>
      ))}
    </ul>
  );
  // Where the old front page goes as this review has it (#2155, #5311): a page of its own, below Home's sections, or in
  // their place. A review of the old site's settings alone (#3705) shows no front page, and keeps the choice made before.
  const homeChoice: PostImportIntoHome = preview.frontPage
    ? preview.frontPage.into
      ? preview.frontPage.replace
        ? 'replace'
        : true
      : false
    : lastHomeChoice.current;
  if (preview.frontPage) lastHomeChoice.current = homeChoice;
  /**
   * Update the review with the post types ticked, and the old front page on Home or not, from what was read of the
   * export (#3699): its review takes this one's place, or this one stays. With `download`, the missing pictures this review offers for that way of importing
   * are downloaded first (#2131). `from` is the choice focus goes back to.
   */
  const reread = async ({
    download,
    intoHome = homeChoice,
    replaceStarter = (preview.starterPages ?? []).filter((p) => p.into).map((p) => p.key),
    settings = settingRows.filter((x) => x.chosen).map((x) => x.key),
    content = preview.content !== false,
    from = 'types'
  }: {
    download?: PostImportExisting;
    intoHome?: PostImportIntoHome;
    replaceStarter?: string[];
    settings?: PostImportSettingKey[];
    content?: boolean;
    from?: 'types' | 'front' | `starter:${string}` | `settings:${string}`;
  } = {}) => {
    follow(preview.id);
    setReading(true);
    setReadingTypes(!download && from === 'types');
    if (download) setDownloading(true);
    // Only Update review applies the ticked post types: any other read again keeps this review's, and the ticks wait.
    const asked = !download && from === 'types' ? types : chosenTypes(preview);
    const pending = !download && from !== 'types' && typesChanged ? types : null;
    // The ticked custom fields go with Update review alone, sent only when they changed; any other read keeps the
    // review's (#3879), and the ticks wait.
    const sendFields = !download && from === 'types' && fieldsChanged;
    const pendingFields = !download && from !== 'types' && fieldsChanged ? fields : null;
    fieldsApplied.current = sendFields && !typesChanged;
    let r: PostImportReviewResult;
    try {
      // The starter pages chosen to be replaced (#3097) stay chosen through every read again.
      const replacing = replaceStarter.length > 0;
      // A review of the old site's settings (#3705) says every choice, those of its settings too.
      r = preview.settings
        ? await api.project.refreshPostImport(
            preview.id,
            opening,
            download ? chosenTypes(preview) : asked,
            download,
            intoHome,
            replaceStarter,
            sendFields ? fields : undefined,
            { settings, content }
          )
        : sendFields
          ? await api.project.refreshPostImport(preview.id, opening, asked, undefined, intoHome, replaceStarter, fields)
          : download
            ? replacing
              ? await api.project.refreshPostImport(preview.id, opening, chosenTypes(preview), download, intoHome, replaceStarter)
              : await api.project.refreshPostImport(preview.id, opening, chosenTypes(preview), download, ...(intoHome ? [intoHome] : []))
            : replacing
              ? await api.project.refreshPostImport(preview.id, opening, asked, undefined, intoHome, replaceStarter)
              : intoHome
                ? await api.project.refreshPostImport(preview.id, opening, asked, undefined, intoHome)
                : await api.project.refreshPostImport(preview.id, opening, asked);
    } catch {
      r = {
        ok: false,
        message: download ? 'The pictures could not be downloaded. Try again.' : 'The review could not be updated. Try again.'
      };
    } finally {
      following.current?.();
      setReading(false);
      setReadingTypes(false);
      setDownloading(false);
    }
    // Closed meanwhile: the new review is no one's.
    if (!mounted.current || getState().modal !== own || getState().snapshot?.workspaceKey !== opening || shown.current !== preview.id) {
      if (r.ok) void api.project.cancelPostImport(r.preview.id);
      return;
    }
    if (!r.ok) {
      // The choice or button was disabled while the export was read: focus goes back to it, as it stands.
      refocus.current = download ? 'download' : from;
      return void (r.message && toast(r.message, 'error'));
    }
    setPreview(r.preview);
    setTypes(pending ? ordered(r.preview, pending) : chosenTypes(r.preview));
    setFields(pendingFields ? orderedFields(r.preview, pendingFields) : chosenFields(r.preview));
    // The choice made for what is already here stands, while the new review still offers it.
    setExisting((was) => (was === 'update' && r.preview.update ? 'update' : 'skip'));
    if (download) refocusDownload.current = true;
    else refocus.current = from;
  };
  const run = async () => {
    setBusy(true);
    let r: PostImportResult;
    try {
      // The menus chosen go with it; with none, nothing is said of menus.
      const withStyles = toStyles;
      const withMenus =
        headerMenu || footerMenu || withStyles
          ? [
              {
                ...(headerMenu || footerMenu
                  ? { menus: { ...(headerMenu ? { header: headerMenu.id } : {}), ...(footerMenu ? { footer: footerMenu.id } : {}) } }
                  : {}),
                ...(withStyles ? { brandTokens: true } : {})
              }
            ]
          : [];
      r = await api.project.commitPostImport(preview.id, opening, offersMenu && toMenu, existing, ...withMenus);
    } catch {
      r = { ok: false, message: `The ${withPosts || !preview.pages.length ? 'posts' : 'pages'} could not be imported. Try again.` };
    } finally {
      setBusy(false);
    }
    if (getState().snapshot?.workspaceKey !== opening) return close();
    if (!r.ok) {
      close();
      // The review is used up by trying: the way back in is Import again, where it was opened, offered beside the reason.
      const again = {
        label: 'Import…',
        run: () => void openImport(target ?? { collectionId: preview.collection.create ? null : preview.collection.id }, opening),
        opening
      };
      return toast(r.message ?? 'The posts were not imported.', 'error', again);
    }
    // Pictures that could not be added are each listed in the dialog, which stays over the first post; otherwise the
    // dialog goes and a notice says the import is done, with its Undo.
    // So do pictures that could not be downloaded from the old site (#2131): the result lists each, with why.
    const notDownloaded = downloadFailed > 0;
    // So does an import that brought somewhere to go next (#3779): its pages, the posts and pages that show without a
    // picture, and the redirects it kept, each opened from the result.
    const goesOn = !!(
      r.pages?.length ||
      r.pictureIssues?.length ||
      r.redirects ||
      r.siteFiles ||
      ((preview.kind === 'static-site' || preview.kind === 'web-page') && preview.skipped.length)
    );
    const stays = !!r.notes?.length || notDownloaded || goesOn;
    if (stays) setDone(r);
    else close();
    // The first imported post opens in the writer, but never over a post whose text could not be saved: that one stays,
    // with what to do about it above its text.
    if (r.firstEntryId && (await flushOpenPost()) && getState().snapshot?.workspaceKey === opening && !chose.current)
      setState({ post: { collectionId: preview.collection.id, entryId: r.firstEntryId }, postView: 'write', postReveal: null });
    const leftOut = lostCount ? `${plural(lostCount, 'picture was', 'pictures were')} left out, as the review said.` : '';
    // Settings alone (#3705) say so, and so does an import of them that changed nothing; menus alone (#3706) say only
    // what became of them.
    const broughtAny = !!((r.imported ?? n) || r.updated || (r.importedPages ?? newPages.length) || (r.updatedPages ?? pageUpdates));
    const said = settingsOnly
      ? r.entryId
        ? 'Imported the old site’s settings.'
        : r.menus
          ? ''
          : 'Nothing was imported: the project has these settings already.'
      : !broughtAny && toStyles && !r.menus
        ? 'Applied the colors and fonts the site’s stylesheets declare.'
        : broughtAny || !r.menus
          ? importedLabel(r.imported ?? n, r.updated ?? 0, r.importedPages ?? newPages.length, r.updatedPages ?? pageUpdates)
          : '';
    if (!stays)
      toast(
        [said, leftOut, wpMenusSaid(r), indexMenuSaid(r, offer)].filter(Boolean).join(' '),
        'info',
        r.entryId && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: opening }) : undefined
      );
  };

  if (done) {
    const undo =
      done.entryId && done.revision !== undefined
        ? undoAction({ entryId: done.entryId, revision: done.revision, workspaceKey: opening })
        : undefined;
    const notes = (done.notes ?? []).filter((note) => !note.linked);
    // The files the posts link to that did not come through (#3876), as the review left them out or the library refused them.
    const linkedLost = [
      ...filesLeft.map((m) => ({ file: m.ref.split(/[?#]/)[0].split('/').pop() || m.ref, posts: [m.post], reason: m.problem })),
      ...(done.notes ?? []).filter((note) => note.linked)
    ];
    // Said of posts, or of posts and pages, as the import brought them.
    const withPagesDone = (done.importedPages ?? newPages.length) + (done.updatedPages ?? pageUpdates) > 0;
    // Only updated, nothing new: it is an update, undone as one.
    const noun = !(done.imported ?? n) && !(done.importedPages ?? newPages.length) ? 'update' : 'import';
    // Pictures not where the import's pictures are are missing; the rest the review left out for a reason it gave (#2243).
    const allMissing = missing.every((m) => m.notFound);
    // The posts and pages the pictures belong in, each counted once.
    const affected = new Set([...notes.flatMap((note) => note.posts), ...missing.map((m) => m.post)]).size;
    const without = (k: number) =>
      k <= 1
        ? `${itsHome} shows without ${notes.length + lostCount === 1 ? 'it' : 'them'}`
        : `${plural(k, withPagesDone ? 'post or page' : 'post', withPagesDone ? 'posts and pages' : 'posts')} show without ${notes.length + lostCount === 1 ? 'it' : 'them'}`;
    const dlSaid = downloadFailed
      ? `, ${downloadFailed === lostCount ? (downloadFailed === 1 ? 'as it' : 'as they') : `${downloadFailed.toLocaleString()} because ${downloadFailed === 1 ? 'it' : 'they'}`} could not be downloaded from the old site`
      : '';
    const itsHome = withPagesDone ? 'its post or page' : 'its post';
    const menuSaid = [
      wpMenusSaid(done),
      done.addedToNavigation !== undefined || done.addedToFooter !== undefined ? indexMenuSaid(done, offer) : ''
    ]
      .filter(Boolean)
      .join(' ');
    // Pictures that did not come through, or none: an import with only places to go says it is done, plainly.
    const pictureLoss = notes.length > 0 || missing.length > 0;
    const donePages = done.pages ?? [];
    const pictureless = done.pictureIssues ?? [];
    const lacking = new Set(pictureless.filter((d) => d.kind === 'page').map((d) => d.id));
    const postsLacking = pictureless.filter((d) => d.kind === 'post');
    const redirectCount = done.redirects ?? 0;
    // A website's own files that came into Assets or could not, and what its import left out (#4562).
    const siteAdded = done.siteFiles?.added ?? [];
    const siteFailed = done.siteFiles?.failed ?? [];
    const siteLeft = preview.kind === 'static-site' || preview.kind === 'web-page' ? preview.skipped : [];
    /**
     * Open what the import brought (#3779): a page in the editor, a post in the writer once the one open is saved, or
     * Site settings at Redirects. Only while the project it was imported into is the one open; one gone since says so.
     */
    const go = async (to: PostImportDestination | 'redirects') => {
      if (getState().snapshot?.workspaceKey !== opening) return close();
      const postThere = () => {
        const entries = getState().snapshot?.state.collections[preview.collection.id]?.entries;
        return !!entries && Object.hasOwn(entries, to === 'redirects' ? '' : to.id);
      };
      if (to === 'redirects') {
        // Site settings may refuse (Content mode): the result then stays, with its other places and its Undo.
        // At Redirects, as the command menu opens it (lib/open-destination openRedirects, which loads this dialog).
        if (!openSiteSettings(null, { section: 'site-redirects', control: '.so-redirect-form input, #site-redirects-add' })) return;
        chose.current++;
        return close();
      }
      if (to.kind === 'page') {
        if (!Object.hasOwn(getState().snapshot!.state.pages, to.id)) return toast('That page is no longer on the site.', 'info');
        chose.current++;
        close();
        // As choosing it in Pages does: out of the post writer, onto the page (lib/actions selectPage).
        return openPage(to.id);
      }
      if (!postThere()) return toast('That post is no longer on the site.', 'info');
      const mine = ++chose.current;
      // Never over a post whose text or fields could not be saved: that one stays, with what to do about it beside it.
      const saved = await saveOpenPost();
      // Another place chosen meanwhile, the result dismissed, or the project closed: this choice is let go.
      if (mine !== chose.current || getState().modal !== own || getState().snapshot?.workspaceKey !== opening) return;
      if (!saved) return toast('The entry you are writing has a change that is not saved yet. See the note beside it.', 'error');
      if (!postThere()) return toast('That post is no longer on the site.', 'info');
      close();
      setState({ leftTab: 'posts', post: { collectionId: preview.collection.id, entryId: to.id }, postView: 'write', postReveal: null });
    };
    const titled = (d: PostImportDestination) => d.title.trim() || (d.kind === 'page' ? 'Untitled page' : 'Untitled post');
    const openButton = (d: PostImportDestination) => (
      <button className="btn" onClick={() => void go(d)} aria-label={`Open ${titled(d)}`} data-testid={`post-import-open-${d.kind}`}>
        Open
      </button>
    );
    // The list of what to put back outlives the dialog: copied as plain lines, a file to a line.
    const copyList = () =>
      void navigator.clipboard
        ?.writeText(
          [
            ...notes.map(
              (note) => `${note.file}${note.posts.length ? ` (in ${note.posts.map((t) => `“${t}”`).join(', ')})` : ''}: ${note.reason}`
            ),
            ...missing.map((m) => `${m.ref.split('/').pop() || m.ref} (in “${m.post}”): ${m.problem}. ${m.ref}`)
          ].join('\n')
        )
        .then(
          () => setCopied('yes'),
          () => setCopied('no')
        );
    return (
      <Modal
        title={importedLabel(
          done.imported ?? n,
          done.updated ?? 0,
          done.importedPages ?? newPages.length,
          done.updatedPages ?? pageUpdates
        ).slice(0, -1)}
        icon={pictureLoss ? <TriangleAlert className="import-review-warn" /> : <CircleCheck className="import-result-done" />}
        onClose={close}
        wide
        footer={
          <>
            {undo && (
              <button
                className="btn"
                onClick={() => {
                  undo.run();
                  close();
                }}
              >
                {noun === 'update' ? 'Undo update' : 'Undo import'}
              </button>
            )}
            <span className="spacer" />
            {/* Said, not only shown: the label goes back once it has been read. A copy that fails says how else to keep it. */}
            <span className="sr-only" role="status">
              {copied === 'yes'
                ? 'Copied the list.'
                : copied === 'no'
                  ? 'The list could not be copied. Select the text in the dialog and copy it instead.'
                  : ''}
            </span>
            {copied === 'no' && <span className="post-import-copy-failed">Could not copy: select the list and copy it.</span>}
            {pictureLoss && (
              <button className="btn post-import-copy" onClick={copyList} data-testid="post-import-copy-list">
                {copied === 'yes' ? 'Copied' : 'Copy list'}
              </button>
            )}
            <button className="btn" onClick={close}>
              Close
            </button>
          </>
        }
      >
        <p className="import-result-lead" ref={resultRef} tabIndex={-1} data-testid="post-import-result-lead">
          {!pictureLoss
            ? `The ${noun} is done.`
            : notes.length
              ? `The ${noun} is done, but ${plural(notes.length, 'picture', 'pictures')} could not be added${lostCount > 0 ? ` and ${lostCount.toLocaleString()} ${allMissing ? `${lostCount === 1 ? 'was' : 'were'} missing` : `more ${lostCount === 1 ? 'was' : 'were'} left out during review`}${dlSaid}` : ''}, so ${without(affected)}.`
              : `The ${noun} is done, but ${allMissing ? plural(lostCount, 'missing picture was', 'missing pictures were') : plural(lostCount, 'picture was', 'pictures were')} left out${allMissing ? '' : ' during review'}${dlSaid}, so ${without(affected)}.`}
          {undo ? ` Undo ${noun} takes the whole ${noun} back.` : ''}
        </p>
        {notes.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-not-added">
            <ReviewHeading id="post-import-not-added">
              <TriangleAlert className="import-review-warn" aria-hidden="true" /> {plural(notes.length, 'picture', 'pictures')} not added
            </ReviewHeading>
            <p className="import-result-steps">
              {notes.length === 1
                ? 'Fix the file as described, add it to Assets, then place it in '
                : 'Fix each file as described, add it to Assets, then place it in '}
              {notes.length === 1 && notes[0].posts.length <= 1
                ? `${itsHome}.`
                : withPagesDone
                  ? 'each post or page it names.'
                  : 'each post it names.'}
            </p>
            <ul className="import-review post-import-checks">
              {notes.map((note, i) => (
                <li key={i} className="import-review-row post-import-row">
                  <div className="import-review-name">
                    <b>{note.file}</b>
                    {note.posts.length > 0 && <span className="muted">In {note.posts.map((t) => `“${t}”`).join(', ')}</span>}
                  </div>
                  <p className="import-review-what">
                    <span>{note.reason.charAt(0).toUpperCase() + note.reason.slice(1)}</span>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
        {linkedLost.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-files-lost" data-testid="post-import-files-lost">
            <ReviewHeading id="post-import-files-lost">
              <TriangleAlert className="import-review-warn" aria-hidden="true" /> {plural(linkedLost.length, 'linked file', 'linked files')}{' '}
              not imported
            </ReviewHeading>
            <p className="import-result-steps">
              {preview.kind === 'static-site'
                ? linkedLost.length === 1
                  ? 'Its links are plain words. To offer the file on the new site, add it to Assets and link to it there.'
                  : 'Their links are plain words. To offer a file on the new site, add it to Assets and link to it there.'
                : linkedLost.length === 1
                  ? 'Its links still go to the old site. To keep the file on the new site, add it to Assets and link to it there.'
                  : 'Their links still go to the old site. To keep a file on the new site, add it to Assets and link to it there.'}
            </p>
            <ul className="import-review post-import-checks">
              {linkedLost.map((note, i) => (
                <li key={i} className="import-review-row post-import-row">
                  <div className="import-review-name">
                    <b>{note.file}</b>
                    {note.posts.length > 0 && <span className="muted">In {note.posts.map((t) => `“${t}”`).join(', ')}</span>}
                  </div>
                  <p className="import-review-what">
                    <span>{note.reason.charAt(0).toUpperCase() + note.reason.slice(1)}.</span>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
        {missing.length > 0 && (
          // What the review already said would be left out stays on the list of what to put back.
          <section className="import-review-group" aria-labelledby="post-import-left-out">
            <ReviewHeading id="post-import-left-out">
              <TriangleAlert className="import-review-warn" aria-hidden="true" />{' '}
              {allMissing
                ? `${plural(lostCount, 'missing picture', 'missing pictures')} left out`
                : `${plural(lostCount, 'picture', 'pictures')} left out during review`}
            </ReviewHeading>
            <p className="import-result-steps">
              {missing.length === 1
                ? `Find the picture, add it to Assets, then place it in ${itsHome}.`
                : lostCount === 1
                  ? `Find the picture, add it to Assets, then place it in each ${withPagesDone ? 'post or page' : 'post'} it names.`
                  : `Find each picture, add it to Assets, then place it in the ${withPagesDone ? 'post or page' : 'post'} it names.`}
            </p>
            {/* The same rows as the pictures not added: the file, where it goes, what is wrong, then where it was. */}
            <ul className="import-review post-import-checks">
              {missing.map((m, i) => (
                <li key={i} className="import-review-row post-import-row">
                  <div className="import-review-name">
                    <b>{m.ref.split('/').pop() || m.ref}</b>
                    <span className="muted">In “{m.post}”</span>
                  </div>
                  <p className="import-review-what">
                    <span>{m.problem.charAt(0).toUpperCase() + m.problem.slice(1)}.</span>
                  </p>
                  <span className="import-review-meta">{m.ref}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {postsLacking.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-posts-lacking">
            <ReviewHeading id="post-import-posts-lacking">
              {plural(postsLacking.length, 'post is', 'posts are')} missing a picture from the import
            </ReviewHeading>
            <ul className="import-review post-import-checks post-import-places">
              {postsLacking.map((d) => (
                <li key={d.id} className="import-review-row post-import-row post-import-place">
                  <b>{titled(d)}</b>
                  {openButton(d)}
                </li>
              ))}
            </ul>
          </section>
        )}
        {donePages.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-pages-done">
            <ReviewHeading id="post-import-pages-done">{plural(donePages.length, 'page', 'pages')}</ReviewHeading>
            <ul className="import-review post-import-checks post-import-places">
              {donePages.map((d) => (
                <li key={d.id} className="import-review-row post-import-row post-import-place">
                  <b>{titled(d)}</b>
                  {lacking.has(d.id) && <span className="muted">Missing a picture from the import</span>}
                  {openButton(d)}
                </li>
              ))}
            </ul>
          </section>
        )}
        {redirectCount > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-redirects-done">
            <ReviewHeading id="post-import-redirects-done">Redirects</ReviewHeading>
            <div className="post-import-place">
              <span>Added {plural(redirectCount, 'redirect', 'redirects')} from the old site’s addresses.</span>
              <button className="btn" onClick={() => void go('redirects')} data-testid="post-import-review-redirects">
                Review redirects
              </button>
            </div>
          </section>
        )}
        {menuSaid && <p className="import-result-steps import-result-menu">{menuSaid}</p>}
        {siteAdded.length + siteFailed.length > 0 && (
          // A website's own files (#4562): its stylesheets' ZIP file, and the fonts and pictures they use.
          <section className="import-review-group" aria-labelledby="post-import-site-files" data-testid="post-import-site-files">
            <ReviewHeading id="post-import-site-files">
              {siteFailed.length > 0 && (
                <>
                  <TriangleAlert className="import-review-warn" aria-hidden="true" />{' '}
                </>
              )}
              The site’s own files
            </ReviewHeading>
            {siteAdded.length > 0 && <p className="import-result-steps">Added to Assets: {siteAdded.join(', ')}.</p>}
            {siteFailed.length > 0 && (
              <ul className="import-review post-import-checks">
                {siteFailed.map((f, i) => (
                  <li key={i} className="import-review-row post-import-row">
                    <div className="import-review-name">
                      <b>{f.file}</b>
                    </div>
                    <p className="import-review-what">
                      <span>{f.reason.charAt(0).toUpperCase() + f.reason.slice(1)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {siteLeft.length > 0 && (
          // What a website's import left out, as the review said (#4562): kept here once it is done, to act on.
          <section className="import-review-group" aria-labelledby="post-import-site-left" data-testid="post-import-site-left">
            <ReviewHeading id="post-import-site-left">Not imported</ReviewHeading>
            <ul className="import-names single">
              {siteLeft.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          </section>
        )}
      </Modal>
    );
  }

  // An export with a custom post type offers its types to choose from (#2132).
  const offersTypes = preview.kind === 'wordpress' && !!preview.postTypes?.some((t) => t.type !== 'post');
  const where = preview.collection.create
    ? `${preview.collection.name}, a new collection at ${preview.collection.route}`
    : `${preview.collection.name} at ${preview.collection.route}`;
  const toCheck = fresh.filter(needsCheck);
  const routine = fresh.filter((p) => !needsCheck(p));
  const newTerms = [
    chosen.newTerms.categories.length
      ? `${chosen.newTerms.categories.length === 1 ? 'Category' : 'Categories'}: ${someOf(chosen.newTerms.categories)}`
      : '',
    chosen.newTerms.tags.length ? `${chosen.newTerms.tags.length === 1 ? 'Tag' : 'Tags'}: ${someOf(chosen.newTerms.tags)}` : ''
  ].filter(Boolean);
  // The site's author profiles the posts are credited to (#4339): those made, by name, and those found from an earlier import.
  const authors = chosen.authors;
  const authorsSaid = authors
    ? [
        authors.created.length ? `New: ${someOf(authors.created)}` : '',
        authors.matched ? `${plural(authors.matched, 'profile', 'profiles')} already in the site’s directory, kept as they are` : ''
      ].filter(Boolean)
    : [];
  // Reasons naming many items keep the summary to their counts; every name is in the list under it.
  const skippedLong = preview.skipped.join(' ').length > 240;
  const missingLabel = `${plural(lostCount, 'picture', 'pictures')} ${blocked ? 'would be' : 'will be'} left out`;
  const unread = already.filter((p) => p.unread).length;
  const fromSource =
    preview.kind === 'markdown' || preview.kind === 'static-site'
      ? 'the folder'
      : preview.kind === 'web-page'
        ? 'the page'
        : preview.dump
          ? 'the database dump'
          : preview.backup
            ? 'the backup'
            : 'the export';
  const here = `${plural(already.length, 'post is', 'posts are')} already in the project`;
  const leftAs = (k: number) => `left as ${k === 1 ? 'it is' : 'they are'}`;
  // The posts and pages already here go the same way (#2276).
  const hereCount = already.length + pagesHere.length;
  const hereAll = pagesHere.length
    ? `${updatedNames(already.length, pagesHere.length)} ${hereCount === 1 ? 'is' : 'are'} already in the project`
    : here;
  const unreadAll = unread + pagesHere.filter((p) => p.unread).length;
  // The Home page, which the export has as a draft, is never updated.
  const homeKept = pagesHere.some((p) => p.kept && !p.unread);
  const updatesAll = pagesHere.length ? updatedNames(updates, pageUpdates) || 'none' : updates.toLocaleString();
  const alreadyLabel = !updating
    ? `${hereAll}, so ${hereCount === 1 ? 'it' : 'they'} will be ${leftAs(hereCount)}`
    : !unreadAll && !homeKept
      ? `${hereAll}, so ${hereCount === 1 ? 'it' : 'they'} will be updated from ${fromSource}`
      : `${hereAll}: ${[`${updatesAll} will be updated from ${fromSource}`, unreadAll ? `${unreadAll.toLocaleString()} whose text could not be read will be ${leftAs(unreadAll)}` : '', homeKept ? 'the Home page will be left as it is' : ''].filter(Boolean).join(', and ')}`;
  // A page kept as a draft, its old address lost, or changed on the way is shown in full; the rest one line each.
  const pagesToCheck = newPages.filter(pageNeedsCheck);
  const routinePages = newPages.filter((p) => !pagesToCheck.includes(p));
  // Updating a post puts what reading it changed over the one already here: those are shown in full.
  // One whose text could not be read stays as it is, and says why, with them.
  const updatedToCheck = updating
    ? already.filter((p) => p.unread || needsCheck(p) || (p.draftHere !== undefined && p.draft !== p.draftHere))
    : [];
  // A page updating leaves as it is shows why.
  const updatedPagesToCheck = updating
    ? pagesHere.filter((p) => p.unread || p.kept || pageNeedsCheck(p) || (p.draftHere !== undefined && p.draft !== p.draftHere))
    : [];
  // A fold of what is already here counts the rows inside it, those shown open above it being "other".
  const hereFold = (k: number, other: boolean, one: string, many: string) =>
    `${plural(k, `${other ? 'other ' : ''}${one} already here`, `${other ? 'other ' : ''}${many} already here`)}, ${updating ? `updated from ${fromSource}` : leftAs(k)}`;
  const postsHereRest = already.filter((p) => !updatedToCheck.includes(p));
  // What updating does to whether each is published: the export's say over the one here (#2276).
  const statusChanged = (want: boolean) =>
    updating
      ? [...already, ...pagesHere].filter(
          (p) => !p.unread && !('kept' in p && p.kept) && p.draftHere !== undefined && p.draft === want && p.draftHere !== want
        ).length
      : 0;
  const toDrafts = statusChanged(true);
  const toPublished = statusChanged(false);
  // Before Update is chosen, what it would do to whether they are published, from the review's own say (#2276).
  const flips = (want: boolean) =>
    [...preview.posts, ...preview.pages].filter(
      (p) => p.existing && !p.unread && !('kept' in p && p.kept) && p.draftHere !== undefined && p.draft === want && p.draftHere !== want
    ).length;
  const wouldDraft = flips(true);
  const wouldPublish = flips(false);
  // Each one updating takes off the site or puts on it says so in its row.
  const statusNote = (p: { draft: boolean; draftHere?: boolean; unread?: boolean; kept?: boolean }) =>
    !updating || p.unread || p.kept || p.draftHere === undefined || p.draft === p.draftHere
      ? ''
      : p.draft
        ? 'Updating makes it a draft, so it comes off the site at the next publish.'
        : 'Updating publishes it at the next publish.';
  const pagesHereRest = pagesHere.filter((p) => !updatedPagesToCheck.includes(p));
  // Ruled lists of what needs a look, under a heading that counts them.
  const checkGroup = (id: string, heading: string, rows: ReactNode) => (
    <section className="import-review-group" aria-labelledby={id}>
      <ReviewHeading id={id}>{heading}</ReviewHeading>
      <ul className="import-review post-import-checks">{rows}</ul>
    </section>
  );
  const checkHeading = (k: number, one: string, many: string) => (k === 1 ? `Check this ${one}` : `Check these ${plural(k, one, many)}`);
  const posts = (
    <>
      {/* Everything with something to read first, posts then pages; what comes in as it is after, folded when long. */}
      {toCheck.length > 0 &&
        checkGroup(
          'post-import-check',
          checkHeading(toCheck.length, 'post', 'posts'),
          toCheck.map((p, i) => <PostRow key={i} p={p} language={language} />)
        )}
      {updatedToCheck.length > 0 &&
        checkGroup(
          'post-import-check-updated',
          updatedToCheck.length === 1
            ? 'Check this post already here'
            : `Check these ${plural(updatedToCheck.length, 'post', 'posts')} already here`,
          updatedToCheck.map((p, i) => (
            <PostRow key={i} p={statusNote(p) ? { ...p, notes: [statusNote(p), ...p.notes] } : p} language={language} />
          ))
        )}
      {pagesToCheck.length > 0 &&
        checkGroup(
          'post-import-pages-check',
          checkHeading(pagesToCheck.length, 'page', 'pages'),
          pagesToCheck.map((p, i) => <PageRow key={i} p={p} />)
        )}
      {updatedPagesToCheck.length > 0 &&
        checkGroup(
          'post-import-pages-check-updated',
          updatedPagesToCheck.length === 1
            ? 'Check this page already here'
            : `Check these ${plural(updatedPagesToCheck.length, 'page', 'pages')} already here`,
          updatedPagesToCheck.map((p, i) => <PageRow key={i} p={statusNote(p) ? { ...p, notes: [statusNote(p), ...p.notes] } : p} />)
        )}
      {routine.length > 0 &&
        (() => {
          const label = `${plural(routine.length, toCheck.length ? 'other new post comes' : already.length ? 'new post comes' : 'post comes', toCheck.length ? 'other new posts come' : already.length ? 'new posts come' : 'posts come')} in as ${routine.length === 1 ? 'it is' : 'they are'}`;
          const list = <PlainPosts posts={routine} language={language} />;
          return routine.length > ROUTINE_SHOWN ? (
            <ReviewDisclosure className="import-review-group" summary={label} testId="post-import-routine">
              {list}
            </ReviewDisclosure>
          ) : (
            <section className="import-review-group" aria-labelledby="post-import-routine">
              <ReviewHeading id="post-import-routine">{label}</ReviewHeading>
              {list}
            </section>
          );
        })()}
      {routinePages.length > 0 &&
        (() => {
          const label = `${plural(routinePages.length, pagesToCheck.length ? 'other page comes' : 'page comes', pagesToCheck.length ? 'other pages come' : 'pages come')} in as ${routinePages.length === 1 ? 'it is' : 'they are'}`;
          const list = <PlainPages pages={routinePages} />;
          return routinePages.length > ROUTINE_SHOWN ? (
            <ReviewDisclosure className="import-review-group" summary={label} testId="post-import-pages-routine">
              {list}
            </ReviewDisclosure>
          ) : (
            <section className="import-review-group" aria-labelledby="post-import-pages-routine">
              <ReviewHeading id="post-import-pages-routine">{label}</ReviewHeading>
              {list}
            </section>
          );
        })()}
      {postsHereRest.length > 0 && (
        <ReviewDisclosure
          className="import-review-group"
          summary={hereFold(postsHereRest.length, updatedToCheck.length > 0, 'post', 'posts')}
          testId="post-import-existing"
        >
          <PlainPosts posts={postsHereRest} language={language} />
        </ReviewDisclosure>
      )}
      {pagesHereRest.length > 0 && (
        <ReviewDisclosure
          className="import-review-group"
          summary={hereFold(pagesHereRest.length, updatedPagesToCheck.length > 0, 'page', 'pages')}
          testId="post-import-pages-existing"
        >
          <PlainPages pages={pagesHereRest} />
        </ReviewDisclosure>
      )}
    </>
  );
  // What the old addresses come to: the posts' and pages' own and the posts' categories' and tags' archives, counted
  // together. Those kept for drafts start working once their posts or pages are published; those of a term no published
  // post is filed under yet, or of an author no published post credits (#4339), once one is.
  const addressesLost = postAddresses.lost + preview.pageAddresses.lost + chosen.archiveRedirects.lost.length;
  const addressesSaid = (() => {
    const pending = postAddresses.pending + preview.pageAddresses.pending;
    const filing = chosen.archiveRedirects.pending;
    const now = postAddresses.kept + preview.pageAddresses.kept + chosen.archiveRedirects.kept - pending - filing;
    const later = [
      pending
        ? `${pending.toLocaleString()} once ${pending === 1 ? `its ${postAddresses.pending ? 'post' : 'page'} is` : `their ${!preview.pageAddresses.pending ? 'posts are' : !postAddresses.pending ? 'pages are' : 'posts and pages are'}`} published`
        : '',
      filing ? `${filing.toLocaleString()} once a post in ${filing === 1 ? 'its archive' : 'their archives'} is published` : ''
    ]
      .filter(Boolean)
      .join(', ');
    // None kept at all, only lost: the loss says it whole rather than after a "None keep working".
    // The old feed says itself on its own line (#3660).
    if (!now && !later) return addressesLost || chosen.archiveRedirects.feed ? '' : 'None keep working';
    return now
      ? `${plural(now, 'keeps', 'keep')} working${later ? `, ${later}` : ''}`
      : `${later.charAt(0).toUpperCase()}${later.slice(1)}`;
  })();
  // The pages a choice puts the export's over: Home, and the starter's pages it replaces (#2155, #3097).
  const replaced = [
    preview.frontPage?.into && !preview.frontPage.posts
      ? preview.frontPage.replace
        ? `Home’s title, its ${plural(preview.frontPage.sections, 'section', 'sections')} and its search settings, by those of “${preview.frontPage.title}”`
        : preview.frontPage.sections
          ? `Home’s title and search settings, by those of “${preview.frontPage.title}”, whose text goes below Home’s ${plural(preview.frontPage.sections, 'section', 'sections')}`
          : `Home’s title, text and search settings, by those of “${preview.frontPage.title}”`
      : '',
    ...(preview.starterPages ?? [])
      .filter((sp) => sp.into)
      .map((sp) => `The starter’s “${sp.starter}” at ${sp.route}, and its sections, by “${sp.title}”`)
  ].filter(Boolean);
  // A page choice offered, the row is there whichever is chosen, so choosing never moves the choices under it.
  const offersPages = !blocked && (!!preview.frontPage || !!preview.starterPages?.length);
  // Where a page of its own comes in, said before it is chosen: the review in hand has it only while it is chosen.
  for (const pg of preview.pages) if (!pg.existing && pg.oldPath && pg.route !== pg.oldPath) landed.current.set(pg.oldPath, pg.route);
  const landsAt = (old: string) => landed.current.get(old);
  // The first list of what to check, and the one that says why an old address is lost: where the summary's counts lead.
  const checkFirst = toCheck.length
    ? 'post-import-check'
    : updatedToCheck.length
      ? 'post-import-check-updated'
      : pagesToCheck.length
        ? 'post-import-pages-check'
        : 'post-import-pages-check-updated';
  const lostAt =
    blocked || nothing
      ? ''
      : [...toCheck, ...updatedToCheck].some((p) => p.notes.length) && postAddresses.lost
        ? toCheck.length
          ? 'post-import-check'
          : 'post-import-check-updated'
        : preview.pageAddresses.lost && pagesToCheck.length
          ? 'post-import-pages-check'
          : '';
  // A count in the summary that leads to its list: the list's heading scrolls into view and takes focus.
  const jump = (id: string, text: string, label: string) => (
    <ReviewJump to={id} label={label}>
      {text}
    </ReviewJump>
  );
  const checkCount = [
    toCheck.length + updatedToCheck.length ? plural(toCheck.length + updatedToCheck.length, 'post', 'posts') : '',
    pagesToCheck.length + updatedPagesToCheck.length ? plural(pagesToCheck.length + updatedPagesToCheck.length, 'page', 'pages') : ''
  ]
    .filter(Boolean)
    .join(' and ');
  // An option and what it does, said before it is chosen; `warn` marks one that puts the export over what is here.
  const option = (input: ReactNode, label: ReactNode, note: string, noteId: string, warn = false) => (
    <span className={`post-import-option${warn ? ' warn' : ''}`}>
      <label>
        {input} {label}
      </label>
      <span className="post-import-option-note" id={noteId}>
        {warn && <TriangleAlert className="import-review-warn" aria-hidden="true" />}
        {note}
      </span>
    </span>
  );
  // Enter chooses a radio, as Space and the arrows do.
  const enterChooses = (choose: () => void) => (e: KeyboardEvent<HTMLInputElement>) => enterToggles(e, choose);
  const kindsHere = already.length && pagesHere.length ? 'posts and pages' : pagesHere.length ? 'pages' : 'posts';
  const choices = [
    hereCount > 0 && (
      <div key="existing" className="post-import-choice">
        <h4
          className="post-import-choice-title"
          id={`post-import-existing-title-${preview.id}`}
        >{`The ${kindsHere} already in the project`}</h4>
        {/* Each group is named by its visible title, so Tab into it says what the choice is about. */}
        <span className="post-import-options" role="radiogroup" aria-labelledby={`post-import-existing-title-${preview.id}`}>
          {option(
            <input
              type="radio"
              name={`post-import-existing-${preview.id}`}
              checked={existing === 'skip'}
              disabled={busy || reading}
              onChange={() => setExisting('skip')}
              onKeyDown={enterChooses(() => setExisting('skip'))}
              aria-describedby={`post-import-skip-${preview.id}`}
            />,
            'Skip them',
            `They stay as they are, with any changes made to them here.`,
            `post-import-skip-${preview.id}`
          )}
          {option(
            <input
              type="radio"
              name={`post-import-existing-${preview.id}`}
              checked={existing === 'update'}
              disabled={busy || reading}
              onChange={() => setExisting('update')}
              onKeyDown={enterChooses(() => setExisting('update'))}
              aria-describedby={`post-import-update-${preview.id}`}
              data-testid="post-import-update"
            />,
            `Update them from ${fromSource}`,
            `Their text and settings come in again from ${fromSource}, over any changes made to them here.${wouldDraft ? ` ${plural(wouldDraft, 'published one becomes a draft', 'published ones become drafts')}.` : ''}${wouldPublish ? ` ${plural(wouldPublish, 'draft is', 'drafts are')} published.` : ''}`,
            `post-import-update-${preview.id}`,
            existing === 'update'
          )}
        </span>
      </div>
    ),
    settingRows.length > 0 && (
      // The old site's settings (#3705), each beside what the project has now, and whether its posts and pages come too:
      // offered while the import can't go ahead too, so the settings can come on their own or the one in the way be left out.
      <div key="settings" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-settings-title-${preview.id}`}>
          The old site’s settings
        </h4>
        <span
          className="post-import-options"
          role="group"
          aria-labelledby={`post-import-settings-title-${preview.id}`}
          data-testid="post-import-settings"
          ref={settingsRef}
        >
          {settingRows.map((x) => {
            const choose = (on: boolean) =>
              void reread({
                settings: settingRows.filter((o) => (o.key === x.key ? on : o.chosen)).map((o) => o.key),
                from: `settings:${x.key}`
              });
            return (
              <Fragment key={x.key}>
                {option(
                  <input
                    type="checkbox"
                    checked={x.chosen}
                    disabled={busy || reading || !!x.same || (!!x.problem && !isPicture(x.key))}
                    onChange={(e) => choose(e.target.checked)}
                    onKeyDown={(e) => enterToggles(e, () => choose(!x.chosen))}
                    aria-describedby={`post-import-setting-${preview.id}-${x.key}`}
                    data-setting={x.key}
                  />,
                  <>
                    {SETTING_LABELS[x.key]}: <b>{settingShown(x.key, x.value)}</b>
                  </>,
                  settingNote(x, offered > 0),
                  `post-import-setting-${preview.id}-${x.key}`
                )}
              </Fragment>
            );
          })}
          {option(
            <input
              type="checkbox"
              checked={preview.content !== false}
              disabled={busy || reading}
              onChange={(e) => void reread({ content: e.target.checked, from: 'settings:content' })}
              onKeyDown={(e) => enterToggles(e, () => void reread({ content: preview.content === false, from: 'settings:content' }))}
              aria-describedby={`post-import-setting-${preview.id}-content`}
              data-setting="content"
              data-testid="post-import-content"
            />,
            'Its posts and pages',
            preview.content !== false ? 'They come in with the settings chosen.' : 'Only the settings chosen come in.',
            `post-import-setting-${preview.id}-content`
          )}
        </span>
      </div>
    ),
    offersTypes && (
      <div key="types" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-types-title-${preview.id}`}>
          Post types
        </h4>
        <span
          className="post-import-types"
          role="group"
          aria-labelledby={`post-import-types-title-${preview.id}`}
          data-testid="post-import-types"
          ref={typesRef}
        >
          {preview.postTypes!.map((t) => (
            <label key={t.type}>
              <input
                type="checkbox"
                checked={types.includes(t.type)}
                disabled={busy || reading || !t.count}
                onChange={(e) => setTypes(ordered(preview, e.target.checked ? [...types, t.type] : types.filter((x) => x !== t.type)))}
                onKeyDown={(e) =>
                  enterToggles(e, () =>
                    setTypes(ordered(preview, types.includes(t.type) ? types.filter((x) => x !== t.type) : [...types, t.type]))
                  )
                }
              />{' '}
              {typeLabel(t.type)} <span className="muted">{t.count.toLocaleString()}</span>
            </label>
          ))}
        </span>
        <span className="post-import-types-where">{`The ticked types come in as posts, in ${where}.`}</span>
      </div>
    ),
    !!preview.customFields?.length && (
      // The posts' own custom fields (#3879): none comes in until ticked.
      <div key="fields" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-fields-title-${preview.id}`}>
          Custom fields
        </h4>
        <span
          className="post-import-types"
          role="group"
          aria-labelledby={`post-import-fields-title-${preview.id}`}
          data-testid="post-import-fields"
          ref={fieldsRef}
        >
          {preview.customFields.map((f) => (
            // The meta key it is kept by in WordPress, in the app's tooltip (#2973).
            <Tooltip key={f.key} state={`Meta key: ${f.key}`}>
              <label>
                <input
                  type="checkbox"
                  checked={fields.includes(f.key)}
                  disabled={busy || reading}
                  onChange={(e) =>
                    setFields(orderedFields(preview, e.target.checked ? [...fields, f.key] : fields.filter((x) => x !== f.key)))
                  }
                  onKeyDown={(e) =>
                    enterToggles(e, () =>
                      setFields(orderedFields(preview, fields.includes(f.key) ? fields.filter((x) => x !== f.key) : [...fields, f.key]))
                    )
                  }
                />{' '}
                {f.label}{' '}
                <span className="muted">{`${FIELD_KINDS[f.type]} in ${plural(f.count, 'post', 'posts')}${f.existing ? ', fills its field' : ''}`}</span>
              </label>
            </Tooltip>
          ))}
        </span>
        <span className="post-import-types-where">{`Each ticked field becomes a field of ${preview.collection.name}, filled in from each post that has it.`}</span>
      </div>
    ),
    !blocked && preview.frontPage?.posts && (
      // The old site's front page showed its latest posts (#3705): Home can show the collection's newest.
      <div key="front" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-front-title-${preview.id}`}>
          The old front page showed the latest posts
        </h4>
        <span
          className="post-import-options"
          role="radiogroup"
          aria-labelledby={`post-import-front-title-${preview.id}`}
          data-testid="post-import-front-page"
          ref={frontRef}
        >
          {[false, true].map((into) => (
            <Fragment key={String(into)}>
              {option(
                <input
                  type="radio"
                  name={`post-import-front-${preview.id}`}
                  checked={preview.frontPage!.into === into}
                  disabled={busy || reading}
                  onChange={() => void reread({ intoHome: into, from: 'front' })}
                  onKeyDown={enterChooses(() => preview.frontPage!.into !== into && void reread({ intoHome: into, from: 'front' }))}
                  aria-describedby={`post-import-front-${preview.id}-${into}`}
                />,
                into ? 'Show them on Home (/)' : 'Leave Home as it is',
                into
                  ? `The newest posts of ${preview.frontPage!.title} go at the top of Home${preview.frontPage!.sections ? `, above its ${plural(preview.frontPage!.sections, 'section', 'sections')}, which all stay` : ''}.`
                  : `The posts are at ${preview.collection.route}, and Home stays as it is.`,
                `post-import-front-${preview.id}-${into}`
              )}
            </Fragment>
          ))}
        </span>
      </div>
    ),
    !blocked && preview.frontPage && !preview.frontPage.posts && (
      <div key="front" className="post-import-choice">
        <h4
          className="post-import-choice-title"
          id={`post-import-front-title-${preview.id}`}
        >{`The old front page, “${preview.frontPage.title}”`}</h4>
        <span
          className="post-import-options"
          role="radiogroup"
          aria-labelledby={`post-import-front-title-${preview.id}`}
          data-testid="post-import-front-page"
          ref={frontRef}
        >
          {([false, true, ...(preview.frontPage.replaceable ? ['replace' as const] : [])] as PostImportIntoHome[]).map((into) => (
            <Fragment key={String(into)}>
              {option(
                <input
                  type="radio"
                  name={`post-import-front-${preview.id}`}
                  checked={homeChoice === into}
                  disabled={busy || reading}
                  onChange={() => void reread({ intoHome: into, from: 'front' })}
                  onKeyDown={enterChooses(() => homeChoice !== into && void reread({ intoHome: into, from: 'front' }))}
                  aria-describedby={`post-import-front-${preview.id}-${into}`}
                />,
                into === 'replace' ? 'Replace Home (/)' : into ? 'Add to Home (/)' : 'A page of its own',
                !into
                  ? `It becomes a new page${landsAt('/') ? ` at ${landsAt('/')}` : ''}, and Home stays as it is.`
                  : into === 'replace'
                    ? `Its text takes the place of Home’s ${plural(preview.frontPage!.sections, 'section', 'sections')}, which go, and its title and any search settings replace Home’s.`
                    : preview.frontPage!.sections
                      ? `Its text goes below Home’s ${plural(preview.frontPage!.sections, 'section', 'sections')}, which all stay, and its title and any search settings replace Home’s.`
                      : 'Its text, title and any search settings replace Home’s.',
                `post-import-front-${preview.id}-${into}`,
                !!into && homeChoice === into
              )}
            </Fragment>
          ))}
        </span>
      </div>
    ),
    !blocked && !!preview.starterPages?.length && (
      <div key="starters" className="post-import-starters" ref={startersRef} data-testid="post-import-starter-pages">
        {preview.starterPages.map((sp) => (
          <div key={sp.key} className="post-import-choice">
            <h4
              className="post-import-choice-title"
              id={`post-import-starter-title-${preview.id}-${sp.key}`}
            >{`“${sp.title}”, at the address of the starter’s “${sp.starter}”`}</h4>
            <span
              className="post-import-options"
              role="radiogroup"
              aria-labelledby={`post-import-starter-title-${preview.id}-${sp.key}`}
              data-starter-key={sp.key}
            >
              {[false, true].map((into) => {
                const choose = () => {
                  const others = (preview.starterPages ?? []).filter((o) => o.into && o.key !== sp.key).map((o) => o.key);
                  void reread({ replaceStarter: into ? [...others, sp.key] : others, from: `starter:${sp.key}` });
                };
                return (
                  <Fragment key={String(into)}>
                    {option(
                      <input
                        type="radio"
                        name={`post-import-starter-${preview.id}-${sp.key}`}
                        checked={sp.into === into}
                        disabled={busy || reading}
                        onChange={choose}
                        onKeyDown={enterChooses(() => sp.into !== into && choose())}
                        aria-describedby={`post-import-starter-${preview.id}-${sp.key}-${into}`}
                      />,
                      into ? `Replace the starter’s “${sp.starter}” (${sp.route})` : 'A page of its own',
                      into
                        ? `It takes the starter page’s place at ${sp.route}: that page’s sections go, and every link to it leads here.`
                        : landsAt(sp.route)
                          ? `It comes in at ${landsAt(sp.route)}, and the starter’s “${sp.starter}” keeps ${sp.route}, so the old site’s links to ${sp.route} lead there.`
                          : `It gets an address of its own, and the starter’s “${sp.starter}” stays at ${sp.route}.`,
                      `post-import-starter-${preview.id}-${sp.key}-${into}`,
                      into && sp.into
                    )}
                  </Fragment>
                );
              })}
            </span>
          </div>
        ))}
      </div>
    ),
    !blocked && menus.length > 0 && (
      <div key="wp-menus" className="post-import-choice" data-testid="post-import-menus">
        <h4 className="post-import-choice-title">{menus.length === 1 ? 'The WordPress menu' : 'The WordPress menus'}</h4>
        {menus.map((m, i) => {
          const id = `post-import-wpmenu-${preview.id}-${i}`;
          const at = menuPart(m);
          return (
            <div key={m.id} className="post-import-wpmenu" data-testid="post-import-menu">
              <span className="post-import-wpmenu-name" id={`${id}-title`}>
                {`“${m.name}”`}
                {m.locations.length > 0 && (
                  <span className="muted">{` (${m.locations.length === 1 ? 'its theme location' : 'its theme locations'}: ${m.locations.join(', ')})`}</span>
                )}
              </span>
              <span className="post-import-options" role="radiogroup" aria-labelledby={`${id}-title`}>
                {(['header', 'footer', 'none'] as const).map((part) => (
                  <Fragment key={part}>
                    {option(
                      <input
                        type="radio"
                        name={id}
                        checked={at === part}
                        disabled={busy || reading || (part !== 'none' && !canGo(m, part))}
                        onChange={() => chooseMenu(m, part)}
                        onKeyDown={enterChooses(() => at !== part && chooseMenu(m, part))}
                        aria-describedby={`${id}-${part}`}
                        data-testid={`post-import-menu-${part}`}
                      />,
                      part === 'header' ? 'Header menu' : part === 'footer' ? 'Footer links' : 'Leave it out',
                      menuNote(m, part),
                      `${id}-${part}`,
                      part !== 'none' && at === part
                    )}
                  </Fragment>
                ))}
              </span>
              <ul className="post-import-wpmenu-items" aria-label={`The links of “${m.name}”`}>
                {m.items.map((it, k) => (
                  <li
                    key={k}
                    aria-level={it.depth + 1}
                    style={{ paddingInlineStart: `${Math.min(it.depth, 4) * 16}px` }}
                    className={it.left ? 'left' : undefined}
                  >
                    {it.label}
                    {it.left && <span className="post-import-wpmenu-left">{` — left out: ${it.left}`}</span>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    ),
    !blocked && offersMenu && (
      <div key="menu" className="post-import-choice">
        <h4 className="post-import-choice-title">Site menus</h4>
        <label className="post-import-menu">
          <input
            type="checkbox"
            checked={toMenu}
            disabled={busy || reading}
            onChange={(e) => setToMenu(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => setToMenu(!toMenu))}
          />{' '}
          {indexMenuLabel(offer)}
        </label>
      </div>
    ),
    !blocked && offersStyles && (
      <div key="styles" className="post-import-choice" data-testid="post-import-brand-tokens">
        <h4 className="post-import-choice-title">Colors and fonts</h4>
        <p className="post-import-choice-note">
          The site’s stylesheets declare these. The pages take the theme’s design unless they are applied to the site’s styles, which one
          Undo puts back.
        </p>
        <ul className="import-summary-list">
          {(preview.brandTokens ?? []).map((t) => (
            <li key={`${t.group}:${t.label}`}>
              {t.group === 'color' && <span aria-hidden="true" className="post-import-swatch" style={{ background: t.value }} />}
              {t.label}: <code>{t.value}</code>
              {t.theme ? '' : ' (a new style)'}
            </li>
          ))}
        </ul>
        <label className="post-import-menu">
          <input
            type="checkbox"
            checked={toStyles}
            disabled={busy || reading}
            onChange={(e) => setToStyles(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => setToStyles(!toStyles))}
          />{' '}
          Apply these colors and fonts to the site’s styles
        </label>
      </div>
    )
  ].filter(Boolean);
  // One place says what the dialog is doing, there from the start so each change is announced (WCAG 4.1.3).
  const status = busy
    ? `${updatesOnly ? 'Updating' : 'Importing'}… This can take a minute with many pictures.`
    : downloading && (readDone || !readProgress)
      ? `Downloading the ${offeredFiles ? (offeredFiles === offered ? 'files' : 'pictures and files') : 'pictures'} from ${hosts.join(', ')}…`
      : reading
        ? readProgress
          ? `Updating the review: ${postReadProgressText(readProgress, preview.kind)}…`
          : readDone
            ? `${postReadProgressText(null, preview.kind)}…`
            : 'Updating the review…'
        : '';
  const statusLine = (
    <span className="post-import-status" role="status" data-testid="post-import-status">
      {(busy || reading) && <Spinner decorative />}
      {status}
    </span>
  );
  // The pictures the posts show that are not there: listed, and the ones the old site may still have offered to download.
  const downloads = (offered > 0 || downloadFailed > 0 || downloaded > 0) && !blocked && (!nothing || settingsWaiting);
  // The files the posts link to that the import doesn't bring: their links go where they went before (#3876).
  const filesSection = filesLeft.length > 0 && (
    <section className="import-review-group post-import-files" aria-labelledby="post-import-files" data-testid="post-import-files">
      <ReviewHeading id="post-import-files">
        <TriangleAlert className="import-review-warn" aria-hidden="true" />{' '}
        {plural(fileLostCount || filesLeft.length, 'linked file', 'linked files')} {blocked ? 'would not be' : 'will not be'} imported
      </ReviewHeading>
      <p className="import-result-steps">
        {preview.site
          ? filesLeft.length === 1
            ? 'Its link keeps the old site’s address.'
            : 'Their links keep the old site’s addresses.'
          : filesLeft.length === 1
            ? 'Its link keeps the old site’s address, or only its words when the export names no address for it.'
            : 'Their links keep the old site’s addresses, or only their words when the export names no address for them.'}
      </p>
      {filesLeft.length <= 3 ? (
        fileList
      ) : (
        <ReviewDisclosure
          className="post-import-files-all"
          summary={`Show the ${plural(fileLostCount || filesLeft.length, 'file', 'files')}`}
        >
          {fileList}
        </ReviewDisclosure>
      )}
    </section>
  );
  const picturesSection = (missing.length > 0 || downloads) && (
    <section
      className="import-review-group post-import-missing"
      aria-labelledby="post-import-missing"
      data-testid={downloads ? 'post-import-download' : undefined}
    >
      <ReviewHeading id="post-import-missing">
        {missing.length > 0 ? <TriangleAlert className="import-review-warn" aria-hidden="true" /> : <Download aria-hidden="true" />}{' '}
        {missing.length > 0 ? missingLabel : offeredFiles ? 'Files from the old site' : 'Pictures from the old site'}
      </ReviewHeading>
      {(downloaded > 0 || downloadFailed > 0) && (
        <p
          className="post-import-download-result"
          ref={(el) => void (downloadedRef.current = el)}
          tabIndex={-1}
          data-testid="post-import-download-result"
        >
          {[
            downloaded
              ? `${plural(downloaded, `${dlNoun[0]} was`, `${dlNoun[1]} were`)} downloaded, and ${downloaded === 1 ? 'is' : 'are'} added to Assets when you ${!n && !newPages.length ? 'update' : 'import'}.`
              : '',
            downloadFailed
              ? `${plural(downloadFailed, dlNoun[0], dlNoun[1])} could not be downloaded: ${downloadFailed === 1 ? 'it is' : 'they are'} listed below, with why.`
              : ''
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
      {missing.length > 0 &&
        (missing.length <= 3 ? (
          missingList
        ) : (
          <ReviewDisclosure
            className="post-import-missing-all"
            summary={lostCount === 1 ? 'Show where the picture goes' : `Show the ${plural(lostCount, 'picture', 'pictures')}`}
          >
            {missingList}
          </ReviewDisclosure>
        ))}
      {downloads && offered > 0 && (
        <div className="post-import-download-apply">
          <button
            className="btn btn-sm"
            ref={downloadRef}
            data-testid="post-import-download-apply"
            onClick={() => void reread({ download: existing })}
            disabled={busy || reading || choiceChanged}
          >
            <Download aria-hidden="true" /> {downloading ? 'Downloading…' : `Download ${offeredWhat(offered)}`}
          </button>
          <span className="post-import-download-what">
            {offered === lostCount + fileLostCount
              ? offered === 1
                ? 'It may still be'
                : 'They may still be'
              : `${plural(offered, 'of them', 'of them')} may still be`}{' '}
            on {hosts.join(', ')}. Downloading asks {hosts.length === 1 ? 'that site' : 'those sites'} for{' '}
            {offered === 1
              ? `this ${offeredFiles ? 'file' : 'picture'}`
              : `these ${offeredFiles ? (offeredFiles === offered ? 'files' : 'pictures and files') : 'pictures'}`}{' '}
            only, over a secure connection, and adds {offered === 1 ? 'it' : 'them'} to Assets when you{' '}
            {!n && !newPages.length ? 'update' : 'import'}.
          </span>
        </div>
      )}
    </section>
  );
  return (
    <Modal
      title={
        blocked
          ? `These ${withPosts && preview.pages.length ? 'posts and pages' : withPosts || !preview.pages.length ? 'posts' : 'pages'} can’t be imported`
          : nothing
            ? !withPosts
              ? pagesHere.length === 1
                ? 'This page is already in the project'
                : 'These pages are already in the project'
              : pagesHere.length
                ? 'These posts and pages are already in the project'
                : already.length === 1
                  ? 'This post is already in the project'
                  : 'These posts are already in the project'
            : confirmLabel
      }
      icon={blocked ? <TriangleAlert className="import-review-icon-blocked" /> : <FileDown />}
      onClose={cancel}
      busy={busy}
      wide
      footer={
        blocked || nothing ? (
          <>
            {statusLine}
            <span className="post-import-actions">
              <button className="btn" onClick={cancel}>
                Close
              </button>
              {(choiceChanged || readingTypes) && (
                // Ticked post types wait for the review to be read again: that is the one way on, so it is the primary.
                <button
                  className="btn btn-primary"
                  ref={typesApplyRef}
                  data-testid="post-import-types-apply"
                  onClick={() => void reread()}
                  disabled={busy || reading || !choiceChanged}
                >
                  {readingTypes ? 'Updating…' : 'Update review'}
                </button>
              )}
            </span>
          </>
        ) : (
          <>
            {statusLine}
            <span className="post-import-actions">
              <button className="btn" onClick={cancel} disabled={busy}>
                Cancel
              </button>
              {choiceChanged || readingTypes ? (
                // Ticked post types wait for the review to be read again: that is the one way on, so it is the primary.
                // Keyed apart from Import, so focus never carries over to it: the new review is read before it imports.
                <button
                  key="types-apply"
                  className="btn btn-primary"
                  ref={typesApplyRef}
                  data-testid="post-import-types-apply"
                  onClick={() => void reread()}
                  disabled={busy || reading || !choiceChanged}
                >
                  {readingTypes ? 'Updating…' : 'Update review'}
                </button>
              ) : (
                <button
                  key="confirm"
                  className="btn btn-primary"
                  data-testid="post-import-confirm"
                  onClick={() => void run()}
                  disabled={busy || reading}
                >
                  {busy ? (updatesOnly ? 'Updating…' : 'Importing…') : confirmLabel}
                </button>
              )}
            </span>
          </>
        )
      }
    >
      {blocked && (
        // Announced when choosing to update the posts already here is what stops the import.
        <div className="post-import-problems" data-testid="post-import-problems" tabIndex={-1} data-autofocus role="alert">
          {problems.map((p, i) => (
            <p key={i} className="scope-note danger">
              <TriangleAlert aria-hidden="true" />
              <span>{p}</span>
            </p>
          ))}
        </div>
      )}
      <ReviewSummary
        focusFirst={!blocked}
        rows={summaryGroups(
          [
            // What comes in, and where to.
            // Nothing new: the title and Already here say so once, without a row of Nones.
            withPosts &&
              !nothing && [
                already.length ? 'New posts' : 'Posts',
                !n ? (
                  'None'
                ) : (
                  <>
                    {[plural(n - drafts, 'published', 'published'), drafts ? plural(drafts, 'draft', 'drafts') : '']
                      .filter(Boolean)
                      .join(' and ')}
                    {heldBack > 0 &&
                      (preview.kind === 'wordpress' ? (
                        <span className="import-summary-replaced">{`, ${heldBack === drafts ? (heldBack === 1 ? 'it' : 'all') : `${heldBack.toLocaleString()} of them`} published on the old site`}</span>
                      ) : (
                        `, ${heldBack === drafts ? (heldBack === 1 ? 'it' : 'all') : `${heldBack.toLocaleString()} of them`} kept as ${heldBack === 1 ? 'a draft' : 'drafts'} on import`
                      ))}
                  </>
                )
              ],
            withPosts && ['Into', where],
            !nothing &&
              preview.pages.length > 0 && [
                pagesHere.length ? 'New pages' : 'Pages',
                <span data-testid="post-import-pages-count">
                  {/* Those already here are counted once, with the posts, under Already here. */}
                  {!newPages.length
                    ? 'None'
                    : [
                        plural(newPages.length - pageDrafts, 'published', 'published'),
                        pageDrafts ? plural(pageDrafts, 'draft', 'drafts') : ''
                      ]
                        .filter(Boolean)
                        .join(' and ')}
                </span>
              ]
          ],
          [
            // What it changes of what is here.
            hereCount > 0 && [
              'Already here',
              <span data-testid="post-import-existing-count">
                {alreadyLabel}.
                {updating && !blocked && updates + pageUpdates > 0 && (
                  <span className="import-summary-replaced">
                    {unreadAll || homeKept ? ' Changes made here to the ones updated are lost' : ' Changes made to them here are lost'}
                    {toDrafts ? `, and ${plural(toDrafts, 'published one becomes a draft', 'published ones become drafts')}` : ''}.
                  </span>
                )}
                {updating && !blocked && toPublished > 0 && ` ${plural(toPublished, 'draft is', 'drafts are')} published.`}
              </span>
            ],
            (replaced.length > 0 || offersPages) && [
              'Replaced',
              replaced.length ? (
                <ul className="import-summary-list" data-testid="post-import-replaced">
                  {replaced.map((r) => (
                    <li key={r} className="import-summary-replaced">
                      {r}
                    </li>
                  ))}
                </ul>
              ) : (
                'None'
              )
            ],
            !blocked &&
              !nothing &&
              (offersMenu || headerMenu || footerMenu) && [
                'Site menus',
                [
                  headerMenu && `Replaces the header menu with “${headerMenu.name}”`,
                  footerMenu && `Replaces the footer links with “${footerMenu.name}”`,
                  offersMenu && toMenu && indexMenuLabel(offer).replace(/^Add /, 'Adds ')
                ]
                  .filter(Boolean)
                  .join('. ') || 'Left as they are'
              ],
            !!checkCount &&
              !blocked &&
              !nothing && ['To check', jump(checkFirst, `${checkCount}, listed below`, `${checkCount} to check: go to the list`)]
          ],
          [
            // What is lost on the way in.
            (chosen.pictures > 0 || missing.length > 0) && [
              'Pictures',
              <>
                {chosen.pictures ? `${chosen.pictures.toLocaleString()} found` : 'None found'}
                {!!chosen.downloads?.downloaded && (
                  <span data-testid="post-import-downloaded">{` (${chosen.downloads.downloaded.toLocaleString()} downloaded from the old site)`}</span>
                )}
                {/* HEIC photos and TIFF images come in as the library's web-sized copies, as Assets adds them (#5603). */}
                {!!chosen.converted && (
                  <span data-testid="post-import-converted">
                    {`, ${chosen.converted.toLocaleString()} converted to ${chosen.converted === 1 ? 'a web-sized copy' : 'web-sized copies'}`}
                  </span>
                )}
                {missing.length > 0 && (
                  <>
                    {', '}
                    <span className="import-summary-loss">
                      {jump(
                        'post-import-missing',
                        `${lostCount.toLocaleString()} ${missing.every((m) => m.notFound) ? 'missing' : 'left out'}`,
                        `${plural(lostCount, 'picture', 'pictures')} ${missing.every((m) => m.notFound) ? 'missing' : 'left out'}: go to the list`
                      )}
                    </span>
                    {offered > 0 && !blocked && (
                      <>
                        {', and '}
                        {jump(
                          'post-import-missing',
                          `${offered === lostCount + fileLostCount ? (offered === 1 ? 'it' : 'all') : offered.toLocaleString()} may be downloaded from ${hosts.join(', ')}`,
                          `${offeredWhat(offered)} may be downloaded from ${hosts.join(', ')}: go to Download`
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            ],
            // The files the posts link to (#3876): a PDF menu, a recording.
            (!!chosen.files || filesLeft.length > 0) && [
              'Linked files',
              <>
                {chosen.files ? `${chosen.files.toLocaleString()} found` : 'None found'}
                {filesLeft.length > 0 && ', '}
                {filesLeft.length > 0 && (
                  <span className="import-summary-loss">
                    {jump(
                      'post-import-files',
                      `${(fileLostCount || filesLeft.length).toLocaleString()} not imported`,
                      `${plural(fileLostCount || filesLeft.length, 'linked file', 'linked files')} not imported: go to the list`
                    )}
                    {!missing.length && offered > 0 && !blocked && (
                      <>
                        {', and '}
                        {jump(
                          'post-import-missing',
                          `${offered.toLocaleString()} may be downloaded from ${hosts.join(', ')}`,
                          `${offeredWhat(offered)} may be downloaded from ${hosts.join(', ')}: go to Download`
                        )}
                      </>
                    )}
                  </span>
                )}
              </>
            ],
            (postAddresses.kept > 0 ||
              postAddresses.lost > 0 ||
              chosen.archiveRedirects.kept > 0 ||
              chosen.archiveRedirects.lost.length > 0 ||
              !!chosen.archiveRedirects.feed ||
              preview.pageAddresses.kept > 0 ||
              preview.pageAddresses.lost > 0) && [
              'Old addresses',
              <>
                {addressesSaid}
                {addressesLost > 0 && (
                  <>
                    {addressesSaid ? ', ' : ''}
                    <span className="import-summary-loss">
                      {lostAt
                        ? jump(
                            lostAt,
                            addressesSaid
                              ? `${addressesLost.toLocaleString()} can’t`
                              : `${addressesLost.toLocaleString()} can’t keep working`,
                            `${plural(addressesLost, 'old address', 'old addresses')} can’t keep working: go to the list that says why`
                          )
                        : addressesSaid
                          ? `${addressesLost.toLocaleString()} can’t`
                          : `${addressesLost.toLocaleString()} can’t keep working`}
                    </span>
                  </>
                )}
                {chosen.archiveRedirects.feed && (
                  <div data-testid="post-import-feed">
                    The old feed, <code>{chosen.archiveRedirects.feed}</code>, goes to the website’s feed (<code>{RSS_HREF}</code>) whenever
                    the website has one: it needs a public URL and a published post in its feed.
                  </div>
                )}
                {chosen.archiveRedirects.lost.length > 0 && (
                  <ul className="import-summary-list" data-testid="post-import-archives-lost">
                    {lostByReason(chosen.archiveRedirects.lost).map(({ reason, froms }) => (
                      <li key={reason}>
                        {listed(froms)} can’t keep working: {reason}.
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ],
            // A website's own files (#4562): kept, though the pages take the theme's design.
            !!preview.siteFiles && ['Kept in Assets', <span data-testid="post-import-site-kept">{siteKept(preview.siteFiles)}</span>],
            // Each reason as the reader gave it: one may cover several items, so they are listed rather than counted.
            preview.skipped.length > 0 && [
              'Not imported',
              <ul className="import-summary-list">
                {(skippedLong ? preview.skipped.map((s) => s.replace(NAMES, '')) : preview.skipped).map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            ]
          ],
          [
            // Where it comes from, and what it brings along.
            [
              'From',
              <>
                {sourceOf(preview)}
                {preview.readNote && (
                  <div data-testid="post-import-read-note">
                    <TriangleAlert className="import-review-warn" aria-hidden="true" /> {preview.readNote}
                  </div>
                )}
              </>
            ],
            settingRows.length > 0 && [
              'Site settings',
              <span data-testid="post-import-settings-summary">
                {settingsReady.length ? settingsSaid(settingsReady.map((x) => SETTING_LABELS[x.key])) : 'Left as they are'}
              </span>
            ],
            // Each kind as a labelled pair on its own line: the names hold commas of their own.
            newTerms.length > 0 && [
              'New categories and tags',
              newTerms.length === 1 ? (
                newTerms[0]
              ) : (
                <ul className="import-summary-list">
                  {newTerms.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              )
            ],
            authorsSaid.length > 0 && [
              'Author profiles',
              authorsSaid.length === 1 ? (
                <span data-testid="post-import-authors">{authorsSaid[0]}</span>
              ) : (
                <ul className="import-summary-list" data-testid="post-import-authors">
                  {authorsSaid.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              )
            ],
            // A WordPress site's SEO plugin keeps each post's and page's search title and description: the review says whether they came.
            preview.kind === 'wordpress' &&
              (n > 0 || newPages.length > 0) && [
                'Search settings',
                <span data-testid="post-import-search-settings">
                  {searchSettingsSaid(preview.searchSettings, preview.pageSearchSettings, n, newPages.length, fromSource)}
                </span>
              ]
          ]
        )}
      >
        {busy ? (
          `You can undo this ${updatesOnly ? 'update' : 'import'} in one step once it is done.`
        ) : typesChanged && !readingTypes ? (
          <span className="import-summary-stale">
            These counts are for the post types as they were. Update the review to see the ticked ones.
          </span>
        ) : fieldsChanged && !readingTypes ? (
          <span className="import-summary-stale">Update the review to bring the custom fields as ticked.</span>
        ) : blocked ? (
          'Nothing has been imported.'
        ) : nothing ? (
          `Nothing new to import. ${offersTypes && preview.postTypes!.some((t) => !t.chosen && t.count) ? 'Tick another post type, or choose' : 'Choose'} to update what is already here to bring in its changes.`
        ) : (
          `Nothing changes until you ${updatesOnly ? 'update' : 'import'}, and you can undo it in one step.`
        )}
      </ReviewSummary>
      {choices.length > 0 && (
        <section className="import-review-group post-import-choices" aria-labelledby="post-import-choices">
          <ReviewHeading id="post-import-choices">
            {blocked || nothing ? 'Choices' : updatesOnly ? 'Before you update' : 'Before you import'}
          </ReviewHeading>
          {choices}
        </section>
      )}
      {picturesSection}
      {filesSection}
      {chosen.oldSiteLinks.length > 0 && <OldSiteLinks links={chosen.oldSiteLinks} site={preview.site} />}
      {skippedLong && (
        <ReviewDisclosure className="import-review-group" summary="What is not imported, item by item">
          <ul className="import-names single">
            {preview.skipped.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </ReviewDisclosure>
      )}
      {blocked ? (
        <ReviewDisclosure
          className="import-review-group"
          summary={`The ${n + updates + newPages.length + pageUpdates ? madeLabel(n + updates, newPages.length + pageUpdates) : madeLabel(preview.posts.length, preview.pages.length)} it would import`}
        >
          {posts}
        </ReviewDisclosure>
      ) : (
        posts
      )}
    </Modal>
  );
}
