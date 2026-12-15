import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { keptLinkNotes, settleNotes, updateLinkNotes } from '@shared/kept-page-notes';
import { CircleCheck, Download, FileDown, TriangleAlert } from 'lucide-react';
import type {
  ContentImportTarget,
  PostImportComparison,
  PostImportDestination,
  PostImportDifference,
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
import { oldTypeBase } from '@shared/api';
import { archiveFolderProblem, oldArchiveFolder } from '@shared/redirects';
import { formatCalendarDate } from '@shared/dates';
import { RSS_HREF } from '@shared/rss-files';
import { indexMenuLabel, indexMenuOffer, indexMenuSaid } from '../lib/page-navigation';
import { api, getState, openPage, setState, toast, undoAction, useStore } from '../store';
import { openSiteSettings } from '../lib/site-settings';
import { contentMode } from '../lib/content-mode';
import { Facts, Modal, Spinner } from '../components/ui';
import { Disclosure } from '../components/Disclosure';
import { flushOpenPost, saveOpenPost } from '../lib/post-draft';
import { postReadProgressText } from '../lib/post-read';
import { detailsSwitchLabel, heldDraftsSentence, namesTerms } from '../lib/post-import-summary';
import { enterToggles, ReviewDisclosure, ReviewHeading, ReviewJump, ReviewSummary, summaryGroups } from './ImportReview';
import { openImport } from './ImportDialog';
import { CustomFieldList, CustomFieldSampleTable } from './PostImportFields';
import { keepable, PostImportRedirections } from './PostImportRedirections';
import './ImportReview.css';
import { absentTypes, absentTypesAdvice, absentTypesSaid, isFeaturedLeftNote, isPicturesNotFoundNote } from '@shared/post-import-notes';
import { lostFiles, lostFilesAdvice } from '@shared/post-import-files';
import {
  approved,
  commentedItems,
  COMMENT_SERVICE_NOTE,
  commentsCounted,
  threadAddress,
  threadItems,
  threadLine,
  type CommentedItem
} from '@shared/post-import-comments';
import { languageKey } from '@shared/languages';
import { languageName } from '../lib/language-name';
import {
  chooseMenuPlace,
  languagePlaceName,
  menuChoices,
  menuFits,
  menuLanguagesFor,
  menuPartAt,
  menusImportedSaid,
  placeMenus,
  siteShellMark,
  startLanguage,
  type MenuPart,
  type MenuPlace,
  type MenuPlaces
} from '../lib/import-menus';

/** The post types a review brings, in the order it lists them (#2132). */
const chosenTypes = (p: PostImportPreview) => (p.postTypes ?? []).filter((t) => t.chosen).map((t) => t.type);
/** `types` in the order the review lists them, so the same choice always reads the same. */
const ordered = (p: PostImportPreview, types: string[]) => (p.postTypes ?? []).map((t) => t.type).filter((t) => types.includes(t));
/** The custom fields a review brings, by meta key, in the order it lists them (#3879). */
const chosenFields = (p: PostImportPreview) => (p.customFields ?? []).filter((f) => f.chosen).map((f) => f.key);
/**
 * The custom fields review `p` adds to a collection of records whose layout is still its own starting one (#6142): those
 * the author may show on its pages, which otherwise stay in the editor alone.
 */
const showable = (p: PostImportPreview) =>
  p.collection.records && !p.collection.records.edited ? (p.customFields ?? []).filter((f) => f.chosen && !f.existing) : [];
/** No field shown (#6142). */
const NONE_SHOWN: ReadonlySet<string> = new Set();
/** The name of the link a new collection adds to the site's menus: its own, for one made for a custom type (#6142). */
const menuName = (p: PostImportPreview) => (p.collection.forType ? p.collection.name : undefined);
/** `set` with `key` in it or not, as `on` says. */
const toggled = (set: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> => {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};
/** Of `shown`, the fields review `p` shows on its records' pages (#6142), by meta key, in the order it lists them. */
const shownFields = (p: PostImportPreview, shown: ReadonlySet<string>) => showable(p).flatMap((f) => (shown.has(f.key) ? [f.key] : []));
/**
 * The bases offered for the custom post types whose old addresses the site gave no evidence of (#6154), by type: as
 * the review has each, confirmed (`on`) or not.
 */
type TypeBaseChoices = Record<string, { on: boolean; value: string }>;
const typeBasesOf = (p: PostImportPreview): TypeBaseChoices =>
  Object.fromEntries((p.postTypes ?? []).flatMap((t) => (t.address ? [[t.type, { on: t.address.confirmed, value: t.address.base }]] : [])));
/** Whether `bases` ask for other than review `p` has: a base confirmed or not, or another base confirmed. */
const typeBasesChanged = (p: PostImportPreview, bases: TypeBaseChoices) =>
  (p.postTypes ?? []).some((t) => {
    const b = t.address && bases[t.type];
    return !!b && (b.on !== t.address!.confirmed || (b.on && oldTypeBase(b.value) !== t.address!.base));
  });
/**
 * The bases as Update review would send them: the author's for the types ticked, and the review's own for the rest,
 * whose rows are not shown, so a change made before a type was unticked waits until it is ticked again.
 */
const sentBases = (p: PostImportPreview, bases: TypeBaseChoices, types: string[]): TypeBaseChoices =>
  Object.fromEntries(Object.entries(typeBasesOf(p)).map(([type, own]) => [type, types.includes(type) && bases[type] ? bases[type] : own]));
/** The bases confirmed in `bases`, by type, as Update review sends them. */
const confirmedBases = (bases: TypeBaseChoices) =>
  Object.fromEntries(Object.entries(bases).flatMap(([type, b]) => (b.on && oldTypeBase(b.value) ? [[type, oldTypeBase(b.value)!]] : [])));
/**
 * The folders offered for the groupings whose archives' place on the old site its source doesn't say (#6198), by the
 * taxonomy's key: as the review has each, given (`on`) or not, one it refused too.
 */
type ArchiveFolderChoices = Record<string, { on: boolean; value: string }>;
const archiveFoldersOf = (p: PostImportPreview): ArchiveFolderChoices =>
  Object.fromEntries((p.archiveFolders ?? []).map((f) => [f.taxonomy, { on: f.confirmed || !!f.problem, value: f.folder }]));
/** Whether `folders` ask for other than review `p` has: a folder given or not, or another one given. */
const archiveFoldersChanged = (p: PostImportPreview, folders: ArchiveFolderChoices) =>
  Object.entries(archiveFoldersOf(p)).some(([key, was]) => {
    const now = folders[key];
    return !!now && (now.on !== was.on || (now.on && oldArchiveFolder(now.value) !== was.value));
  });
/** The folders given in `folders`, by the taxonomy's key, as Update review sends them. */
const givenFolders = (folders: ArchiveFolderChoices) =>
  Object.fromEntries(Object.entries(folders).flatMap(([key, f]) => (f.on ? [[key, oldArchiveFolder(f.value)]] : [])));
/** `keys` in the order the review lists its custom fields. */
const orderedFields = (p: PostImportPreview, keys: string[]) => (p.customFields ?? []).map((f) => f.key).filter((k) => keys.includes(k));
/** What a value of each kind of custom field is, as the review says a field is one (#6144). */
const FIELD_VALUES: Record<NonNullable<PostImportPreview['customFields']>[number]['type'], string> = {
  string: 'text',
  number: 'a number',
  boolean: 'yes or no',
  date: 'a date',
  link: 'a web address',
  enum: 'a choice'
};
/** The custom fields a review changes to the kind the export says (#6144), by meta key. */
const convertedFields = (p: PostImportPreview) => (p.customFields ?? []).filter((f) => f.conflict?.conversion?.chosen).map((f) => f.key);
/** The fields the review reads as links to the posts their values name (#6146), by the author's choice. */
const linkedFields = (p: PostImportPreview) => (p.customFields ?? []).filter((f) => f.ids?.chosen && !f.ids.fixed).map((f) => f.key);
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

/**
 * What putting a WordPress menu in a part of the site does (#3706), in every language without its own version of it or on
 * one language's pages alone (#6312), or leaving it out, said before it is chosen.
 */
function menuNote(m: PostImportMenu, at: MenuPlace | 'none'): string {
  if (at === 'none') return 'The site’s own menu stays as it is.';
  const offer = menuPartAt(m, at);
  if ('refused' in offer) return offer.refused;
  const { part, language } = at;
  const where = part === 'header' ? 'header menu’s' : 'footer’s';
  const name = language && languageName(language);
  const said = [
    offer.creates
      ? `${name} pages get a ${part} of their own, a copy of the one they would show, with this menu’s ${plural(offer.links, 'link', 'links')} in it.`
      : `Its ${plural(offer.links, 'link replaces', 'links replace')} the ${name ? `${name} ` : ''}${where} links.`
  ];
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

const terms = (p: PostImportPreviewPost) => [
  ...p.categories,
  ...p.tags.map((t) => `#${t}`),
  // Its terms of the groupings a WordPress site's own taxonomies fill (#6153).
  ...(p.groupings ?? []).flatMap((g) => g.terms)
];

/** A post with something to read: its title and state, then each change on the way in, at reading size. */
function PostRow({ p, language, keep }: { p: PostImportPreviewPost; language?: string; keep?: KeepBox }) {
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
      {/* A post already here listed for its notes alone keeps the box it had in the fold (#6316). */}
      {keep && (
        <label className="post-import-keep">
          <input
            type="checkbox"
            checked={keep.on}
            disabled={keep.disabled}
            aria-label={`Keep the version in this project: “${p.title}”`}
            onChange={(e) => keep.set(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => keep.set(!keep.on))}
            data-testid="post-import-keep"
          />{' '}
          Keep the version in this project
        </label>
      )}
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
/** A box that keeps a post already here as it is while the rest are updated (#5708): its name begins with its label. */
type KeepBox = { on: boolean; disabled: boolean; set: (on: boolean) => void };

function PlainPostRow({ p, language, full, keep }: { p: PostImportPreviewPost; language?: string; full: boolean; keep?: KeepBox }) {
  const filed = terms(p);
  return (
    <li className={`post-import-line${p.draft ? ' draft' : ''}${full ? ' full' : ''}`} data-testid="post-import-row">
      {keep && (
        <label className="post-import-line-keep">
          <input
            type="checkbox"
            checked={keep.on}
            disabled={keep.disabled}
            aria-label={`Keep the version in this project: “${p.title}”`}
            onChange={(e) => keep.set(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => keep.set(!keep.on))}
            data-testid="post-import-keep"
          />{' '}
          Keep
        </label>
      )}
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
function PlainPosts({
  posts,
  language,
  keep
}: {
  posts: PostImportPreviewPost[];
  language?: string;
  /** While the posts already here are updated, each one's box to keep it as it is instead (#5708). */
  keep?: (p: PostImportPreviewPost) => KeepBox | undefined;
}) {
  const [on, setOn] = useState(false);
  const short = posts.length < FULL_UNDER;
  const more = posts.some((p) => oldOf(p).length || p.pictures || namesTerms(p) || p.route.length > 48);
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
          {detailsSwitchLabel(posts)}
        </label>
      )}
      <ul className={`post-import-lines${more ? '' : ' wrap'}`}>
        {posts.map((p, i) => (
          // By the post, so a box keeps its post when the lines around it change (#5708).
          <PlainPostRow key={p.key ?? `#${i}`} p={p} language={language} full={full} keep={keep?.(p)} />
        ))}
      </ul>
    </>
  );
}

/** What updating a post already here would change of it, as its row names it (#5708). */
const DIFFERENCE_WORDS: Record<PostImportDifference, string> = {
  title: 'title',
  text: 'text',
  excerpt: 'excerpt',
  date: 'date',
  status: 'status',
  categories: 'categories',
  tags: 'tags',
  groupings: 'groupings',
  pictures: 'pictures',
  byline: 'byline',
  fields: 'custom fields',
  search: 'search settings',
  addresses: 'old addresses'
};
/** Those named by one word that takes "differs". */
const ONE_THING: readonly PostImportDifference[] = ['title', 'text', 'excerpt', 'date', 'status', 'byline'];

/** Words as a sentence lists them: "a", "a and b", "a, b and c". */
const listSaid = (words: string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : (words[0] ?? '');

/**
 * What differs between a post already here and the source's version of it (#5708): "Its text and tags differ from the
 * folder." Never which of them changed: the project keeps no copy of what the import brought before.
 */
export const differsSaid = (d: PostImportDifference[], from: string) =>
  `Its ${listSaid(d.map((x) => DIFFERENCE_WORDS[x]))} ${d.length === 1 && ONE_THING.includes(d[0]) ? 'differs' : 'differ'} from ${from}.`;

/**
 * The custom fields a comparison counts instead of listing (#6226): "2 other custom fields are the same. 1 custom field
 * isn’t part of this update, so it keeps its value."
 */
export const customFieldsRest = ({ same, left }: { same: number; left: number }) =>
  [
    same ? plural(same, 'other custom field is the same.', 'other custom fields are the same.') : '',
    left
      ? `${plural(left, 'custom field isn’t', 'custom fields aren’t')} part of this update, so ${left === 1 ? 'it keeps its value' : 'they keep their values'}.`
      : ''
  ]
    .filter(Boolean)
    .join(' ');

/**
 * A post already here beside the source's version of it (#5708): each short value that differs, then each run of
 * paragraphs that differs, the project's and the source's side by side (stacked where the dialog is narrow). A long
 * one shows its first pages, with a button for the rest.
 */
function Comparison({ c, from, more }: { c: PostImportComparison; from: string; more?: { busy: boolean; show: () => void } }) {
  const none = <span className="muted">None</span>;
  const blank = <span className="muted">Empty text</span>;
  const side = (label: string, paragraphs: string[], empty: string) => (
    <div className="post-import-compare-side" role="group" aria-label={label}>
      <span className="post-import-compare-label" aria-hidden="true">
        {label}
      </span>
      {paragraphs.length ? paragraphs.map((t, i) => <p key={i}>{t}</p>) : <p className="muted">{empty}</p>}
    </div>
  );
  const there = `In ${from}`;
  return (
    <div className="post-import-compare" data-testid="post-import-compare">
      {c.fields.length > 0 && (
        <table className="post-import-compare-fields">
          <thead>
            <tr>
              <td />
              <th scope="col">In this project</th>
              <th scope="col">{there}</th>
            </tr>
          </thead>
          <tbody>
            {c.fields.map((f, i) => (
              <tr key={i}>
                <th scope="row">{f.label}</th>
                <td>{f.here || (f.blank?.here ? blank : none)}</td>
                <td>{f.incoming || (f.blank?.incoming ? blank : none)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.customFields && (c.customFields.same > 0 || c.customFields.left > 0) && (
        <p className="post-import-compare-same" data-testid="post-import-compare-fields-rest">
          {customFieldsRest(c.customFields)}
        </p>
      )}
      {c.runs.map((r, i) => (
        <div key={i} className="post-import-compare-run">
          {r.same && <p className="post-import-compare-same">The same words, with other formatting or links.</p>}
          <div className="post-import-compare-sides">
            {side('In this project', r.here, 'Not in this project')}
            {side(there, r.incoming, `Not in ${from}`)}
          </div>
        </div>
      ))}
      {(!!c.more || c.cut || !!c.customFields?.more) && (
        <p className="post-import-compare-more">
          {[
            c.customFields?.more ? plural(c.customFields.more, 'more custom field differs.', 'more custom fields differ.') : '',
            c.more ? plural(c.more, 'more paragraph differs.', 'more paragraphs differ.') : c.cut ? 'Long paragraphs are cut short.' : ''
          ]
            .filter(Boolean)
            .join(' ')}{' '}
          {more && (
            <button type="button" className="btn small" disabled={more.busy} onClick={more.show}>
              {more.busy ? 'Showing…' : 'Show all of it'}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * A post already here that differs from the source's version of it (#5708), or a page (#6213): its title, what differs,
 * and a disclosure to compare the two. While the posts and pages already here are updated, a box keeps this one as it
 * is instead.
 */
function DifferRow({
  p,
  from,
  notes,
  keep,
  compare,
  named,
  compareId,
  said
}: {
  p: { title: string; draft: boolean; route: string };
  from: string;
  /** What it says of the post or page: what updating it changes, or that it stays as it is. */
  said: string;
  notes: string[];
  keep?: { on: boolean; disabled: boolean; set: (on: boolean) => void };
  compare: { c?: PostImportComparison; more?: { busy: boolean; show: () => void } };
  /** How its controls name it: its title, with its address where another one here has the same title. */
  named: string;
  compareId: string;
}) {
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-differs-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
        <span className="import-review-meta mono">{p.route}</span>
      </div>
      <p className="post-import-differs-what">{said}</p>
      {keep && (
        <label className="post-import-keep">
          <input
            type="checkbox"
            checked={keep.on}
            disabled={keep.disabled}
            aria-label={`Keep the version in this project: ${named}`}
            onChange={(e) => keep.set(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => keep.set(!keep.on))}
            data-testid="post-import-keep"
          />{' '}
          Keep the version in this project
        </label>
      )}
      {notes.length > 0 && (
        <ul className="post-import-notes">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {compare.c &&
        (compare.c.fields.length > 0 ||
          compare.c.runs.length > 0 ||
          !!compare.c.more ||
          compare.c.cut ||
          !!compare.c.customFields?.more) && (
          <Disclosure
            className="post-import-compare-toggle"
            summary="Compare"
            summaryId={compareId}
            summaryLabel={`Compare the versions of ${named}`}
            testId="post-import-compare-toggle"
          >
            <Comparison c={compare.c} from={from} more={compare.more} />
          </Disclosure>
        )}
    </li>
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
const settingShown = (key: PostImportSettingKey, value: string) =>
  !value ? 'none' : key === 'name' || key === 'tagline' ? `“${value}”` : value;

/** What a setting's choice says of it, beside its box: what the project has now, or why it can't come as it is. */
function settingNote(x: PostImportSetting, offered: boolean): string {
  if (x.same) return 'The project has this already.';
  if (x.problem && isPicture(x.key)) return `It was not found: ${x.problem}.${offered ? ' Download it below to bring it.' : ''}`;
  if (x.problem) return `It can’t come: ${x.problem}`;
  const now = settingShown(x.key, x.now);
  return `${x.key === 'icon' ? 'It becomes the favicon. ' : x.key === 'logo' ? 'It becomes the publisher’s logo. ' : ''}Now: ${now}${/[.!?]”$/.test(now) ? '' : '.'}`;
}

function importLabel(made: number, updated: number, pages = 0, updatedPages = 0): string {
  const make = made || pages ? `Import ${madeLabel(made, pages)}` : '';
  if (!updated && !updatedPages) return make;
  if (!make) return `Update ${updatedNames(updated, updatedPages)}`;
  return pages || updatedPages
    ? `${make}, and update ${updatedNames(updated, updatedPages)}`
    : `${make} and update ${updated.toLocaleString()}`;
}

/**
 * What an import did, for its notice: "Imported 3 posts.", "Updated 2 posts.", "Imported 3 posts and updated 2.",
 * "Imported 3 posts and 2 pages.", and the posts and pages already here kept as they were (#5708, #6213): "Updated a
 * post. Kept 1 post and 2 pages as they were."
 */
function importedLabel(made: number, updated: number, pages = 0, updatedPages = 0, kept = 0, keptPages = 0): string {
  const make = made || pages || (!updated && !updatedPages && !kept && !keptPages) ? `Imported ${madeLabel(made, pages)}` : '';
  const keptSaid = kept || keptPages ? `Kept ${updatedNames(kept, keptPages)} as ${kept + keptPages === 1 ? 'it was' : 'they were'}.` : '';
  const did =
    !updated && !updatedPages
      ? make
        ? `${make}.`
        : ''
      : !make
        ? `Updated ${updatedNames(updated, updatedPages)}.`
        : pages || updatedPages
          ? `${make}, and updated ${updatedNames(updated, updatedPages)}.`
          : `${make} and updated ${updated.toLocaleString()}.`;
  return [did, keptSaid].filter(Boolean).join(' ');
}

/** A page the author should read before importing: kept as a draft, its old address lost, or changed on the way. */
const pageNeedsCheck = (p: PostImportPreviewPage) => !!(p.draftReason || p.lostAddress || p.notes.length);

/** A note the review's list of pictures left out says better, by file (#5953). */
const listedNote = (x: string) => isPicturesNotFoundNote(x) || isFeaturedLeftNote(x);

/** A file's name from its address, without a query or fragment. */
const fileName = (ref: string) => ref.split(/[?#]/)[0].split('/').pop() || ref;

/**
 * The pictures left out, each once (#5953): the review has a row for each place one goes, so a picture two posts show is
 * one loss with two places to put it back, in the order the review first names them.
 */
function byPicture(
  rows: PostImportPreview['missing']
): Array<{ file: string; ref: string; problem: string; posts: string[]; featured: string[]; text: string[] }> {
  const out = new Map<string, { file: string; ref: string; problem: string; posts: string[]; featured: string[]; text: string[] }>();
  for (const m of rows) {
    const g = out.get(m.ref) ?? { file: fileName(m.ref), ref: m.ref, problem: m.problem, posts: [], featured: [], text: [] };
    if (!g.posts.includes(m.post)) g.posts.push(m.post);
    // A post can show it in its text and have it as its featured picture too: both are said.
    const uses = m.featured ? g.featured : g.text;
    if (!uses.includes(m.post)) uses.push(m.post);
    out.set(m.ref, g);
  }
  return [...out.values()];
}

/** Where a picture goes, as a sentence says it: "in “A”, and as the featured picture of “B”". */
const placesSaid = (g: { featured: string[]; text: string[] }) => {
  return [g.text.length ? `in ${titlesSaid(g.text)}` : '', g.featured.length ? `as the featured picture of ${titlesSaid(g.featured)}` : '']
    .filter(Boolean)
    .join(', and ');
};

/** "It is not in the chosen folder", said once of every picture: "None of them is in the chosen folder." */
const noneOf = (problem: string) => {
  const where = /^it is not (in .+)$/.exec(problem)?.[1];
  return where ? `None of them is ${where}.` : '';
};

/** Titles as a sentence names them: “A”, “A” and “B”, “A”, “B” and “C”. */
const titlesSaid = (titles: string[]) => {
  const q = titles.map((t) => `“${t}”`);
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : (q[0] ?? '');
};

/** A page's new address, and the old one it keeps working when that is another. */
const pageMeta = (p: PostImportPreviewPage) => (p.redirectFrom ? `${p.route} (was ${p.redirectFrom})` : p.route);

/**
 * A page with something to read: its title and state, its address, then each change on the way in. One already here
 * has a box that keeps it as it is while the rest are updated (#6213).
 */
function PageRow({ p, keep }: { p: PostImportPreviewPage; keep?: KeepBox }) {
  const changes = [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes];
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-page-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
      </div>
      <span className="import-review-meta">{pageMeta(p)}</span>
      {keep && (
        <label className="post-import-keep">
          <input
            type="checkbox"
            checked={keep.on}
            disabled={keep.disabled}
            aria-label={`Keep the version in this project: “${p.title}”`}
            onChange={(e) => keep.set(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => keep.set(!keep.on))}
            data-testid="post-import-page-keep"
          />{' '}
          Keep the version in this project
        </label>
      )}
      <ul className="post-import-notes">
        {changes.filter(Boolean).map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </li>
  );
}

/**
 * Pages that come in as they are, or are already here: one line each, their title, state and address. While the pages
 * already here are updated, each one's box keeps it as it is instead (#6213).
 */
function PlainPages({ pages, keep }: { pages: PostImportPreviewPage[]; keep?: (p: PostImportPreviewPage) => KeepBox | undefined }) {
  return (
    <ul className="post-import-lines">
      {pages.map((p, i) => (
        // By the page, so a box keeps its page when the lines around it change.
        <PlainPageRow key={p.key ?? `#${i}`} p={p} keep={keep?.(p)} />
      ))}
    </ul>
  );
}

function PlainPageRow({ p, keep }: { p: PostImportPreviewPage; keep?: KeepBox }) {
  return (
    <li className={`post-import-line${p.draft ? ' draft' : ''} full`} data-testid="post-import-page-row">
      {keep && (
        <label className="post-import-line-keep">
          <input
            type="checkbox"
            checked={keep.on}
            disabled={keep.disabled}
            aria-label={`Keep the version in this project: “${p.title}”`}
            onChange={(e) => keep.set(e.target.checked)}
            onKeyDown={(e) => enterToggles(e, () => keep.set(!keep.on))}
            data-testid="post-import-page-keep"
          />{' '}
          Keep
        </label>
      )}
      <span className="post-import-line-title">
        <b>{p.title}</b>
        {p.draft && <span className="badge">Draft</span>}
      </span>
      {/* Its whole address and the one it had, wrapping rather than cut short. */}
      <span className="post-import-line-more">
        <span className="import-review-meta">{pageMeta(p)}</span>
      </span>
    </li>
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
              ? l.unverified
                ? `, kept but unverified: it sends visitors to ${l.to}${l.pending ? ' once a post in that archive is published' : ''}`
                : l.pending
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

/** The posts and pages whose readers' comments stay on the old site (#6284), and what a comment service does for them. */
function ReaderComments({ items }: { items: CommentedItem[] }) {
  const label = `${commentsCounted(items)} ${items.length === 1 && items[0].comments === 1 ? 'is' : 'are'} not imported`;
  const list = (
    <>
      <p className="import-review-what">
        {COMMENT_SERVICE_NOTE} Keep the old site, or a copy of it, until you have saved the conversations you want. This list is in the
        import’s results too, for you to copy.
      </p>
      <ul className="import-names single" data-testid="post-import-comments-list">
        {items.map((x, i) => (
          <li key={i}>
            <b>{x.title}</b>
            {x.kind === 'page' ? ' (page)' : ''}: {approved(x.comments)}
          </li>
        ))}
      </ul>
    </>
  );
  return items.length <= OLD_LINKS_SHOWN ? (
    <section className="import-review-group" aria-labelledby="post-import-comments">
      <ReviewHeading id="post-import-comments">{label}</ReviewHeading>
      {list}
    </section>
  ) : (
    <div id="post-import-comments">
      <ReviewDisclosure className="import-review-group" summary={label}>
        {list}
      </ReviewDisclosure>
    </div>
  );
}

/** The old archive addresses that can't keep working, by why: every one of a collection without archives has one reason. */
/**
 * What the review says of the later pages of the old posts page and archives an import keeps (#6286): each goes to the
 * page here that lists the post it listed first, which is the page of its own number while both list as many a page.
 */
function numberedSaid({ addresses: n, there, here }: NonNullable<PostImportPreview['archiveRedirects']['numbered']>): string {
  const them = n === 1 ? 'One of them is a later page' : `${n.toLocaleString()} of them are later pages`;
  const what = `${them} of the old site’s posts page and archives`;
  if (there === undefined)
    return `${what}. The export doesn’t say how many posts a page the old site listed, so each goes to the page of the same number here, while there is one.`;
  if (there === here) return `${what}, each sent to the page of the same number here.`;
  return `${what}. The old site listed ${plural(there, 'post', 'posts')} a page and this website lists ${here.toLocaleString()}, so each goes to the page here that lists the first post it listed, and none goes past the last page here.`;
}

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

/** Names as a sentence lists them: `A`, `A and B`, `A, B and C`. */
const namesAnd = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');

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
  const [read, setPreview] = useState(first);
  // Posts imported before are skipped unless the author chooses to update them from the source (#1519).
  const [existing, setExisting] = useState<PostImportExisting>('skip');
  // While they are updated, those kept as they are instead, by their entries (#5708).
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  // And the pages already here kept as they are, by their IDs (#6213).
  const [keptPages, setKeptPages] = useState<ReadonlySet<string>>(() => new Set());
  // The old site's redirects left out (#6157), by their rules' IDs: every other the review can keep is confirmed by Import.
  const [redirectsLeft, setRedirectsLeft] = useState<ReadonlySet<string>>(() => new Set());
  // With pages (#6213) or posts (#6316) kept as they are, what the texts linking to them say of their becoming drafts,
  // as importing says.
  const preview = useMemo(() => {
    const changed = existing === 'update' ? keptLinkNotes(read.draftLinkNotes, keptPages, read.draftPostLinkNotes, kept) : null;
    if (!changed?.size) return read;
    const settle = <T extends { notes: string[] }>(x: T): T => {
      const notes = settleNotes(x.notes, changed);
      return notes === x.notes ? x : { ...x, notes };
    };
    return { ...read, posts: read.posts.map(settle), pages: read.pages.map(settle) };
  }, [read, existing, keptPages, kept]);
  const [busy, setBusy] = useState(false);
  // The post types ticked, which the review shown brings once it is read again with them.
  const [types, setTypes] = useState(() => chosenTypes(first));
  // The custom fields ticked (#3879), which the review brings once it is read again with them.
  const [fields, setFields] = useState(() => chosenFields(first));
  // The bases ticked for the custom post types a dump gave none for (#6154), which the review keeps once read again with them.
  const [bases, setBases] = useState(() => typeBasesOf(first));
  // And the folders ticked for the site's own taxonomies' archives (#6198), the same way.
  const [archiveFolders, setArchiveFolders] = useState(() => archiveFoldersOf(first));
  // Into a collection of records, the fields the import adds that its pages show (#6142), by meta key: none until ticked,
  // as importing a field is no consent to publish it. Sent when importing; a field the review doesn't add is left out.
  // Kept for the collection, and the custom type, they were ticked for alone: another's field of the same key starts unticked.
  const [shownFor, setShownFor] = useState<{ at: string; keys: ReadonlySet<string> }>(() => ({ at: '', keys: new Set() }));
  const shownAt = `${preview.collection.id}\n${preview.collection.forType?.type ?? ''}`;
  const showFields = shownFor.at === shownAt ? shownFor.keys : NONE_SHOWN;
  const setShowFields = (keys: ReadonlySet<string>) => setShownFor({ at: shownAt, keys });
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
  const sending = sentBases(preview, bases, types);
  const basesChanged = typeBasesChanged(preview, sending);
  // A base ticked that is no path from the old site's address can't be confirmed.
  const basesInvalid = Object.values(sending).some((b) => b.on && !oldTypeBase(b.value));
  const foldersChanged = archiveFoldersChanged(preview, archiveFolders);
  // A folder ticked that no old address could be in can't be sent.
  const foldersInvalid = (preview.archiveFolders ?? []).some(({ taxonomy }) => {
    const f = archiveFolders[taxonomy];
    return !!f?.on && !!archiveFolderProblem(oldArchiveFolder(f.value));
  });
  // Any waits for Update review.
  const choiceChanged = typesChanged || fieldsChanged || basesChanged || foldersChanged;
  // The latest review this dialog holds, for a read that comes back after it closed.
  const shown = useRef(preview.id);
  shown.current = preview.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const typesRef = useRef<HTMLSpanElement>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLSpanElement>(null);
  const startersRef = useRef<HTMLDivElement>(null);
  // Read again, the control that had focus is gone or was disabled: focus goes back to the choice made, once it can take
  // it. A starter page's choice is named by its page's key (#3097).
  const refocus = useRef<
    | 'types'
    | 'into'
    | 'front'
    | 'postsPage'
    | 'translations'
    | 'editions'
    | 'download'
    | `starter:${string}`
    | `settings:${string}`
    | `convert:${string}`
    | `links:${string}`
    | null
  >(null);
  const postsPageRef = useRef<HTMLSelectElement>(null);
  // Where the ticked post types go (#6142): the collection the review was opened for, or one made for a custom type.
  const intoRef = useRef<HTMLSelectElement>(null);
  const translationsRef = useRef<HTMLInputElement>(null);
  const editionsRef = useRef<HTMLInputElement>(null);
  // The fields whose kind the export and the project disagree on (#6144), each with its choice.
  const kindsRef = useRef<HTMLDivElement>(null);
  // The fields whose values may be read as links to the posts they name (#6146), each with its choice.
  const linksRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLSpanElement>(null);
  const typesApplyRef = useRef<HTMLButtonElement>(null);
  // Update review was for the custom fields alone: focus goes back to them, not the post types.
  const fieldsApplied = useRef(false);
  // Or for the folders of the old site's archives alone (#6198).
  const archiveFoldersRef = useRef<HTMLSpanElement>(null);
  const foldersApplied = useRef(false);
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
        : was === 'postsPage'
          ? postsPageRef.current
          : was === 'into'
            ? intoRef.current
            : was === 'translations'
              ? translationsRef.current
              : was === 'editions'
                ? editionsRef.current
                : was.startsWith('starter:')
                  ? startersRef.current
                  : was.startsWith('settings:')
                    ? settingsRef.current
                    : was.startsWith('convert:')
                      ? kindsRef.current
                      : was.startsWith('links:')
                        ? linksRef.current
                        : was === 'download'
                          ? downloadRef.current
                          : typesRef.current;
    if (
      at &&
      at !== document.body &&
      !(at as HTMLInputElement).disabled &&
      !own?.contains(at) &&
      !(was === 'types' && (fieldsRef.current?.contains(at) || archiveFoldersRef.current?.contains(at))) &&
      at !== typesApplyRef.current
    )
      return;
    if (was === 'front') return frontRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    if (was === 'postsPage') return postsPageRef.current?.focus();
    if (was === 'into') return intoRef.current?.focus();
    if (was === 'translations') return translationsRef.current?.focus();
    if (was === 'editions') return editionsRef.current?.focus();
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
    // A field's choice of kind (#6144), or of reading its values as links (#6146), by its meta key, or the first choice left.
    if (was.startsWith('convert:') || was.startsWith('links:')) {
      const choices = was.startsWith('links:') ? linksRef.current : kindsRef.current;
      const key = was.slice(was.indexOf(':') + 1);
      const group = [...(choices?.querySelectorAll<HTMLElement>('[data-field-key]') ?? [])].find((g) => g.dataset.fieldKey === key);
      // Its choice gone from the new review, focus goes to the first choice left, else to the custom fields.
      return (
        (group ?? choices)?.querySelector<HTMLInputElement>('input:checked') ??
        fieldsRef.current?.querySelector<HTMLInputElement>('input:enabled')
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
    const boxes =
      (foldersApplied.current ? archiveFoldersRef.current : fieldsApplied.current ? fieldsRef.current : typesRef.current) ??
      fieldsRef.current ??
      typesRef.current ??
      archiveFoldersRef.current;
    (
      boxes?.querySelector<HTMLInputElement>('input:checked:enabled') ??
      boxes?.querySelector<HTMLInputElement>('input:enabled') ??
      // The fields shown hide every box (#6151): to the field search, which shows them again.
      (boxes && boxes === fieldsRef.current ? document.getElementById(`${preview.id}-fields-find`) : null)
    )?.focus();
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
  // What updating brings with those kept, as the main process counted it for them (`keys`: theirs, sorted), or why not,
  // and the posts and pages it writes otherwise than updating them all, with what each changes then.
  const [keptReview, setKeptReview] = useState<{
    id: string;
    keys: string;
    update: NonNullable<PostImportPreview['update']> | null;
    posts?: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }>;
    pages?: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }>;
  } | null>(null);
  // Each post's whole comparison, asked for when the review carried only its first pages (#5708), by the review, the
  // posts kept as it was asked for, and the post: one asked for another choice is never shown for this one.
  const [whole, setWhole] = useState<Record<string, PostImportComparison | 'busy'>>({});
  // The posts a recount has shown among those that differ: their rows stay there for this review, so none goes from
  // under a choice made in it.
  const [shownHere, setShownHere] = useState<ReadonlySet<string>>(() => new Set());
  const [pagesShownHere, setPagesShownHere] = useState<ReadonlySet<string>>(() => new Set());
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
  const comingLanguage = preview.settings?.find((x) => x.key === 'language' && x.chosen)?.value;
  const headerMark = useStore((s) => (s.snapshot ? siteShellMark(s.snapshot.state, 'header', comingLanguage) : ''));
  const footerMark = useStore((s) => (s.snapshot ? siteShellMark(s.snapshot.state, 'footer', comingLanguage) : ''));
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
  // The pages a WordPress translation plugin made versions of each other (#6173): linked as translations unless unticked,
  // which reads the review again so it checks the very batch Import makes. Each page keeps its language either way, and
  // Content mode never links them.
  const offersTranslations = !!preview.translations?.sets && !inContentMode;
  // The posts in each other language than their collection's (#6313): each language's in a collection of its own, linked
  // to it as its version in that language, unless unticked, which reads the review again. Never in Content mode.
  const offersEditions = !!preview.editions?.collections.length && !inContentMode;
  // The old site's menus (#3706), each put in place of the header's or footer's links, or left out: the part its theme
  // location suggests until the author chooses, while it can go there. One menu goes in each part, and one in each
  // language's own version of it (#6312).
  const [menuChoice, setMenuChoice] = useState<MenuPlaces>({});
  // The starter's sample content a project just made from this WordPress site can let go of with the import (#6130):
  // it goes unless the author keeps it.
  const [keepSamples, setKeepSamples] = useState(false);
  // The menus whose links to the old site's shop are kept going there (#6177), by ID: left out unless ticked.
  const [storeKept, setStoreKept] = useState<Record<string, boolean>>({});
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
  // The posts and pages kept, counted for what updating brings by the main process once they change: Import waits for that.
  const keepKeys = `${[...kept].sort().join('\n')}\u0000${[...keptPages].sort().join('\n')}`;
  const keeping = existing === 'update' && !!preview.update && (kept.size > 0 || keptPages.size > 0);
  const keptNow = keeping && keptReview?.id === preview.id && keptReview.keys === keepKeys ? keptReview : null;
  const counting = keeping && !keptNow;
  // A recount that failed leaves Import off until the posts kept or the way of importing change, which counts again.
  const uncounted = keeping && !!keptNow && !keptNow.update;
  useEffect(() => {
    if (!keeping || keptNow) return;
    const id = preview.id;
    const keys = keepKeys;
    const [postKeys, pageKeys] = keys.split('\u0000').map((k) => (k ? k.split('\n') : []));
    let gone = false;
    // A run of ticks is counted once, after the last.
    const t = setTimeout(() => {
      void api.project
        .reviewPostImportKeep(id, opening, postKeys, ...(pageKeys.length ? [pageKeys] : []))
        .catch(() => ({ ok: false as const, message: undefined }))
        .then((r) => {
          if (gone) return;
          if (!r.ok && r.message) toast(r.message, 'error');
          setKeptReview({
            id,
            keys,
            update: r.ok ? r.update : null,
            ...(r.ok && r.posts ? { posts: r.posts } : {}),
            ...(r.ok && r.pages ? { pages: r.pages } : {})
          });
          const shown = r.ok ? (r.posts ?? []).flatMap((x) => (x.differs.length ? [x.key] : [])) : [];
          if (shown.length) setShownHere((was) => new Set([...was, ...shown]));
          const shownPages = r.ok ? (r.pages ?? []).flatMap((x) => (x.differs.length ? [x.key] : [])) : [];
          if (shownPages.length) setPagesShownHere((was) => new Set([...was, ...shownPages]));
        });
    }, 200);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [keeping, keptNow, keepKeys, preview.id, opening]);
  const updating = existing === 'update' && preview.update ? (keptNow?.update ?? preview.update) : null;
  const isKept = (p: { key?: string }) => keeping && !!p.key && kept.has(p.key);
  const isPageKept = (p: { key?: string }) => keeping && !!p.key && keptPages.has(p.key);
  // A post or page already here shows as the chosen way leaves it: as it is now, or as updating it makes it (#2276).
  const asChosen = <T extends { draft: boolean; draftHere?: boolean; unread?: boolean; kept?: boolean; key?: string }>(
    p: T,
    keptHere: (p: T) => boolean = isKept
  ): T => (!updating || p.unread || p.kept || keptHere(p) ? { ...p, draft: p.draftHere ?? p.draft } : p);
  const fresh = preview.posts.filter((p) => !p.existing);
  // Skipped or kept, one already here takes none of the old addresses its settings give since.
  // With some kept, a post the recount for this very choice says updating writes otherwise than updating them all, as
  // updating it changes it then. Until it comes, the review's own say stands, and Import waits.
  const recount = new Map((keptNow?.posts ?? []).map((x) => [x.key, x]));
  const recounted = (p: PostImportPreviewPost): PostImportPreviewPost => {
    const v = p.key ? recount.get(p.key) : undefined;
    return v ? { ...p, differs: v.differs.length ? v.differs : undefined, compare: v.compare } : p;
  };
  const already = preview.posts
    .filter((p) => p.existing)
    .map(recounted)
    .map((p) => asChosen(updating && !p.unread && !isKept(p) ? p : { ...p, addressRedirects: undefined }));
  // Those whose update would change them (#5708), shown together to compare and, while updating, to keep: those the
  // review or a recount said differ stay there whatever a later recount says, so no row goes from under a choice made
  // in it. A post kept from the fold of the same stays in that fold.
  const saidToDiffer = new Set(preview.posts.flatMap((p) => (p.key && p.differs?.length ? [p.key] : [])));
  const differing = already.filter(
    (p) => !p.unread && (!!p.differs?.length || (!!p.key && (saidToDiffer.has(p.key) || shownHere.has(p.key))))
  );
  // Of those, the ones that differ as things stand, which the group's heading counts.
  const differCount = differing.filter((p) => p.differs?.length).length;
  // What a row in that group says of it, as the latest word on it has it.
  const differSaid = (p: PostImportPreviewPost) =>
    p.differs?.length
      ? differsSaid(p.differs, fromSource)
      : isKept(p)
        ? 'It stays as it is in this project.'
        : keeping
          ? 'With the posts kept, updating leaves it as it is.'
          : updating
            ? 'Updating leaves it as it is.'
            : `It is the same as in ${fromSource}.`;
  // Whole comparisons by the choice they were asked for: the posts kept while updating, else none.
  // A page's by the posts kept alone, which are all its text depends on (#6213).
  const wholeKey = (key: string, page = false) =>
    page
      ? `${preview.id}\npage\n${keeping ? [...kept].sort().join('\n') : ''}\n${key}`
      : `${preview.id}\n${keeping ? keepKeys : ''}\n${key}`;
  // The button that asked goes once the rest is shown: focus goes back to the comparison it opened.
  const compareId = (key: string, page = false) => `post-import-compare-${preview.id}-${page ? 'page-' : ''}${key}`;
  const showWhole = (key: string, page = false) => {
    const at = wholeKey(key, page);
    // Focus goes back only while it is still where the author asked, or lost with the button that asked.
    const asked = document.activeElement;
    setWhole((was) => ({ ...was, [at]: 'busy' }));
    const keepPosts = keeping ? [...kept] : [];
    void (
      page
        ? api.project.comparePageImport(preview.id, opening, key, keepPosts)
        : api.project.comparePostImport(preview.id, opening, key, keepPosts)
    )
      .catch(() => null)
      .then((c) => {
        setWhole(({ [at]: _was, ...rest }) => (c ? { ...rest, [at]: c } : rest));
        if (!c) toast('The project has changed since the review, so the rest can’t be shown. Choose Import… again.', 'error');
        else
          requestAnimationFrame(() => {
            const now = document.activeElement;
            if (now === asked || !now || now === document.body) document.getElementById(compareId(key, page))?.focus();
          });
      });
  };
  // While updating, each post already here can be kept as it is instead (#5708): those that differ, and those the
  // review finds the same, since a picture replaced here under the same file's name and size reads as the same.
  const keepBox = (p: PostImportPreviewPost): KeepBox | undefined =>
    updating && p.key && !p.unread
      ? {
          on: kept.has(p.key),
          disabled: busy || reading,
          set: (on) =>
            setKept((was) => {
              const next = new Set(was);
              if (on) next.add(p.key!);
              else next.delete(p.key!);
              return next;
            })
        }
      : undefined;
  // A WordPress export's pages (#1847): those imported before are skipped or updated with the posts (#2276), each one
  // kept as it is while the rest are updated when the author chooses (#6213), as the recount for this choice has it.
  const newPages = preview.pages.filter((p) => !p.existing);
  const pageRecount = new Map((keptNow?.pages ?? []).map((x) => [x.key, x]));
  const pagesHere = preview.pages
    .filter((p) => p.existing)
    .map((p) => {
      const v = p.key ? pageRecount.get(p.key) : undefined;
      return v ? { ...p, differs: v.differs.length ? v.differs : undefined, compare: v.compare } : p;
    })
    .map((p) => asChosen(isPageKept(p) ? { ...p, redirectFrom: undefined } : p, isPageKept));
  // Those whose update would change them, shown together to compare and, while updating, to keep, as the posts are.
  const pagesSaidToDiffer = new Set(preview.pages.flatMap((p) => (p.key && p.differs?.length ? [p.key] : [])));
  const pagesDiffering = pagesHere.filter(
    (p) => !p.unread && !p.kept && (!!p.differs?.length || (!!p.key && (pagesSaidToDiffer.has(p.key) || pagesShownHere.has(p.key))))
  );
  const pageDifferCount = pagesDiffering.filter((p) => p.differs?.length).length;
  // The pages updating could put the export's over: each one's box keeps it as it is instead.
  const keepablePages = pagesHere.filter((p) => p.key && !p.unread && !p.kept);
  const pageKeepBox = (p: PostImportPreviewPage): KeepBox | undefined =>
    updating && p.key && !p.unread && !p.kept
      ? {
          on: keptPages.has(p.key),
          disabled: busy || reading,
          set: (on) =>
            setKeptPages((was) => {
              const next = new Set(was);
              if (on) next.add(p.key!);
              else next.delete(p.key!);
              return next;
            })
        }
      : undefined;
  // Every one of them kept at once: only the posts are updated.
  const allPagesKept = keepablePages.length > 0 && keepablePages.every((p) => keptPages.has(p.key!));
  const keepAllPages = (on: boolean) => setKeptPages(on ? new Set(keepablePages.map((p) => p.key!)) : new Set());
  const pageSaid = (p: PostImportPreviewPage) =>
    p.differs?.length
      ? differsSaid(p.differs, fromSource)
      : isPageKept(p)
        ? 'It stays as it is in this project.'
        : keeping
          ? 'With the posts kept, updating leaves it as it is.'
          : updating
            ? 'Updating leaves it as it is.'
            : `It is the same as in ${fromSource}.`;
  const pageDrafts = newPages.filter((p) => p.draft).length;
  const withPosts = preview.posts.length > 0;
  // What the chosen way of importing brings: the new posts, and the posts already here when they are updated.
  const chosen = updating ?? preview;
  const samples = chosen.starterContent ?? null;
  // The old site's redirects ticked (#6157), as this way of importing offers them.
  const toRedirect = keepable(chosen.redirections).filter((r) => !redirectsLeft.has(r.id));
  // Each menu as it comes: with its links to the old site's shop kept going there when ticked (#6177).
  const menus = (chosen.menus ?? []).map((m) =>
    m.store && storeKept[m.id]
      ? { ...m, items: m.store.items, header: m.store.header, footer: m.store.footer, languages: m.store.languages }
      : m
  );
  // Each part holds one menu, and each language's own version of it one: the one chosen for it, else the one its theme
  // location suggests, if it can go there.
  const placed = placeMenus(menus, menuChoice);
  const anyMenu = placed.size > 0;
  const menuIn = (part: MenuPart, language = '') =>
    menus.find((m) => {
      const at = placed.get(m.id);
      return at?.part === part && at.language === language;
    });
  // The languages a menu can be shown for alone (#6312): the same for every menu.
  const menuLanguages = (menus[0]?.languages ?? []).map((l) => l.language);
  // The menus' links to post types the export has none of (#6203), by type.
  const absent = absentTypes(menus.flatMap((m) => m.items.map((it) => it.absentType)));
  // The menus shown in every language without its own.
  const headerMenu = menuIn('header');
  const footerMenu = menuIn('footer');
  // The chosen menus whose links to the old site's shop go there (#6177).
  const storeLinksKept = menus.flatMap((m) => (placed.has(m.id) && m.store && storeKept[m.id] ? [m.id] : []));
  // A menu chosen for a place takes the place of the one there before, which is then left out.
  const chooseMenu = (m: PostImportMenu, at: MenuPlace | 'none') => setMenuChoice((was) => chooseMenuPlace(was, placed, m.id, at));
  // The new blog's link goes only in a part no menu replaces: a chosen menu supersedes it there.
  // It joins the menu the site's own language shows, which may be one of that language alone (#6312).
  const ownMenu = (part: MenuPart, mark: string) => menuIn(part, mark && menuLanguages.find((l) => languageKey(l) === languageKey(mark)));
  const offer = { header: toHeader && !ownMenu('header', headerMark), footer: toFooter && !ownMenu('footer', footerMark) };
  const offersMenu = preview.collection.create && (offer.header || offer.footer);
  // The new posts' old addresses no one has confirmed (#6154): their custom types' bases are not known.
  const unverified = preview.redirectsUnverified ?? 0;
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
  // The posts and pages this way of importing brings whose readers' comments stay on the old site (#6284).
  const commented = commentedItems(preview, {
    post: (p) => !!updating && !p.unread && !isKept(p),
    page: (p) => !!updating && !p.unread && !p.kept && !isPageKept(p)
  });
  // A database that doesn't say how many there are: said while anything that may have had some comes in.
  const commentsUnknown = !!preview.readerComments?.unknown && n + updates + newPages.length + pageUpdates > 0;
  const problems = chosen.problems;
  const blocked = problems.length > 0;
  // All that stops it is that its post types are still to be chosen (#6143): a choice offered, never told as a failure.
  // Nothing is imported until one is ticked and the review read again, as for any other block.
  const choosing = blocked && !!preview.chooseTypes && problems.length === 1;
  // The old site's settings (#3705): those that change something, and pictures chosen that come once downloaded.
  const settingRows = preview.settings ?? [];
  const settingsReady = settingRows.filter((x) => x.chosen && !x.same && !x.problem);
  const settingsWaiting = settingRows.some((x) => x.chosen && !x.same && x.problem && isPicture(x.key));
  // The collection's newest posts go on Home, as the old site's front page showed its latest posts.
  const homePosts = !!preview.frontPage?.posts && preview.frontPage.into;
  // Settings alone: nothing of the posts and pages comes, and the import is named for them.
  const settingsOnly = !n && !updates && !pageUpdates && !newPages.length && (settingsReady.length > 0 || homePosts);
  // The fields an earlier import made that the import changes to the kind the export says (#6144): done whether the
  // posts already here are updated or not.
  // And the choice fields that take the export's choices (#6205), likewise.
  const relabels = (preview.customFields ?? []).filter((f) => f.chosen && f.relabel).length;
  const fieldChanges = convertedFields(preview).length + relabels;
  // Only the fields change: nothing else comes.
  const fieldsOnly = !n && !updates && !pageUpdates && !newPages.length && !settingsOnly && !anyMenu && !toStyles && fieldChanges > 0;
  // Every post and page is already here, and the posts are skipped, with no setting, menu or field change to bring
  // (#3706): importing would do nothing.
  const bringsNone =
    !blocked && !n && !updates && !pageUpdates && !newPages.length && !settingsOnly && !anyMenu && !toStyles && !fieldChanges;
  // Only the old site's redirects ticked come (#6157): the posts and pages they lead to are here from an import before.
  const redirectsOnly = bringsNone && toRedirect.length > 0;
  const nothing = bringsNone && !redirectsOnly;
  // With nothing else to bring, Import brings the settings, or else the menus chosen, or else changes the fields.
  const confirmLabel =
    importLabel(n, updates, newPages.length, pageUpdates) ||
    (settingsOnly
      ? 'Import site settings'
      : fieldsOnly
        ? fieldChanges === 1
          ? 'Change the field'
          : `Change ${fieldChanges} fields`
        : redirectsOnly
          ? `Keep ${plural(toRedirect.length, 'redirect', 'redirects')}`
          : toStyles && !anyMenu
            ? 'Apply the site’s colors and fonts'
            : placed.size > 1
              ? 'Import the WordPress menus'
              : 'Import the WordPress menu');
  // Only what is already here is updated: Import says it updates.
  const updatesOnly = !n && !newPages.length && !settingsOnly && !!(updates || pageUpdates);
  // A few missing pictures are listed open, since each is a loss to check; many fold behind their count.
  const missing = chosen.missing.filter((m) => !m.file);
  // The files the posts link to that are not imported (#3876): their links go to the old site's addresses.
  const filesLeft = lostFiles(chosen.missing);
  // A row for each place linking one, for the words about the links: two pages may share a title.
  const fileLinks = chosen.missing.filter((m) => m.file).length;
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
  // Each picture once, with every post it goes in (#5953); a reason every one shares is said once, above them.
  const missingGroups = byPicture(missing);
  const missingWhy = missingGroups.every((g) => g.problem === missingGroups[0]?.problem) ? noneOf(missingGroups[0]?.problem ?? '') : '';
  const missingList = (
    <>
      <ul className="import-names single post-import-pictures">
        {missingGroups.map((g) => (
          <li key={g.ref}>
            <b className="post-import-file">{g.file}</b> {placesSaid(g)}
            {missingWhy && missingGroups.length > 1 ? '' : `: ${g.problem}`}.<span className="import-review-ref">{g.ref}</span>
          </li>
        ))}
      </ul>
    </>
  );
  const fileList = (
    <ul className="import-names single">
      {filesLeft.map((f) => (
        <li key={f.key}>
          {f.name} in{' '}
          {f.posts.map((t, i) => (
            <Fragment key={i}>
              {i > 0 && (i === f.posts.length - 1 ? ' and ' : ', ')}
              <b>{t}</b>
            </Fragment>
          ))}
          : {f.reason}.<span className="import-review-ref">{f.ref}</span>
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
    postsPage,
    convertFields,
    linkFields,
    translations,
    editions,
    into,
    types: choosing,
    from = 'types'
  }: {
    download?: PostImportExisting;
    intoHome?: PostImportIntoHome;
    replaceStarter?: string[];
    settings?: PostImportSettingKey[];
    content?: boolean;
    /** The page named as the old posts page (#6127), or null for none: sent only when that choice changes. */
    postsPage?: string | null;
    /** The ticked fields to change to the kind the export says (#6144): left out, the review's own stay. */
    convertFields?: string[];
    /** The ticked fields read as links to the posts their values name (#6146): left out, the review's own stay. */
    linkFields?: string[];
    /** Whether the translation plugin's sets of pages are linked (#6173): left out, the review's choice stays. */
    translations?: boolean;
    /** Whether each other language's posts go to a collection of their own (#6313): left out, the review's choice stays. */
    editions?: boolean;
    /** The custom post type whose posts go into a collection made for it, or null for the review's own (#6142). */
    into?: string | null;
    /** The post types it brings, in place of those ticked: the type a collection is made for, say (#6142). */
    types?: string[];
    from?:
      | 'types'
      | 'into'
      | 'front'
      | 'postsPage'
      | 'translations'
      | 'editions'
      | `starter:${string}`
      | `settings:${string}`
      | `convert:${string}`
      | `links:${string}`;
  } = {}) => {
    follow(preview.id);
    setReading(true);
    setReadingTypes(!download && from === 'types');
    if (download) setDownloading(true);
    // Only Update review applies the ticked post types: any other read again keeps this review's, and the ticks wait.
    // Choosing where they go (#6142) says which it brings, and the ticks waiting go.
    const asked = choosing ?? (!download && from === 'types' ? types : chosenTypes(preview));
    const pending = !download && from !== 'types' && !choosing && typesChanged ? types : null;
    // The ticked custom fields go with Update review alone, sent only when they changed; any other read keeps the
    // review's (#3879), and the ticks wait.
    const sendFields = !download && from === 'types' && fieldsChanged;
    const pendingFields = !download && from !== 'types' && fieldsChanged ? fields : null;
    // So do the bases confirmed for custom post types (#6154).
    const sendBases = !download && from === 'types' && basesChanged;
    const pendingBases = !download && from !== 'types' && basesChanged ? sending : null;
    // And the folders of the old site's archives (#6198).
    const sendFolders = !download && from === 'types' && foldersChanged;
    const pendingFolders = !download && from !== 'types' && foldersChanged ? archiveFolders : null;
    fieldsApplied.current = sendFields && !typesChanged;
    foldersApplied.current = sendFolders && !typesChanged && !sendFields && !sendBases;
    let r: PostImportReviewResult;
    try {
      // The starter pages chosen to be replaced (#3097) stay chosen through every read again.
      const replacing = replaceStarter.length > 0;
      // A review of the old site's settings (#3705) says every choice, those of its settings too. The old posts page
      // (#6127), the fields to change (#6144), the linked translations (#6173) and the languages' collections (#6313) are
      // said only when they are the choice made: any other read again keeps the ones named.
      r =
        postsPage !== undefined ||
        convertFields ||
        linkFields ||
        sendBases ||
        sendFolders ||
        translations !== undefined ||
        editions !== undefined ||
        into !== undefined
          ? await api.project.refreshPostImport(
              preview.id,
              opening,
              asked,
              undefined,
              intoHome,
              replaceStarter,
              sendFields ? fields : undefined,
              {
                ...(preview.settings ? { settings, content } : {}),
                ...(postsPage !== undefined ? { postsPage } : {}),
                ...(convertFields ? { convertFields } : {}),
                ...(linkFields ? { linkFields } : {}),
                ...(sendBases ? { typeBases: confirmedBases(sending) } : {}),
                ...(sendFolders ? { archiveFolders: givenFolders(archiveFolders) } : {}),
                ...(translations !== undefined ? { translations } : {}),
                ...(editions !== undefined ? { editions } : {}),
                ...(into !== undefined ? { into } : {})
              }
            )
          : preview.settings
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
                  : await api.project.refreshPostImport(
                      preview.id,
                      opening,
                      chosenTypes(preview),
                      download,
                      ...(intoHome ? [intoHome] : [])
                    )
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
    // The ticks waiting stay; so does a base written but not ticked yet, while the new review has it unconfirmed too.
    setBases((was) =>
      Object.fromEntries(
        Object.entries(typeBasesOf(r.preview)).map(([type, now]) => {
          const waiting = pendingBases?.[type];
          const written = was[type];
          return [type, waiting ?? (!now.on && written && !written.on ? { ...now, value: written.value } : now)];
        })
      )
    );
    setArchiveFolders((was) =>
      Object.fromEntries(
        Object.entries(archiveFoldersOf(r.preview)).map(([key, now]) => {
          const written = was[key];
          return [key, pendingFolders?.[key] ?? (!now.on && written && !written.on ? { ...now, value: written.value } : now)];
        })
      )
    );
    // The choice made for what is already here stands, while the new review still offers it, and so does each post kept
    // that it still offers to keep (#5708).
    setExisting((was) => (was === 'update' && r.preview.update ? 'update' : 'skip'));
    setKept((was) => new Set([...was].filter((k) => r.preview.posts.some((p) => p.key === k && p.existing && !p.unread))));
    setKeptPages((was) => new Set([...was].filter((k) => r.preview.pages.some((p) => p.key === k && p.existing && !p.unread && !p.kept))));
    setShownHere(new Set());
    setPagesShownHere(new Set());
    if (download) refocusDownload.current = true;
    else refocus.current = from;
  };
  const run = async () => {
    setBusy(true);
    let r: PostImportResult;
    try {
      // The menus chosen go with it; with none, nothing is said of menus.
      const withStyles = toStyles;
      const withSamples = !!samples && !keepSamples;
      const withMenus =
        anyMenu || withStyles || withSamples
          ? [
              {
                ...(anyMenu ? { menus: { ...menuChoices(placed), ...(storeLinksKept.length ? { store: storeLinksKept } : {}) } } : {}),
                ...(withStyles ? { brandTokens: true } : {}),
                ...(withSamples ? { removeStarterContent: true } : {})
              }
            ]
          : [];
      // The posts (#5708) and pages (#6213) already here kept as they are while the rest are updated.
      const keepChoice = keeping
        ? { ...(kept.size ? { keepPosts: [...kept] } : {}), ...(keptPages.size ? { keepPages: [...keptPages] } : {}) }
        : {};
      // Into a collection of records, the fields the import adds that its pages show (#6142).
      const showing = shownFields(preview, showFields);
      const showChoice = showing.length ? { shownFields: showing } : {};
      const redirectChoice = toRedirect.length ? { redirections: toRedirect.map((r) => r.id) } : {};
      const choices = [
        ...(withMenus.length || keeping || showing.length || toRedirect.length
          ? [{ ...(withMenus[0] ?? {}), ...keepChoice, ...showChoice, ...redirectChoice }]
          : [])
      ];
      r = await api.project.commitPostImport(preview.id, opening, offersMenu && toMenu, existing, ...choices);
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
    // picture, and the redirects it kept, each opened from the result. A WordPress import's posts and pages with
    // something to check stay listed too (#6155): a canceled event's notice, say, before the site is launched.
    const goesOn = !!(
      (preview.kind === 'wordpress' && r.checks?.length) ||
      r.pages?.length ||
      r.pictureIssues?.length ||
      r.redirects ||
      r.readerComments ||
      commentsUnknown ||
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
      : fieldsOnly
        ? relabels
          ? `Updated ${plural(fieldChanges, 'field', 'fields')} of ${preview.collection.name} from the export.`
          : `Changed ${plural(fieldChanges, 'field', 'fields')} of ${preview.collection.name} to the kind the export says.`
        : !broughtAny && toStyles && !r.menus
          ? 'Applied the colors and fonts the site’s stylesheets declare.'
          : broughtAny || !r.menus
            ? importedLabel(
                r.imported ?? n,
                r.updated ?? 0,
                r.importedPages ?? newPages.length,
                r.updatedPages ?? pageUpdates,
                r.kept ?? 0,
                r.keptPages ?? 0
              )
            : '';
    if (!stays)
      toast(
        [said, leftOut, menusImportedSaid(r), indexMenuSaid(r, offer, menuName(preview))].filter(Boolean).join(' '),
        'info',
        r.entryId && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: opening }) : undefined
      );
  };

  // What the old addresses come to: the posts' and pages' own and the posts' categories' and tags' archives, counted
  // together. Those kept for drafts start working once their posts or pages are published; those of a term no published
  // post is filed under yet, or of an author no published post credits (#4339), once one is.
  const addressesLost = postAddresses.lost + preview.pageAddresses.lost + chosen.archiveRedirects.lost.length;
  // The groupings of a WordPress site's own taxonomies whose terms' old addresses aren't known (#6153).
  const archivesUnknown = chosen.archiveRedirects.unknown ?? [];
  // And those whose terms get pages here though nothing says the old site made them public (#6209).
  const archivesUnsure = chosen.archiveRedirects.unsure ?? [];
  // A WordPress export's category and tag archive addresses kept in folders guessed for it (#6294): none is known to be
  // the old site's, so they are counted apart from those that keep working.
  const archivesGuessed = chosen.archiveRedirects.unverified ?? [];
  const guessedCount = archivesGuessed.reduce((n, g) => n + g.addresses, 0);
  // The later pages of the old posts page and archives among those kept (#6286), and how they are matched.
  const numbered = chosen.archiveRedirects.numbered;
  const oldAddresses =
    unverified > 0 ||
    guessedCount > 0 ||
    archivesUnknown.length > 0 ||
    archivesUnsure.length > 0 ||
    postAddresses.kept > 0 ||
    postAddresses.lost > 0 ||
    chosen.archiveRedirects.kept > 0 ||
    chosen.archiveRedirects.lost.length > 0 ||
    preview.pageAddresses.kept > 0 ||
    preview.pageAddresses.lost > 0;
  // An old address a starter page keeps still works: it opens the starter's page, which the choice for it can change
  // (#5953). Said apart from those that can't keep working, and leading to that choice.
  const startersKept = blocked || nothing ? [] : (preview.starterPages ?? []).filter((sp) => !sp.into);
  const toStarter = Math.min(startersKept.length, preview.pageAddresses.lost);
  const cannot = addressesLost - toStarter;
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
    if (!now && !later) return addressesLost || unverified || guessedCount || archivesUnknown.length ? '' : 'None keep working';
    return now
      ? `${plural(now, 'keeps', 'keep')} working${later ? `, ${later}` : ''}`
      : `${later.charAt(0).toUpperCase()}${later.slice(1)}`;
  })();
  if (done) {
    const undo =
      done.entryId && done.revision !== undefined
        ? undoAction({ entryId: done.entryId, revision: done.revision, workspaceKey: opening })
        : undefined;
    const notes = (done.notes ?? []).filter((note) => !note.linked);
    // The files the posts link to that did not come through (#3876), as the review left them out or the library refused them.
    const linkedLost = [
      ...filesLeft,
      // Found and then refused by the library: each file once already.
      ...(done.notes ?? [])
        .filter((note) => note.linked)
        .map((note, i) => ({ key: `refused ${i}`, name: note.file, ref: '', reason: note.reason, posts: note.posts, unaddable: undefined }))
    ];
    const unaddable = linkedLost.filter((f) => f.unaddable).length;
    // Two files of one name are told apart by their addresses.
    const names = new Set<string>();
    const namedAlike = new Set(linkedLost.map((f) => f.name).filter((x) => names.size === names.add(x).size));
    // Said of posts, or of posts and pages, as the import brought them.
    const withPagesDone = (done.importedPages ?? newPages.length) + (done.updatedPages ?? pageUpdates) > 0;
    // Only updated, nothing new: it is an update, undone as one.
    const noun = !redirectsOnly && !(done.imported ?? n) && !(done.importedPages ?? newPages.length) ? 'update' : 'import';
    // Pictures not where the import's pictures are are missing; the rest the review left out for a reason it gave (#2243).
    const allMissing = missing.every((m) => m.notFound);
    // The posts and pages the pictures belong in, each counted once, and named as what they are: posts, pages or both.
    const pictureless = done.pictureIssues ?? [];
    const affected = pictureless.length || new Set([...notes.flatMap((note) => note.posts), ...missing.map((m) => m.post)]).size;
    const lackingPosts = pictureless.filter((d) => d.kind === 'post').length;
    const lackingPages = pictureless.length - lackingPosts;
    const them = notes.length + lostCount === 1 ? 'it' : 'them';
    const without = (k: number) =>
      pictureless.length
        ? `${pictureless.length === 1 ? (lackingPosts ? 'its post' : 'its page') : updatedNames(lackingPosts, lackingPages)} ${pictureless.length === 1 ? 'shows' : 'show'} without ${them}`
        : k <= 1
          ? `${itsHome} shows without ${them}`
          : `${plural(k, withPagesDone ? 'post or page' : 'post', withPagesDone ? 'posts and pages' : 'posts')} show without ${them}`;
    const dlSaid = downloadFailed
      ? `, ${downloadFailed === lostCount ? (downloadFailed === 1 ? 'as it' : 'as they') : `${downloadFailed.toLocaleString()} because ${downloadFailed === 1 ? 'it' : 'they'}`} could not be downloaded from the old site`
      : '';
    const itsHome = withPagesDone ? 'its post or page' : 'its post';
    const menuSaid = [
      menusImportedSaid(done),
      done.addedToNavigation !== undefined || done.addedToFooter !== undefined ? indexMenuSaid(done, offer, menuName(preview)) : ''
    ]
      .filter(Boolean)
      .join(' ');
    // Pictures that did not come through, or none: an import with only places to go says it is done, plainly.
    const pictureLoss = notes.length > 0 || missing.length > 0;
    const donePages = done.pages ?? [];
    const lacking = new Set(pictureless.filter((d) => d.kind === 'page').map((d) => d.id));
    const at = (d: PostImportDestination) => `${d.kind}:${d.id}`;
    // Each picture left out once, in the review's order, with the posts and pages to put it back in (#5953).
    const leftGroups = byPicture(missing).map((g) => {
      const left = done.picturesLeft?.find((x) => x.ref === g.ref);
      return { ...g, in: left?.in ?? [], featuredIn: left?.featuredIn ?? [], textIn: left?.textIn ?? [] };
    });
    const leftWhy =
      leftGroups.length > 1 && leftGroups.every((g) => g.problem === leftGroups[0].problem) ? noneOf(leftGroups[0].problem) : '';
    // Those a picture's row opens already are not listed again on their own.
    const covered = new Set([...leftGroups.flatMap((g) => g.in), ...notes.flatMap((note) => note.in ?? [])].map(at));
    const postsLacking = pictureless.filter((d) => d.kind === 'post' && !covered.has(at(d)));
    // The pages the review asked about (#3097, #2155): where each went, said first, as the choice made (#5953).
    const startersChosen = preview.starterPages ?? [];
    const keptBeside = (d: PostImportDestination) =>
      d.kind === 'page' && !d.replaced
        ? startersChosen.find((sp) => !sp.into && (sp.key === d.id || (sp.title === d.title && d.was?.path === sp.route)))
        : undefined;
    // The old front page kept as a page of its own is a choice made too (#2155).
    const front = preview.frontPage && !preview.frontPage.posts ? preview.frontPage : undefined;
    const frontOwn = (d: PostImportDestination) => d.kind === 'page' && !d.home && !!front && !front.into && d.title === front.title;
    const decided = donePages.filter((d) => d.replaced || d.home || keptBeside(d) || frontOwn(d));
    const otherPages = donePages.filter((d) => !decided.includes(d));
    // What else the review asked to check, still to do (#5953): its notes less those said already, the pictures by file
    // above and a page choice's own consequence (its one note, as the review leaves it off).
    const checksLeft = (done.checks ?? [])
      .map((c) => ({
        ...c,
        notes: decided.some((d) => at(d) === at(c)) && c.notes.length === 1 ? [] : c.notes.filter((x) => !listedNote(x))
      }))
      .filter((c) => c.notes.length);
    const redirectCount = done.redirects ?? 0;
    const threads = done.readerComments ?? [];
    // With none of the posts' and pages' own to speak of, the redirects added say it alone (#6157).
    const addressesDone = oldAddresses ? addressesSaid : '';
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
      // A post in another language may be in that language's own collection (#6313).
      const postIn = (to !== 'redirects' && to.collectionId) || preview.collection.id;
      const postThere = () => {
        const entries = getState().snapshot?.state.collections[postIn]?.entries;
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
      setState({ leftTab: 'posts', post: { collectionId: postIn, entryId: to.id }, postView: 'write', postReveal: null });
    };
    const titled = (d: PostImportDestination) => d.title.trim() || (d.kind === 'page' ? 'Untitled page' : 'Untitled post');
    const openButton = (d: PostImportDestination, label?: string) => (
      <button
        className="btn btn-sm"
        onClick={() => void go(d)}
        aria-label={label ?? `Open ${titled(d)}`}
        data-testid={`post-import-open-${d.kind}`}
      >
        Open
      </button>
    );
    /** Where a picture goes back, each place with its Open; titles alone when the import named no place to open. */
    const placesOf = (dests: PostImportDestination[], titles: string[], file: string, featuredIn: string[] = [], textIn: string[] = []) => (
      <ul className="post-import-picture-places">
        {dests.length
          ? dests.map((d) => {
              // Its featured picture is set again rather than placed in its text (#5953).
              const featured = featuredIn.includes(at(d));
              const both = featured && textIn.includes(at(d));
              return (
                <li key={at(d)} className="post-import-place">
                  <span>
                    {titled(d)}
                    {featured && (
                      <span className="muted">{both ? ' (in its text, and as its featured picture)' : ' (featured picture)'}</span>
                    )}
                  </span>
                  {/* Two files can go back in one post: each Open says which it is for. */}
                  {openButton(
                    d,
                    `Open ${titled(d)} to put back ${file}${both ? ' in its text and as its featured picture' : featured ? ' as its featured picture' : ''}`
                  )}
                </li>
              );
            })
          : titles.map((t) => (
              <li key={t} className="post-import-place">
                <span>{t}</span>
              </li>
            ))}
      </ul>
    );
    /** What became of a page the review asked about, in the words of the choice made (#5953). */
    const decisionSaid = (d: PostImportDestination) => {
      const beside = keptBeside(d);
      return d.home
        ? front?.replace
          ? 'The old front page, on Home at / in place of its sections.'
          : front?.sections
            ? `The old front page, on Home at / below its ${plural(front.sections, 'section', 'sections')}.`
            : 'The old front page, on Home at /.'
        : frontOwn(d)
          ? `The old front page, as a page of its own at ${d.route}.`
          : d.replaced
            ? `Took the place of the starter’s “${d.replaced}” at ${d.route}. The old site’s links to it open this page.`
            : beside
              ? `Came in at ${d.route}. The old site’s links to ${beside.route} still open the starter’s “${beside.starter}”.`
              : '';
    };
    /**
     * A page's address, and the old site's when it was another, as the review says it: "/new/ (was /old/)", or, when the
     * old one could not be kept, that it does not lead here.
     */
    const routeSaid = (d: PostImportDestination) => (
      <>
        <span className="mono">{d.route}</span>
        {d.was &&
          (d.was.kept ? (
            <>
              {' (was '}
              <span className="mono">{d.was.path}</span>)
            </>
          ) : (
            <>
              {' (its old address, '}
              <span className="mono">{d.was.path}</span>, can’t lead here)
            </>
          ))}
      </>
    );
    const pageRow = (d: PostImportDestination, note: ReactNode) => (
      <li key={at(d)} className="import-review-row post-import-row post-import-place">
        <div className="post-import-place-text">
          <b>{titled(d)}</b>
          <div className="post-import-place-note">{note}</div>
        </div>
        {openButton(d)}
      </li>
    );
    // The list of what to put back outlives the dialog: copied as plain lines, a file to a line.
    const copyList = () =>
      void navigator.clipboard
        ?.writeText(
          [
            ...notes.map(
              (note) => `${note.file}${note.posts.length ? ` (in ${note.posts.map((t) => `“${t}”`).join(', ')})` : ''}: ${note.reason}`
            ),
            ...leftGroups.map((g) => `${g.file} (${placesSaid(g)}): ${g.problem}. ${g.ref}`),
            // Then what else to check, a post or page to a line (#5953).
            ...checksLeft.map((c) => `${titled(c)}: ${c.notes.join(' ')}`),
            // And each conversation left on the old site, with where it is there (#6284).
            ...threads.map((t) => threadLine(t, preview.site))
          ].join('\n')
        )
        .then(
          () => setCopied('yes'),
          () => setCopied('no')
        );
    return (
      <Modal
        title={
          redirectsOnly
            ? `Added ${plural(redirectCount, 'redirect', 'redirects')} from the old site`
            : importedLabel(
                done.imported ?? n,
                done.updated ?? 0,
                done.importedPages ?? newPages.length,
                done.updatedPages ?? pageUpdates,
                done.kept ?? 0,
                done.keptPages ?? 0
              ).slice(0, -1)
        }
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
            {(pictureLoss || checksLeft.length > 0 || threads.length > 0) && (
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
        {decided.length > 0 && (
          // The pages the review asked about, first, as the choices made: what the author may want to Undo (#5953).
          <section className="import-review-group" aria-labelledby="post-import-decided" data-testid="post-import-decided">
            <ReviewHeading id="post-import-decided">{decided.length === 1 ? 'Your page choice' : 'Your page choices'}</ReviewHeading>
            <ul className="import-review post-import-checks post-import-places">{decided.map((d) => pageRow(d, decisionSaid(d)))}</ul>
          </section>
        )}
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
                  </div>
                  <p className="import-review-what">
                    <span>{note.reason.charAt(0).toUpperCase() + note.reason.slice(1)}</span>
                  </p>
                  {note.posts.length > 0 && placesOf(note.in ?? [], note.posts, note.file)}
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
              {linkedLost.length === 1 ? 'Its links' : 'Their links'}{' '}
              {preview.kind === 'static-site' ? 'are plain words, or pictures that open full size.' : 'still go to the old site.'}{' '}
              {lostFilesAdvice(linkedLost.length - unaddable, unaddable)}
            </p>
            <ul className="import-review post-import-checks">
              {linkedLost.map((f) => (
                <li key={f.key} className="import-review-row post-import-row" data-testid="post-import-file-lost">
                  <div className="import-review-name">
                    <b>{f.name}</b>
                    {unaddable > 0 && unaddable < linkedLost.length && f.unaddable && <span className="badge">Not for Assets</span>}
                    {f.posts.length > 0 && <span className="muted">In {titlesSaid(f.posts)}</span>}
                  </div>
                  <p className="import-review-what">
                    <span>{f.reason.charAt(0).toUpperCase() + f.reason.slice(1)}.</span>
                  </p>
                  {namedAlike.has(f.name) && f.ref && <span className="import-review-ref">{f.ref}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {missing.length > 0 && (
          // What the review already said would be left out stays on the list of what to put back: each picture once, with
          // every post and page it goes in, each to open (#5953).
          <section className="import-review-group" aria-labelledby="post-import-left-out">
            <ReviewHeading id="post-import-left-out">
              <TriangleAlert className="import-review-warn" aria-hidden="true" /> {plural(lostCount, 'picture', 'pictures')} to put back
            </ReviewHeading>
            <p className="import-result-steps">
              {leftWhy ? `${leftWhy} ` : ''}
              {leftGroups.length === 1 && leftGroups[0].posts.length === 1
                ? `Find the picture, add it to Assets, then place it in ${itsHome}.`
                : `Find ${leftGroups.length === 1 ? 'the picture' : 'each picture'}, add it to Assets, then place it in ${lackingPages && lackingPosts ? 'each post and page' : lackingPages ? 'each page' : 'each post'} under it.`}
            </p>
            <ul className="import-review post-import-checks">
              {leftGroups.map((g) => (
                <li key={g.ref} className="import-review-row post-import-row post-import-picture" data-testid="post-import-picture-left">
                  <div className="import-review-name">
                    <b>{g.file}</b>
                  </div>
                  {!leftWhy && (
                    <p className="import-review-what">
                      <span>{g.problem.charAt(0).toUpperCase() + g.problem.slice(1)}.</span>
                    </p>
                  )}
                  <span className="import-review-meta">{g.ref}</span>
                  {placesOf(g.in, g.posts, g.file, g.featuredIn, g.textIn)}
                </li>
              ))}
            </ul>
          </section>
        )}
        {checksLeft.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-checks-done" data-testid="post-import-checks-done">
            <ReviewHeading id="post-import-checks-done">
              {checksLeft.length === 1
                ? `${checksLeft[0].kind === 'page' ? 'A page' : 'A post'} to check`
                : `${updatedNames(
                    checksLeft.filter((c) => c.kind === 'post').length,
                    checksLeft.filter((c) => c.kind === 'page').length
                  )} to check`}
            </ReviewHeading>
            <ul className="import-review post-import-checks post-import-places">
              {checksLeft.map((c) =>
                pageRow(
                  c,
                  <ul className="post-import-notes">
                    {c.notes.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                )
              )}
            </ul>
          </section>
        )}
        {(threads.length > 0 || commentsUnknown) && (
          <section className="import-review-group" aria-labelledby="post-import-comments-done" data-testid="post-import-comments-done">
            <ReviewHeading id="post-import-comments-done">
              {threads.length ? `${commentsCounted(threadItems(threads))} not imported` : 'Reader comments not imported'}
            </ReviewHeading>
            <p className="import-result-steps">
              {threads.length ? '' : `How many there were isn’t known, as ${fromSource} has no complete table of comments. `}
              {COMMENT_SERVICE_NOTE} Keep the old site, or a copy of it, until you have saved the conversations you want.
            </p>
            {threads.length > 0 && (
              <ul className="import-review post-import-checks post-import-places">
                {threads.map((t, i) => {
                  const was = threadAddress(t, preview.site);
                  return (
                    <li key={i} className="import-review-row post-import-row post-import-place" data-testid="post-import-thread">
                      <div className="post-import-place-text">
                        <b>{t.title.trim() || (t.at?.kind === 'post' ? 'Untitled post' : 'Untitled page')}</b>
                        <div className="post-import-place-note">
                          {approved(t.comments)}
                          {was && (
                            <>
                              {' at '}
                              <span className="mono">{was}</span>
                            </>
                          )}
                        </div>
                      </div>
                      {t.at && openButton(t.at, `Open ${titled(t.at)}, whose comments were not imported`)}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
        {postsLacking.length > 0 && (
          <section className="import-review-group" aria-labelledby="post-import-posts-lacking">
            <ReviewHeading id="post-import-posts-lacking">
              {plural(postsLacking.length, 'post is', 'posts are')} missing a picture from the import
            </ReviewHeading>
            <ul className="import-review post-import-checks post-import-places">{postsLacking.map((d) => pageRow(d, null))}</ul>
          </section>
        )}
        {otherPages.length > 0 &&
          (() => {
            // The rest of the pages, each with its address, the old one that leads to it, and Open: folded when long.
            const label = `${plural(otherPages.length, decided.length ? 'other page' : 'page', decided.length ? 'other pages' : 'pages')}`;
            const list = (
              <ul className="import-review post-import-checks post-import-places">
                {otherPages.map((d) =>
                  pageRow(
                    d,
                    <Facts>
                      <span>{routeSaid(d)}</span>
                      {lacking.has(d.id) ? 'Missing a picture from the import' : ''}
                    </Facts>
                  )
                )}
              </ul>
            );
            return otherPages.length > 3 ? (
              <ReviewDisclosure className="import-review-group" summary={label} testId="post-import-pages-done">
                {list}
              </ReviewDisclosure>
            ) : (
              <section className="import-review-group" aria-labelledby="post-import-pages-done">
                <ReviewHeading id="post-import-pages-done">{label}</ReviewHeading>
                {list}
              </section>
            );
          })()}
        {(redirectCount > 0 || (oldAddresses && preview.kind === 'wordpress')) && (
          <section className="import-review-group" aria-labelledby="post-import-redirects-done">
            <ReviewHeading id="post-import-redirects-done">Old addresses</ReviewHeading>
            <div className="post-import-place">
              {/* As the review counted them (#5953), then the redirects that keep those that moved working: one kept as it
                  was needs none, so the two counts differ. */}
              <span data-testid="post-import-addresses-done">
                {[
                  addressesDone,
                  toStarter
                    ? `${toStarter.toLocaleString()} ${toStarter === 1 ? 'opens the starter’s page' : 'open the starter’s pages'}`
                    : '',
                  cannot ? `${cannot.toLocaleString()} can’t keep working` : '',
                  unverified ? `${unverified.toLocaleString()} unverified, as their post types’ old addresses weren’t confirmed` : '',
                  guessedCount
                    ? `${guessedCount.toLocaleString()} unverified, as the export doesn’t say where the old site’s category and tag archives were`
                    : ''
                ]
                  .filter(Boolean)
                  .join(', ')
                  .replace(/^./, (c) => c.toUpperCase())}
                {addressesDone || toStarter || cannot || unverified || guessedCount ? '. ' : ''}
                {redirectCount > 0
                  ? redirectsOnly
                    ? `Visitors to each go on to where it leads here${toRedirect.some((r) => r.pending) ? ', or will once that is published' : ''}.`
                    : `Added ${plural(redirectCount, 'redirect', 'redirects')} for those that moved${guessedCount ? ' and those unverified' : ''}${toRedirect.length ? `, with the old site’s own` : ''}.`
                  : ''}
              </span>
              {redirectCount > 0 && (
                <button className="btn btn-sm" onClick={() => void go('redirects')} data-testid="post-import-review-redirects">
                  Review redirects
                </button>
              )}
            </div>
          </section>
        )}
        {menuSaid && (
          // What the import did to the site's menus, under its own heading rather than trailing the addresses.
          <section className="import-review-group" aria-labelledby="post-import-menus-done">
            <ReviewHeading id="post-import-menus-done">Site menus</ReviewHeading>
            <p className="import-result-said">{menuSaid}</p>
          </section>
        )}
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
  // The ticked custom types whose base the review offers to confirm (#6154).
  const unsureTypes = (preview.postTypes ?? []).filter((t) => t.address && bases[t.type] && types.includes(t.type));
  // The custom types that can go into a collection of records of their own (#6142), and where the review was opened for.
  const intoOffers = offersTypes ? preview.postTypes!.filter((t) => t.type !== 'post' && t.count > 0) : [];
  const forType = preview.collection.forType;
  // The groupings whose archives' folder on the old site the author may say (#6198).
  const offeredFolders = preview.archiveFolders ?? [];
  const home = forType?.from ?? preview.collection.name;
  /**
   * Bring the posts of custom type `type` into a new collection of records made for it, or with null, the ticked types
   * into the collection the review was opened for (#6142): its posts, when the export has any, else those ticked.
   */
  const chooseInto = (type: string | null) => {
    const back = (preview.postTypes ?? []).some((t) => t.type === 'post' && t.count > 0) ? ['post'] : chosenTypes(preview);
    void reread({ into: type, types: type ? [type] : back, from: 'into' });
  };
  // What one of its records is called, in a sentence.
  const recordNoun = forType ? typeLabel(forType.type).toLowerCase() : 'record';
  const where = preview.collection.create
    ? `${preview.collection.name}, a new collection at ${preview.collection.route}`
    : `${preview.collection.name} at ${preview.collection.route}`;
  // A post's pictures that were not found are listed once, by file, with the posts they go in (#5953): its own row
  // leaves that note off, so a post whose only change it was comes in as it is.
  const lossListed = new Set(missing.map((m) => m.post));
  // In their place, one line says how many of its pictures that list has, so the post is still checked, with its own
  // details, and never said to come in as it is.
  const trimmed = <T extends { title: string; notes: string[] }>(p: T): T => {
    if (!lossListed.has(p.title) || !p.notes.some(listedNote)) return p;
    const mine = byPicture(missing.filter((m) => m.post === p.title));
    const featured = mine.some((g) => g.featured.length);
    const note =
      mine.length === 1 && featured
        ? 'Its featured picture is left out: it is in the list of pictures above.'
        : `${mine.length === 1 ? 'A picture it shows is' : `${mine.length} pictures it shows are`} left out${featured ? ', its featured picture among them' : ''}: ${mine.length === 1 ? 'it is' : 'they are'} in the list of pictures above.`;
    const kept = p.notes.filter((x) => !listedNote(x));
    return { ...p, notes: [...kept, note] };
  };
  const freshShown = fresh.map(trimmed);
  const toCheck = freshShown.filter(needsCheck);
  const routine = freshShown.filter((p) => !needsCheck(p));
  const newTerms = [
    chosen.newTerms.categories.length
      ? `${chosen.newTerms.categories.length === 1 ? 'Category' : 'Categories'}: ${someOf(chosen.newTerms.categories)}`
      : '',
    chosen.newTerms.tags.length ? `${chosen.newTerms.tags.length === 1 ? 'Tag' : 'Tags'}: ${someOf(chosen.newTerms.tags)}` : '',
    // Each grouping a WordPress site's own taxonomy fills, by its name (#6153).
    ...(chosen.newTerms.groupings ?? []).map((g) => `${g.label}: ${someOf(g.terms)}`)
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
  // Left out of what: the posts and pages they go in, each counted once (#5953).
  // (A site setting's picture, the site icon say, is neither.)
  const lossIn = {
    posts: [...lossListed].filter((t) => preview.posts.some((p) => p.title === t)).length,
    pages: [...lossListed].filter((t) => !preview.posts.some((p) => p.title === t) && preview.pages.some((p) => p.title === t)).length
  };
  const lossWhere = updatedNames(lossIn.posts, lossIn.pages);
  const missingLabel = `${plural(lostCount, 'picture', 'pictures')} ${blocked ? 'would be' : 'will be'} left out${lossWhere ? ` of ${lossWhere}` : ''}`;
  const unread = already.filter((p) => p.unread).length;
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
  // Those the author keeps as they are while the rest are updated: posts (#5708) and pages (#6213).
  const keptHere = already.filter(isKept).length + pagesHere.filter(isPageKept).length;
  const alreadyLabel = !updating
    ? `${hereAll}, so ${hereCount === 1 ? 'it' : 'they'} will be ${leftAs(hereCount)}`
    : !unreadAll && !homeKept && !keptHere
      ? `${hereAll}, so ${hereCount === 1 ? 'it' : 'they'} will be updated from ${fromSource}`
      : `${hereAll}: ${[`${updatesAll} will be updated from ${fromSource}`, keptHere ? `${keptHere.toLocaleString()} you chose to keep will be ${leftAs(keptHere)}` : '', unreadAll ? `${unreadAll.toLocaleString()} whose text could not be read will be ${leftAs(unreadAll)}` : '', homeKept ? 'the Home page will be left as it is' : ''].filter(Boolean).join(', and ')}`;
  // A page kept as a draft, its old address lost, or changed on the way is shown in full; the rest one line each.
  // A page a starter-page choice is about is shown at that choice, with where it goes (#5953): not again in these lists,
  // unless reading it changed something else. Each way adds one note (plan.ts): taking the starter page's place says so,
  // and keeping both says why its old address, the starter's, is not its own (`lostAddress`). Any other is shown here.
  const atChoice = (p: PostImportPreviewPage) => {
    const sp = blocked
      ? undefined
      : preview.starterPages?.find((x) => x.title === p.title && (x.route === p.oldPath || x.route === p.route));
    return !!sp && !p.draftReason && p.notes.length === 1 && (sp.into ? !p.lostAddress : p.lostAddress === sp.route);
  };
  const pagesShown = newPages.map(trimmed);
  const pagesToCheck = pagesShown.filter((p) => pageNeedsCheck(p) && !atChoice(p));
  const routinePages = pagesShown.filter((p) => !pagesToCheck.includes(p) && !atChoice(p));
  // One whose text could not be read stays as it is when the rest are updated, and says why. Those whose update would
  // change them are shown together above, to compare (#5708); the rest, the same as the source's, fold below, their
  // reading notes with them: the source was read the same way when they came in.
  // So does one whose link updating breaks, by making the post or page it links to a draft, though updating leaves the
  // post itself the same (#6316): export stops at that link until it is changed.
  const breaksLink = updateLinkNotes(preview.draftLinkNotes, preview.draftPostLinkNotes);
  const updatedToCheck = updating
    ? already.filter((p) => p.unread || (!differing.includes(p) && p.notes.some((n) => breaksLink.has(n))))
    : [];
  // A page updating leaves as it is shows why.
  // The pages updating would make drafts or publish, as the review said before any was kept.
  const pagesFlipping = new Set(
    preview.pages.flatMap((p) => (p.existing && p.key && p.draftHere !== undefined && p.draft !== p.draftHere ? [p.key] : []))
  );
  const updatedPagesToCheck = updating
    ? pagesHere.filter(
        (p) =>
          !pagesDiffering.includes(p) &&
          (p.unread ||
            p.kept ||
            pageNeedsCheck(p) ||
            (p.draftHere !== undefined && p.draft !== p.draftHere) ||
            // Kept, it shows as it is now, and stays where its box was ticked.
            (!!p.key && pagesFlipping.has(p.key)))
      )
    : [];
  // A fold of what is already here counts the rows inside it, those shown open above it being "other".
  const hereFold = (k: number, other: boolean, one: string, many: string) =>
    `${plural(k, `${other ? 'other ' : ''}${one} already here`, `${other ? 'other ' : ''}${many} already here`)}, ${updating ? `updated from ${fromSource}` : leftAs(k)}`;
  const postsHereRest = already.filter((p) => !updatedToCheck.includes(p) && !differing.includes(p));
  // Every one of them compared and found the same as the source's: the fold says so (#5708).
  const sameFold = (k: number, other: boolean, one = 'post', many = 'posts') =>
    `${plural(k, `${other ? 'other ' : ''}${one} already here is`, `${other ? 'other ' : ''}${many} already here are`)} the same as in ${fromSource}`;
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
    [...preview.posts.map((p) => ({ p, keptHere: kept })), ...preview.pages.map((p) => ({ p, keptHere: keptPages }))].filter(
      ({ p, keptHere }) =>
        p.existing &&
        !p.unread &&
        !('kept' in p && p.kept) &&
        !(p.key && keptHere.has(p.key)) &&
        p.draftHere !== undefined &&
        p.draft === want &&
        p.draftHere !== want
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
  const pagesHereRest = pagesHere.filter((p) => !updatedPagesToCheck.includes(p) && !pagesDiffering.includes(p));
  // The pages already here whose update would change them (#6213), as the posts that do are shown.
  const pageDifferGroup = pagesDiffering.length > 0 && (
    <section className="import-review-group" aria-labelledby="post-import-pages-differ" data-testid="post-import-pages-differ">
      <ReviewHeading id="post-import-pages-differ">
        {pageDifferCount === 1
          ? `A page already here differs from ${fromSource}`
          : pageDifferCount
            ? `${plural(pageDifferCount, 'page', 'pages')} already here differ from ${fromSource}`
            : `Pages already here, compared with ${fromSource}`}
      </ReviewHeading>
      <p className="import-review-what">
        {updating
          ? `Updating puts the version in ${fromSource} over each one you don’t keep. Sections added here stay.`
          : `Skipping leaves ${pagesDiffering.length === 1 ? 'it' : 'each'} as it is in this project.`}
      </p>
      <ul className="import-review post-import-checks">
        {pagesDiffering.map((p) => {
          const key = p.key ?? p.title;
          const got = whole[wholeKey(key, true)];
          return (
            <DifferRow
              key={key}
              p={p}
              from={fromSource}
              said={pageSaid(p)}
              named={pagesDiffering.some((o) => o !== p && o.title === p.title) ? `“${p.title}” (${p.route})` : `“${p.title}”`}
              compareId={compareId(key, true)}
              notes={
                updating && !isPageKept(p)
                  ? [statusNote(p), p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes].filter(Boolean)
                  : []
              }
              keep={pageKeepBox(p)}
              compare={{
                c: got && got !== 'busy' ? got : p.compare,
                more:
                  p.key && (p.compare?.more || p.compare?.cut) && !(got && got !== 'busy')
                    ? { busy: got === 'busy', show: () => showWhole(p.key!, true) }
                    : undefined
              }}
            />
          );
        })}
      </ul>
    </section>
  );
  // The posts already here whose update would change them (#5708): each to compare with the source's version, and while
  // they are updated, to keep as it is instead. Said as differing, never as changed on either side.
  const differGroup = differing.length > 0 && (
    <section className="import-review-group" aria-labelledby="post-import-differs" data-testid="post-import-differs">
      <ReviewHeading id="post-import-differs">
        {differCount === 1
          ? `A post already here differs from ${fromSource}`
          : differCount
            ? `${plural(differCount, 'post', 'posts')} already here differ from ${fromSource}`
            : `Posts already here, compared with ${fromSource}`}
      </ReviewHeading>
      <p className="import-review-what">
        {updating
          ? `Updating puts the version in ${fromSource} over each one you don’t keep.`
          : `Skipping leaves ${differing.length === 1 ? 'it' : 'each'} as it is in this project.`}
      </p>
      <ul className="import-review post-import-checks">
        {differing.map((p) => {
          const key = p.key ?? p.title;
          const got = whole[wholeKey(key)];
          return (
            <DifferRow
              key={key}
              p={p}
              from={fromSource}
              said={differSaid(p)}
              named={differing.some((o) => o !== p && o.title === p.title) ? `“${p.title}” (${p.route})` : `“${p.title}”`}
              compareId={compareId(key)}
              notes={updating && !isKept(p) ? [statusNote(p), ...p.notes].filter(Boolean) : []}
              keep={keepBox(p)}
              compare={{
                c: got && got !== 'busy' ? got : p.compare,
                more:
                  p.key && (p.compare?.more || p.compare?.cut || p.compare?.customFields?.more) && !(got && got !== 'busy')
                    ? { busy: got === 'busy', show: () => showWhole(p.key!) }
                    : undefined
              }}
            />
          );
        })}
      </ul>
    </section>
  );
  // Ruled lists of what needs a look, under a heading that counts them.
  const checkGroup = (id: string, heading: string, rows: ReactNode) => (
    <section className="import-review-group" aria-labelledby={id}>
      <ReviewHeading id={id}>{heading}</ReviewHeading>
      <ul className="import-review post-import-checks">{rows}</ul>
    </section>
  );
  const checkHeading = (k: number, one: string, many: string) => (k === 1 ? `Check this ${one}` : `Check these ${plural(k, one, many)}`);
  // What needs a look first; what comes in as it is after, below the import's details (#5953).
  const checks = (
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
            <PostRow
              key={p.key ?? i}
              p={statusNote(p) ? { ...p, notes: [statusNote(p), ...p.notes] } : p}
              language={language}
              keep={keepBox(p)}
            />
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
          updatedPagesToCheck.map((p, i) => (
            <PageRow
              key={p.key ?? i}
              p={statusNote(p) && !isPageKept(p) ? { ...p, notes: [statusNote(p), ...p.notes] } : p}
              keep={pageKeepBox(p)}
            />
          ))
        )}
    </>
  );
  const rest = (
    <>
      {routine.length > 0 &&
        (() => {
          const label = `${plural(routine.length, toCheck.length ? 'other new post comes' : already.length ? 'new post comes' : 'post comes', toCheck.length ? 'other new posts come' : already.length ? 'new posts come' : 'posts come')} in as ${routine.length === 1 ? 'it is' : 'they are'}${routine.some((p) => p.comments) ? ', without reader comments' : ''}`;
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
          const other = routinePages.length < newPages.length;
          const label = `${plural(routinePages.length, other ? 'other page comes' : 'page comes', other ? 'other pages come' : 'pages come')} in as ${routinePages.length === 1 ? 'it is' : 'they are'}${routinePages.some((p) => p.comments) ? ', without reader comments' : ''}`;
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
          summary={
            postsHereRest.every((p) => !p.unread)
              ? sameFold(postsHereRest.length, updatedToCheck.length + differing.length > 0)
              : hereFold(postsHereRest.length, updatedToCheck.length + differing.length > 0, 'post', 'posts')
          }
          testId="post-import-existing"
        >
          <PlainPosts posts={postsHereRest} language={language} keep={keepBox} />
        </ReviewDisclosure>
      )}
      {pagesHereRest.length > 0 && (
        <ReviewDisclosure
          className="import-review-group"
          summary={
            // Each one compared (a review names each page it compares by its ID) and found the same.
            pagesHereRest.every((p) => !!p.key && !p.unread && !p.kept)
              ? sameFold(pagesHereRest.length, updatedPagesToCheck.length + pagesDiffering.length > 0, 'page', 'pages')
              : hereFold(pagesHereRest.length, updatedPagesToCheck.length + pagesDiffering.length > 0, 'page', 'pages')
          }
          testId="post-import-pages-existing"
        >
          <PlainPages pages={pagesHereRest} keep={pageKeepBox} />
        </ReviewDisclosure>
      )}
    </>
  );
  const posts = (
    <>
      {checks}
      {rest}
    </>
  );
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
  // The old posts page an export's author named (#6127), and what naming it does, or why one would.
  const postsPageChosen = preview.postsPage?.pages.find((pg) => pg.id === preview.postsPage?.chosen);
  const postsPageNote = postsPageChosen
    ? `“${postsPageChosen.title}” isn’t imported as a page. The list of posts at ${preview.collection.route} takes its place: links and menu items to it go there${postsPageChosen.path ? ', and so does its old address' : ''}.`
    : `A WordPress export doesn’t say which page listed the latest posts. If one of these did, choose it, and the list of posts at ${preview.collection.route} takes its place.`;
  // A page choice offered, the row is there whichever is chosen, so choosing never moves the choices under it.
  const offersPages = !blocked && (!!preview.frontPage || !!preview.starterPages?.length);
  // What the summary says of them (#5953).
  const pageChoices = (preview.frontPage ? 1 : 0) + (preview.starterPages?.length ?? 0);
  const pageChoicesSaid = plural(pageChoices, 'page choice', 'page choices');
  // Where a page of its own comes in, said before it is chosen: the review in hand has it only while it is chosen.
  for (const pg of preview.pages) if (!pg.existing && pg.oldPath && pg.route !== pg.oldPath) landed.current.set(pg.oldPath, pg.route);
  // The front page's too, where Home is filled with it before anything was chosen (#6261).
  if (preview.frontPage?.at) landed.current.set('/', preview.frontPage.at);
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
        : preview.pageAddresses.lost && pagesToCheck.some((p) => p.lostAddress)
          ? 'post-import-pages-check'
          : '';

  // A count in the summary that leads to its list: the list's heading scrolls into view and takes focus.
  // Its name starts with the words it shows, so it is found by what it says, then says where it leads (#5953).
  const jump = (id: string, text: string, purpose: string, onJump?: () => void) => (
    <ReviewJump to={id} label={`${text}: ${purpose}`} onJump={onJump}>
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
  // Choosing to update counts the posts kept again, after a recount that failed too (#5708).
  const chooseUpdate = () => {
    if (keptReview && !keptReview.update) setKeptReview(null);
    setExisting('update');
  };
  // Enter chooses a radio, as Space and the arrows do.
  const enterChooses = (choose: () => void) => (e: KeyboardEvent<HTMLInputElement>) => enterToggles(e, choose);
  const kindsHere = already.length && pagesHere.length ? 'posts and pages' : pagesHere.length ? 'pages' : 'posts';
  // What the author can keep as it is while the rest are updated: the posts and pages whose text could be read.
  const keepablePosts = already.filter((p) => !p.unread).length;
  const keepableSaid =
    keepablePosts && keepablePages.length
      ? `posts and pages as they are`
      : keepablePosts
        ? `posts as ${already.length === 1 ? 'it is' : 'they are'}`
        : keepablePages.length
          ? `pages as ${pagesHere.length === 1 ? 'it is' : 'they are'}`
          : '';
  // The Blog link’s choice: titled among the other choices, or under its own group heading when alone (#5953).
  const siteMenuChoice = (titled: boolean) => (
    <div key="menu" className="post-import-choice">
      {titled && <h4 className="post-import-choice-title">Site menus</h4>}
      <label className="post-import-menu">
        <input
          type="checkbox"
          checked={toMenu}
          disabled={busy || reading}
          onChange={(e) => setToMenu(e.target.checked)}
          onKeyDown={(e) => enterToggles(e, () => setToMenu(!toMenu))}
        />{' '}
        {indexMenuLabel(offer, menuName(preview))}
      </label>
    </div>
  );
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
              onChange={chooseUpdate}
              onKeyDown={enterChooses(chooseUpdate)}
              aria-describedby={`post-import-update-${preview.id}`}
              data-testid="post-import-update"
            />,
            `Update them from ${fromSource}`,
            `Their text and settings come in again from ${fromSource}, over any changes made to them here.${wouldDraft ? ` ${plural(wouldDraft, 'published one becomes a draft', 'published ones become drafts')}.` : ''}${wouldPublish ? ` ${plural(wouldPublish, 'draft is', 'drafts are')} published.` : ''}${keepableSaid ? ` You can keep any of the ${keepableSaid} instead, below.` : ''}`,
            `post-import-update-${preview.id}`,
            existing === 'update'
          )}
        </span>
        {/* Every page already here left as it is while the posts are updated (#6213): each page's own box below says the same. */}
        {updating && keepablePages.length > 0 && already.some((p) => !p.unread) && (
          <span className="post-import-options">
            {option(
              <input
                type="checkbox"
                checked={allPagesKept}
                disabled={busy || reading}
                onChange={(e) => keepAllPages(e.target.checked)}
                onKeyDown={(e) => enterToggles(e, () => keepAllPages(!allPagesKept))}
                aria-describedby={`post-import-keep-pages-${preview.id}`}
                data-testid="post-import-keep-pages"
              />,
              keepablePages.length === 1 ? 'Keep the page as it is' : 'Keep every page as it is',
              `Only the posts are updated. ${keepablePages.length === 1 ? 'The page stays' : 'The pages stay'} as ${keepablePages.length === 1 ? 'it is' : 'they are'} in this project.`,
              `post-import-keep-pages-${preview.id}`
            )}
          </span>
        )}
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
            preview.content !== false
              ? 'They come in with the settings chosen.'
              : `Only the settings${anyMenu ? ' and menus' : ''} chosen come in.`,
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
                // A collection made for one custom type (#6142) takes that type alone: Where they go chooses another.
                disabled={busy || reading || !t.count || !!forType}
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
        <span className="post-import-types-where">{`The ticked types come in as ${preview.collection.records ? 'records' : 'posts'}, in ${where}.`}</span>
        {unsureTypes.length > 0 && (
          // The custom types a dump gave no base for (#6154): their old addresses wait for the author to confirm one.
          <span className="post-import-type-bases" data-testid="post-import-type-bases">
            {unsureTypes.map((t) => {
              const b = bases[t.type];
              const bad = b.on && !oldTypeBase(b.value);
              const box = `post-import-type-base-${preview.id}-${t.type}`;
              return (
                <span key={t.type} className="post-import-type-base" data-type={t.type}>
                  <label>
                    <input
                      type="checkbox"
                      checked={b.on}
                      disabled={busy || reading}
                      onChange={(e) => setBases({ ...bases, [t.type]: { ...b, on: e.target.checked } })}
                      onKeyDown={(e) => enterToggles(e, () => setBases({ ...bases, [t.type]: { ...b, on: !b.on } }))}
                    />{' '}
                    {`${typeLabel(t.type)} were at`}
                  </label>
                  <span className="post-import-type-base-path">
                    <span className="muted">/</span>
                    <input
                      id={box}
                      className="input sm mono"
                      value={b.value}
                      spellCheck={false}
                      disabled={busy || reading}
                      aria-label={`Where ${typeLabel(t.type)} were on the old site`}
                      aria-invalid={bad || undefined}
                      aria-describedby={bad ? `${box}-error` : undefined}
                      onChange={(e) => setBases({ ...bases, [t.type]: { ...b, value: e.target.value } })}
                    />
                    <span className="muted">/…</span>
                  </span>
                  {bad && (
                    <span className="field-error" id={`${box}-error`}>
                      Write the path alone, such as event.
                    </span>
                  )}
                </span>
              );
            })}
            <span className="post-import-types-where">
              {unsureTypes.some((t) => !t.address!.confirmed)
                ? `The database doesn’t say where the old site put ${namesAnd(unsureTypes.filter((t) => !t.address!.confirmed).map((t) => typeLabel(t.type)))}, so their old addresses are unverified. Open one on the old site, then tick where it was to keep them working.`
                : 'Their old addresses use the bases ticked.'}
            </span>
          </span>
        )}
      </div>
    ),
    intoOffers.length > 0 && (
      // Where the ticked types go (#6142): the collection the review was opened for, or a collection of records made for
      // one custom type, named for it, with fields of its own and at the addresses its posts had.
      <div key="into" className="post-import-choice" data-testid="post-import-into">
        <h4 className="post-import-choice-title" id={`post-import-into-title-${preview.id}`}>
          Where they go
        </h4>
        <select
          ref={intoRef}
          className="select post-import-into"
          value={forType?.type ?? ''}
          disabled={busy || reading}
          onChange={(e) => chooseInto(e.target.value || null)}
          aria-labelledby={`post-import-into-title-${preview.id}`}
          aria-describedby={`post-import-into-note-${preview.id}`}
        >
          <option value="">{home}</option>
          {intoOffers.map((t) => (
            <option key={t.type} value={t.type}>
              {`A new collection for the ${typeLabel(t.type)} posts`}
            </option>
          ))}
        </select>
        <p className="post-import-choice-note" id={`post-import-into-note-${preview.id}`}>
          {forType
            ? `The ${typeLabel(forType.type)} posts come in alone, as records of ${preview.collection.name}, at the addresses they had and with fields of their own. The site’s pages, menus and settings, and the other types, come with an import into ${home}: import the export again for them.`
            : 'A custom type can go into a collection of records of its own instead, with fields of its own and at the addresses its posts had.'}
        </p>
      </div>
    ),
    offeredFolders.length > 0 && (
      // The site's own taxonomies whose archives' place on the old site its source doesn't say (#6198): their terms' old
      // addresses wait for the author to say the folder they were in.
      <div key="archive-folders" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-archive-folders-title-${preview.id}`}>
          Old archive folders
        </h4>
        <span
          className="post-import-type-bases"
          role="group"
          aria-labelledby={`post-import-archive-folders-title-${preview.id}`}
          data-testid="post-import-archive-folders"
          ref={archiveFoldersRef}
        >
          {offeredFolders.map((f) => {
            const { on, value } = archiveFolders[f.taxonomy] ?? { on: false, value: f.folder };
            const set = (now: Partial<ArchiveFolderChoices[string]>) =>
              setArchiveFolders({ ...archiveFolders, [f.taxonomy]: { on, value, ...now } });
            // What the review refused of the folder it was given, until another is written.
            const written = oldArchiveFolder(value);
            const problem = on ? (archiveFolderProblem(written) ?? (written === f.folder ? f.problem : undefined)) : undefined;
            const box = `post-import-archive-folder-${preview.id}-${f.taxonomy}`;
            return (
              <span key={f.taxonomy} className="post-import-type-base" data-taxonomy={f.taxonomy}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={busy || reading}
                    onChange={(e) => set({ on: e.target.checked })}
                    onKeyDown={(e) => enterToggles(e, () => set({ on: !on }))}
                  />{' '}
                  {`${f.label} were at`}
                </label>
                <span className="post-import-type-base-path">
                  <span className="muted">{f.root}</span>
                  <input
                    id={box}
                    className="input sm mono"
                    value={value}
                    spellCheck={false}
                    disabled={busy || reading}
                    aria-label={`Folder ${f.label} were in on the old site`}
                    aria-invalid={!!problem || undefined}
                    aria-describedby={problem ? `${box}-error` : undefined}
                    onChange={(e) => set({ value: e.target.value })}
                  />
                  <span className="muted">/…</span>
                </span>
                {problem && (
                  <span className="field-error" id={`${box}-error`}>
                    {problem}
                  </span>
                )}
              </span>
            );
          })}
          <span className="post-import-types-where">
            {offeredFolders.some((f) => !f.confirmed)
              ? 'Open one of their terms on the old site, then tick the folder its address was in: their old addresses then keep working, and links to them go to the terms here.'
              : 'Their terms’ old addresses use the folders ticked.'}
          </span>
        </span>
      </div>
    ),
    !!preview.customFields?.length && (
      // The posts' own custom fields (#3879): none comes in until ticked.
      <div key="fields" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`post-import-fields-title-${preview.id}`}>
          Custom fields
        </h4>
        <CustomFieldList
          id={preview.id}
          fields={preview.customFields}
          chosen={fields}
          onChange={(keys) => setFields(orderedFields(preview, keys))}
          disabled={busy || reading}
          collection={preview.collection.name}
          listRef={fieldsRef}
          sample={
            !fieldsChanged && preview.customFieldSample?.length
              ? { to: `post-import-field-sample-${preview.id}`, posts: preview.customFieldSample.length }
              : undefined
          }
        />
        {preview.collection.records?.edited &&
          showable(preview).length === 0 &&
          preview.customFields.some((f) => f.chosen && !f.existing) && (
            // A collection of records whose layout is the author's (#6142): a field added shows once placed in it.
            <p className="post-import-choice-note" data-testid="post-import-field-shown">
              {`The ${preview.collection.name} layout has been edited, so the fields this import adds show on its pages once placed there in Edit layout, and stay off its cards.`}
            </p>
          )}
        {showable(preview).length > 0 && (
          // Into a collection of records (#6142): importing a field is no consent to publish it, so each the import adds
          // stays in the editor until ticked to show on the records' pages and their cards.
          <div className="post-import-field-shown" data-testid="post-import-field-shown">
            <p className="post-import-choice-note" id={`post-import-shown-${preview.id}`}>
              {`Importing a field doesn’t publish it. Tick those visitors may see on each ${recordNoun}’s page and card: the rest stay in the editor.`}
            </p>
            <span className="post-import-types" role="group" aria-labelledby={`post-import-shown-${preview.id}`}>
              {showable(preview).map((f) => (
                <label key={f.key} data-field-key={f.key}>
                  <input
                    type="checkbox"
                    checked={showFields.has(f.key)}
                    disabled={busy || reading}
                    onChange={(e) => setShowFields(toggled(showFields, f.key, e.target.checked))}
                    onKeyDown={(e) => enterToggles(e, () => setShowFields(toggled(showFields, f.key, !showFields.has(f.key))))}
                  />{' '}
                  {`Show ${f.label}`}
                </label>
              ))}
            </span>
          </div>
        )}
        {preview.customFields.map(
          (f) =>
            f.firstOnly && (
              // A key some posts keep more than once that fills a field of one value (#6204): only the first comes in.
              <p
                key={`first-${f.key}`}
                className="post-import-choice-note"
                data-testid="post-import-field-first-only"
                data-field-key={f.key}
              >
                {`${f.label} has more than one value in ${plural(f.firstOnly.posts, 'post', 'posts')} (${plural(f.firstOnly.extra, 'more value', 'more values')} in all; one has ${f.firstOnly.example.map((v) => `“${v.length > 40 ? `${v.slice(0, 40)}…` : v}”`).join(', ')}). The field it fills holds one value, so only each post’s first comes in.`}
              </p>
            )
        )}
        {preview.customFields.some((f) => f.conflict) && (
          // A field an earlier import made of another kind than this export says (#6144): kept as it is, or changed.
          <div className="post-import-field-kinds" ref={kindsRef} data-testid="post-import-field-kinds">
            {preview.customFields.map((f) => {
              if (!f.conflict) return null;
              const { kind, own, acf, field, conversion } = f.conflict;
              const id = `post-import-kind-${preview.id}-${f.key}`;
              const converted = convertedFields(preview);
              const choose = (change: boolean) =>
                void reread({
                  convertFields: change ? [...converted, f.key] : converted.filter((k) => k !== f.key),
                  from: `convert:${f.key}`
                });
              return (
                <div key={f.key} className="post-import-field-kind" data-field-key={f.key}>
                  <p className="post-import-choice-note" id={`${id}-why`}>
                    {acf
                      ? `This export says ${f.label} is ${FIELD_VALUES[kind]}, but ${field}, the field it filled before, is ${FIELD_VALUES[own]}.`
                      : `${f.label} has values in this export that aren’t ${FIELD_VALUES[own]}, which ${field}, the field it filled before, is.`}
                  </p>
                  {f.chosen && fields.includes(f.key) && conversion && (
                    <span className="post-import-options" role="radiogroup" aria-labelledby={`${id}-why`}>
                      {option(
                        <input
                          type="radio"
                          name={id}
                          checked={!conversion.chosen}
                          disabled={busy || reading}
                          onChange={() => choose(false)}
                          onKeyDown={enterChooses(() => conversion.chosen && choose(false))}
                          aria-describedby={`${id}-keep`}
                        />,
                        `Keep ${field} as ${FIELD_VALUES[own]}`,
                        `Each post’s value goes in it where it is ${FIELD_VALUES[own]}, and anything that shows ${field} stays as it is.`,
                        `${id}-keep`
                      )}
                      {option(
                        <input
                          type="radio"
                          name={id}
                          checked={conversion.chosen}
                          disabled={busy || reading || !!conversion.blocked}
                          onChange={() => choose(true)}
                          onKeyDown={enterChooses(() => !conversion.chosen && choose(true))}
                          aria-describedby={`${id}-change`}
                        />,
                        `Change ${field} to ${FIELD_VALUES[kind]}`,
                        conversion.blocked
                          ? `It can’t be changed now. ${conversion.blocked}`
                          : `${
                              conversion.values && conversion.example
                                ? `${conversion.values === 1 ? 'The value an entry has' : `The values ${plural(conversion.values, 'entry has', 'entries have')}`} in it ${conversion.values === 1 ? 'becomes' : 'become'} ${FIELD_VALUES[kind]} (“${conversion.example.from}” → “${conversion.example.to}”)`
                                : 'No entry has a value in it yet'
                            }, and anything that shows ${field} shows ${FIELD_VALUES[kind]} from then on.${
                              conversion.uses?.length ? ` So do ${conversion.uses.join(' and ')}.` : ''
                            }${
                              conversion.unset
                                ? ` ${plural(conversion.unset, 'entry', 'entries')} without a value in it ${conversion.unset === 1 ? 'shows' : 'show'} the new kind’s default instead.`
                                : ''
                            }`,
                        `${id}-change`,
                        conversion.chosen
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {preview.customFields.some((f) => f.ids && f.chosen && fields.includes(f.key)) && (
          // Numbers naming the old site's posts and pages by their IDs (#6146): kept as numbers, or read as links to them.
          <div className="post-import-field-kinds" ref={linksRef} data-testid="post-import-field-links">
            {preview.customFields.map((f) => {
              if (!f.ids || !f.chosen || !fields.includes(f.key)) return null;
              const { chosen, fixed, found, unfound, types, examples } = f.ids;
              const id = `post-import-links-${preview.id}-${f.key}`;
              const linking = linkedFields(preview);
              const choose = (link: boolean) =>
                void reread({
                  linkFields: link ? [...linking, f.key] : linking.filter((k) => k !== f.key),
                  from: `links:${f.key}`
                });
              // What the values naming nothing it brings name on the old site, when it has them: a type to choose too.
              const left = types.map((t) => (t === 'page' ? 'pages' : t === 'post' ? 'posts' : `${typeLabel(t)} items`));
              const none = unfound
                ? ` ${plural(unfound, 'value names', 'values name')} nothing it brings (${examples.map((v) => `“${v}”`).join(', ')}${unfound > examples.length ? ' and more' : ''}).${
                    left.length
                      ? forType
                        ? ` Some name ${namesAnd(left)}: import those first to link to them.`
                        : ` Some name ${namesAnd(left)}, which this import leaves out.`
                      : ''
                  }`
                : '';
              return (
                <div key={f.key} className="post-import-field-kind" data-field-key={f.key}>
                  <p className="post-import-choice-note" id={`${id}-why`}>
                    {fixed
                      ? `Each ${f.label} is the ID of a post or page on the old site, and goes in as a link to it, since the project’s ${f.label} field holds links.${none}`
                      : `Each ${f.label} is the ID of a post or page on the old site: ${plural(found, 'value names', 'values name')} one this import brings or the project has.${none}`}
                  </p>
                  {!fixed && (
                    <span className="post-import-options" role="radiogroup" aria-labelledby={`${id}-why`}>
                      {option(
                        <input
                          type="radio"
                          name={id}
                          checked={!chosen}
                          disabled={busy || reading}
                          onChange={() => choose(false)}
                          onKeyDown={enterChooses(() => chosen && choose(false))}
                          aria-describedby={`${id}-keep`}
                        />,
                        `Keep ${f.label} as numbers`,
                        'Each post keeps the number as it is.',
                        `${id}-keep`
                      )}
                      {option(
                        <input
                          type="radio"
                          name={id}
                          checked={chosen}
                          disabled={busy || reading || !found}
                          onChange={() => choose(true)}
                          onKeyDown={enterChooses(() => !chosen && found > 0 && choose(true))}
                          aria-describedby={`${id}-link`}
                        />,
                        `Link ${f.label} to the posts it names`,
                        found
                          ? `Each goes in as a link to the post or page it names, wherever this import puts it${unfound ? `, and ${unfound === 1 ? 'the one naming nothing it brings is' : `the ${unfound.toLocaleString()} naming nothing it brings are`} left out` : ''}.`
                          : forType
                            ? 'None of its values names a post or page this import brings or the project has: import the types they name first to link to them.'
                            : 'None of its values names a post or page this import brings: choose the types they name to link to them.',
                        `${id}-link`,
                        !!unfound && chosen
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!fieldsChanged && !!preview.customFieldSample?.length && (
          // A sample of what the ticked fields bring (#6146), for the author to check before importing.
          <CustomFieldSampleTable
            id={`post-import-field-sample-${preview.id}`}
            back={`post-import-fields-title-${preview.id}`}
            sample={preview.customFieldSample}
            fields={preview.customFields}
          />
        )}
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
            >{`“${sp.title}” and the starter’s “${sp.starter}” both have ${sp.route}`}</h4>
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
                      into ? `Replace the starter’s “${sp.starter}”` : 'Keep both pages',
                      // Each option says where the page goes and where the old site's links to its address then lead.
                      into
                        ? `“${sp.title}” takes ${sp.route}, and the old site’s links to it open “${sp.title}”. The starter’s page and its sections are removed.`
                        : landsAt(sp.route)
                          ? `“${sp.title}” gets ${landsAt(sp.route)}. The old site’s links to ${sp.route} still open the starter’s page.`
                          : `“${sp.title}” gets an address of its own. The old site’s links to ${sp.route} still open the starter’s page.`,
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
    // Shown in a review that can't be imported too while a page is named, which may be why: the choice can be undone.
    (!blocked || !!preview.postsPage?.chosen) && preview.content !== false && !!preview.postsPage?.pages.length && (
      // An export doesn't say which page listed the old site's latest posts (#6127): the author names it, or none.
      <div key="posts-page" className="post-import-choice" data-testid="post-import-posts-page">
        <h4 className="post-import-choice-title" id={`post-import-posts-page-title-${preview.id}`}>
          The old posts page
        </h4>
        <select
          ref={postsPageRef}
          className="select post-import-posts-page"
          value={preview.postsPage.chosen ?? ''}
          disabled={busy || reading}
          onChange={(e) => void reread({ postsPage: e.target.value || null, from: 'postsPage' })}
          aria-labelledby={`post-import-posts-page-title-${preview.id}`}
          aria-describedby={`post-import-posts-page-note-${preview.id}`}
        >
          <option value="">None of these pages</option>
          {preview.postsPage.pages.map((pg) => (
            <option key={pg.id} value={pg.id}>
              {pg.path ? `${pg.title} at ${pg.path}` : pg.title}
            </option>
          ))}
        </select>
        <p className="post-import-choice-note" id={`post-import-posts-page-note-${preview.id}`}>
          {postsPageNote}
        </p>
      </div>
    ),
    !blocked && samples && (
      <div key="samples" className="post-import-choice" data-testid="post-import-starter-content">
        <h4 className="post-import-choice-title" id={`post-import-samples-title-${preview.id}`}>
          The starter’s sample content
        </h4>
        <ul className="import-summary-list">
          {samples.pages.map((p) => (
            <li key={`page:${p.route}`}>{`The page “${p.title}” at ${p.route}`}</li>
          ))}
          {samples.buttons.map((b, i) => (
            <li key={`button:${i}`}>{`The “${b.label}” button that leads to ${b.route}`}</li>
          ))}
          {samples.contact.map((c, i) => (
            <li key={`contact:${i}`}>{`The sample contact detail “${c}”`}</li>
          ))}
          {samples.tagline && <li key="tagline">{`The footer’s sample tagline “${samples.tagline}”`}</li>}
          {samples.copyright && (
            <li key="copyright">{`The sample words in the footer’s copyright line “${samples.copyright.line}”, which becomes “${samples.copyright.plain}”`}</li>
          )}
        </ul>
        <span className="post-import-options" role="radiogroup" aria-labelledby={`post-import-samples-title-${preview.id}`}>
          {[false, true].map((keep) => (
            <Fragment key={String(keep)}>
              {option(
                <input
                  type="radio"
                  name={`post-import-samples-${preview.id}`}
                  checked={keepSamples === keep}
                  disabled={busy || reading}
                  onChange={() => setKeepSamples(keep)}
                  onKeyDown={enterChooses(() => keepSamples !== keep && setKeepSamples(keep))}
                  aria-describedby={`post-import-samples-${preview.id}-${keep}`}
                  data-testid={keep ? 'post-import-samples-keep' : 'post-import-samples-remove'}
                />,
                keep ? 'Keep it' : 'Remove it',
                keep
                  ? 'It stays as the starter made it, for you to change or remove.'
                  : `Removed in the same change as the import${samples.pages.length ? ', with the pages’ links in the header and footer menus' : ''}: undoing the import brings it back.`,
                `post-import-samples-${preview.id}-${keep}`
              )}
            </Fragment>
          ))}
        </span>
        {samples.kept.length > 0 && (
          <>
            <p className="post-import-choice-note">The starter’s pages that stay either way:</p>
            <ul className="import-summary-list" data-testid="post-import-starter-kept">
              {samples.kept.map((k) => (
                <li key={`kept:${k.route}`}>{`“${k.title}” at ${k.route}: ${k.reason}.`}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    ),
    // Shown in a review that can't be imported while its pages could be linked: the choice may be what changes that.
    (!blocked || offersTranslations || offersEditions) && preview.translations && (
      <div key="languages" className="post-import-choice" data-testid="post-import-translations">
        <h4 className="post-import-choice-title" id={`post-import-languages-${preview.id}`}>
          Languages
        </h4>
        <p className="post-import-choice-note">
          Polylang gives the pages and posts these languages. Each new page is in its own, and is laid out the way its language is written.
        </p>
        <ul className="import-summary-list" aria-labelledby={`post-import-languages-${preview.id}`}>
          {preview.translations.languages.map((l) => (
            <li key={l.language}>
              {languageName(l.language)} <code>{l.language}</code>
              {`: ${[l.pages ? plural(l.pages, 'page', 'pages') : '', l.posts ? plural(l.posts, 'post', 'posts') : ''].filter(Boolean).join(' and ')}`}
            </li>
          ))}
        </ul>
        {preview.translations.posts > 0 && (
          <p className="post-import-choice-note">
            {preview.translations.posts === 1 ? 'A post keeps' : `${preview.translations.posts} posts keep`} the language of the collection
            in place of {preview.translations.posts === 1 ? 'its own' : 'their own'}, as every post here is in its collection’s language.{' '}
            {preview.translations.posts === 1 ? 'Its notes say' : 'Their notes say'} which.
          </p>
        )}
        {offersTranslations && (
          <p className="post-import-choice-note">
            Linked, Page settings shows each page’s versions as its translations, and once the site has a Public URL, the published versions
            open to search engines name each other for them.
          </p>
        )}
        {offersTranslations && (
          <label className="post-import-menu">
            <input
              ref={translationsRef}
              type="checkbox"
              checked={preview.translations.linked}
              disabled={busy || reading}
              onChange={(e) => void reread({ translations: e.target.checked, from: 'translations' })}
              onKeyDown={(e) => enterToggles(e, () => void reread({ translations: !preview.translations!.linked, from: 'translations' }))}
            />{' '}
            {`Link the ${preview.translations.pages} pages that are versions of each other as translations`}
          </label>
        )}
        {offersEditions && (
          <div data-testid="post-import-editions">
            <label className="post-import-menu">
              <input
                ref={editionsRef}
                type="checkbox"
                checked={preview.editions!.chosen}
                disabled={busy || reading}
                onChange={(e) => void reread({ editions: e.target.checked, from: 'editions' })}
                onKeyDown={(e) => enterToggles(e, () => void reread({ editions: !preview.editions!.chosen, from: 'editions' }))}
              />{' '}
              Give each language’s posts a collection of its own
            </label>
            <p className="post-import-choice-note">
              {`Each is linked to ${preview.collection.name} as its version in that language, so its posts keep their language and the way it is written`}
              {preview.editions!.chosen && preview.editions!.sets > 0
                ? ', and each post’s versions in other languages are linked as its translations: each names the others for search engines, and the site’s language switcher, where it shows one, leads between them.'
                : '.'}
            </p>
            {preview.editions!.chosen && (
              <ul className="import-summary-list">
                {preview.editions!.collections.map((c) => (
                  <li key={c.route}>
                    {`${languageName(c.language)}: ${c.name} at `}
                    <code>{c.route}</code>
                    {`, ${plural(c.posts, 'post', 'posts')}${c.create ? '' : ', a collection already here'}`}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    ),
    !blocked && menus.length > 0 && (
      <div key="wp-menus" className="post-import-choice" data-testid="post-import-menus">
        <h4 className="post-import-choice-title">{menus.length === 1 ? 'The WordPress menu' : 'The WordPress menus'}</h4>
        {absent.length > 0 && (
          // Links to a post type the export has none of (#6203), by type: what is missing, and how to get an export that has it.
          <div className="post-import-choice-note" data-testid="post-import-menu-absent-types">
            <p>{absentTypesSaid(absent)}</p>
            {absent.length > 1 && (
              <ul className="import-summary-list">
                {absent.map((t) => (
                  <li key={t.type}>{`“${t.type}”, ${t.links === 1 ? 'one link' : `${t.links.toLocaleString()} links`}`}</li>
                ))}
              </ul>
            )}
            <p>{absentTypesAdvice(absent)}</p>
          </div>
        )}
        {menuLanguages.length > 0 && (
          <p className="post-import-choice-note">
            Each language can have its own menu. One chosen for a language shows on its pages alone. Every language without its own, the
            site’s included, shows the shared one.
          </p>
        )}
        {menus.map((m, i) => {
          const id = `post-import-wpmenu-${preview.id}-${i}`;
          const here = placed.get(m.id);
          const at = here?.part ?? 'none';
          const goes = (part: MenuPart | 'none'): MenuPlace | 'none' =>
            part === 'none' ? 'none' : here?.part === part ? here : { part, language: startLanguage(m, part, placed) };
          // A header or footer made for a language replaces nothing, so it is no warning.
          const offer = here && menuPartAt(m, here);
          const creates = !!offer && !('refused' in offer) && !!offer.creates;
          // Why some language can't have this menu in the part it is in, each once.
          const refusedFor = here ? menuLanguages.filter((language) => !menuFits(m, { part: here.part, language })) : [];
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
                        disabled={busy || reading || (part !== 'none' && !menuLanguagesFor(m, part).length)}
                        onChange={() => chooseMenu(m, goes(part))}
                        onKeyDown={enterChooses(() => at !== part && chooseMenu(m, goes(part)))}
                        aria-describedby={`${id}-${part}`}
                        data-testid={`post-import-menu-${part}`}
                      />,
                      part === 'header' ? 'Header menu' : part === 'footer' ? 'Footer links' : 'Leave it out',
                      menuNote(m, goes(part)),
                      `${id}-${part}`,
                      !!here && at === part && !creates
                    )}
                    {here && at === part && menuLanguages.length > 0 && (
                      // The pages that show it (#6312): those in the language its links are in, until the author says otherwise.
                      <span className="post-import-wpmenu-language">
                        <label htmlFor={`${id}-language`}>Shown in</label>
                        <select
                          id={`${id}-language`}
                          className="select"
                          value={here.language}
                          disabled={busy || reading}
                          onChange={(e) => chooseMenu(m, { part: here.part, language: e.target.value })}
                          aria-describedby={`${id}-title${refusedFor.length ? ` ${id}-refused` : ''}`}
                          data-testid="post-import-menu-language"
                        >
                          <option value="" disabled={!menuFits(m, { part: here.part, language: '' })}>
                            Every language without its own
                          </option>
                          {menuLanguages.map((l) => (
                            <option key={l} value={l} disabled={refusedFor.includes(l)}>
                              {languagePlaceName(l, menuLanguages)}
                            </option>
                          ))}
                        </select>
                        {refusedFor.length > 0 && (
                          <span className="post-import-wpmenu-refused" id={`${id}-refused`}>
                            {refusedFor
                              .map((language) => {
                                const offer = menuPartAt(m, { part: here.part, language });
                                return `Not in ${languageName(language)} alone: ${'refused' in offer ? offer.refused : ''}`;
                              })
                              .join(' ')}
                          </span>
                        )}
                      </span>
                    )}
                  </Fragment>
                ))}
              </span>
              {m.store && (
                // Its links to pages of the old site's shop (#6177), which only that shop can show: left out, or kept
                // going there while the old site stays online at those addresses.
                <span className="post-import-options" data-testid="post-import-menu-store">
                  {option(
                    <input
                      type="checkbox"
                      checked={!!storeKept[m.id]}
                      disabled={busy || reading}
                      onChange={(e) => setStoreKept((was) => ({ ...was, [m.id]: e.target.checked }))}
                      onKeyDown={(e) => enterToggles(e, () => setStoreKept((was) => ({ ...was, [m.id]: !was[m.id] })))}
                      aria-describedby={`${id}-title ${id}-store`}
                    />,
                    m.store.links.length === 1
                      ? `Keep its link to the shop, “${m.store.links[0].label}”, going to the old site`
                      : `Keep its ${m.store.links.length} links to the shop going to the old site`,
                    `${m.store.links.map((l) => `“${l.label}” to ${l.url}`).join('; ')}. ${m.store.links.length === 1 ? 'It works' : 'They work'} only while the old site’s shop stays online at ${m.store.links.length === 1 ? 'that address' : 'those addresses'}. Otherwise ${m.store.links.length === 1 ? 'it is' : 'they are'} left out.`,
                    `${id}-store`
                  )}
                </span>
              )}
              <ul className="post-import-wpmenu-items" aria-label={`The links of “${m.name}”`}>
                {m.items.map((it, k) => (
                  <li
                    key={k}
                    aria-level={it.depth + 1}
                    style={{ paddingInlineStart: `${Math.min(it.depth, 4) * 16}px` }}
                    className={it.left ? 'left' : undefined}
                  >
                    {it.label}
                    {it.to && (
                      <span className="post-import-wpmenu-to">
                        {' to '}
                        <span className="mono">{it.to}</span>
                      </span>
                    )}
                    {it.left && <span className="post-import-wpmenu-left">{` (left out: ${it.left})`}</span>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    ),
    !blocked && offersMenu && siteMenuChoice(true),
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
  // The site-menu choice waits until after the pictures left out when other choices come first (#5953): adding a Blog
  // link asks less of the author than lost pictures do, and the other choices and Download then share the first view.
  const blogLinkChoice = choices.find((c) => (c as { key?: unknown }).key === 'menu');
  const menuGroup = (
    <section className="import-review-group post-import-choices" aria-labelledby={`post-import-menus-${preview.id}`}>
      <ReviewHeading id={`post-import-menus-${preview.id}`}>Site menus</ReviewHeading>
      {siteMenuChoice(false)}
    </section>
  );
  const menuLater = !!blogLinkChoice && choices.length > 1 && missing.length > 0 && !blocked && !nothing;
  const firstChoices = menuLater ? choices.filter((c) => c !== blogLinkChoice) : choices;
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
        : counting
          ? 'Counting what updating brings without the posts kept…'
          : uncounted
            ? 'What updating brings without the posts kept could not be counted. Change the posts kept, or choose again, to try again.'
            : '';
  const statusLine = (
    <span className="post-import-status" role="status" data-testid="post-import-status">
      {(busy || reading || counting) && <Spinner decorative />}
      {status}
    </span>
  );
  // The pictures the posts show that are not there: listed, and the ones the old site may still have offered to download.
  const downloads = (offered > 0 || downloadFailed > 0 || downloaded > 0) && !blocked && (!nothing || settingsWaiting);
  // The files the posts link to that the import doesn't bring: their links go where they went before (#3876).
  const filesSection = filesLeft.length > 0 && (
    <section className="import-review-group post-import-files" aria-labelledby="post-import-files" data-testid="post-import-files">
      <ReviewHeading id="post-import-files">
        <TriangleAlert className="import-review-warn" aria-hidden="true" /> {plural(filesLeft.length, 'linked file', 'linked files')}{' '}
        {blocked ? 'would not be' : 'will not be'} imported
      </ReviewHeading>
      <p className="import-result-steps">
        {preview.site
          ? fileLinks === 1
            ? 'Its link keeps the old site’s address.'
            : 'Their links keep the old site’s addresses.'
          : fileLinks === 1
            ? 'Its link keeps the old site’s address, or only its words when the export names no address for it.'
            : 'Their links keep the old site’s addresses, or only their words when the export names no address for them.'}
      </p>
      {filesLeft.length <= 3 ? (
        fileList
      ) : (
        <ReviewDisclosure className="post-import-files-all" summary={`Show the ${plural(filesLeft.length, 'file', 'files')}`}>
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
      {missingWhy && missingGroups.length > 1 && <p className="import-result-steps">{missingWhy}</p>}
      {/* The way to bring them all, before the list of each: one choice settles most of what follows (#5953). */}
      {downloads && offered > 0 && (
        <div className="post-import-download-apply">
          <button
            className="btn btn-sm"
            ref={downloadRef}
            // Reached from the summary's offer, and described by what downloading asks of the old site.
            id={`post-import-download-apply-${preview.id}`}
            aria-describedby={`post-import-download-what-${preview.id}`}
            data-testid="post-import-download-apply"
            onClick={() => void reread({ download: existing })}
            disabled={busy || reading || choiceChanged}
          >
            <Download aria-hidden="true" /> {downloading ? 'Downloading…' : `Download ${offeredWhat(offered)}`}
          </button>
          <span className="post-import-download-what" id={`post-import-download-what-${preview.id}`}>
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
      {missing.length > 0 &&
        // A few pictures are listed open, each a loss to check; many fold behind their count.
        (missingGroups.length <= 5 ? (
          missingList
        ) : (
          <ReviewDisclosure
            className="post-import-missing-all"
            summary={lostCount === 1 ? 'Show where the picture goes' : `Show the ${plural(lostCount, 'picture', 'pictures')}`}
          >
            {missingList}
          </ReviewDisclosure>
        ))}
    </section>
  );
  // The old site's redirects (#6157): what can be kept, what the website keeps already, and the rest.
  const redirections = blocked ? [] : (chosen.redirections ?? []);
  const canRedirect = keepable(redirections).length;
  const redirectsHere = redirections.filter((r) => r.kept).length;
  const redirectsManual = redirections.length - canRedirect - redirectsHere;
  // What the import does that asks nothing of the author (#5953): kept, folded, below what does.
  const detailRows = summaryGroups(
    [
      !preview.readNote && [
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
      replaced.length > 0 && [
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
      // A recap of what the menu choices come to, when a WordPress menu replaces one: the Blog link's checkbox alone
      // says itself, above (#5953).
      !blocked &&
        !nothing &&
        anyMenu && [
          'Site menus',
          [
            headerMenu && `Replaces the header menu with “${headerMenu.name}”`,
            footerMenu && `Replaces the footer links with “${footerMenu.name}”`,
            ...menuLanguages.flatMap((l) => {
              const [header, footer] = [menuIn('header', l), menuIn('footer', l)];
              return [
                header && `${languageName(l)} pages show “${header.name}” in the header`,
                footer && `${languageName(l)} pages show “${footer.name}” in the footer`
              ];
            }),
            offersMenu && toMenu && indexMenuLabel(offer, menuName(preview)).replace(/^Add /, 'Adds ')
          ]
            .filter(Boolean)
            .join('. ') || 'Left as they are'
        ]
    ],
    [
      chosen.archiveRedirects.feed && [
        'Old feed',
        <span data-testid="post-import-feed">
          The old feed, <code>{chosen.archiveRedirects.feed}</code>, goes to the website’s feed (<code>{RSS_HREF}</code>) whenever the
          website has one: it needs a public URL and a published post in its feed.
        </span>
      ],
      // A website's own files (#4562): kept, though the pages take the theme's design.
      !!preview.siteFiles && ['Kept in Assets', <span data-testid="post-import-site-kept">{siteKept(preview.siteFiles)}</span>],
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
  );
  return (
    <Modal
      title={
        choosing
          ? 'Choose the post types to import'
          : blocked
            ? `These ${withPosts && preview.pages.length ? 'posts and pages' : withPosts || !preview.pages.length ? 'posts' : 'pages'} can’t be imported`
            : nothing && preview.content === false
              ? 'Nothing is chosen to import'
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
      icon={blocked && !choosing ? <TriangleAlert className="import-review-icon-blocked" /> : <FileDown />}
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
              {(choiceChanged || readingTypes || choosing) && (
                // Ticked post types wait for the review to be read again: that is the one way on, so it is the primary.
                // Choosing them, it is there from the start, ready once one is ticked.
                <button
                  className="btn btn-primary"
                  ref={typesApplyRef}
                  data-testid="post-import-types-apply"
                  onClick={() => void reread()}
                  disabled={busy || reading || !choiceChanged || basesInvalid || foldersInvalid}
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
                  disabled={busy || reading || !choiceChanged || basesInvalid || foldersInvalid}
                >
                  {readingTypes ? 'Updating…' : 'Update review'}
                </button>
              ) : (
                <button
                  key="confirm"
                  className="btn btn-primary"
                  data-testid="post-import-confirm"
                  onClick={() => void run()}
                  disabled={busy || reading || counting || uncounted}
                >
                  {busy ? (updatesOnly ? 'Updating…' : 'Importing…') : confirmLabel}
                </button>
              )}
            </span>
          </>
        )
      }
    >
      {blocked && !choosing && (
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
        focusFirst={!blocked || choosing}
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
                    {heldBack > 0 && (
                      <>
                        {'. '}
                        <span className={preview.kind === 'wordpress' ? 'import-summary-replaced' : undefined}>
                          {heldDraftsSentence(drafts, heldBack, preview.kind === 'wordpress')}
                        </span>
                      </>
                    )}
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
            ]
          ],
          [
            // What asks for a decision or a look first (#5953), then what is lost on the way in.
            // The page choices and the entries to check, in one row: each leads to its place (#5953).
            ((offersPages && !nothing) || (!!checkCount && !blocked && !nothing)) && [
              'To check',
              <>
                {offersPages &&
                  !nothing &&
                  jump(
                    // The first of them, as the choices list them: Home's comes before the starter pages'.
                    preview.frontPage
                      ? `post-import-front-title-${preview.id}`
                      : `post-import-starter-title-${preview.id}-${preview.starterPages![0].key}`,
                    pageChoicesSaid,
                    'go to the page choices'
                  )}
                {offersPages && !nothing && !!checkCount && !blocked ? ', and ' : ''}
                {!!checkCount && !blocked && jump(checkFirst, `${checkCount}, listed below`, 'go to the list')}
              </>
            ],
            (chosen.pictures > 0 || missing.length > 0) && [
              'Pictures',
              <>
                {/* Found or not: with none found, the count of those missing says it alone. */}
                {chosen.pictures ? `${chosen.pictures.toLocaleString()} found` : missing.length ? '' : 'None found'}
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
                    {chosen.pictures || chosen.downloads?.downloaded || chosen.converted ? ', ' : ''}
                    <span className="import-summary-loss">
                      {jump(
                        'post-import-missing',
                        `${lostCount.toLocaleString()} ${missing.every((m) => m.notFound) ? 'missing' : 'left out'}`,
                        'go to the list'
                      )}
                    </span>
                    {offered > 0 && !blocked && (
                      <>
                        {', and '}
                        {jump(
                          `post-import-download-apply-${preview.id}`,
                          `${offered === lostCount + fileLostCount ? (offered === 1 ? 'it' : 'all') : offered.toLocaleString()} may be downloaded from ${hosts.join(', ')}`,
                          'go to Download'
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
                    {jump('post-import-files', `${filesLeft.length.toLocaleString()} not imported`, 'go to the list')}
                    {!missing.length && offered > 0 && !blocked && (
                      <>
                        {', and '}
                        {jump(
                          `post-import-download-apply-${preview.id}`,
                          `${offered.toLocaleString()} may be downloaded from ${hosts.join(', ')}`,
                          'go to Download'
                        )}
                      </>
                    )}
                  </span>
                )}
              </>
            ],
            oldAddresses && [
              'Old addresses',
              <>
                {addressesSaid}
                {toStarter > 0 && (
                  <>
                    {addressesSaid ? ', ' : ''}
                    {jump(
                      `post-import-starter-title-${preview.id}-${startersKept[0].key}`,
                      `${toStarter.toLocaleString()} ${toStarter === 1 ? 'opens the starter’s page' : 'open the starter’s pages'}`,
                      `go to the page ${toStarter === 1 ? 'choice' : 'choices'}`
                    )}
                  </>
                )}
                {cannot > 0 && (
                  <>
                    {addressesSaid || toStarter ? ', ' : ''}
                    <span className="import-summary-loss">
                      {lostAt
                        ? jump(
                            lostAt,
                            addressesSaid || toStarter
                              ? `${cannot.toLocaleString()} can’t`
                              : `${cannot.toLocaleString()} can’t keep working`,
                            'go to the list that says why'
                          )
                        : addressesSaid || toStarter
                          ? `${cannot.toLocaleString()} can’t`
                          : `${cannot.toLocaleString()} can’t keep working`}
                    </span>
                  </>
                )}
                {unverified > 0 && (
                  <>
                    {addressesSaid || toStarter || cannot ? ', ' : ''}
                    {jump(
                      `post-import-types-title-${preview.id}`,
                      `${unverified.toLocaleString()} unverified`,
                      'go to the post types whose old addresses to confirm'
                    )}
                  </>
                )}
                {guessedCount > 0 && (
                  <>
                    {addressesSaid || toStarter || cannot || unverified ? ', ' : ''}
                    {unverified
                      ? `${plural(guessedCount, 'archive address', 'archive addresses')} unverified`
                      : `${guessedCount.toLocaleString()} unverified`}
                  </>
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
                {archivesGuessed.length > 0 && (
                  <ul className="import-summary-list" data-testid="post-import-archives-unverified">
                    {archivesGuessed.map(({ grouping, folder, addresses: n }) => (
                      <li key={grouping}>
                        The export doesn’t say where the old site served its {grouping === 'categories' ? 'category' : 'tag'} archives, and
                        no link in its posts and pages shows it, so{' '}
                        {n === 1 ? 'one old address is' : `${n.toLocaleString()} old addresses are`} kept in WordPress’s usual folder,{' '}
                        <code>{folder}</code>, unverified. If the old site used another folder, add a redirect in Site settings, under
                        Redirects, for each one you know.
                      </li>
                    ))}
                  </ul>
                )}
                {numbered && (
                  <ul className="import-summary-list" data-testid="post-import-archives-numbered">
                    <li>{numberedSaid(numbered)}</li>
                  </ul>
                )}
                {archivesUnknown.length > 0 && (
                  <ul className="import-summary-list" data-testid="post-import-archives-unknown">
                    {archivesUnknown.map(({ label, terms: n, reason }, i) => (
                      <li key={`${i}:${label}`}>
                        The old addresses of {plural(n, 'term', 'terms')} in {label} can’t keep working: {reason}.{' '}
                        {offeredFolders.some((f) => f.label === label) ? (
                          <>
                            {jump(
                              `post-import-archive-folders-title-${preview.id}`,
                              'Say which folder they were in',
                              'go to the old archive folders'
                            )}
                            , or add a redirect in Site settings, under Redirects, for each one you know.
                          </>
                        ) : (
                          'Add a redirect in Site settings, under Redirects, for each one you know.'
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {archivesUnsure.length > 0 && (
                  <ul className="import-summary-list" data-testid="post-import-archives-unsure">
                    {archivesUnsure.map(({ label, terms: n, reason }, i) => (
                      <li key={`${i}:${label}`}>
                        {n === 1
                          ? `The 1 term in ${label} gets a page of its own`
                          : `The ${n.toLocaleString()} terms in ${label} get pages of their own`}{' '}
                        here, though {reason}.
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ],
            // The readers' conversations, which no import brings (#6284).
            (commented.length > 0 || commentsUnknown) && [
              'Reader comments',
              <span data-testid="post-import-comments-count">
                {commentsUnknown ? (
                  `None are imported. How many there are isn’t known, as ${fromSource} has no complete table of comments. ${COMMENT_SERVICE_NOTE}`
                ) : (
                  <>
                    <span className="import-summary-loss">
                      {jump('post-import-comments', `${commentsCounted(commented)} not imported`, 'go to the list', () =>
                        // A long list waits folded: opened on the way there.
                        document.querySelector('#post-import-comments details')?.setAttribute('open', '')
                      )}
                    </span>
                    . Comments still waiting for approval are not imported or counted.
                  </>
                )}
              </span>
            ],
            // The old site's own redirects (#6157), each in the list below.
            redirections.length > 0 && [
              'Old redirects',
              jump(
                'post-import-redirections',
                [
                  toRedirect.length || canRedirect
                    ? `${toRedirect.length.toLocaleString()} of ${canRedirect.toLocaleString()} ticked to keep`
                    : '',
                  redirectsHere ? `${redirectsHere.toLocaleString()} already here` : '',
                  redirectsManual ? `${redirectsManual.toLocaleString()} to check by hand` : ''
                ]
                  .filter(Boolean)
                  .join(', '),
                'go to the list'
              )
            ],
            // Each reason as the reader gave it: one may cover several items, so they are listed rather than counted.
            preview.skipped.length > 0 && [
              'Not imported',
              <ul className="import-summary-list">
                {(skippedLong ? preview.skipped.map((s) => s.replace(NAMES, '')) : preview.skipped).map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            ],
            // A source read with a warning keeps it in view.
            !!preview.readNote && [
              'From',
              <>
                {sourceOf(preview)}
                {preview.readNote && (
                  <div data-testid="post-import-read-note">
                    <TriangleAlert className="import-review-warn" aria-hidden="true" /> {preview.readNote}
                  </div>
                )}
              </>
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
          <span className="import-summary-stale">Update the review to include your chosen custom fields.</span>
        ) : basesInvalid && !readingTypes ? (
          <span className="import-summary-stale">Write each base ticked as a path alone, such as event.</span>
        ) : basesChanged && !readingTypes ? (
          <span className="import-summary-stale">Update the review to keep the old addresses at the bases ticked.</span>
        ) : foldersInvalid && !readingTypes ? (
          <span className="import-summary-stale">Correct each folder ticked for the old archives, or untick it.</span>
        ) : foldersChanged && !readingTypes ? (
          <span className="import-summary-stale">Update the review to use the archive folders as ticked.</span>
        ) : choosing ? (
          'Tick the post types to bring in as posts, then update the review.'
        ) : blocked ? (
          'Nothing has been imported.'
        ) : nothing && preview.content === false ? (
          'Choose a setting, or the posts and pages, to import.'
        ) : nothing ? (
          `Nothing new to import. ${offersTypes && preview.postTypes!.some((t) => !t.chosen && t.count) ? 'Tick another post type, or choose' : 'Choose'} to update what is already here to bring in its changes.`
        ) : (
          `Nothing changes until you ${updatesOnly ? 'update' : 'import'}, and you can undo it in one step.`
        )}
      </ReviewSummary>
      {firstChoices.length > 0 &&
        (() => {
          const said = blocked || nothing ? 'Choices' : updatesOnly ? 'Before you update' : 'Before you import';
          // The site-menu choice alone carries its own title: a heading over it says nothing more (#5953).
          return firstChoices.length === 1 && firstChoices[0] === blogLinkChoice ? (
            menuGroup
          ) : (
            <section className="import-review-group post-import-choices" aria-labelledby="post-import-choices">
              <ReviewHeading id="post-import-choices">{said}</ReviewHeading>
              {firstChoices}
            </section>
          );
        })()}
      {redirections.length > 0 && (
        <PostImportRedirections
          rules={redirections}
          left={redirectsLeft}
          setLeft={setRedirectsLeft}
          disabled={busy || reading || counting}
        />
      )}
      {differGroup}
      {pageDifferGroup}
      {picturesSection}
      {menuLater && menuGroup}
      {filesSection}
      {commented.length > 0 && <ReaderComments items={commented} />}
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
      {!blocked && checks}
      {detailRows.length > 0 && (
        <ReviewDisclosure className="import-review-group" summary="Import details" testId="post-import-details">
          <ReviewSummary rows={detailRows} />
        </ReviewDisclosure>
      )}
      {choosing ? null : blocked ? (
        <ReviewDisclosure
          className="import-review-group"
          summary={`The ${n + updates + newPages.length + pageUpdates ? madeLabel(n + updates, newPages.length + pageUpdates) : madeLabel(preview.posts.length, preview.pages.length)} it would import`}
        >
          {posts}
        </ReviewDisclosure>
      ) : (
        rest
      )}
    </Modal>
  );
}
