import { useEffect, useRef, useState } from 'react';
import { Download, FileDown, TriangleAlert } from 'lucide-react';
import { NOT_IN_FOLDER } from '@shared/api';
import type { PostImportExisting, PostImportKind, PostImportPreview, PostImportPreviewPage, PostImportPreviewPost, PostImportResult, PostImportReviewResult } from '@shared/api';
import { formatCalendarDate } from '@shared/dates';
import { blogMenuLabel, blogMenuOffer, blogMenuSaid } from '../lib/page-navigation';
import { api, getState, setState, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { flushOpenPost } from '../lib/post-draft';
import { enterToggles, ReviewDisclosure, ReviewHeading, ReviewSummary } from './ImportReview';
import './ImportReview.css';

/**
 * Choose a WordPress export or a folder of Markdown posts and show what importing it into collection `collectionId` of
 * the project open as `opening` would do (null: Posts, made by the import when the project has no collection). Nothing
 * changes until the author imports from the review (PostImportReviewModal). `beforeShow` runs just before the review
 * opens, for the caller to put away what would otherwise hold focus over it.
 */
export async function reviewPostImport(kind: PostImportKind, collectionId: string | null, opening: string, beforeShow?: () => void): Promise<void> {
  if (getState().snapshot?.workspaceKey !== opening || getState().leaving) return;
  const r = await api.project.reviewPostImport(kind, opening, collectionId);
  const current = getState().snapshot?.workspaceKey === opening && !getState().leaving;
  if (!r.ok) {
    if (r.message && current) toast(r.message, 'error');
    return;
  }
  if (!current) return void api.project.cancelPostImport(r.preview.id);
  // Another dialog opened while the posts were being read keeps what the author was doing in it.
  if (getState().modal) {
    void api.project.cancelPostImport(r.preview.id);
    toast('The posts were read, but another dialog is open. Choose Import posts again once it is closed.', 'info');
    return;
  }
  beforeShow?.();
  setState({ modal: { kind: 'post-import', opening, preview: r.preview } });
}

/** The post types a review brings, in the order it lists them (#2132). */
const chosenTypes = (p: PostImportPreview) => (p.postTypes ?? []).filter((t) => t.chosen).map((t) => t.type);
/** `types` in the order the review lists them, so the same choice always reads the same. */
const ordered = (p: PostImportPreview, types: string[]) => (p.postTypes ?? []).map((t) => t.type).filter((t) => types.includes(t));
/** A post type as the review names it: WordPress's own posts by their name, a custom type by its key, all the export says. */
const typeLabel = (type: string) => (type === 'post' ? 'Posts' : type);

/** The titles a reason names, in brackets after its count: "3 pages (“About”, “Contact” and “Team”): …". */
const NAMES = / \((?:“[^”]*”|\d+ untitled)(?:,? (?:and )?(?:“[^”]*”|\d+ untitled))*\)/;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What the new posts and pages bring of their SEO plugin's search settings (#1514, #2775): `posts` of `newPosts` and
 * `pages` of `newPages`.
 */
function searchSettingsSaid(posts: number, pages: number, newPosts: number, newPages: number): string {
  if (posts && pages) return `${plural(posts, 'post', 'posts')} and ${plural(pages, 'page', 'pages')} bring their own from the SEO plugin`;
  if (posts) return `${plural(posts, 'post brings its', 'posts bring their')} own from the SEO plugin`;
  if (pages) return `${plural(pages, 'page brings its', 'pages bring their')} own from the SEO plugin`;
  return `No new ${newPosts && newPages ? 'post or page' : newPosts ? 'post' : 'page'} brings its own from the SEO plugin`;
}
/** Routine posts past this many are folded behind a counted disclosure, so the posts to check stay in view. */
const ROUTINE_SHOWN = 8;

/** A post the author should read before importing: kept as a draft, given another address, or changed on the way. */
const needsCheck = (p: PostImportPreviewPost) => !!(p.draftReason || p.wantedSlug || p.notes.length);

/** The old addresses a post keeps: the one the old site gave it, or those its settings give. */
const oldOf = (p: PostImportPreviewPost) => [...(p.redirectFrom ? [p.redirectFrom] : []), ...(p.addressRedirects ?? [])];

function PostMeta({ p, language }: { p: PostImportPreviewPost; language?: string }) {
  return (
    <span className="import-review-meta">
      {[p.dateAssigned ? `Dated on import, ${formatCalendarDate(p.date, language)}` : formatCalendarDate(p.date, language), p.route, oldOf(p).length ? `was ${oldOf(p).join(', ')}` : '', p.pictures ? plural(p.pictures, 'picture', 'pictures') : ''].filter(Boolean).join(' · ')}
    </span>
  );
}

const terms = (p: PostImportPreviewPost) => [...p.categories, ...p.tags.map((t) => `#${t}`)];

/** A post with something to read: its title and state, then each change on the way in, at reading size. */
function PostRow({ p, language }: { p: PostImportPreviewPost; language?: string }) {
  const filed = terms(p);
  const changes = [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', p.wantedSlug ? `Its address “${p.wantedSlug}” is taken, so it gets a numbered one.` : '', ...p.notes];
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge amber">Draft</span>}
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
        {p.draft && <span className="badge amber">Draft</span>}
      </span>
      {full ? (
        <span className="post-import-line-more">
          <PostMeta p={p} language={language} />
          {filed.length > 0 && <span className="import-review-filed">Filed under {filed.join(', ')}</span>}
        </span>
      ) : (
        <span className="import-review-meta">
          {p.dateAssigned ? `Dated on import, ${formatCalendarDate(p.date, language)}` : formatCalendarDate(p.date, language)} · {p.route}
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
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} onKeyDown={(e) => enterToggles(e, () => setOn(!on))} /> Show old addresses, pictures and terms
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
const madeLabel = (made: number, pages: number) => [made || !pages ? plural(made, 'post', 'posts') : '', pages ? plural(pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');

/** The posts and pages updated, in a few words: "2 posts", "2 posts and a page" (#2276). */
const updatedNames = (updated: number, pages: number) => [updated ? plural(updated, 'post', 'posts') : '', pages ? plural(pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');

/**
 * What importing does, in a few words: "Import 3 posts", "Update 2 posts", "Import 3 posts and update 2", "Import 3 posts
 * and 2 pages", "Import 2 pages, and update 2 posts", "Update 2 posts and a page".
 */
function importLabel(made: number, updated: number, pages = 0, updatedPages = 0): string {
  const make = made || pages ? `Import ${madeLabel(made, pages)}` : '';
  if (!updated && !updatedPages) return make;
  if (!make) return `Update ${updatedNames(updated, updatedPages)}`;
  return pages || updatedPages ? `${make}, and update ${updatedNames(updated, updatedPages)}` : `${make} and update ${updated.toLocaleString()}`;
}

/** What an import did, for its notice: "Imported 3 posts.", "Updated 2 posts.", "Imported 3 posts and updated 2.", "Imported 3 posts and 2 pages." */
function importedLabel(made: number, updated: number, pages = 0, updatedPages = 0): string {
  const make = made || pages || (!updated && !updatedPages) ? `Imported ${madeLabel(made, pages)}` : '';
  if (!updated && !updatedPages) return `${make}.`;
  if (!make) return `Updated ${updatedNames(updated, updatedPages)}.`;
  return pages || updatedPages ? `${make}, and updated ${updatedNames(updated, updatedPages)}.` : `${make} and updated ${updated.toLocaleString()}.`;
}

/** A page the author should read before importing: kept as a draft, its old address lost, or changed on the way. */
const pageNeedsCheck = (p: PostImportPreviewPage) => !!(p.draftReason || p.lostAddress || p.notes.length);

/** A page's new address, and the old one it keeps working when that is another. */
const pageMeta = (p: PostImportPreviewPage) => [p.route, p.redirectFrom ? `was ${p.redirectFrom}` : ''].filter(Boolean).join(' · ');

/** A page with something to read: its title and state, its address, then each change on the way in. */
function PageRow({ p }: { p: PostImportPreviewPage }) {
  const changes = [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes];
  return (
    <li className={`import-review-row post-import-row${p.draft ? ' draft' : ''}`} data-testid="post-import-page-row">
      <div className="import-review-name">
        <b>{p.title}</b>
        {p.draft && <span className="badge amber">Draft</span>}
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
            {p.draft && <span className="badge amber">Draft</span>}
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
  const kinds = [links.some((l) => l.posts) ? 'posts' : '', links.some((l) => l.pages) ? 'pages' : ''].filter(Boolean).join(' and ') || 'posts';
  const label = `The ${kinds} link to ${plural(links.length, 'address', 'addresses')} of the old site`;
  const list = (
    <>
      <p className="import-review-what">
        The {kinds} keep these links as they are. Once this site is published at {site ?? 'the old site’s address'}, a link to an address it has no page at leads to Page not found: Project health then lists those on published {kinds}.
      </p>
      <ul className="import-names single" data-testid="post-import-old-links">
        {links.map((l) => (
          <li key={l.url}>
            <b>{l.url}</b> · {[l.posts ? plural(l.posts, 'post', 'posts') : '', l.pages ? plural(l.pages, 'page', 'pages') : ''].filter(Boolean).join(' · ')}
            {l.to ? (l.pending ? ` · sends visitors to ${l.to} once ${l.post ? 'that post' : `a post ${/\/tag\/[^/]+\/$/.test(l.to) ? 'with that tag' : 'filed under that category'}`} is published` : ` · kept working: it sends visitors to ${l.to}`) : ''}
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
const listed = (froms: string[]) => (froms.length <= LOST_NAMED + 1 ? froms.join(', ') : `${froms.slice(0, LOST_NAMED).join(', ')} and ${(froms.length - LOST_NAMED).toLocaleString()} more`);

/** "From export.xml (https://riverside.example)" names a file; a folder is named as one. */
const sourceOf = (p: PostImportPreview) => `${p.kind === 'markdown' ? `The folder “${p.source}”` : p.source}${p.site ? ` (${p.site})` : ''}`;

/**
 * What importing the chosen posts would do, before anything changes: the facts first (where they go, how many are
 * published and drafts, pictures found and missing, old addresses kept), then what stops it when anything does, then
 * every post, those with something to check before those that come in as they are. Importing makes one change the
 * author can undo; any other way out imports nothing. When some pictures could not be added, the dialog stays to list
 * each one, over the first imported post.
 */
export function PostImportReviewModal({ preview: first, opening }: { preview: PostImportPreview; opening: string }) {
  // The review shown: the first, or one read again with other post types chosen (#2132).
  const [preview, setPreview] = useState(first);
  const [busy, setBusy] = useState(false);
  // The post types ticked, which the review shown brings once it is read again with them.
  const [types, setTypes] = useState(() => chosenTypes(first));
  const [reading, setReading] = useState(false);
  // Downloading the missing pictures from the old site, which the author asked for (#2131).
  const [downloading, setDownloading] = useState(false);
  const typesChanged = types.join('\n') !== chosenTypes(preview).join('\n');
  // The latest review this dialog holds, for a read that comes back after it closed.
  const shown = useRef(preview.id);
  shown.current = preview.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const typesRef = useRef<HTMLSpanElement>(null);
  const frontRef = useRef<HTMLSpanElement>(null);
  const startersRef = useRef<HTMLSpanElement>(null);
  // Read again, the control that had focus is gone or was disabled: focus goes back to the choice made, once it can take
  // it. A starter page's choice is named by its page's key (#3097).
  const refocus = useRef<'types' | 'front' | `starter:${string}` | null>(null);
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
    if (was === 'front') return frontRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    if (was.startsWith('starter:')) {
      const key = was.slice('starter:'.length);
      const group = [...(startersRef.current?.querySelectorAll<HTMLElement>('[data-starter-key]') ?? [])].find((g) => g.dataset.starterKey === key);
      // Its choice gone from the new review, focus goes to the first choice that is left.
      return (group ?? startersRef.current)?.querySelector<HTMLInputElement>('input:checked')?.focus();
    }
    const boxes = typesRef.current;
    (boxes?.querySelector<HTMLInputElement>('input:checked:enabled') ?? boxes?.querySelector<HTMLInputElement>('input:enabled'))?.focus();
  }, [preview.id, reading]);
  const [done, setDone] = useState<PostImportResult | null>(null);
  const [own] = useState(() => getState().modal);
  const resultRef = useRef<HTMLParagraphElement>(null);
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
  const toHeader = useStore((s) => !!s.snapshot && blogMenuOffer(s.snapshot.state).header);
  const toFooter = useStore((s) => !!s.snapshot && blogMenuOffer(s.snapshot.state).footer);
  const offer = { header: toHeader, footer: toFooter };
  const [toMenu, setToMenu] = useState(true);
  const offersMenu = preview.collection.create && (toHeader || toFooter);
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
  const asChosen = <T extends { draft: boolean; draftHere?: boolean; unread?: boolean; kept?: boolean }>(p: T): T => (!updating || p.unread || p.kept ? { ...p, draft: p.draftHere ?? p.draft } : p);
  const fresh = preview.posts.filter((p) => !p.existing);
  // Skipped, one already here takes none of the old addresses its settings give since.
  const already = preview.posts.filter((p) => p.existing).map((p) => asChosen(updating && !p.unread ? p : { ...p, addressRedirects: undefined }));
  // A WordPress export's pages (#1847): those imported before are skipped or updated with the posts (#2276).
  const newPages = preview.pages.filter((p) => !p.existing);
  const pagesHere = preview.pages.filter((p) => p.existing).map(asChosen);
  const pageDrafts = newPages.filter((p) => p.draft).length;
  const withPosts = preview.posts.length > 0;
  // What the chosen way of importing brings: the new posts, and the posts already here when they are updated.
  const chosen = updating ?? preview;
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
  const problems = chosen.problems;
  const blocked = problems.length > 0;
  // Every post and page is already here, and the posts are skipped: importing would do nothing.
  const nothing = !blocked && !n && !updates && !pageUpdates && !newPages.length;
  // A few missing pictures are listed open, since each is a loss to check; many fold behind their count.
  const missing = chosen.missing;
  // Missing pictures the old site may still have, offered to download only when the author asks (#2131).
  const offered = chosen.downloads?.offered ?? 0;
  const hosts = chosen.downloads?.hosts ?? [];
  const downloaded = chosen.downloads?.downloaded ?? 0;
  const downloadFailed = chosen.downloads?.failed ?? 0;
  const shownBy = { posts: 'the posts', pages: 'the pages', both: 'the posts and pages' }[chosen.downloads?.from ?? 'posts'];
  const missingList = (
    <ul className="import-names single">
      {missing.map((m, i) => (
        <li key={i}>
          <b>{m.post}</b> · {m.ref.split('/').pop() || m.ref}: {m.problem}.<span className="import-review-ref">{m.ref}</span>
        </li>
      ))}
    </ul>
  );
  /**
   * Read the export again with the post types ticked, and the old front page on Home or not: its review takes this
   * one's place, or this one stays. With `download`, the missing pictures this review offers for that way of importing
   * are downloaded first (#2131). `from` is the choice focus goes back to.
   */
  const reread = async ({
    download,
    intoHome = !!preview.frontPage?.into,
    replaceStarter = (preview.starterPages ?? []).filter((p) => p.into).map((p) => p.key),
    from = 'types'
  }: { download?: PostImportExisting; intoHome?: boolean; replaceStarter?: string[]; from?: 'types' | 'front' | `starter:${string}` } = {}) => {
    setReading(true);
    if (download) setDownloading(true);
    let r: PostImportReviewResult;
    try {
      // The starter pages chosen to be replaced (#3097) stay chosen through every read again.
      const replacing = replaceStarter.length > 0;
      r = download
        ? replacing
          ? await api.project.refreshPostImport(preview.id, opening, chosenTypes(preview), download, intoHome, replaceStarter)
          : await api.project.refreshPostImport(preview.id, opening, chosenTypes(preview), download, ...(intoHome ? [true] : []))
        : replacing
          ? await api.project.refreshPostImport(preview.id, opening, types, undefined, intoHome, replaceStarter)
          : intoHome
            ? await api.project.refreshPostImport(preview.id, opening, types, undefined, true)
            : await api.project.refreshPostImport(preview.id, opening, types);
    } catch {
      r = { ok: false, message: download ? 'The pictures could not be downloaded. Try again.' : 'The export could not be read again. Try again.' };
    } finally {
      setReading(false);
      setDownloading(false);
    }
    // Closed meanwhile: the new review is no one's.
    if (!mounted.current || getState().modal !== own || getState().snapshot?.workspaceKey !== opening || shown.current !== preview.id) {
      if (r.ok) void api.project.cancelPostImport(r.preview.id);
      return;
    }
    if (!r.ok) {
      // The front page's choice was disabled while the export was read: focus goes back to the choice that stands.
      if (from !== 'types') refocus.current = from;
      return void (r.message && toast(r.message, 'error'));
    }
    setPreview(r.preview);
    setTypes(chosenTypes(r.preview));
    // The choice made for what is already here stands, while the new review still offers it.
    setExisting((was) => (was === 'update' && r.preview.update ? 'update' : 'skip'));
    if (download) refocusDownload.current = true;
    else refocus.current = from;
  };
  const run = async () => {
    setBusy(true);
    let r: PostImportResult;
    try {
      r = await api.project.commitPostImport(preview.id, opening, offersMenu && toMenu, existing);
    } catch {
      r = { ok: false, message: 'The posts could not be imported: the project could not be saved. Check that there is space on the disk, then try again.' };
    } finally {
      setBusy(false);
    }
    if (getState().snapshot?.workspaceKey !== opening) return close();
    if (!r.ok) {
      close();
      return toast(r.message ?? 'The posts were not imported.', 'error');
    }
    // Pictures that could not be added are each listed in the dialog, which stays over the first post; otherwise the
    // dialog goes and a notice says the import is done, with its Undo.
    // So do pictures that could not be downloaded from the old site (#2131): the result lists each, with why.
    const notDownloaded = downloadFailed > 0;
    if (r.notes?.length || notDownloaded) setDone(r);
    else close();
    // The first imported post opens in the writer, but never over a post whose text could not be saved: that one stays,
    // with what to do about it above its text.
    if (r.firstEntryId && (await flushOpenPost()) && getState().snapshot?.workspaceKey === opening)
      setState({ post: { collectionId: preview.collection.id, entryId: r.firstEntryId }, postView: 'write', postReveal: null });
    if (!r.notes?.length && !notDownloaded) toast([importedLabel(r.imported ?? n, r.updated ?? 0, r.importedPages ?? newPages.length, r.updatedPages ?? pageUpdates), blogMenuSaid(r, offer)].filter(Boolean).join(' '), 'info', r.entryId && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: opening }) : undefined);
  };

  if (done) {
    const undo = done.entryId && done.revision !== undefined ? undoAction({ entryId: done.entryId, revision: done.revision, workspaceKey: opening }) : undefined;
    const notes = done.notes ?? [];
    return (
      <Modal
        title={importedLabel(done.imported ?? n, done.updated ?? 0, done.importedPages ?? newPages.length, done.updatedPages ?? pageUpdates).slice(0, -1)}
        icon={<TriangleAlert className="import-review-warn" />}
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
                Undo import
              </button>
            )}
            <span className="spacer" />
            <button className="btn" onClick={close}>
              Close
            </button>
          </>
        }
      >
        <p className="import-result-lead" ref={resultRef} tabIndex={-1} data-testid="post-import-result-lead">
          {notes.length
            ? `The import is done, but ${plural(notes.length, 'picture', 'pictures')} could not be added${missing.length > 0 ? `, and ${missing.length.toLocaleString()} more ${missing.length === 1 ? 'was' : 'were'} left out during review` : ''}, so `
            : `The import is done, but ${plural(missing.length, 'picture was', 'pictures were')} left out during review${downloadFailed ? `, ${downloadFailed === missing.length ? (downloadFailed === 1 ? 'as it' : 'as they') : `${downloadFailed.toLocaleString()} because ${downloadFailed === 1 ? 'it' : 'they'}`} could not be downloaded from the old site` : ''}, so `}
          {notes.length + missing.length === 1 ? 'its post or page shows without it' : 'their posts and pages show without them'}.
        </p>
        {(done.addedToNavigation !== undefined || done.addedToFooter !== undefined) && <p className="import-result-steps">{blogMenuSaid(done, offer)}</p>}
        <p className="import-result-steps">
          {!notes.length
            ? `To put ${missing.length === 1 ? 'it' : 'them'} back, add ${missing.length === 1 ? 'the picture' : 'each picture'} to Assets, then place it in ${missing.length === 1 ? 'its post or page' : 'each listed post or page'}.`
            : notes.length === 1
            ? `To put it back, fix the file as described below, add it to Assets, then place it in ${notes[0].posts.length > 1 ? 'each listed post or page' : 'its post or page'}. Or undo the import, fix the file, and import again.`
            : 'To put them back, fix each file as described below, add it to Assets, then place it in each listed post or page. Or undo the import, fix the files, and import again.'}
        </p>
        {notes.length > 0 && (
        <section className="import-review-group" aria-labelledby="post-import-not-added">
          <ReviewHeading id="post-import-not-added">{plural(notes.length, 'picture', 'pictures')} not added</ReviewHeading>
          <ul className="import-review">
            {notes.map((note, i) => (
              <li key={i} className="import-review-row refuse">
                <div className="import-review-name">
                  <b>{note.file}</b>
                  {note.posts.length > 0 && <span className="muted">In {note.posts.map((t) => `“${t}”`).join(', ')}</span>}
                </div>
                <p className="import-review-what">
                  <TriangleAlert className="import-review-warn" aria-hidden="true" /> <span>{note.reason.charAt(0).toUpperCase() + note.reason.slice(1)}</span>
                </p>
              </li>
            ))}
          </ul>
        </section>
        )}
        {missing.length > 0 && (
          // What the review already said would be left out stays on the list of what to put back.
          <section className="import-review-group" aria-labelledby="post-import-left-out">
            <ReviewHeading id="post-import-left-out">{plural(missing.length, 'picture', 'pictures')} left out, as the review said</ReviewHeading>
            {missingList}
          </section>
        )}
      </Modal>
    );
  }

  // An export with a custom post type offers its types to choose from (#2132).
  const offersTypes = preview.kind === 'wordpress' && !!preview.postTypes?.some((t) => t.type !== 'post');
  const where = preview.collection.create ? `${preview.collection.name}, a new collection at ${preview.collection.route}` : `${preview.collection.name} at ${preview.collection.route}`;
  const toCheck = fresh.filter(needsCheck);
  const routine = fresh.filter((p) => !needsCheck(p));
  const newTerms = [chosen.newTerms.categories.length ? `${chosen.newTerms.categories.length === 1 ? 'Category' : 'Categories'}: ${chosen.newTerms.categories.join(', ')}` : '', chosen.newTerms.tags.length ? `${chosen.newTerms.tags.length === 1 ? 'Tag' : 'Tags'}: ${chosen.newTerms.tags.join(', ')}` : ''].filter(Boolean);
  // Reasons naming many items keep the summary to their counts; every name is in the list under it.
  const skippedLong = preview.skipped.join(' ').length > 240;
  const missingLabel = `${plural(missing.length, 'picture', 'pictures')} ${blocked ? 'would be' : 'will be'} left out`;
  const unread = already.filter((p) => p.unread).length;
  const fromSource = preview.kind === 'markdown' ? 'the folder' : 'the export';
  const here = `${plural(already.length, 'post is', 'posts are')} already in the project`;
  const leftAs = (k: number) => `left as ${k === 1 ? 'it is' : 'they are'}`;
  // The posts and pages already here go the same way (#2276).
  const hereCount = already.length + pagesHere.length;
  const hereAll = pagesHere.length ? `${updatedNames(already.length, pagesHere.length)} ${hereCount === 1 ? 'is' : 'are'} already in the project` : here;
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
  const updatedToCheck = updating ? already.filter((p) => !p.unread && needsCheck(p)) : [];
  // A page updating leaves as it is shows why.
  const updatedPagesToCheck = updating ? pagesHere.filter((p) => p.unread || p.kept || pageNeedsCheck(p)) : [];
  const unreadPages = pagesHere.filter((p) => p.unread).length;
  const pagesHereLabel = `${plural(pagesHere.length, 'page is', 'pages are')} already in the project${
    !updating
      ? `, so ${pagesHere.length === 1 ? 'it' : 'they'} will be ${leftAs(pagesHere.length)}`
      : !unreadPages && !homeKept
        ? `, so ${pagesHere.length === 1 ? 'it' : 'they'} will be updated from ${fromSource}`
        : `: ${[`${pageUpdates.toLocaleString()} will be updated from ${fromSource}`, unreadPages ? `${unreadPages.toLocaleString()} whose text could not be read will be ${leftAs(unreadPages)}` : '', homeKept ? 'the Home page will be left as it is' : ''].filter(Boolean).join(', and ')}`
  }`;
  const posts = (
    <>
      {toCheck.length > 0 && (
        <section className="import-review-group" aria-labelledby="post-import-check">
          <ReviewHeading id="post-import-check">{toCheck.length === 1 ? 'Check this post' : `Check these ${plural(toCheck.length, 'post', 'posts')}`}</ReviewHeading>
          <ul className="import-review">
            {toCheck.map((p, i) => (
              <PostRow key={i} p={p} language={language} />
            ))}
          </ul>
        </section>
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
      {already.length > 0 && (
        <ReviewDisclosure className="import-review-group" summary={here} testId="post-import-existing">
          {updatedToCheck.length > 0 && (
            <ul className="import-review">
              {updatedToCheck.map((p, i) => (
                <PostRow key={i} p={p} language={language} />
              ))}
            </ul>
          )}
          <PlainPosts posts={already.filter((p) => !updatedToCheck.includes(p))} language={language} />
        </ReviewDisclosure>
      )}
      {pagesToCheck.length > 0 && (
        <section className="import-review-group" aria-labelledby="post-import-pages-check">
          <ReviewHeading id="post-import-pages-check">{pagesToCheck.length === 1 ? 'Check this page' : `Check these ${plural(pagesToCheck.length, 'page', 'pages')}`}</ReviewHeading>
          <ul className="import-review">
            {pagesToCheck.map((p, i) => (
              <PageRow key={i} p={p} />
            ))}
          </ul>
        </section>
      )}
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
      {pagesHere.length > 0 && (
        <ReviewDisclosure className="import-review-group" summary={pagesHereLabel} testId="post-import-pages-existing">
          {updatedPagesToCheck.length > 0 && (
            <ul className="import-review">
              {updatedPagesToCheck.map((p, i) => (
                <PageRow key={i} p={p} />
              ))}
            </ul>
          )}
          <PlainPages pages={pagesHere.filter((p) => !updatedPagesToCheck.includes(p))} />
        </ReviewDisclosure>
      )}
    </>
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
            : importLabel(n, updates, newPages.length, pageUpdates)
      }
      icon={blocked ? <TriangleAlert className="import-review-icon-blocked" /> : <FileDown />}
      onClose={cancel}
      busy={busy}
      wide
      footer={
        blocked || nothing ? (
          <button className="btn" onClick={cancel}>
            Close
          </button>
        ) : (
          <>
            <button className="btn" onClick={cancel} disabled={busy}>
              Cancel
            </button>
            <button className="btn btn-primary" data-testid="post-import-confirm" onClick={() => void run()} disabled={busy || reading || typesChanged}>
              {busy ? 'Importing…' : importLabel(n, updates, newPages.length, pageUpdates)}
            </button>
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
        rows={[
          withPosts && [already.length ? 'New posts' : 'Posts', !n ? 'None' : [plural(n - drafts, 'published', 'published'), drafts ? plural(drafts, 'draft', 'drafts') : ''].filter(Boolean).join(' · ')],
          preview.pages.length > 0 && [
            'Pages',
            <span data-testid="post-import-pages-count">
              {[!newPages.length ? 'None new' : [plural(newPages.length - pageDrafts, 'published', 'published'), pageDrafts ? plural(pageDrafts, 'draft', 'drafts') : ''].filter(Boolean).join(' · '), pagesHere.length ? `${pagesHere.length.toLocaleString()} already here` : ''].filter(Boolean).join(' · ')}
            </span>
          ],
          hereCount > 0 && [
            'Already here',
            <>
              <span data-testid="post-import-existing-count">{alreadyLabel}.</span>
              <span className="post-import-existing" role="radiogroup" aria-label={`What to do with the ${already.length && pagesHere.length ? 'posts and pages' : pagesHere.length ? 'pages' : 'posts'} already in the project`}>
                <label>
                  <input type="radio" name={`post-import-existing-${preview.id}`} checked={existing === 'skip'} disabled={busy || reading} onChange={() => setExisting('skip')} /> Skip them
                </label>
                <label>
                  <input type="radio" name={`post-import-existing-${preview.id}`} checked={existing === 'update'} disabled={busy || reading} onChange={() => setExisting('update')} data-testid="post-import-update" /> Update them from {fromSource}
                </label>
              </span>
            </>
          ],
          (chosen.pictures > 0 || missing.length > 0) && [
            'Pictures',
            <>
              {chosen.pictures ? `${chosen.pictures.toLocaleString()} found` : 'None found'}
              {!!chosen.downloads?.downloaded && <span data-testid="post-import-downloaded">{` (${chosen.downloads.downloaded.toLocaleString()} downloaded from the old site)`}</span>}
              {missing.length > 0 && (
                <>
                  {' · '}
                  <span className="import-summary-loss">{missing.length.toLocaleString()} {missing.every((m) => m.problem === NOT_IN_FOLDER) ? 'missing' : 'left out'}</span>
                </>
              )}
            </>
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
          offersTypes && [
            'Post types',
            <>
              <span className="post-import-types" role="group" aria-label="Post types to import" data-testid="post-import-types" ref={typesRef}>
                {preview.postTypes!.map((t) => (
                  <label key={t.type}>
                    <input
                      type="checkbox"
                      checked={types.includes(t.type)}
                      disabled={busy || reading || !t.count}
                      onChange={(e) => setTypes(ordered(preview, e.target.checked ? [...types, t.type] : types.filter((x) => x !== t.type)))}
                      onKeyDown={(e) => enterToggles(e, () => setTypes(ordered(preview, types.includes(t.type) ? types.filter((x) => x !== t.type) : [...types, t.type])))}
                    />{' '}
                    {typeLabel(t.type)} <span className="muted">{t.count.toLocaleString()}</span>
                  </label>
                ))}
              </span>
              {(typesChanged || (reading && !downloading)) && (
                <span className="post-import-types-apply">
                  <button className="btn btn-sm" data-testid="post-import-types-apply" onClick={() => void reread()} disabled={busy || reading || !typesChanged}>
                    {reading ? 'Reading…' : 'Update review'}
                  </button>
                  <span className="muted" role="status">
                    {reading ? 'Reading the export again with the ticked types.' : 'The review shows the ticked types once it is updated.'}
                  </span>
                </span>
              )}
            </>
          ],
          preview.frontPage && [
            'Front page',
            <>
              <span className="post-import-existing" role="radiogroup" aria-label={`Where the front page “${preview.frontPage.title}” goes`} data-testid="post-import-front-page" ref={frontRef}>
                {[false, true].map((into) => (
                  <label key={String(into)}>
                    <input type="radio" name={`post-import-front-${preview.id}`} checked={preview.frontPage!.into === into} disabled={busy || reading} onChange={() => void reread({ intoHome: into, from: 'front' })} /> {into ? 'Add to Home (/)' : 'A page of its own'}
                  </label>
                ))}
              </span>
              <span className="muted" role="status">
                {reading
                  ? 'Reading the export again.'
                  : !preview.frontPage.into
                    ? `“${preview.frontPage.title}” becomes a new page, and Home stays as it is.`
                    : preview.frontPage.sections
                      ? `Its text goes below Home’s ${plural(preview.frontPage.sections, 'section', 'sections')}, which all stay. Home takes its title and any search settings.`
                      : 'Home takes its title, text and any search settings.'}
              </span>
            </>
          ],
          !!preview.starterPages?.length && [
            preview.starterPages.length === 1 ? 'Starter page' : 'Starter pages',
            <span className="post-import-starters" ref={startersRef} data-testid="post-import-starter-pages">
              {preview.starterPages.map((sp) => (
                <span key={sp.key} className="post-import-starter">
                  <span className="post-import-existing" role="radiogroup" aria-label={`Where “${sp.title}” goes`} data-starter-key={sp.key}>
                    {[false, true].map((into) => (
                      <label key={String(into)}>
                        <input
                          type="radio"
                          name={`post-import-starter-${preview.id}-${sp.key}`}
                          checked={sp.into === into}
                          disabled={busy || reading}
                          onChange={() => {
                            const others = (preview.starterPages ?? []).filter((o) => o.into && o.key !== sp.key).map((o) => o.key);
                            void reread({ replaceStarter: into ? [...others, sp.key] : others, from: `starter:${sp.key}` });
                          }}
                        />{' '}
                        {into ? `Replace the starter’s “${sp.starter}” (${sp.route})` : 'A page of its own'}
                      </label>
                    ))}
                  </span>
                  <span className="muted" role="status">
                    {reading
                      ? 'Reading the export again.'
                      : sp.into
                        ? `“${sp.title}” takes the place of the starter’s “${sp.starter}” page at ${sp.route}: its sections go, and every link to it leads here.`
                        : `“${sp.title}” gets an address of its own, and the starter’s “${sp.starter}” page stays at ${sp.route}.`}
                  </span>
                </span>
              ))}
            </span>
          ],
          withPosts && ['Into', where],
          ['From', sourceOf(preview)],
          (postAddresses.kept > 0 || postAddresses.lost > 0 || chosen.archiveRedirects.kept > 0 || chosen.archiveRedirects.lost.length > 0 || preview.pageAddresses.kept > 0 || preview.pageAddresses.lost > 0) && [
            'Old addresses',
            <>
              {(() => {
                // The posts' and pages' old addresses and the posts' categories' and tags' archives, counted together.
                // Those kept for drafts start working once their posts or pages are published; those of a term no
                // published post is filed under yet, once one is.
                const pending = postAddresses.pending + preview.pageAddresses.pending;
                const filing = chosen.archiveRedirects.pending;
                const now = postAddresses.kept + preview.pageAddresses.kept + chosen.archiveRedirects.kept - pending - filing;
                const later = [
                  pending ? `${pending.toLocaleString()} once ${pending === 1 ? `its ${postAddresses.pending ? 'post' : 'page'} is` : `their ${!preview.pageAddresses.pending ? 'posts are' : !postAddresses.pending ? 'pages are' : 'posts and pages are'}`} published` : '',
                  filing ? `${filing.toLocaleString()} once a post filed under ${filing === 1 ? 'its category or tag' : 'their categories or tags'} is published` : ''
                ]
                  .filter(Boolean)
                  .join(' · ');
                return now ? `${plural(now, 'keeps', 'keep')} working${later ? ` · ${later}` : ''}` : later ? `${later.charAt(0).toUpperCase()}${later.slice(1)}` : 'None keep working';
              })()}
              {postAddresses.lost + preview.pageAddresses.lost + chosen.archiveRedirects.lost.length > 0 && (
                <>
                  {' · '}
                  <span className="import-summary-loss">{(postAddresses.lost + preview.pageAddresses.lost + chosen.archiveRedirects.lost.length).toLocaleString()} can’t</span>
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
            </>
          ],
          newTerms.length > 0 && ['New categories and tags', newTerms.join(' · ')],
          // A WordPress site's SEO plugin keeps each post's and page's search title and description: the review says whether they came.
          preview.kind === 'wordpress' && (n > 0 || newPages.length > 0) && ['Search settings', <span data-testid="post-import-search-settings">{searchSettingsSaid(preview.searchSettings, preview.pageSearchSettings, n, newPages.length)}</span>]
        ]}
      >
        {blocked || nothing ? 'Nothing has been imported.' : 'Nothing changes until you import, and you can undo the import in one step.'}
      </ReviewSummary>
      {!blocked && offersMenu && (
        <label className="post-import-menu">
          <input type="checkbox" checked={toMenu} disabled={busy} onChange={(e) => setToMenu(e.target.checked)} onKeyDown={(e) => enterToggles(e, () => setToMenu(!toMenu))} /> {blogMenuLabel(offer)}
        </label>
      )}
      {!blocked && !nothing && (offered > 0 || downloadFailed > 0 || downloaded > 0) && (
        <section className="import-review-group post-import-download" aria-labelledby="post-import-download" data-testid="post-import-download">
          <ReviewHeading id="post-import-download">
            <Download aria-hidden="true" /> {offered > 0 ? `${plural(offered, 'missing picture', 'missing pictures')} may still be on the old site` : 'Pictures from the old site'}
          </ReviewHeading>
          {(downloaded > 0 || downloadFailed > 0) && (
            <p className="post-import-download-result" ref={(el) => void (downloadedRef.current = el)} tabIndex={-1} data-testid="post-import-download-result">
              {[downloaded ? `${plural(downloaded, 'picture was', 'pictures were')} downloaded, and ${downloaded === 1 ? 'is' : 'are'} added to Assets when you import.` : '', downloadFailed ? `${plural(downloadFailed, 'picture', 'pictures')} could not be downloaded: ${downloadFailed === 1 ? 'it is' : 'they are'} listed with the pictures left out, with why.` : ''].filter(Boolean).join(' ')}
            </p>
          )}
          {offered > 0 && (
            <>
              <p className="post-import-download-what">
                {offered === 1 ? `A picture ${shownBy} show is not in the chosen folder.` : `${plural(offered, 'picture', 'pictures')} ${shownBy} show are not in the chosen folder.`} Downloading {offered === 1 ? 'it' : 'them'} connects to {hosts.join(', ')} over the internet (HTTPS) and asks for those pictures alone, following a server’s redirect to another secure address when it gives one. Nothing is downloaded unless you choose to. Pictures that download are added to Assets when you import; any that can’t be are listed with why.
              </p>
              <span className="post-import-download-apply">
                <button className="btn btn-sm" data-testid="post-import-download-apply" onClick={() => void reread({ download: existing })} disabled={busy || reading || typesChanged}>
                  {downloading ? 'Downloading…' : `Download ${plural(offered, 'picture', 'pictures')}`}
                </button>
                <span className="muted" role="status">
                  {downloading ? `Downloading from ${hosts.join(', ')}. This can take a few minutes for many pictures.` : typesChanged ? 'Update the review with the ticked post types first.' : ''}
                </span>
              </span>
            </>
          )}
        </section>
      )}
      {missing.length > 0 &&
        (missing.length <= 3 ? (
          <section className="import-review-group post-import-missing" aria-labelledby="post-import-missing">
            <ReviewHeading id="post-import-missing">
              <TriangleAlert className="import-review-warn" aria-hidden="true" /> {missingLabel}
            </ReviewHeading>
            {missingList}
          </section>
        ) : (
          <ReviewDisclosure className="import-review-group post-import-missing" icon={<TriangleAlert className="import-review-warn" aria-hidden="true" />} summary={missingLabel}>
            {missingList}
          </ReviewDisclosure>
        ))}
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
        <ReviewDisclosure className="import-review-group" summary={`The ${madeLabel(preview.posts.length, preview.pages.length)} it would import`}>
          {posts}
        </ReviewDisclosure>
      ) : (
        posts
      )}
    </Modal>
  );
}
