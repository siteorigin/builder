/**
 * Importing posts into a collection, moved out of the Controller (#3716): the review of what an import would bring, its
 * refresh, and committing it, with the downloads and stored plans it keeps until then.
 */
import { app, dialog } from 'electron';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import type { WebsiteStart, WordPressStart } from '@shared/api';
import type {
  ContentImportResult,
  ContentImportSource,
  ContentImportTarget,
  ImportSite,
  ImportSiteChoice,
  PostImportChoices,
  PostImportComparison,
  PostImportDifference,
  PostImportDestination,
  PostImportExisting,
  PostImportKeepResult,
  PostImportIntoHome,
  PostImportKind,
  PostImportPreview,
  PostImportResult,
  PostImportReviewResult,
  PostReadProgress,
  PostReadProgressEvent
} from '@shared/api';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { ProjectSession } from '../project/session';
import {
  importAssetBatch,
  importFileBytes,
  importPackageImage,
  importPhotoBytes,
  libraryFileKind,
  noConverterReason,
  originalNameOf,
  photoType,
  pictureMime,
  type WriteFence
} from '../project/assets';
import { zipEntries } from '../zip';
import { archivePictures, postReader } from '../posts-import/process';
import { ReadStopped, type WebPageRead } from '../posts-import/client';
import { fetchImportPage } from '../posts-import/web-page-fetch';
import { shownAddress } from '../posts-import/web-page';
import type { SafeFetch } from '../safe-fetch';
import { BackupLocked } from '../posts-import/source';
import type { SiteKeeping } from '../posts-import/wxr';
import { isParkedRedirect, redirectRecords } from '@shared/redirects';
import {
  checkPlan,
  commentThreads,
  fileLinks,
  comparePageHere,
  keptPagesOf,
  keptPostsOf,
  knownPosts,
  newCollectionFor,
  onWebsite,
  pageFileLinks,
  planOperations,
  planPostImport,
  postImportTargetProblem,
  readerPages,
  selectPlan,
  settingsUpdate,
  widgetPictures,
  type PostImportPlan
} from '../posts-import/plan';
import type { FieldKindChoice } from '../posts-import/custom-fields';
import { shellMenu } from '@engine/tree';
import { menuOperations, type MenuOffer, type MenuPart, type MenuRows } from '../posts-import/menus';
import { oldAddressesOf, redirectionOffers, redirectionRows, type RedirectionOffer } from '../posts-import/redirections';
import { starterContent, starterContentAfter, type StarterContent, type StarterContentOptions } from '../posts-import/starter-content';
import { offeredDownloads, pageDifferences, postImportPreview, updateSummary } from '../posts-import/preview';
import {
  BRIEF_COMPARE_LIMIT,
  choiceDependent,
  compareChosen,
  comparePost,
  comparisonSize,
  fieldWords,
  groupingName,
  REVIEW_COMPARE_BUDGET,
  REVIEW_COMPARE_LIMIT,
  WHOLE_COMPARE_LIMIT,
  type CompareContext
} from '../posts-import/compare';
import { applyDownloads, createDownloadStore, downloadPictures, dropDownloads, type DownloadStore } from '../posts-import/download';
import { leaveOutHeic } from '../posts-import/media';
import { readContainedHead } from '../posts-import/files';
import type { ImageFetcher } from '../sources/run';
import { dropPlan, loadPlan, siteFolder, storePlan, sweepPlans, type StoredPlan } from '../posts-import/review-store';
import { migrationBatch } from '../posts-import/wordpress-migration';
import { newMigrationBatchId } from '@shared/wordpress-migration';
import { folderReader, openPictures, type PictureReader } from '../posts-import/pictures';
import { isArchiveOrigin } from '../posts-import/picture-client';
import { isImageBlock } from '@shared/richtext';
import { isConvertedPicture } from '@shared/picture-formats';
import {
  MAX_PICTURE_BYTES,
  MAX_STYLESHEET_BYTES,
  WEBSITE_STYLESHEETS,
  pictureFile,
  type SiteFile,
  type SourceSiteFiles,
  type ParsedSource,
  type PictureOrigin,
  type SourceMedia,
  type DumpNetwork,
  type WordPressBackup,
  type WordPressDump,
  type ZipExport,
  importedFolderId,
  type SiteZip,
  type StaticSiteFrom
} from '../posts-import/source';
import { extractSiteZip, SiteZipTooLarge } from '../posts-import/site-zip';
import { ArchiveChanged } from '../posts-import/pictures';
import { ZipError } from '../unzip';
import { collectionKind, findEntry, importBlogId, importDestination, type ImportDestination } from '@shared/collections';
import { identifyImport, type ImportKind } from '../import-kind';
import { wordpressStart } from '../wordpress-start';
import { websiteStart } from '../website-start';
import { WEBSITE_FOLDER } from '../near-project';
import { WORDPRESS_SOURCE_KINDS, WORDPRESS_SOURCE_WHERE } from '@shared/wordpress-sources';
import { importOffer } from '@pipeline/content-import';
import { defaultAssetName } from '@shared/asset-name';
import { perf, timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';

/** The most posts kept that a recount compares as updating each alone would write it (#5708): each costs a selection. */
const KEPT_COMPARED = 20;

/** Why a file given to Import can't be looked at, as a sentence about it. */
function unreadable(path: string, e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code;
  return `“${basename(path)}” can’t be read: ${code === 'ENOENT' ? 'it is no longer there' : code === 'EACCES' || code === 'EPERM' ? 'this app isn’t allowed to open it' : (e as Error).message.replace(/\.$/, '')}.`;
}

/** Where an imported post or page opens from the import's result (#3779). */
const postDestination = (p: PostImportPlan['posts'][number]): PostImportDestination => ({
  kind: 'post',
  id: p.entryId,
  ...(p.collectionId ? { collectionId: p.collectionId } : {}),
  title: p.title
});

/**
 * A page also says where it is, the address it had and what it took the place of, so the result can confirm the review's
 * choices (#5953). Its old address is kept when it is sent on to the page or is its very address, each without the folder
 * the website is published in (`mount`).
 */
const pageDestination = (p: PostImportPlan['pages'][number], mount: string): PostImportDestination => {
  const at = p.oldPath ? onWebsite(mount, p.oldPath) : null;
  const kept = at !== null && (p.redirectFrom === at || at === p.route);
  const was = p.oldPath && p.oldPath !== p.route ? { path: p.oldPath, kept } : undefined;
  return {
    kind: 'page',
    id: p.pageId,
    title: p.title,
    route: p.route,
    ...(was ? { was } : {}),
    ...(p.replaces ? { replaced: p.replaces.title } : {}),
    ...(p.intoHome ? { home: true as const } : {})
  };
};

/** What a posts review read (#2132): its source, the collection it goes into, and the post types it offers. */
interface PostReviewRead {
  kind: PostImportKind;
  file: string;
  /**
   * A WordPress export packed in ZIP file `file` with its uploads (#3702): the member that is the export, and what the
   * ZIP file was when Import looked at it, which every read of the review (its first, and each choice after) reads.
   */
  zip?: ZipExport;
  /** A WordPress database dump rather than an export (#3701): with a site, the one chosen of a network's (#4438). */
  dump?: WordPressDump;
  /** `file` is a backup of the whole WordPress site (#3704), as Import recognised it: each read reads that very file. */
  backup?: WordPressBackup;
  /**
   * A published web page (#5395), `file` its address as given: what its first read fetched, kept in memory so every read
   * of its review after reads the very page, never fetching it again.
   */
  page?: WebPageRead;
  /**
   * `file` is a ZIP file holding a plain static website (#5391), as Import recognised it: its first read extracts that
   * very file into a folder of the review's own (PendingPostImport.extracted), which each read after reads again.
   */
  siteZip?: SiteZip;
  collectionId: string | null;
  /**
   * Whether a WordPress export's pages come too, as the site's (#1847): settled with the collection as Import was given
   * the file, as an import into the project's blog (#4200), and kept by every read of the review after.
   */
  pages: boolean;
  postTypes: string[];
  /**
   * The pages a WordPress export's review offers to name as the old site's posts page (#6127), by their IDs, and the
   * one named: kept by every read of the review after that doesn't name another.
   */
  postsPages?: string[];
  postsPage?: string;
  /**
   * The custom fields it offers by meta key (#3879), and those the author ticked: kept through a read for other post
   * types, which may not offer them, so choosing those types again brings them again.
   */
  customFields: string[];
  chosenFields: string[];
  /**
   * The custom fields whose field this review shows of another kind than the export says (#6144), each with the kind
   * it is and the export's: the only ones a choice may change.
   */
  conflicts: Record<string, FieldKindChoice>;
  /**
   * The fields chosen to be changed to the export's kind (#6144), each with the kinds it was chosen between: kept
   * through a read that doesn't choose again, and through one that shows them otherwise or not at all, so choosing
   * those types again brings the choice back. One the review showed it couldn't change is let go of.
   */
  convertFields: Record<string, FieldKindChoice[]>;
  /**
   * The custom fields whose values the review offers to read as links to the posts they name (#6146), and those chosen
   * so (PostImportChoices.linkFields): a choice the review doesn't show now is kept through a read that chooses again.
   */
  idFields: string[];
  linkFields: string[];
  /**
   * The custom post types whose base the review offers to confirm (#6154), and the bases confirmed (PostImportChoices.typeBases):
   * kept through every read again, whatever it was for.
   */
  unsureTypes: string[];
  typeBases: Record<string, string>;
  /**
   * The WordPress site's own taxonomies whose archives' folder the review offers to say (#6198), by key, and the folders the
   * author gave (PostImportChoices.archiveFolders), refused ones too: kept through every read again, whether or not its
   * review shows them.
   */
  unsureFolders: string[];
  archiveFolders: Record<string, string>;
  /**
   * False when the author left the pages a translation plugin made versions of each other unlinked (#6173): kept by
   * every read of the review after that doesn't link them again.
   */
  translations?: false;
  /**
   * False when the author kept every post in the collection rather than giving each other language's a collection of
   * its own (#6313): kept by every read of the review after that doesn't choose them again.
   */
  editions?: false;
  /**
   * The custom post type whose posts go into a new collection of records made for it (#6142, PostImportChoices.into),
   * in place of `collectionId`: kept by every read of the review after that doesn't choose again. Its read brings the
   * posts alone, without the site's pages.
   */
  into?: string;
}

/** The project's own name, tagline and language, which an old site's may take the place of (#3705, #5966). */
type OwnSettings = Record<'name' | 'tagline' | 'language', string | undefined>;
const ownSettings = ({ site }: ProjectState): OwnSettings => ({ name: site.name, tagline: site.description, language: site.language });

/**
 * The posts import under review (see Controller.postImport). `downloads`: the pictures downloaded for it so far (#2131),
 * kept by the review read again from it; `offer`: the addresses it offers to download, for each way of importing the
 * posts already here; `downloading`: a download under way, which letting go of the review stops. `site`: the WordPress
 * site its first read kept (#3699), which each choice converts again rather than reading the export, kept by the review
 * that choice makes; `reading`: such a read under way, which its file is removed only after.
 */
interface PendingPostImport {
  id: string;
  session: ProjectSession;
  opening: string;
  revision: number;
  stored: StoredPlan | null;
  problems: Record<PostImportExisting, string | null>;
  /** Where its pictures are (#3692): opened again only by its import, which closes it once they are read. */
  pictures: PictureOrigin;
  read: PostReviewRead;
  /** The project's own settings as the review showed them beside the old site's (#5966). */
  own: OwnSettings;
  refreshing?: boolean;
  site: StoredPlan | null;
  reading?: Promise<unknown>;
  downloads: DownloadStore | null;
  offer: Record<PostImportExisting, string[]>;
  /** The old site's menus as each way of importing leaves them (#3706): what the header or footer takes of each. */
  menus: Record<PostImportExisting, MenuOffer[]>;
  /** The old site's Redirection rules as each way of importing leaves what they lead to (#6157). */
  redirections: Record<PostImportExisting, RedirectionOffer[]>;
  /**
   * The starter's sample content each way of importing can take away with it (#6130), in a project just made from this
   * site, and what it was worked out from: the import that commits works it out again from what it actually brings.
   */
  starterContent: Record<PostImportExisting, { offer: StarterContent; options: StarterContentOptions } | null>;
  downloading?: { abort: AbortController; done: Promise<void> };
  /**
   * A website's ZIP file extracted for the review (#5391): kept by the review read again from it, and removed with the
   * review once any read of it has ended, or once its import has read what it brings.
   */
  extracted: ExtractedZip | null;
  /**
   * The password of the backup it was read from, when it has one (#3709): held here alone, in memory, for its reads
   * again and its pictures, never in what it reads or keeps, and let go of with the review.
   */
  password?: string;
}

/**
 * A website's ZIP file extracted for a review (#5391): the private folder it went into, what the site is (the ZIP file's,
 * known by it on every import of it), and what was passed over as it was extracted, which each read's review says.
 */
interface ExtractedZip {
  dir: string;
  from: StaticSiteFrom;
  skipped: string[];
}

/**
 * A backup Import was given that asked for its password (#3709): what reading it again with one reads, for the
 * project and destination it was given for. Nothing of the password is held: each try brings its own.
 */
interface LockedBackup {
  id: string;
  session: ProjectSession;
  opening: string;
  kind: PostImportKind;
  collectionId: string | null;
  /** Whether a WordPress export's pages come too (PostReviewRead.pages). */
  pages: boolean;
  path: string;
  zip?: ZipExport;
  dump: boolean;
  backup: WordPressBackup;
  /** A try under way: one at a time. */
  trying?: string;
}

/**
 * Whether a WordPress export's pages may still come with an import going to `to` whose posts can't: it brings them
 * (PostReviewRead.pages), and the collection it names is still in the project (#1847).
 */
const pagesMayCome = (state: ProjectState, to: ImportDestination) =>
  to.pages && (to.collectionId === null || Object.hasOwn(state.collections, to.collectionId));

/** A review's read of a backup that is protected by a password, read with none or the wrong one (#3709). */
type Locked = { ok: false; locked: { wrong: boolean } };
const isLocked = (r: PostImportReviewResult | SitesToChoose | Locked): r is Locked => !r.ok && 'locked' in r;
/** Whether the project has a collection of records for a spreadsheet or JSON file to be imported into. */
const hasRecords = (state: ProjectState) => Object.values(state.collections).some((c) => collectionKind(c.settings) === 'structured');

/** The menus an import puts in the header and footer (#3706), by the ID of the menu the review offered for each. */
type MenuChoice = NonNullable<PostImportChoices['menus']>;

/**
 * A backup of a WordPress network, or a network's database dump (#4438), read for Import (#3710), its sites offered to
 * choose one from: what it was read for (for a dump, where its network's tables are),
 * the sites, and its review's place in line (`generation`), which a review begun since takes. `reading`: the read of
 * the site chosen, by its request ID, while it is under way. It holds nothing on disk.
 */
interface PendingSiteChoice {
  id: string;
  session: ProjectSession;
  opening: string;
  generation: number;
  read: Pick<PostReviewRead, 'kind' | 'file' | 'collectionId' | 'pages'> & ({ backup: WordPressBackup } | { dump: DumpNetwork });
  sites: ImportSite[];
  reading?: string;
  /** The password the backup was opened with (#3709), in memory alone, for the site chosen's read. */
  password?: string;
}

/** A review begun from a backup of a WordPress network with no site chosen (#3710): its sites, to choose one from. */
export type SitesToChoose = { ok: true; choice: ImportSiteChoice };

/** A posts import: its review, its refresh and its commit. */
export class PostsImport {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /**
   * The posts import under review (#399): the plan shown to the author, bound to the project and the revision it was
   * made against. Importing takes it, once; anything else that changes the project makes it stale. The plan itself
   * waits on disk while the review is open (review-store.ts), or, when something stops it, only the reason does: for
   * each way of importing the posts already in the project (#1519), which is chosen when importing.
   */
  private postImport: PendingPostImport | null = null;

  /** A network's backup whose site is being chosen (#3710): any review put in place, or let go of, ends it. */
  private siteChoice: PendingSiteChoice | null = null;

  /** How the pictures an author asks to download are fetched (#2131): the platform's, or a test's. */
  postMediaFetch?: ImageFetcher;
  /** How a published web page Import is given is fetched (#5395): the platform's safeFetch, or a test's. */
  webPageFetch?: SafeFetch;

  /** Reviews begun (and projects closed): a review that ends after a later one began, or its project closed, is no one's. */
  postReviews = 0;

  /**
   * The import being read for a review, until its review is ready (#3691): `requestId` names its progress events and its
   * cancel (the renderer's, or the review read again), and aborting `abort` ends its reader. One at a time: a review
   * begun, a cancel or the project closing ends it.
   */
  postRead: { requestId: string | undefined; abort: AbortController; extracting?: true } | null = null;

  /** The backup asking for its password (#3709), until it is unlocked, let go of, or another Import begins. */
  private locked: LockedBackup | null = null;

  /** Plans being kept or removed on disk: a close waits for them, so none outlives its project. */
  private reviewWork = new Set<Promise<unknown>>();

  /** What earlier runs left in the reviews' folder, swept once, before this run keeps its first plan there. */
  private reviewsSwept: Promise<void> | null = null;

  /** Where the plans of reviews are kept (review-store.ts). */
  private postReviewRoot(): string {
    return join(app.getPath('userData'), 'post-reviews');
  }

  private trackReview<T>(work: Promise<T>): Promise<T> {
    this.reviewWork.add(work);
    const done = () => void this.reviewWork.delete(work);
    work.then(done, done);
    return work;
  }

  /** Remove a review's plan on disk, as part of the work a close waits for. */
  private dropReview(stored: Pick<StoredPlan, 'dir'> | null | undefined): void {
    if (stored) void this.trackReview(dropPlan(stored));
  }

  /** Every plan being kept or removed, settled (a plan kept meanwhile is removed by the review that kept it). */
  async settleReviews(): Promise<void> {
    while (this.reviewWork.size) await Promise.allSettled([...this.reviewWork]);
  }

  /**
   * Put `next` under review, letting go of the one it replaces and its plan on disk, and stopping any download of its
   * pictures: those it downloaded and the site it kept go too, once the download or read of it has ended, unless
   * `next` (read again from it) keeps them.
   */
  setPostImport(next: PostsImport['postImport']): void {
    const old = this.postImport;
    this.postImport = next;
    // A site chosen has its review now, or another import or the project's close has taken its place.
    this.siteChoice = null;
    if (old && old !== next) {
      this.dropReview(old.stored);
      this.letGoOf(old, next);
      // Its password goes with it (#3709): a review that replaces it holds its own.
      old.password = undefined;
    }
  }

  /** Let go of backup `id` asking for its password (#3709), or with none named, whichever is (the project closing). */
  forgetBackupPassword(id?: string): void {
    const asked = this.locked;
    if (!asked || (id !== undefined && asked.id !== id)) return;
    this.locked = null;
    // Its password being tried: that read ends with it, and its reader with the password.
    if (asked.trying) this.stopPostRead(asked.trying);
  }

  /**
   * Let go of every backup password held (#3709): the backup asking for one, and a review or a choice of site read with
   * one, which can't be imported without it. Called when nobody is left to see them (the editor's window closed, or its
   * page gone) or the project is another app's. A website's ZIP file being extracted, or extracted for a review, goes
   * then too (#5391): what it was extracted to is as large as the website, and nobody is left to import it.
   */
  dropBackupPasswords(): void {
    this.forgetBackupPassword();
    if (this.siteChoice?.password !== undefined) this.cancelPostImport(this.siteChoice.id);
    if (this.postImport?.password !== undefined || this.postImport?.extracted) this.cancelPostImport(this.postImport.id);
    if (this.postRead?.extracting) this.postRead.abort.abort();
    // One still being looked at is never extracted.
    this.unseen++;
  }

  /** How often those who would see a review went away (dropBackupPasswords): a ZIP file chosen before is no one's. */
  private unseen = 0;

  /**
   * Stop `old`'s download, and once it and any read of its kept site have ended, remove its downloaded pictures and
   * that site, unless `next` keeps them.
   */
  private letGoOf(old: PendingPostImport, next: PendingPostImport | null): void {
    old.downloading?.abort.abort();
    const ended = Promise.allSettled([old.downloading?.done, old.reading]);
    const store = old.downloads;
    if (store && next?.downloads !== store) void this.trackReview(ended.then(() => dropDownloads(store)));
    const site = old.site;
    if (site && next?.site !== site) void this.trackReview(ended.then(() => dropPlan(site)));
    // A website's ZIP file extracted for it (#5391): read again, or its pictures being read by its import, it stays.
    const extracted = old.extracted;
    if (extracted && next?.extracted !== extracted) void this.trackReview(ended.then(() => dropPlan(extracted)));
  }

  /**
   * Start from a WordPress site on Welcome (#3698): the author chooses a file, told apart by what it holds as Import
   * tells it, never by its name. One Import reads as a WordPress site (an export, one packed in a ZIP file with its
   * uploads, or whatever else Import comes to read as one) comes back for a new project to start from; anything else
   * says what it is. Nothing is read beyond its start.
   */
  async chooseWordPress(): Promise<{ ok: true; wordpress: WordPressStart } | { ok: false; message?: string }> {
    const win = this.context.getWindow();
    if (!win) return { ok: false };
    const r = await dialog.showOpenDialog(win, {
      title: 'Start from a WordPress site',
      message: `Choose ${WORDPRESS_SOURCE_KINDS} to start a new project from. ${WORDPRESS_SOURCE_WHERE}`,
      buttonLabel: 'Choose',
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const path = r.filePaths[0];
    let kind: ImportKind;
    try {
      kind = await identifyImport(path);
    } catch (e) {
      return { ok: false, message: unreadable(path, e) };
    }
    const wordpress = await wordpressStart(path, kind).catch(() => null);
    if (wordpress) return { ok: true, wordpress };
    // The refusal is a notice, so it stays short enough to read whole (#5222): what was chosen and what is taken, the
    // chooser itself saying where to get one. A damaged file, or a project in a ZIP file, says only what to do with it
    // instead. Import's other `instead` points into a project (Assets, importing what it holds), which Welcome hasn't.
    if (kind.kind === 'other' && kind.instead && (/^To open\b/.test(kind.instead) || kind.damaged))
      return { ok: false, message: `${kind.looks} ${kind.instead}` };
    const looks = kind.kind === 'other' ? kind.looks : `“${basename(path)}” isn’t a WordPress site.`;
    return { ok: false, message: `${looks} Choose ${WORDPRESS_SOURCE_KINDS}.` };
  }

  /**
   * Start from a website folder on Welcome (#4562): the author chooses a folder, told apart by what it holds as Import
   * tells it. One Import reads as a plain static website comes back for a new project to start from; anything else says
   * what it is. Nothing is read beyond the folder's top and the start of its home page, and nothing in it changes.
   */
  async chooseWebsiteFolder(): Promise<{ ok: true; website: WebsiteStart } | { ok: false; message?: string }> {
    const win = this.context.getWindow();
    if (!win) return { ok: false };
    const r = await dialog.showOpenDialog(win, {
      title: 'Start from a website folder',
      message: 'Choose the folder that holds the website’s index.html to start a new project from. The folder is not changed.',
      buttonLabel: 'Choose',
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const path = r.filePaths[0];
    let kind: ImportKind;
    try {
      kind = await identifyImport(path);
    } catch (e) {
      return { ok: false, message: unreadable(path, e) };
    }
    const website = await websiteStart(path, kind).catch(() => null);
    if (website) return { ok: true, website };
    if (kind.kind === 'static-site') return { ok: false, message: WEBSITE_FOLDER };
    return {
      ok: false,
      message:
        kind.kind === 'other'
          ? `${kind.looks} To start from a website, choose the folder that holds its index.html.`
          : `“${basename(path)}” isn’t a website’s folder: it has no index.html at its top, or it is a site generator’s source. To start from a website, choose the folder that holds its index.html.`
    };
  }

  /**
   * Import (#3695): the file or folder at `source` (dropped on Import, or chosen in its chooser for one) is told apart by
   * what it holds, never its name, and read by its own import for `target`, writing nothing. A WordPress export or a
   * folder of Markdown posts is reviewed for import into `target.collectionId` (null: the project's blog, importBlogId,
   * made by the import while it is Posts and the project has none); a spreadsheet or JSON file of records is read as a
   * table for that collection to map, when it is one of records; anything else says what it looks like. A review of
   * posts replaces any earlier one.
   */
  async reviewContentImport(
    opening: string,
    target: ContentImportTarget,
    source: ContentImportSource,
    requestId?: string
  ): Promise<ContentImportResult> {
    const r = await this.reviewContentImportNow(opening, target, source, requestId);
    // A project made from a WordPress site that then can't be read may be deleted again (#4106); one read since may not.
    if ('path' in source && (r.ok || r.message)) this.peers.creation.wordpressStartRead(opening, source.path, !r.ok);
    return r;
  }

  private async reviewContentImportNow(
    opening: string,
    target: ContentImportTarget,
    source: ContentImportSource,
    requestId?: string
  ): Promise<ContentImportResult> {
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the file could be read.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // Where it goes, as the project is now: its blog (#4200), when none is named, once the project has one, whatever
    // that holds.
    const into = () => {
      const id = target.pages ? null : (target.collectionId ?? importBlogId(s.state));
      return id !== null && Object.hasOwn(s.state.collections, id) ? s.state.collections[id] : undefined;
    };
    // A collection that can take nothing (gone, synced, or of articles without pages or text) says so before a chooser opens.
    const offer = importOffer(s.state, target);
    if (offer.refused) return { ok: false, message: offer.note ?? 'That collection is no longer in the project.' };
    // Its place in line among reviews, taken before anything is waited for: one asked for later replaces it, and it
    // never replaces a review asked for after it, whichever is read first.
    const generation = ++this.postReviews;
    const seen = this.unseen;
    // A backup that asked for its password is no one's once another Import begins (#3709).
    this.locked = null;
    // A read for an earlier review is no one's now: its reader goes at once, not when it finishes (#3691).
    this.postRead?.abort.abort();
    /** Why it can't go on, once something has been waited for: the project closed or switched, or became read-only. */
    const gone = (): ContentImportResult | null =>
      this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
        ? closed
        : s.readOnly
          ? { ok: false, message: s.readOnly.reason }
          : null;
    // A published web page (#5395): only ever one of the site's pages, fetched and read once its read has begun, so
    // its Cancel stops the fetch too.
    if ('url' in source) {
      if (!target.pages) return { ok: false, message: 'A web page is imported as a page of the site: choose Import… in Pages’ options.' };
      const to = importDestination(s.state, null);
      const r = await this.readForReview('web-page', opening, to, source.url, requestId);
      const lost = gone();
      if (lost) {
        if (r.ok) this.cancelPostImport('choice' in r ? r.choice.id : r.preview.id);
        return lost;
      }
      if ('choice' in r || isLocked(r)) return { ok: false, message: 'The page could not be read.' };
      return r.ok ? { ok: true, kind: 'posts', preview: r.preview } : r;
    }
    let path: string;
    if ('path' in source) path = source.path;
    else {
      // Unfiltered: what is chosen is told apart by what it holds. One chooser can't take both files and folders on
      // Windows and Linux, so Import asks for one or the other on every platform.
      const where = target.pages ? 'the site' : (into()?.settings.name ?? 'Posts');
      const r = await dialog.showOpenDialog(this.context.getWindow()!, {
        title: `Import into ${where}`,
        buttonLabel: 'Read',
        properties: [source.choose === 'folder' ? 'openDirectory' : 'openFile']
      });
      if (r.canceled || !r.filePaths[0]) return gone() ?? { ok: false };
      path = r.filePaths[0];
    }
    const left = gone();
    if (left) return left;
    let kind: ImportKind;
    try {
      kind = await identifyImport(path);
    } catch (e) {
      return gone() ?? { ok: false, message: unreadable(path, e) };
    }
    const after = gone();
    if (after) return after;
    // Overtaken by a later Import while it was chosen or looked at: that one's review stands. A website's ZIP file is not
    // extracted once nobody is left to import it (#5391).
    if (generation !== this.postReviews) return { ok: false };
    if (kind.kind === 'static-site' && kind.zip && seen !== this.unseen) return { ok: false };
    const c = into();
    const records = !target.pages && !!c && collectionKind(c.settings) === 'structured';
    // One web page (#5458): what Import reads is its site's folder or ZIP file, or its published address, and only for
    // the whole site, which the dialog offers to open instead: reading the page there again, to say the same with its
    // site's ways in beside it.
    if (kind.kind === 'other' && kind.page)
      return target.pages
        ? {
            ok: false,
            message: `${kind.looks} Import reads its website’s folder (the one with its index.html) or ZIP file, or the page by its published address.`,
            offers: ['folder', 'zip']
          }
        : {
            ok: false,
            message: `${kind.looks} A website’s pages, or one page by its published address, are imported into the site as its pages.`,
            elsewhere: { to: 'site', path }
          };
    if (kind.kind === 'other')
      return {
        ok: false,
        message: `${kind.looks} ${kind.instead ?? (records ? (offer.formats.includes('wordpress') ? 'Import takes a spreadsheet (.csv) or JSON file of records, or a WordPress export, database dump or backup, here.' : 'Import takes a spreadsheet (.csv) or JSON file of records here.') : target.pages ? 'Import takes a WordPress export, database dump or backup, a folder of Markdown posts, or a website’s folder or ZIP file, here.' : 'Import takes a WordPress export, database dump or backup, or a folder of Markdown posts, here.')}`
      };
    // A plain website's pages (#4562) are the site's: they come in for the whole site, never into a collection, and the
    // dialog offers to read it there (#5458).
    if (kind.kind === 'static-site' && !target.pages)
      return {
        ok: false,
        message: `“${basename(path)}” looks like a website’s ${kind.zip ? 'ZIP file' : 'folder'}. Its pages are imported into the site as its pages.`,
        elsewhere: { to: 'site', path }
      };
    if (kind.kind === 'records') {
      const what = `“${basename(path)}” looks like ${kind.format === 'json' ? 'a JSON file' : 'a spreadsheet'} of records.`;
      if (!records || !c)
        return {
          ok: false,
          message: `${what} Records are imported into a collection of records${hasRecords(s.state) ? '' : ': make one in Content, then choose Import… in its options'}.`,
          elsewhere: { to: 'records', path }
        };
      const r = await this.peers.sources.readRecordFile(opening, c.settings.id, path, kind.format);
      return gone() ?? (r.ok ? { ok: true, kind: 'records', collectionId: c.settings.id, table: r.table } : r);
    }
    // From Pages, a WordPress export's pages become the site's, and its posts (or a Markdown folder's) go into the blog,
    // as they do with an import naming no collection or naming the blog (#4200): where, settled here as the project is
    // now, every read of its review keeps. With `requestId`, its read's progress comes as `posts:readProgress` events,
    // and stopPostRead cancels it (#3691).
    const to = importDestination(s.state, target.pages ? null : target.collectionId);
    const read = {
      kind: kind.kind,
      ...to,
      path,
      ...(kind.kind === 'wordpress' && kind.zip ? { zip: kind.zip } : {}),
      dump: kind.kind === 'wordpress' && !!kind.dump,
      backup: kind.kind === 'wordpress' ? kind.backup : undefined,
      siteZip: kind.kind === 'static-site' ? kind.zip : undefined
    };
    const r = await this.readForReview(read.kind, opening, to, path, requestId, read.zip, read.dump, read.backup, undefined, read.siteZip);
    // Read while the project closed or became read-only: a review that could never be imported is let go of.
    const lost = gone();
    if (lost) {
      if (r.ok) this.cancelPostImport('choice' in r ? r.choice.id : r.preview.id);
      return lost;
    }
    // A backup protected by a password (#3709): asked for, while no later Import has begun.
    if (isLocked(r)) {
      // Only ever a backup's, and asked for only while its review is still wanted (planReview).
      if (!read.backup) return { ok: false };
      const locked: LockedBackup = { ...read, backup: read.backup, id: randomUUID(), session: s, opening };
      this.locked = locked;
      return { ok: false, password: { id: locked.id, name: basename(path), wrong: false } };
    }
    // A network's backup (#3710): its site is chosen first.
    if ('choice' in r) return { ok: true, kind: 'sites', choice: r.choice };
    return r.ok ? { ok: true, kind: 'posts', preview: r.preview } : r;
  }

  /**
   * Read backup `id`, which asked for its password (#3709), with `password`: as Import would have read it, for the
   * project and destination it was given for. A wrong password asks again; the right one makes the review, which holds
   * it in memory until it closes. The password is never said back, kept, or put in what is read.
   */
  async unlockBackup(opening: string, id: string, password: string, requestId?: string): Promise<ContentImportResult> {
    const s = this.context.session;
    const asked = this.locked;
    const closed = { ok: false as const, message: 'The project was closed before the backup could be read.' };
    if (!asked || asked.id !== id) return { ok: false, message: 'That backup is no longer open. Choose Import… again.' };
    if (
      !s ||
      asked.session !== s ||
      opening !== asked.opening ||
      opening !== this.peers.lifecycle.workspaceKey ||
      this.peers.lifecycle.closing
    ) {
      this.locked = null;
      return closed;
    }
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (asked.trying) return { ok: false, message: 'The password is already being checked.' };
    // Named by its request, or by the backup's ID: either way forgetBackupPassword can end it.
    const readId = requestId || id;
    asked.trying = readId;
    let r: PostImportReviewResult | SitesToChoose | Locked;
    try {
      r = await this.readForReview(
        asked.kind,
        opening,
        { collectionId: asked.collectionId, pages: asked.pages },
        asked.path,
        readId,
        asked.zip,
        asked.dump,
        asked.backup,
        password
      );
    } finally {
      asked.trying = undefined;
    }
    // Let go of, or another Import begun, meanwhile: whatever it read is no one's.
    if (this.locked !== asked) {
      if (r.ok) this.cancelPostImport('choice' in r ? r.choice.id : r.preview.id);
      return { ok: false };
    }
    const readOnly = this.context.session?.readOnly;
    const gone =
      this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
        ? closed
        : readOnly
          ? { ok: false as const, message: readOnly.reason }
          : null;
    if (gone) {
      this.locked = null;
      if (r.ok) this.cancelPostImport('choice' in r ? r.choice.id : r.preview.id);
      return gone;
    }
    if (isLocked(r)) return { ok: false, password: { id, name: basename(asked.path), wrong: r.locked.wrong } };
    // Cancelled while it was read: it may be tried again.
    if (!r.ok && !r.message) return r;
    this.locked = null;
    // A network's backup (#3710): its site is chosen next, with the password it was opened with.
    if ('choice' in r) return { ok: true, kind: 'sites', choice: r.choice };
    return r.ok ? { ok: true, kind: 'posts', preview: r.preview } : r;
  }

  /**
   * Review site `siteId` of the network backup offered as choice `choiceId` (#3710), as a backup of that site alone
   * would be reviewed, for what the choice was read for: its review takes the choice's place once it is ready. One that
   * can't be read says why, and leaves the choice for another site. `requestId` names the read's progress events and
   * its cancel (#3691).
   */
  async chooseImportSite(opening: string, choiceId: string, siteId: string, requestId?: string): Promise<ContentImportResult> {
    const s = this.context.session;
    const choice = this.siteChoice;
    const closed = { ok: false as const, message: 'The project was closed before the posts could be read.' };
    if (!choice || choice.id !== choiceId)
      return { ok: false, message: 'This import was already finished or canceled. Choose Import… again.' };
    if (!s || choice.session !== s || opening !== choice.opening) return closed;
    const gone = (): ContentImportResult | null =>
      this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
        ? closed
        : s.readOnly
          ? { ok: false, message: s.readOnly.reason }
          : null;
    const before = gone();
    if (before) return before;
    // One site read at a time: the first decides what the review becomes.
    if (choice.reading !== undefined)
      return { ok: false, message: `A site of this ${'dump' in choice.read ? 'database dump' : 'backup'} is already being read.` };
    if (!choice.sites.some((site) => site.id === siteId))
      return { ok: false, message: 'That site can’t be imported. Choose Import… again.' };
    // Taken over by an import begun since: that one stands.
    if (choice.generation !== this.postReviews) return { ok: false, message: 'Another import has begun since. Choose Import… again.' };
    // Where it goes is checked again, as the project is now.
    const { read } = choice;
    const { kind, file, collectionId } = read;
    const target = postImportTargetProblem(s.state, read.collectionId, kind === 'wordpress');
    if (target && !pagesMayCome(s.state, read)) return { ok: false, message: target };
    const readId = requestId ?? choice.id;
    choice.reading = readId;
    try {
      const r = await this.planReview(
        s,
        opening,
        'backup' in read
          ? { kind, file, collectionId, pages: read.pages, backup: { ...read.backup, site: siteId } }
          : { kind, file, collectionId, pages: read.pages, dump: { ...read.dump, site: siteId } },
        undefined,
        () => choice.generation === this.postReviews && this.siteChoice === choice,
        undefined,
        undefined,
        [],
        readId,
        [],
        {},
        choice.password
      );
      // Its review in place, the choice is over; read while the project closed or became read-only, it could never be imported.
      const lost = gone();
      if (lost) {
        if (r.ok) this.cancelPostImport('choice' in r ? r.choice.id : r.preview.id);
        return lost;
      }
      // A site's read with the password the backup was opened with (#3709): one it no longer opens is no longer that backup.
      if ('choice' in r) return { ok: false, message: `${basename(read.file)} could not be read.` };
      if (isLocked(r)) return { ok: false, message: `${basename(read.file)} changed after it was read. Choose Import… again.` };
      return r.ok ? { ok: true, kind: 'posts', preview: r.preview } : r;
    } finally {
      if (choice.reading === readId) choice.reading = undefined;
    }
  }

  /**
   * Read the WordPress export or folder of Markdown posts at `path` in the import reader, and plan the import into
   * collection `collectionId` (null: the project's blog, importBlogId: Posts, made when the project has no collection of
   * articles to take them), writing nothing; an import into the blog brings a WordPress export's pages too (#4200). The
   * review replaces any earlier one. `requestId` names the read's progress events and its cancel (#3691). With `zip`,
   * `path` is a ZIP file holding a WordPress export (that member) and its uploads, read in place (#3702). With `dump`,
   * `path` is a WordPress database dump, imported as its export would be (#3701). With `backup`, `path` is a backup of
   * the whole WordPress site, as Import recognised it (#3704). A network's backup has its site chosen in Import
   * (reviewContentImport, #3710), and a backup's password is asked for there (#3709), so here either is said so, and
   * nothing of it kept.
   */
  async reviewPostImport(
    kind: PostImportKind,
    opening: string,
    collectionId: string | null,
    path: string,
    requestId?: string,
    zip?: ZipExport,
    dump = false,
    backup?: WordPressBackup
  ): Promise<PostImportReviewResult> {
    const s = this.context.session;
    const to = s ? importDestination(s.state, collectionId) : { collectionId, pages: false };
    const r = await this.readForReview(kind, opening, to, path, requestId, zip, dump, backup);
    if (isLocked(r))
      return { ok: false, message: `${basename(path)} is protected by a password. Choose Import… to open it with its password.` };
    if (!('choice' in r)) return r;
    this.cancelPostImport(r.choice.id);
    return {
      ok: false,
      message: `${r.choice.source} is a ${r.choice.dump ? 'database dump' : 'backup'} of a WordPress network. Choose Import… to choose which of its sites to import.`
    };
  }

  /**
   * reviewPostImport's read, for Import: a backup of a WordPress network with no site chosen gives its sites to choose
   * from instead (#3710), and a backup protected by a password read without its own says so (`locked`, #3709).
   * `password`: the one the author gave for the backup.
   */
  async readForReview(
    kind: PostImportKind,
    opening: string,
    { collectionId, pages }: ImportDestination,
    path: string,
    requestId?: string,
    zip?: ZipExport,
    dump = false,
    backup?: WordPressBackup,
    password?: string,
    siteZip?: SiteZip
  ): Promise<PostImportReviewResult | SitesToChoose | Locked> {
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the posts could be read.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // A collection posts can't go into says so before anything is read. An import into the blog brings a WordPress
    // export's pages too (#1847, #4200), which need nothing of it: one of pages alone still comes in, and the review says
    // why the posts of any other can't.
    // A WordPress site's posts may go into a collection of records (#6142): its custom post types are often records.
    const target = postImportTargetProblem(s.state, collectionId, kind === 'wordpress');
    if (
      target &&
      !(kind === 'static-site' || kind === 'web-page' || (kind === 'wordpress' && pagesMayCome(s.state, { collectionId, pages })))
    ) {
      return { ok: false, message: target };
    }
    this.setPostImport(null);
    const generation = ++this.postReviews;
    // A read for an earlier review is no one's now: its reader goes at once, not when it finishes.
    this.postRead?.abort.abort();
    return this.planReview(
      s,
      opening,
      {
        kind,
        file: path,
        collectionId,
        pages,
        ...(zip ? { zip } : {}),
        ...(kind === 'wordpress' && dump ? { dump: true as const } : {}),
        ...(backup ? { backup } : {}),
        ...(kind === 'static-site' && siteZip ? { siteZip } : {})
      },
      undefined,
      () => generation === this.postReviews,
      undefined,
      undefined,
      [],
      requestId,
      [],
      {},
      backup ? password : undefined
    );
  }

  /**
   * Plan review `id`'s WordPress export again with the post types `postTypes` chosen (#2132), into the same collection,
   * from the site its first read kept (#3699), and put the new review in its place once it is ready. Until then review
   * `id` is still the one under review: one that can't be planned leaves it so, and one canceled or replaced meanwhile
   * is no one's.
   */
  async refreshPostImport(
    id: string,
    opening: string,
    postTypes: string[],
    download?: PostImportExisting,
    intoHome: PostImportIntoHome = false,
    replaceStarter: string[] = [],
    customFields?: string[],
    choices: PostImportChoices = {}
  ): Promise<PostImportReviewResult> {
    const s = this.context.session;
    const pending = this.postImport;
    if (!pending || pending.id !== id) return { ok: false, message: 'This import was already finished or canceled. Choose Import… again.' };
    if (
      !s ||
      pending.session !== s ||
      opening !== pending.opening ||
      opening !== this.peers.lifecycle.workspaceKey ||
      this.peers.lifecycle.closing
    )
      return { ok: false, message: 'The project was closed before the posts could be read.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // One read again at a time: the first decides what the review becomes.
    if (pending.refreshing) return { ok: false, message: 'The review is already being updated.' };
    const offered = new Set(pending.read.postTypes);
    // A WordPress export's alone has post types to choose; a website's (#4562) is read again for its Home and starter
    // page choices, with none.
    if (
      (pending.read.kind !== 'wordpress' &&
        ((pending.read.kind !== 'static-site' && pending.read.kind !== 'web-page') || postTypes.length)) ||
      postTypes.some((t) => !offered.has(t))
    )
      return { ok: false, message: 'Those post types can’t be imported.' };
    // The custom fields ticked (#3879), among those the review offered; left out, the ones it brings.
    const fieldsOffered = new Set([...pending.read.customFields, ...pending.read.chosenFields]);
    if (customFields?.some((k) => !fieldsOffered.has(k))) return { ok: false, message: 'Those custom fields can’t be imported.' };
    // The bases confirmed for custom post types (#6154), among those the review offered; left out, the ones it has.
    const unsure = new Set(pending.read.unsureTypes);
    if (choices.typeBases && Object.keys(choices.typeBases).some((t) => !unsure.has(t)))
      return { ok: false, message: 'Those addresses can’t be used for those post types.' };
    const typeBases = choices.typeBases ?? pending.read.typeBases;
    // The folders given for the site's own taxonomies' archives (#6198), among those the review offers; one it doesn't show
    // now stays as it was, and left out, every one does.
    const { archiveFolders: given } = choices;
    const unsureFolders = new Set(pending.read.unsureFolders);
    if (given && Object.keys(given).some((key) => !unsureFolders.has(key)))
      return { ok: false, message: 'Those folders can’t be used for those groupings.' };
    const archiveFolders = given
      ? { ...Object.fromEntries(Object.entries(pending.read.archiveFolders).filter(([key]) => !unsureFolders.has(key))), ...given }
      : pending.read.archiveFolders;
    // A tick this review can't show (its post types aren't chosen now) stays as it was.
    const shown = new Set(pending.read.customFields);
    const fields = customFields ? [...customFields, ...pending.read.chosenFields.filter((k) => !shown.has(k))] : pending.read.chosenFields;
    // The fields changed to the export's kind (#6144): only those this review shows of another kind, each between the
    // kinds it shows. A choice this review doesn't show, or shows between other kinds, stays as it was; left out, every
    // choice stays.
    const { conflicts } = pending.read;
    if (choices.convertFields?.some((k) => !Object.hasOwn(conflicts, k)))
      return { ok: false, message: 'Those custom fields can’t be changed.' };
    const asShown = (k: string, c: FieldKindChoice) =>
      Object.hasOwn(conflicts, k) && conflicts[k].own === c.own && conflicts[k].kind === c.kind;
    let convertFields = pending.read.convertFields;
    if (choices.convertFields) {
      // No key a post's meta may have (`constructor`, say) reads anything of an object's own.
      convertFields = Object.create(null) as Record<string, FieldKindChoice[]>;
      for (const [k, made] of Object.entries(pending.read.convertFields)) {
        const kept = made.filter((c) => !asShown(k, c));
        if (kept.length) convertFields[k] = kept;
      }
      for (const k of choices.convertFields) {
        const made = Object.hasOwn(convertFields, k) ? convertFields[k] : [];
        if (!made.some((c) => asShown(k, c))) convertFields[k] = [...made, conflicts[k]];
      }
    }
    // The fields read as links to the posts they name (#6146): only those this review offers so; one it doesn't show
    // now stays as it was, and left out, every one does.
    const idFields = new Set(pending.read.idFields);
    if (choices.linkFields?.some((k) => !idFields.has(k))) return { ok: false, message: 'Those custom fields can’t be read as links.' };
    const linkFields = choices.linkFields
      ? [...pending.read.linkFields.filter((k) => !idFields.has(k)), ...choices.linkFields]
      : pending.read.linkFields;
    // Only the addresses this review showed the author, for the way of importing they chose (#2131).
    const urls = download ? pending.offer[download] : undefined;
    if (urls && !urls.length) return { ok: false, message: 'There are no pictures to download from the old site.' };
    // A custom post type of this export going into a collection of records made for it (#6142), or none; left out, as
    // this review has it.
    const into = choices.into === undefined ? pending.read.into : (choices.into ?? undefined);
    // It takes the posts of that type alone, whatever else is ticked.
    if (
      into !== undefined &&
      (pending.read.kind !== 'wordpress' || into === 'post' || !offered.has(into) || postTypes.length !== 1 || postTypes[0] !== into)
    )
      return { ok: false, message: 'Those posts can’t be imported into a collection of their own.' };
    // Into a collection made for one custom post type (#6142), the one the review was opened for takes nothing.
    const target = into ? null : postImportTargetProblem(s.state, pending.read.collectionId, pending.read.kind === 'wordpress');
    if (target && !(pending.read.kind === 'static-site' || pending.read.kind === 'web-page' || pagesMayCome(s.state, pending.read)))
      return { ok: false, message: target };
    // A setting ticked over a value the project no longer has (#5966) is not brought over the new one, which the author
    // has not seen beside it: the review shows it, and they tick it again.
    const own = ownSettings(s.state);
    const settings = choices.settings?.filter((k) => k === 'icon' || k === 'logo' || own[k] === pending.own[k]);
    // The old site's posts page (#6127): one of the pages this review offered, or none; left out, the one named before.
    const postsPage = choices.postsPage === undefined ? pending.read.postsPage : (choices.postsPage ?? undefined);
    if (postsPage !== undefined && !pending.read.postsPages?.includes(postsPage))
      return { ok: false, message: 'That page can’t be named as the posts page.' };
    // The translation plugin's sets of pages linked or left apart (#6173); left out, as this review has them.
    const translations = choices.translations ?? pending.read.translations !== false;
    // The posts of each other language in a collection of their own, or every post in this one (#6313); left out, as
    // this review has them.
    const editions = choices.editions ?? pending.read.editions !== false;
    const generation = this.postReviews;
    // Read again, it is never imported as it was: the author is choosing other types (#2132).
    pending.refreshing = true;
    const planned = this.planReview(
      s,
      opening,
      pending.read,
      postTypes,
      () => generation === this.postReviews && this.postImport === pending,
      { from: pending, ...(urls ? { download: urls } : {}), convertFields },
      intoHome,
      replaceStarter,
      id,
      fields,
      {
        ...choices,
        ...(settings ? { settings } : {}),
        postsPage: postsPage ?? null,
        typeBases,
        archiveFolders,
        translations,
        editions,
        linkFields,
        into: into ?? null
      },
      pending.password
    );
    pending.reading = planned;
    try {
      const r = await planned;
      // A review's site is chosen already (#3710): one read again never offers them. Read with the password its review
      // was read with (#3709): one that no longer opens it is no longer that backup.
      return 'choice' in r
        ? { ok: false, message: `${basename(pending.read.file)} could not be read.` }
        : isLocked(r)
          ? { ok: false, message: `${basename(pending.read.file)} changed after it was read. Choose Import… again.` }
          : r;
    } finally {
      pending.refreshing = false;
      if (pending.reading === planned) pending.reading = undefined;
    }
  }

  /**
   * Read `read.file` in the import reader and plan its import into `read.collectionId`, writing nothing, then put the
   * review in place of any other while `current()` says it is still wanted. `postTypes`: the WordPress post types read
   * as posts, the reader's default without. A WordPress review's first read keeps the site it read (#3699), and a review
   * read again converts the site its review kept, never reading the export again.
   */
  private async planReview(
    s: ProjectSession,
    opening: string,
    {
      kind,
      file,
      collectionId,
      pages: withPages,
      zip,
      dump,
      backup,
      page,
      siteZip
    }: Pick<PostReviewRead, 'kind' | 'file' | 'collectionId' | 'pages' | 'zip' | 'dump' | 'backup' | 'page' | 'siteZip'>,
    postTypes: string[] | undefined,
    wanted: () => boolean,
    /** A review read again: the one it replaces, whose downloaded pictures it keeps, and the addresses to download first. */
    again?: { from: PendingPostImport; download?: string[]; convertFields?: Record<string, FieldKindChoice[]> },
    /**
     * The old site's front page goes on the Home page (#2155), below its sections or in their place (#5311). Undefined
     * for a first review, which fills an empty Home with it.
     */
    intoHome?: PostImportIntoHome,
    /** The starter pages imported pages take the place of (#3097), by the keys the review offered them by. */
    replaceStarter: string[] = [],
    /** Names the read's progress events and its cancel (#3691). */
    requestId?: string,
    /** The custom fields the posts bring (#3879), by meta key. */
    customFields: string[] = [],
    /** The old site's settings it brings, and whether its posts and pages come too (#3705): the plan's defaults when left out. */
    choices: PostImportChoices = {},
    /** The password of the backup it reads (#3709), which the review it makes, or the choice of site it offers, holds. */
    password?: string
  ): Promise<PostImportReviewResult | SitesToChoose | Locked> {
    const closed = { ok: false as const, message: 'The project was closed before the posts could be read.' };
    // Another review began while the chooser was open: this one is no one's, and its reader never starts.
    if (!wanted()) return { ok: false };
    // A website's ZIP file read for the first time is extracted by this read (#5391).
    const reading = {
      requestId,
      abort: new AbortController(),
      ...(kind === 'static-site' && siteZip && !again?.from.extracted ? { extracting: true as const } : {})
    };
    this.postRead?.abort.abort();
    this.postRead = reading;
    const { signal } = reading.abort;
    // A review cancelled is no one's, however far it has got: read, kept on disk, or checked.
    const current = () => wanted() && !signal.aborted;
    const name = kind === 'web-page' ? shownAddress(file) : basename(file);
    const report = (progress: PostReadProgress | null) => {
      if (requestId && this.postRead === reading && !signal.aborted)
        this.context.send('posts:readProgress', { requestId, name, kind, progress } satisfies PostReadProgressEvent);
    };
    const review = perf.span('posts.review', { kind });
    // The site this review keeps (#3699): its review's, or one this first read keeps, which is this call's to remove
    // until the review it makes is put in place.
    let site = again?.from.site ?? null;
    let ownSite: StoredPlan | null = null;
    // The pictures a published page's first read downloads (#5395), this call's to remove until its review is in place.
    let ownDownloads: DownloadStore | null = null;
    // The published page it reads: its review's, or the one this first read fetches.
    let webPage = page;
    // A website's ZIP file extracted for the review (#5391): its review's, or one this first read extracts, which is this
    // call's to remove until the review it makes is put in place.
    let extracted = again?.from.extracted ?? null;
    let ownExtracted: ExtractedZip | null = null;
    // Settles once this call has let go of a site it kept, or a ZIP file it extracted (settleReviews waits for it).
    let settled: (() => void) | undefined;
    try {
      let keeping: SiteKeeping | undefined;
      // With the bases the author confirmed for the custom post types the site gave none for (#6154).
      const bases = choices.typeBases && Object.keys(choices.typeBases).length ? { bases: choices.typeBases } : {};
      if (site) keeping = { from: { file: site.file, bytes: site.bytes, sha256: site.sha256 }, ...bases };
      else if (kind === 'wordpress' && !again) {
        // From here a close waits for this call to make, and let go of, the site it keeps.
        void this.trackReview(new Promise<void>((done) => (settled = done)));
        try {
          const root = this.postReviewRoot();
          await (this.reviewsSwept ??= sweepPlans(root));
          // Closed or let go of meanwhile: nothing is made for it.
          if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
          if (!current()) return { ok: false };
          const made = await this.trackReview(siteFolder(root));
          ownSite = { dir: made.dir, file: made.file, bytes: 0, sha256: '' };
          keeping = { keep: made.file };
        } catch {
          return {
            ok: false,
            message:
              'The posts could not be read: there was no room on this computer to keep what was read. Check that there is space on the disk, then choose Import… again.'
          };
        }
        if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
        if (!current()) return { ok: false };
      } else if (kind === 'static-site' && siteZip && !extracted) {
        // A website's ZIP file (#5391) is extracted, once, into a private folder of the review's own, which the reader
        // then reads as the website's folder. From here a close waits for this call to let go of it.
        void this.trackReview(new Promise<void>((done) => (settled = done)));
        // Said before anything is waited for, so the author can cancel an extraction that has not reported yet.
        report({ phase: 'archive', done: 0 });
        const stopped = () =>
          this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
            ? closed
            : !current()
              ? { ok: false as const }
              : null;
        try {
          const root = this.postReviewRoot();
          await (this.reviewsSwept ??= sweepPlans(root));
          const before = stopped();
          if (before) return before;
          // Known by the ZIP file wherever it is extracted to: an import of it again finds the pages it brought.
          const zipName = basename(file);
          const from: StaticSiteFrom = {
            key: `zip:${importedFolderId(await fs.realpath(file))}`,
            label: zipName.replace(/\.zip$/i, '') || zipName,
            name: zipName
          };
          const got = await this.trackReview(
            extractSiteZip(file, siteZip, root, { signal, onProgress: (done, total) => report({ phase: 'archive', done, total }) })
          );
          ownExtracted = { dir: got.dir, from: { ...from, left: got.left }, skipped: got.skipped };
          extracted = ownExtracted;
        } catch (e) {
          const after = stopped();
          if (after) return after;
          const code = (e as NodeJS.ErrnoException).code;
          return {
            ok: false,
            message:
              e instanceof ArchiveChanged
                ? `${basename(file)} changed after Import looked at it. Choose Import… again.`
                : e instanceof SiteZipTooLarge || e instanceof ZipError
                  ? e.message
                  : code === 'ENOSPC' || code === 'EDQUOT'
                    ? `${basename(file)} could not be extracted: there is no room for it on this computer. Check that there is space on the disk, then choose Import… again.`
                    : `${basename(file)} could not be extracted: ${(e as Error).message.replace(/\.$/, '')}.`
          };
        }
        const after = stopped();
        if (after) return after;
      }
      // The pages the reader links to and the project the plan is made against are the same revision of it.
      const revision = s.revision;
      // Into a collection made for one custom post type (#6142): its posts alone are read, with what the project has
      // imported known as it is for that collection, which holds none yet.
      const into = kind === 'wordpress' && choices.into ? choices.into : undefined;
      const readInto = into ? newCollectionFor(s.state, into).id : collectionId;
      // A WordPress export's links to a page that moved here go to it where it is now (#6136).
      const pages = readerPages(s.state, kind === 'wordpress');
      let source: ParsedSource;
      const read = perf.span('posts.read', { kind });
      try {
        // Said before the reader starts, so the author can cancel a read that never gets as far as its first report.
        report({ phase: kind === 'wordpress' || kind === 'web-page' ? 'file' : 'folder', done: 0 });
        // A published page (#5395) is fetched once, by its first read: within this read, so its Cancel ends the fetch.
        if (kind === 'web-page' && !webPage) {
          webPage = await fetchImportPage(file, signal, this.webPageFetch);
          if (s.revision !== revision) throw new Error('The project changed while the page was being fetched. Choose Import… again.');
        }
        // Every read of a review reads the very ZIP file or backup Import looked at (#3702, #3703, #3704). The posts
        // imported before, so a link to one this export leaves out still goes to its entry (#1519), and those the
        // collection holds already, which the import's limits count apart (#3652). An import into the blog brings a
        // WordPress export's pages too (#1847, #4200); one into another collection brings its posts alone.
        const got = await postReader.read(
          kind,
          extracted?.dir ?? file,
          pages,
          knownPosts(s.state, readInto),
          kind === 'wordpress' && withPages && !into,
          postTypes,
          {
            signal,
            onProgress: report,
            ...(extracted ? { site: extracted.from } : {}),
            ...(keeping ? { keeping } : {}),
            ...(zip ? { zip } : {}),
            ...(choices.postsPage ? { postsPage: choices.postsPage } : {}),
            ...(dump ? { dump } : {}),
            ...(backup ? { backup } : {}),
            ...(password !== undefined ? { password } : {}),
            ...(webPage ? { page: webPage } : {})
          }
        );
        // A network's backup (#3710) or dump (#4438) read with no site chosen: its sites are offered, and nothing it read
        // is kept.
        if ('sites' in got) {
          if (!again && backup && backup.site === undefined && !got.dump)
            return this.offerSites(s, opening, { kind, file, collectionId, pages: withPages, backup }, got.sites, current, password);
          if (!again && !backup && dump === true && got.dump)
            return this.offerSites(s, opening, { kind, file, collectionId, pages: withPages, dump: got.dump }, got.sites, current);
          throw new Error(`${basename(file)} could not be read.`);
        }
        // Its pictures are where what was read keeps them: an All-in-One WP Migration backup's members, of the file read
        // and no other (#3703), or wherever an export's or another backup's are.
        if (
          backup?.format === 'wpress'
            ? got.pictures?.kind !== 'wpress' ||
              got.pictures.file !== file ||
              ![null, 'gzip', 'bzip2'].includes(got.pictures.compression) ||
              typeof got.pictures.encrypted !== 'boolean' ||
              (got.pictures.encrypted && password === undefined)
            : got.pictures?.kind === 'wpress'
        )
          throw new Error(`${basename(file)} could not be read.`);
        // A Duplicator backup's: that very backup's, as Import stamped it, protected by a password (#3711) exactly when
        // it was read with one, as only one that asked for it is. Another source's are never protected.
        if (
          backup?.format === 'duplicator'
            ? got.pictures?.kind !== 'zip' ||
              got.pictures.file !== file ||
              got.pictures.stamp !== backup.stamp ||
              (got.pictures.encrypted !== undefined && got.pictures.encrypted !== true) ||
              !!got.pictures.encrypted !== (password !== undefined)
            : got.pictures?.kind === 'zip' && got.pictures.encrypted !== undefined
        )
          throw new Error(`${basename(file)} could not be read.`);
        if (ownSite) {
          // What the reader says it wrote, taken only as a size and a digest: the file is the one made here.
          const { kept } = got;
          if (!kept || !Number.isSafeInteger(kept.bytes) || kept.bytes <= 0 || !/^[0-9a-f]{64}$/.test(String(kept.sha256)))
            throw new Error(`${basename(file)} was read, but the review could not keep what was read.`);
          site = { ...ownSite, bytes: kept.bytes, sha256: kept.sha256 };
        }
        delete got.kept;
        source = got;
        // What was passed over as the ZIP file was extracted, said first, as what the folder's own read left out is.
        if (extracted?.skipped.length) source.skipped = [...extracted.skipped, ...source.skipped];
      } catch (e) {
        // Cancelled, or replaced by another review: nothing to say. Stopped by the project closing: it says so.
        if (e instanceof ReadStopped)
          return this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
            ? closed
            : { ok: false };
        // A backup's password missing or wrong (#3709): asked for, while the review is still wanted.
        if (e instanceof BackupLocked) return current() ? { ok: false, locked: { wrong: e.wrong } } : { ok: false };
        // Let go of meanwhile, a read that failed is no one's to explain.
        if (!current()) return { ok: false };
        return { ok: false, message: (e as Error).message };
      } finally {
        read();
      }
      // Read: what is left is preparing the review.
      report(null);
      if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
      // Another review began meanwhile: this one is no one's, so it is not planned.
      if (!current()) return { ok: false };
      if (s.revision !== revision)
        return { ok: false, message: 'The project changed while the posts were being read. Choose Import… again.' };
      // The pictures the author asked to download (#2131), only those still missing from the posts read now, then what
      // came of every download so far. Nothing asks the web otherwise.
      let downloads = again?.from.downloads ?? null;
      // A published page's pictures (#5395) are all on the web: its first read downloads them, the page having been
      // asked for by its address, so the review shows them as they will come.
      const wantDownloads =
        again?.download ?? (kind === 'web-page' && !again ? source.media.flatMap((m) => (m.download ? [m.download] : [])) : undefined);
      if (wantDownloads) {
        const asked = new Set(wantDownloads);
        const urls = [...new Set(source.media.flatMap((m) => (m.download && !m.path && asked.has(m.download) ? [m.download] : [])))];
        if (urls.length) {
          const from = again?.from;
          try {
            await (this.reviewsSwept ??= sweepPlans(this.postReviewRoot()));
            // Let go of, or the project closed, while the reviews' folder was swept: no folder is made for it.
            if (!current()) return { ok: false };
            if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
            if (from) downloads = from.downloads ??= await this.trackReview(createDownloadStore(this.postReviewRoot()));
            else downloads = ownDownloads = await this.trackReview(createDownloadStore(this.postReviewRoot()));
          } catch {
            return {
              ok: false,
              message:
                'The pictures could not be downloaded: there was no room for them on this computer. Check that there is space on the disk, then try again.'
            };
          }
          // Let go of meanwhile: its folder goes with it (setPostImport, or below for a first read's), and nothing is fetched.
          if (!current()) {
            if (from && this.postImport !== from) void this.trackReview(dropDownloads(downloads));
            return { ok: false };
          }
          // A project that can no longer be changed takes no pictures: none are fetched for it.
          if (s.readOnly) return { ok: false, message: s.readOnly.reason };
          // A review's download stops as the review is let go of; a first read's as the read is cancelled.
          const abort = new AbortController();
          const done = downloadPictures(downloads, urls, {
            signal: from ? abort.signal : signal,
            ...(this.postMediaFetch ? { fetchImage: this.postMediaFetch } : {})
          });
          if (from) from.downloading = { abort, done };
          report({ phase: 'download', done: 0, total: urls.length });
          try {
            await this.trackReview(done);
          } finally {
            if (from?.downloading?.done === done) from.downloading = undefined;
          }
          if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
          if (!current()) return { ok: false };
          if (s.revision !== revision)
            return { ok: false, message: 'The project changed while the pictures were being downloaded. Choose Import… again.' };
        }
      }
      applyDownloads(source.media, downloads);
      // Without a converter for HEIC photos (anywhere but macOS), the review leaves them out now, saying why (#5603). A
      // file on this computer (a folder's, or one downloaded) is known by its first bytes, read as the import reads it:
      // only one that holds a JPEG, PNG, GIF, WebP or AVIF comes, as itself. An archive's member goes by its name.
      if (!this.peers.assets.photoDecoder) {
        const pictures = source.pictures;
        await leaveOutHeic(source.media, noConverterReason(process.platform, 'in Assets'), async (m) => {
          const root = m.downloaded ? downloads?.realDir : pictures.kind === 'folder' ? pictures.realRoot : undefined;
          if (!root || !current()) return true;
          const head = await readContainedHead(root, m.path!, 4096).catch(() => null);
          const type = head && photoType(head);
          return !(type && typeof type === 'object');
        });
        if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
        if (!current()) return { ok: false };
        if (s.revision !== revision)
          return { ok: false, message: 'The project changed while the pictures were being read. Choose Import… again.' };
      }
      // The read is this review's alone: its posts' text goes as the plan takes it in. A plan that can be imported
      // waits on disk, not in memory, and is put there before the engine checks it, so the copy kept and the engine's
      // copies of every post are never in memory at once; one that can't needs only its reason.
      const own = ownSettings(s.state);
      const plan = planPostImport(s.state, source, undefined, {
        consume: true,
        check: false,
        collectionId,
        ...(intoHome === undefined
          ? { frontPage: 'default' as const }
          : intoHome
            ? { frontPage: intoHome === 'replace' ? ('replace' as const) : ('home' as const) }
            : {}),
        ...(replaceStarter.length ? { replaceStarter } : {}),
        ...(customFields.length ? { customFields } : {}),
        ...(again?.convertFields && Object.keys(again.convertFields).length ? { convertFields: again.convertFields } : {}),
        ...(choices.linkFields?.length ? { linkFields: choices.linkFields } : {}),
        ...(choices.settings ? { settings: choices.settings } : {}),
        starting: this.peers.creation.starterSettings(file),
        ...(choices.content === false ? { content: false } : {}),
        ...(choices.translations === false ? { translations: false } : {}),
        ...(choices.editions === false ? { editions: false } : {}),
        ...(choices.archiveFolders ? { archiveFolders: choices.archiveFolders } : {}),
        ...(into ? { into } : {})
      });
      const id = randomUUID();
      let stored: StoredPlan | null = null;
      if (!plan.problems.length) {
        try {
          const root = this.postReviewRoot();
          await (this.reviewsSwept ??= sweepPlans(root));
          stored = await this.trackReview(storePlan(plan, root));
        } catch {
          return {
            ok: false,
            message:
              'The posts were read, but their review could not be kept on this computer. Check that there is space on the disk, then choose Import… again.'
          };
        }
        // Still this project's latest review, and checked against the very revision it was made for.
        const gone = this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing;
        if (gone || !current() || s.revision !== revision) {
          this.dropReview(stored);
          return gone
            ? closed
            : !current()
              ? { ok: false }
              : { ok: false, message: 'The project changed while the posts were being read. Choose Import… again.' };
        }
      }
      // What the review shows, then the engine's check, which spends the plan's posts: only its problems are read after.
      // With posts or pages already in the project, skipping them and updating them are each checked, the second spending them.
      const preview: PostImportPreview = { ...postImportPreview(id, plan), ...(backup ? { backup: true as const } : {}) };
      const skip = selectPlan(plan, 'skip');
      const update = preview.update ? selectPlan(plan, 'update') : null;
      // The addresses the review offers to download for each way of importing, and only those (#2131).
      const offer = { skip: offeredDownloads(skip), update: offeredDownloads(update ?? skip) };
      // Each way's menus (#3706), as the project the import leaves has their links.
      const menus: Record<PostImportExisting, MenuOffer[]> = { skip: [], update: [] };
      // And, in a project just made from this WordPress site, the starter's sample content it can take away (#6130),
      // worked out from the project as the import leaves it too. Read of each plan before the engine spends it.
      const cleanup: PendingPostImport['starterContent'] = { skip: null, update: null };
      // The old site's Redirection rules (#6157), from that project too: their old addresses are read of the plan before
      // the engine spends it.
      const redirections: Record<PostImportExisting, RedirectionOffer[]> = { skip: [], update: [] };
      const old = oldAddressesOf(plan);
      const rules = { source: plan.source, mount: plan.mount, redirections: plan.redirections };
      const settle = (p: PostImportPlan, way: PostImportExisting) => {
        const clean = cleans(p, way);
        return (after: ProjectState) => {
          clean?.(after);
          redirections[way] = redirectionOffers(s.state, after, rules, old, cleanup[way]?.offer.pageIds);
        };
      };
      const cleans = (p: PostImportPlan, way: PostImportExisting) => {
        if (kind !== 'wordpress' || !this.peers.creation.isWordPressStart(file) || (!p.pages.length && !p.posts.length)) return undefined;
        const options = {
          offered: (p.starterPages ?? []).map((o) => o.key.slice(o.key.indexOf('>') + 1)),
          menus: p.menus ?? [],
          starterDescription: this.peers.creation.starterDescription(file)
        };
        return (after: ProjectState) => {
          const offer = starterContent(s.state, after, options);
          cleanup[way] = offer && { offer, options };
        };
      };
      if (stored) {
        // With nothing to update, the one way of importing is skipping: its offer is the only one there is.
        const settleSkip = settle(skip, 'skip');
        const settleUpdate = update ? settle(update, 'update') : settleSkip;
        if (update) menus.skip = checkPlan(s.state, skip, { after: settleSkip });
        menus.update = checkPlan(s.state, update ?? skip, { spend: true, after: settleUpdate });
        if (!update) menus.skip = menus.update;
        if (redirections.skip.length) preview.redirections = redirections.skip.map((r) => r.preview);
        if (update && preview.update && redirections.update.length) preview.update.redirections = redirections.update.map((r) => r.preview);
        if (menus.skip.length) preview.menus = menus.skip.map((m) => m.preview);
        if (update && preview.update && menus.update.length) preview.update.menus = menus.update.map((m) => m.preview);
        if (cleanup.skip) preview.starterContent = cleanup.skip.offer.preview;
        if (update && preview.update && cleanup.update) preview.update.starterContent = cleanup.update.offer.preview;
        preview.problems = [...skip.problems];
        if (update && preview.update) preview.update.problems = [...update.problems];
        if (skip.problems.length && (!update || update.problems.length)) {
          this.dropReview(stored);
          stored = null;
        }
      }
      const problems = { skip: skip.problems[0] ?? null, update: (update ?? skip).problems[0] ?? null };
      // Kept while the project closed or another review began: it is no one's.
      if (!current() || this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) {
        this.dropReview(stored);
        return !current() ? { ok: false } : closed;
      }
      // Pictures are read later from where the reader found them (the very folder it checked them in, never one moved
      // into its place), each only when it is the very file found.
      this.setPostImport({
        id,
        session: s,
        opening,
        revision,
        stored,
        problems,
        pictures: source.pictures,
        read: {
          kind,
          file,
          collectionId,
          pages: withPages,
          ...(zip ? { zip } : {}),
          ...(dump ? { dump } : {}),
          ...(backup ? { backup } : {}),
          ...(webPage ? { page: webPage } : {}),
          ...(siteZip ? { siteZip } : {}),
          postTypes: (source.postTypes ?? []).map((t) => t.type),
          // The pages the review offers as the old posts page (#6127), and the one named: those of the review before,
          // while its posts go into a collection of their own (#6142), which reads none of the pages.
          ...(plan.source.postsPageOffer
            ? {
                postsPages: plan.source.postsPageOffer.pages.map((p) => p.id),
                ...(plan.source.postsPageOffer.chosen ? { postsPage: plan.source.postsPageOffer.chosen } : {})
              }
            : into && again?.from.read.postsPages
              ? {
                  postsPages: again.from.read.postsPages,
                  ...(again.from.read.postsPage ? { postsPage: again.from.read.postsPage } : {})
                }
              : {}),
          customFields: (preview.customFields ?? []).map((f) => f.key),
          chosenFields: customFields,
          ...(choices.translations === false ? { translations: false as const } : {}),
          ...(choices.editions === false ? { editions: false as const } : {}),
          conflicts: Object.fromEntries(
            (preview.customFields ?? []).flatMap((f) => (f.conflict ? [[f.key, { own: f.conflict.own, kind: f.conflict.kind }]] : []))
          ),
          // Each choice the review shows it couldn't make is let go of; the rest stay, made or out of sight.
          convertFields: Object.fromEntries(
            Object.entries(again?.convertFields ?? {}).flatMap(([k, made]) => {
              const shown = preview.customFields?.find((f) => f.key === k)?.conflict;
              const kept = made.filter(
                (c) => !(shown?.conversion && shown.own === c.own && shown.kind === c.kind && !shown.conversion.chosen)
              );
              return kept.length ? [[k, kept]] : [];
            })
          ),
          // The fields the review offers to read as links (#6146), but not one an earlier import made so, which stays.
          idFields: (preview.customFields ?? []).flatMap((f) => (f.ids && !f.ids.fixed ? [f.key] : [])),
          linkFields: choices.linkFields ?? [],
          unsureTypes: (source.postTypes ?? []).flatMap((t) => (t.address ? [t.type] : [])),
          typeBases: choices.typeBases ?? {},
          unsureFolders: (preview.archiveFolders ?? []).map((f) => f.taxonomy),
          archiveFolders: choices.archiveFolders ?? {},
          ...(into ? { into } : {})
        },
        own,
        site,
        extracted,
        downloads,
        offer,
        menus,
        redirections,
        starterContent: cleanup,
        ...(password !== undefined && (source.pictures.kind === 'wpress' || source.pictures.kind === 'zip') && source.pictures.encrypted
          ? { password }
          : {})
      });
      ownSite = null;
      ownDownloads = null;
      ownExtracted = null;
      return { ok: true, preview };
    } finally {
      if (this.postRead === reading) this.postRead = null;
      // A first read whose review never came: the site it kept, the ZIP file it extracted and the pictures it downloaded go, its read having ended.
      if (ownSite) this.dropReview(ownSite);
      if (ownDownloads) void this.trackReview(dropDownloads(ownDownloads));
      if (ownExtracted) this.dropReview(ownExtracted);
      settled?.();
      review();
    }
  }

  /**
   * Offer the sites of a network's backup read for a review (#3710), in place of any choice before, while the project it
   * was read for is still open and the review still wanted.
   */
  private offerSites(
    s: ProjectSession,
    opening: string,
    read: PendingSiteChoice['read'],
    sites: ImportSite[],
    current: () => boolean,
    password?: string
  ): PostImportReviewResult | SitesToChoose {
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
      return { ok: false, message: 'The project was closed before the posts could be read.' };
    if (!current()) return { ok: false };
    const id = randomUUID();
    this.siteChoice = {
      id,
      session: s,
      opening,
      generation: this.postReviews,
      read,
      sites,
      ...(password !== undefined ? { password } : {})
    };
    return { ok: true, choice: { id, source: basename(read.file), sites, ...('dump' in read ? { dump: true as const } : {}) } };
  }

  /** Cancel read `requestId` (reviewPostImport's): its reader is ended and its review answers with nothing to say (#3691). */
  stopPostRead(requestId: string): void {
    if (requestId && this.postRead?.requestId === requestId) this.postRead.abort.abort();
  }

  /** Forget review `id`, or a network's choice of site by its ID (#3710). */
  cancelPostImport(id: string): void {
    // Being read again (#3691): that read ends with it.
    if (this.postRead?.requestId === id) this.postRead.abort.abort();
    if (this.postImport?.id === id) this.setPostImport(null);
    const choice = this.siteChoice;
    if (choice?.id === id) {
      // A site of it being read: that read ends with it.
      if (choice.reading !== undefined && this.postRead?.requestId === choice.reading) this.postRead.abort.abort();
      this.siteChoice = null;
    }
  }

  /**
   * Import the posts of review `id`: their pictures become library images (checked, with their responsive copies),
   * then the collection, its categories and tags, the entries and their old addresses land as one change, or nothing
   * does. The posts already in the project are skipped, or with `update` each takes its source's details. Refused once
   * the project has changed since the review. `choices.menus` puts the old site's menus the review offered in the
   * header and footer (#3706).
   */
  commitPostImport(
    id: string,
    opening: string,
    addToNavigation: boolean,
    existing: PostImportExisting = 'skip',
    choices: PostImportChoices = {}
  ): Promise<PostImportResult> {
    return timed(
      'controller.commitPostImport',
      () =>
        this.commitPostImportNow(id, opening, addToNavigation, existing, choices.menus ?? {}, {
          brandTokens: choices.brandTokens === true,
          keepPosts: existing === 'update' ? (choices.keepPosts ?? []) : [],
          keepPages: existing === 'update' ? (choices.keepPages ?? []) : [],
          removeStarterContent: choices.removeStarterContent === true,
          redirections: choices.redirections ?? [],
          shownFields: choices.shownFields ?? []
        }),
      (r) => ({ ok: !!r?.ok, imported: r?.imported ?? 0, updated: r?.updated ?? 0, kept: r?.kept ?? 0, keptPages: r?.keptPages ?? 0 })
    )();
  }

  /**
   * What review `id` brings when the posts already here are updated but those of `keepPosts` (#5708) and the pages of
   * `keepPages` (#6213), each left as it is: its plan read back, chosen so, and checked against the project as it was
   * reviewed, as importing it would be.
   */
  async reviewPostImportKeep(id: string, opening: string, keepPosts: string[], keepPages: string[] = []): Promise<PostImportKeepResult> {
    const chosen = await this.keptChoice(id, opening, keepPosts, keepPages);
    if (!chosen.ok) return chosen;
    const { plan, reviewed, offers, redirections } = chosen;
    const update = updateSummary(plan);
    // The posts it updates otherwise than updating them all would, which the review shows again (#5708); and each post
    // kept that links to such an archive as updating it, with the rest of this choice, would write it, so its row says
    // what keeping it keeps. Only a post linking to an archive that keeping posts can leave empty can be written
    // otherwise (choiceDependent), so with none there is nothing to do.
    const state = this.context.session!.state;
    const posts: NonNullable<Extract<PostImportKeepResult, { ok: true }>['posts']> = [];
    const pages: NonNullable<Extract<PostImportKeepResult, { ok: true }>['pages']> = [];
    const dependent = choiceDependent(reviewed);
    const updateAll = selectPlan(reviewed, 'update');
    if (dependent.size) {
      posts.push(...compareChosen(plan, updateAll, reviewed, state, dependent));
      for (const key of [...chosen.keep].filter((k) => dependent.has(k)).slice(0, KEPT_COMPARED)) {
        const alone = selectPlan(reviewed, 'update', new Set([...chosen.keep].filter((k) => k !== key)));
        posts.push(...compareChosen(alone, updateAll, reviewed, state, new Set([key])));
      }
    }
    // The pages it writes otherwise than updating them all would (#6213): a page's link to an archive that keeping posts
    // leaves with no published post goes to the collection's index instead, so its row says what updating it changes then.
    // With the posts kept alone, so a page kept too still says what updating it would change under this choice: a page's
    // text depends on the posts kept, never on the other pages.
    if (chosen.keep.size) pages.push(...this.pagesChosen(selectPlan(reviewed, 'update', chosen.keep), updateAll, reviewed, state));
    return {
      ok: true,
      update: {
        ...update,
        ...(offers.length ? { menus: offers.map((m) => m.preview) } : {}),
        ...(redirections.length ? { redirections: redirections.map((r) => r.preview) } : {})
      },
      ...(posts.length ? { posts } : {}),
      ...(pages.length ? { pages } : {})
    };
  }

  /**
   * The pages already here that `chosen` (the review's plan with some posts or pages kept, selectPlan) writes otherwise
   * than `updateAll` does (#6213), each with what updating it changes under this choice, compared with the project as
   * it is and the review's pictures.
   */
  private pagesChosen(
    chosen: PostImportPlan,
    updateAll: PostImportPlan,
    reviewed: PostImportPlan,
    state: ProjectState
  ): Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }> {
    const all = new Map(updateAll.pages.map((p) => [p.pageId, p]));
    const ctx = this.compareContext(reviewed, state);
    const out: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }> = [];
    let carried = 0;
    for (const p of chosen.pages) {
      if (!p.existing || p.existing.unread || p.existing.kept) continue;
      const before = all.get(p.pageId);
      if (!before || p.sections === before.sections || JSON.stringify(p.sections) === JSON.stringify(before.sections)) continue;
      const next = comparePageHere(state, chosen, p, ctx, carried < REVIEW_COMPARE_BUDGET ? REVIEW_COMPARE_LIMIT : BRIEF_COMPARE_LIMIT);
      if (next.compare) carried += comparisonSize(next.compare);
      out.push({ key: p.pageId, differs: pageDifferences(p, next.differs), ...(next.compare ? { compare: next.compare } : {}) });
    }
    return out;
  }

  /** What comparing reads besides the two sides: the review's pictures, the library, and the review's term names. */
  private compareContext(plan: PostImportPlan, state: ProjectState): CompareContext {
    const media = new Map(plan.media.map((m) => [m.key, m]));
    const terms = plan.termLabels;
    return {
      media: (k) => media.get(k),
      assets: state.assets.assets,
      termLabel: (tax, t) => terms[tax]?.[t] ?? t,
      groupingLabel: groupingName(plan, state),
      ...fieldWords(state, plan)
    };
  }

  /** checkPlan of `plan`, chosen from `reviewed`, with the old site's menus and Redirection rules (#6157) as it leaves them. */
  private checkChoice(
    state: ProjectState,
    plan: PostImportPlan,
    reviewed: PostImportPlan
  ): { offers: MenuOffer[]; redirections: RedirectionOffer[] } {
    let redirections: RedirectionOffer[] = [];
    const offers = checkPlan(state, plan, {
      after: (after) => {
        redirections = redirectionOffers(state, after, reviewed, oldAddressesOf(reviewed));
      }
    });
    return { offers, redirections };
  }

  /**
   * Review `id`'s plan chosen to update the posts already here but those of `keepPosts`, which it offers to update, and
   * checked as importing it would be: what stops it among its problems, and the old site's menus as it leaves them.
   * Refused once the review is gone or being read again, or the project has changed since.
   */
  private async keptChoice(
    id: string,
    opening: string,
    keepPosts: readonly string[],
    keepPages: readonly string[] = []
  ): Promise<
    | {
        ok: true;
        reviewed: PostImportPlan;
        plan: PostImportPlan;
        keep: Set<string>;
        keepPages: Set<string>;
        offers: MenuOffer[];
        redirections: RedirectionOffer[];
      }
    | { ok: false; message?: string }
  > {
    const pending = this.postImport;
    const s = this.context.session;
    const current = () =>
      this.postImport === pending &&
      !!pending &&
      !pending.refreshing &&
      !!s &&
      this.context.session === s &&
      s === pending.session &&
      opening === pending.opening &&
      opening === this.peers.lifecycle.workspaceKey &&
      s.revision === pending.revision;
    if (!pending || pending.id !== id || !pending.stored || !current()) return { ok: false };
    let reviewed: PostImportPlan;
    try {
      reviewed = await loadPlan<PostImportPlan>(pending.stored);
    } catch {
      return { ok: false, message: 'The review could not be read back. Choose Import… again.' };
    }
    if (!current()) return { ok: false };
    const keep = keptPostsOf(reviewed, keepPosts);
    const pagesKept = keptPagesOf(reviewed, keepPages);
    const plan = selectPlan(reviewed, 'update', keep, pagesKept);
    const { offers, redirections } = this.checkChoice(s!.state, plan, reviewed);
    return { ok: true, reviewed, plan, keep, keepPages: pagesKept, offers, redirections };
  }

  /**
   * Post `key` of review `id`, already here, beside the source's version of it in full (#5708): its text as updating it
   * writes it with the posts of `keepPosts` kept, other than it, as they are.
   */
  async comparePostImport(
    id: string,
    opening: string,
    key: string,
    keepPosts: readonly string[] = []
  ): Promise<PostImportComparison | null> {
    const pending = this.postImport;
    const s = this.context.session;
    const current = () =>
      this.postImport === pending &&
      !!pending &&
      !!s &&
      this.context.session === s &&
      s === pending.session &&
      opening === pending.opening &&
      s.revision === pending.revision;
    if (!pending || pending.id !== id || !pending.stored || !current()) return null;
    let plan: PostImportPlan;
    try {
      plan = await loadPlan<PostImportPlan>(pending.stored);
    } catch {
      return null;
    }
    if (!current()) return null;
    const keep = keptPostsOf(
      plan,
      keepPosts.filter((k) => k !== key)
    );
    const p = selectPlan(plan, 'update', keep).posts.find((x) => x.entryId === key && x.existing && !x.existing.unread);
    const was = p ? findEntry(s!.state, p.entryId)?.entry : undefined;
    if (!p || !was) return null;
    return comparePost(was, p, this.compareContext(plan, s!.state), WHOLE_COMPARE_LIMIT).compare ?? { fields: [], runs: [] };
  }

  /**
   * Page `pageId` of review `id`, already here, beside the source's version of it in full (#6213): its text as updating
   * it writes it with the posts of `keepPosts` kept as they are.
   */
  async comparePageImport(
    id: string,
    opening: string,
    pageId: string,
    keepPosts: readonly string[] = []
  ): Promise<PostImportComparison | null> {
    const pending = this.postImport;
    const s = this.context.session;
    const current = () =>
      this.postImport === pending &&
      !!pending &&
      !!s &&
      this.context.session === s &&
      s === pending.session &&
      opening === pending.opening &&
      s.revision === pending.revision;
    if (!pending || pending.id !== id || !pending.stored || !current()) return null;
    let plan: PostImportPlan;
    try {
      plan = await loadPlan<PostImportPlan>(pending.stored);
    } catch {
      return null;
    }
    if (!current()) return null;
    const chosen = selectPlan(plan, 'update', keptPostsOf(plan, keepPosts));
    const p = chosen.pages.find((x) => x.pageId === pageId && x.existing && !x.existing.unread && !x.existing.kept);
    if (!p) return null;
    return (
      comparePageHere(s!.state, chosen, p, this.compareContext(plan, s!.state), WHOLE_COMPARE_LIMIT).compare ?? { fields: [], runs: [] }
    );
  }

  private async commitPostImportNow(
    id: string,
    opening: string,
    addToNavigation: boolean,
    existing: PostImportExisting,
    menus: MenuChoice,
    also: {
      brandTokens: boolean;
      keepPosts: string[];
      keepPages: string[];
      removeStarterContent: boolean;
      redirections: string[];
      shownFields: string[];
    }
  ): Promise<PostImportResult> {
    const pending = this.postImport;
    if (!pending || pending.id !== id) return { ok: false, message: 'This import was already finished or canceled. Choose Import… again.' };
    if (pending.refreshing) return { ok: false, message: 'The review is being updated with the choices made. Import once it shows.' };
    // Taken, once: its plan on disk and its downloaded pictures go whatever comes of it. The site it kept is not
    // needed to import it, so it goes now.
    this.postImport = null;
    this.dropReview(pending.site);
    pending.site = null;
    // Its password (#3709), for its pictures alone, and gone once they are read.
    const password = pending.password;
    pending.password = undefined;
    const committing = (async () => {
      try {
        return await this.commitPending(pending, opening, addToNavigation, existing, menus, also, password);
      } finally {
        this.dropReview(pending.stored);
        this.letGoOf(pending, null);
      }
    })();
    // A website's ZIP file extracted for it (#5391) goes once its import has read what it brings: a close waits for that.
    return pending.extracted ? this.trackReview(committing) : committing;
  }

  private async commitPending(
    pending: NonNullable<PostsImport['postImport']>,
    opening: string,
    addToNavigation: boolean,
    existing: PostImportExisting,
    menuChoice: MenuChoice,
    {
      brandTokens,
      keepPosts,
      keepPages,
      removeStarterContent,
      redirections: confirmed,
      shownFields
    }: {
      brandTokens: boolean;
      keepPosts: readonly string[];
      keepPages: readonly string[];
      removeStarterContent: boolean;
      redirections: readonly string[];
      shownFields: readonly string[];
    },
    password?: string
  ): Promise<PostImportResult> {
    const s = this.context.session;
    const closed = { ok: false, message: 'The project was closed before the posts could be imported.' };
    const stale = {
      ok: false,
      message:
        'The project changed while the import was being reviewed, so nothing was imported. Choose Import… again to see what it would do now.'
    };
    const busy = { ok: false, message: 'The AI is making changes. Stop it before importing posts.' };
    const open = () =>
      !!s &&
      this.context.session === s &&
      s === pending.session &&
      opening === pending.opening &&
      opening === this.peers.lifecycle.workspaceKey &&
      !this.peers.lifecycle.closing;
    if (!s || !open()) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // Some posts (#5708) or pages (#6213) already here kept as they are while the rest are updated: that choice is
    // checked on its own below, whatever updating them all would have met.
    const keeping = existing === 'update' && (keepPosts.length > 0 || keepPages.length > 0);
    const problem = keeping ? null : pending.problems[existing];
    if (problem || !pending.stored) return { ok: false, message: problem ?? 'These posts can’t be imported.' };
    if (this.context.aiBusy()) return busy;
    if (s.revision !== pending.revision) return stale;
    let plan: PostImportPlan;
    // The plan as the review made it: the migration record (#5770) names the addresses of the posts and pages already
    // here that importing leaves as they are too.
    let reviewed: PostImportPlan;
    let keep = new Set<string>();
    let pagesKept = new Set<string>();
    try {
      reviewed = await loadPlan<PostImportPlan>(pending.stored);
      if (keeping) {
        keep = keptPostsOf(reviewed, keepPosts);
        pagesKept = keptPagesOf(reviewed, keepPages);
      }
      plan = selectPlan(reviewed, existing, keep, pagesKept);
    } catch {
      return { ok: false, message: 'The review could not be read back, so nothing was imported. Choose Import… again.' };
    }
    // None of those asked to be kept is one the review offers to update: it is updating them all after all.
    const allProblem = keeping && !keep.size && !pagesKept.size ? pending.problems[existing] : null;
    if (allProblem) return { ok: false, message: allProblem };
    // The fields shown on the pages of a collection of records (#6142): only ticked ones the import adds to it.
    const adds = new Set(
      plan.collection.records ? (plan.customFields?.offers ?? []).flatMap((o) => (o.chosen && !o.existing ? [o.key] : [])) : []
    );
    if (shownFields.some((k) => !adds.has(k))) return { ok: false, message: 'Those custom fields can’t be shown on its pages.' };
    if (!open()) return closed;
    if (s.revision !== pending.revision) return stale;
    // The menus as this way of importing leaves their links (#3706): the review's for skipping or updating them all, or
    // found again for the posts kept, with what would stop that, before anything is written.
    let offers = pending.menus[existing];
    let redirectionOffered = pending.redirections[existing];
    if (keep.size || pagesKept.size) {
      ({ offers, redirections: redirectionOffered } = this.checkChoice(s.state, plan, reviewed));
      if (plan.problems.length) return { ok: false, message: plan.problems[0] };
    }
    // The menus chosen for the header and footer, as the review offered them for this way of importing: one menu for
    // each part, and one for each language's own (#6312), and only where it could go.
    const chosen: Array<{ part: MenuPart; rows: MenuRows }> = [];
    const chosenNames: NonNullable<PostImportResult['menus']> = {};
    const languageMenus = menuChoice.languages ?? [];
    if (new Set(languageMenus.map((l) => l.language)).size !== languageMenus.length)
      return { ok: false, message: 'A language can have one menu in each part, so nothing was imported. Choose Import… again.' };
    for (const { language, ...parts } of [{ ...menuChoice, language: undefined }, ...languageMenus]) {
      const names: { header?: string; footer?: string } = {};
      for (const part of ['header', 'footer'] as const) {
        const id = parts[part];
        if (id === undefined) continue;
        const offer = offers.find((m) => m.preview.id === id);
        // Its links to the old site's shop kept going there (#6177), when the author chose so and it has any.
        const set = offer?.storeRows && menuChoice.store?.includes(id) ? offer.storeRows : offer?.rows;
        const own = set?.languages ?? {};
        const rows = language === undefined ? set?.[part] : Object.hasOwn(own, language) ? own[language][part] : undefined;
        if (!offer || !rows)
          return { ok: false, message: `That menu can’t go in the ${part}, so nothing was imported. Choose Import… again.` };
        chosen.push({ part, rows });
        names[part] = offer.preview.name;
      }
      if (language === undefined) Object.assign(chosenNames, names);
      else if (names.header !== undefined || names.footer !== undefined) (chosenNames.languages ??= []).push({ language, ...names });
    }
    const withMenus = chosen.length > 0;
    // The old site's Redirection rules the author confirmed (#6157), each as the review offered it for this way of importing.
    const confirmedRules = new Set(confirmed);
    const redirectionOps = redirectionOffered.flatMap((r) => (r.op && confirmedRules.has(r.preview.id) ? [r.op] : []));
    if (redirectionOps.length !== confirmedRules.size)
      return { ok: false, message: 'Those redirects can’t all be kept, so nothing was imported. Choose Import… again.' };
    const withRedirections = redirectionOps.length > 0;
    // The old site's declared colors and fonts, when the author chose to apply them (#5513): one `token.applyPreset` in the import's batch.
    const withTokens = brandTokens && !!plan.brandTokens;
    // Every post and page was already in the project, and they are skipped: there is nothing to do, still for the review it was.
    const newPages = plan.pages.filter((p) => !p.existing).length;
    const updatedPages = plan.pages.length - newPages;
    // The old site's settings and its latest posts on Home come on their own too (#3705).
    const nothing = (assetIds: Map<string, string>) =>
      !plan.posts.length &&
      !plan.pages.length &&
      !plan.homePosts &&
      !plan.customFields?.changes?.length &&
      !settingsUpdate(plan, assetIds, s.state.site);
    const none = (): PostImportResult =>
      !open()
        ? closed
        : s.revision !== pending.revision
          ? stale
          : {
              ok: true,
              imported: 0,
              updated: 0,
              importedPages: 0,
              updatedPages: 0,
              pages: [],
              pictureIssues: [],
              redirects: 0,
              ...(keep.size ? { kept: keep.size } : {}),
              ...(pagesKept.size ? { keptPages: pagesKept.size } : {})
            };
    // Every picture a setting chose standing in for the one it would bring, by a name no asset has: whether anything
    // could come at all.
    if (!withMenus && !withTokens && !withRedirections && nothing(new Map(plan.media.map((m) => [m.key, `\0${m.key}`])))) return none();
    // The pictures are written before their records exist, so the session holds off sweeping meanwhile.
    return this.peers.assets.serialImport(() =>
      s.withImport(async (): Promise<PostImportResult> => {
        if (!open()) return closed;
        if (s.revision !== pending.revision) return stale;
        const known = Object.values(s.state.assets.assets);
        const createdAt = new Date().toISOString();
        const assetIds = new Map<string, string>();
        const byFile = new Map<string, string>();
        /** The note of each file that could not be added and the keys that name it, so it is said once. */
        const refused = new Map<string, { note: NonNullable<PostImportResult['notes']>[number]; keys: Set<string> }>();
        const added: AssetRecord[] = [];
        const notes: NonNullable<PostImportResult['notes']> = [];
        let siteFiles: PostImportResult['siteFiles'];
        // The posts and pages each picture is shown in, so a picture that can't be added says where it is missing, and
        // those that link to each file (#3876).
        // Each post's and page's file links read once, however many files could not be added.
        const linked = new Map<object, string[]>();
        const linksIn = <T extends object>(item: T, read: (item: T) => string[]) =>
          linked.get(item) ?? linked.set(item, read(item)).get(item)!;
        const shownIn = (keys: Set<string>): PostImportDestination[] => {
          const is = (key: string | undefined) => key !== undefined && keys.has(key);
          return [
            ...plan.posts
              .filter(
                (p) =>
                  is(p.featured) ||
                  is(p.socialImage) ||
                  p.body.some((b) => isImageBlock(b) && is(b.assetId)) ||
                  linksIn(p, (x) => fileLinks(x.body)).some(is)
              )
              .map(postDestination),
            ...plan.pages
              .filter(
                (p) =>
                  (!p.existing &&
                    (is(p.socialImage) ||
                      p.sections.some((x) => x.some((b) => isImageBlock(b) && is(b.assetId))) ||
                      widgetPictures(p).some(is))) ||
                  linksIn(p, pageFileLinks).some(is)
              )
              .map((page) => pageDestination(page, plan.mount))
          ];
        };
        // A file is written only while the project is still open (importFileBytes asks right before writing).
        const stillOpen = () => {
          if (!open()) throw new Error('the project was closed.');
        };
        // The import's pictures, opened when the first is read and closed once the last is (#3692); the review's own
        // downloads (#2131) are read from their folder.
        let opened: Promise<PictureReader> | undefined;
        // An archive's are opened, their password checked and each decompressed in the import reader, never here (#4283).
        const openSource = () =>
          (opened ??= isArchiveOrigin(pending.pictures)
            ? archivePictures.open(pending.pictures, password, this.postReviewRoot())
            : openPictures(pending.pictures, password));
        const downloads = pending.downloads ? folderReader(pending.downloads.realDir) : null;
        const readerOf = (m: SourceMedia): Promise<PictureReader> => {
          if (!m.downloaded) return openSource();
          return downloads ? Promise.resolve(downloads) : Promise.reject(new Error('its download is gone.'));
        };
        try {
          for (const m of plan.media) {
            if (!open()) return closed;
            // The same file as the review found it: two references that found it changed between them are two.
            const at = m.path === undefined ? undefined : `${pictureFile(m)}\n${m.stamp ?? ''}`;
            if (!m.path || !at) continue;
            const already = byFile.get(at);
            if (already) {
              assetIds.set(m.key, already);
              continue;
            }
            const failed = refused.get(at);
            if (failed) {
              failed.keys.add(m.key);
              continue;
            }
            const ext = extname(m.path).toLowerCase();
            const shown = basename(m.path);
            try {
              const mime = pictureMime(ext);
              // A HEIC photo or a TIFF image comes in as the web-sized copy the library makes of it (#5603).
              const photo = !m.file && !mime && isConvertedPicture(ext);
              // A file a post links to (#3876) is a document, video or recording; a picture is an image.
              const kind = libraryFileKind(shown);
              if (m.file ? !kind || kind === 'image' : !mime && !photo)
                throw new Error(
                  `${shown} was not imported: ${m.file ? 'it is not a kind of file the library takes' : 'it is not a picture the library takes'}.`
                );
              // Read from the very file the review found where the import's pictures are, or in its own downloads.
              const got = await readerOf(m)
                .then((r) => r.read(m.path!, m.stamp, MAX_PICTURE_BYTES))
                .catch((e: Error) => {
                  throw new Error(`${shown} was not imported: ${e.message}`);
                });
              // The project began closing while it was read: nothing more of it is taken in.
              if (!open()) return closed;
              const name = shown.slice(0, -ext.length).replace(/[-_]+/g, ' ').trim() || 'Image';
              // A file, and an SVG drawing, as the library adds one: checked to be what its name says, an SVG rebuilt
              // without what no site image may hold.
              const { record, existing } =
                m.file || mime === 'image/svg+xml'
                  ? await importFileBytes(s.dir, got.name, got.bytes, known, this.peers.assets.writeFence(s), stillOpen, createdAt)
                  : photo
                    ? await importPhotoBytes(s.dir, `${name}${ext}`, got.bytes, known, this.peers.assets.writeFence(s), {
                        decoder: this.peers.assets.photoDecoder,
                        createdAt
                      })
                    : await importPackageImage(
                        s.dir,
                        { name, mime: mime!, ext, bytes: got.bytes },
                        known,
                        this.peers.assets.writeFence(s),
                        createdAt
                      );
              if (!existing) {
                // As the source spells it: a post can name loaf.jpg and find Loaf.JPG where names ignore case.
                record.originalName = originalNameOf(got.name);
                // Named from the same spelling, so a new file given later knows the name as this one's own (#2261).
                record.name = defaultAssetName(record);
                added.push(record);
                known.push(record);
              }
              assetIds.set(m.key, record.id);
              byFile.set(at, record.id);
            } catch (e) {
              // Its reason alone: the result names the file and its posts beside it.
              const file = basename(m.path);
              const message = (e as Error).message;
              // The library's messages begin "{its name} was not imported because …" (or ": …"), the name as it spelled it.
              const said = /^.*? was not imported(?::| because)\s*/.exec(message);
              const reason = said ? message.slice(said[0].length) : message;
              // Where it goes is filled in once every reference naming the file is known.
              const note = { file, posts: [] as string[], reason, ...(m.file ? { linked: true as const } : {}) };
              refused.set(at, { note, keys: new Set([m.key]) });
              notes.push(note);
            }
          }
          // A plain website's own files (#4562), each read from the very file the review found.
          if (plan.siteFiles) {
            const r = await this.addSiteFiles(s.dir, plan.siteFiles, openSource, {
              known,
              byFile,
              createdAt,
              open,
              stillOpen,
              fence: () => this.peers.assets.writeFence(s)
            });
            if (r === null) return closed;
            added.push(...r.added);
            siteFiles = { added: r.added.map((a) => a.name), failed: r.failed };
          }
        } finally {
          if (opened) await opened.then((r) => r.close()).catch(() => undefined);
        }
        // The posts and pages that show without a picture, each once, to open from the result (#3779): those the review
        // found missing, and those a picture that could not be added goes in.
        const pictureIssues = new Map<string, PostImportDestination>();
        const byKey = new Map<string, PostImportDestination>([
          ...plan.posts.map((p) => [p.key, postDestination(p)] as const),
          ...plan.pages.map((p) => [p.key, pageDestination(p, plan.mount)] as const)
        ]);
        // The pictures left out, each once with every post and page that shows it, in the review's order (#5953).
        const picturesLeft = new Map<string, NonNullable<PostImportResult['picturesLeft']>[number]>();
        for (const m of plan.missing) {
          const at = m.key === undefined || m.file ? undefined : byKey.get(m.key);
          if (at) pictureIssues.set(`${at.kind}:${at.id}`, at);
          if (m.file) continue;
          // By its address, as the review lists them, so the two agree however the plan keys a picture.
          const left = picturesLeft.get(m.ref) ?? {
            file: m.ref.split(/[?#]/)[0].split('/').pop() || m.ref,
            ref: m.ref,
            problem: m.problem,
            in: []
          };
          if (at && !left.in.some((d) => d.kind === at.kind && d.id === at.id)) left.in.push(at);
          if (at && m.featured) (left.featuredIn ??= []).push(`${at.kind}:${at.id}`);
          else if (at) (left.textIn ??= []).push(`${at.kind}:${at.id}`);
          picturesLeft.set(m.ref, left);
        }
        // One pass over the plan for each file, however many references name it. A linked file that could not be added
        // leaves its links going to the old site, which shows nothing missing.
        for (const { note, keys } of refused.values()) {
          const shown = shownIn(keys);
          note.posts = shown.map((d) => d.title);
          note.in = shown;
          if (!('linked' in note)) for (const at of shown) pictureIssues.set(`${at.kind}:${at.id}`, at);
        }
        if (!open()) return closed;
        if (this.context.aiBusy()) return busy;
        const updated = plan.posts.filter((p) => p.existing).length;
        const n = plan.posts.length - updated;
        // As the review's button says it: "Import 3 posts and update 2", "Update a post", "Import 2 posts and 3 pages".
        const brings = [n ? (n === 1 ? 'a post' : `${n} posts`) : '', newPages ? (newPages === 1 ? 'a page' : `${newPages} pages`) : '']
          .filter(Boolean)
          .join(' and ');
        const updates = [
          updated ? (updated === 1 ? 'a post' : `${updated} posts`) : '',
          updatedPages ? (updatedPages === 1 ? 'a page' : `${updatedPages} pages`) : ''
        ]
          .filter(Boolean)
          .join(' and ');
        // Settings alone (#3705), when no picture they would bring came in either: nothing changes, unless menus come.
        const menusAlone = nothing(assetIds) && !added.length;
        // The fields changed to the export's kind (#6144), with nothing else of the posts or the site's settings.
        const fieldChanges = plan.customFields?.changes?.length ?? 0;
        // Some take only the export's choices (#6205), which is no change of kind.
        const relabels = plan.customFields?.changes?.some((c) => c.relabel);
        const fieldsAlone =
          fieldChanges > 0 && !brings && !updates && !plan.homePosts && !settingsUpdate(plan, assetIds, s.state.site) && !added.length;
        if (menusAlone && !withMenus && !withTokens && !withRedirections) return { ...none(), ...(notes.length ? { notes } : {}) };
        const menuWords = chosen.length > 1 ? 'the WordPress menus' : 'the WordPress menu';
        const label =
          !brings && !updates
            ? menusAlone
              ? withMenus
                ? `Import ${menuWords}`
                : withTokens
                  ? 'Apply the site’s colors and fonts'
                  : redirectionOps.length === 1
                    ? 'Import a redirect'
                    : `Import ${redirectionOps.length} redirects`
              : fieldsAlone && !withMenus && !withTokens && !withRedirections
                ? relabels
                  ? fieldChanges === 1
                    ? 'Update a field from the export'
                    : `Update ${fieldChanges} fields from the export`
                  : fieldChanges === 1
                    ? 'Change a field to the kind the export says'
                    : `Change ${fieldChanges} fields to the kind the export says`
                : 'Import site settings'
            : !updates
              ? `Import ${brings}`
              : !brings
                ? `Update ${updates}`
                : newPages || updatedPages
                  ? `Import ${brings}, and update ${updates}`
                  : `Import ${brings} and update ${updated}`;
        // The chosen menus go in after it, in place of each part's links: a Blog link added to a part one replaces is
        // superseded by it.
        const operations = [...planOperations(plan, assetIds, added, { addToNavigation, site: s.state.site, shownFields })];
        // The starter's sample content the author chose to let go of (#6130) goes after what the import brings, and before
        // the menus, so a language's own copy of the header or footer (#6312) is made without it.
        const samples = removeStarterContent ? pending.starterContent[existing] : null;
        const importing = operations.length;
        if (samples) operations.push(...structuredClone(samples.offer.operations));
        operations.push(...menuOperations(s.state, chosen));
        if (withTokens) operations.push({ type: 'token.applyPreset', styles: plan.brandTokens!.styles } as EditOperation);
        // After every old address of the posts, pages and archives, which they were checked against (#6157).
        operations.push(...redirectionOps);
        // What a WordPress import found and kept goes into the project's migration record (#5770), last, in the same
        // step: undoing the import takes it away, and redoing it brings it back as it was.
        const batch = migrationBatch({
          id: newMigrationBatchId(),
          importedAt: createdAt,
          plan,
          reviewed,
          assetIds,
          refused: [...refused.values()].map((r) => r.keys),
          before: s.state,
          redirections: redirectionRows(redirectionOffered, confirmedRules)
        });
        if (batch) operations.push({ type: 'wordpressMigration.record', batch } as EditOperation);
        // The redirects Site settings lists before the import, so the result counts those it added (#3779), a page's
        // published address it brought back included.
        const hadRedirects = new Set(redirectRecords(s.state).map((x) => x.oldUrl ?? x.from));
        let r = await s.apply({ operations, expectedRevision: pending.revision }, { label, source: 'user' });
        // Worked out from the project as the review checked the import, the sample content's removal may be refused after
        // what this one brings: worked out again from that, it never refuses
        // it. Only the engine's refusal of the batch, not of one of the import's own operations, nor the project's of a save.
        const refusedAt = Number(/^Operation (\d+) /.exec(r.error?.message ?? '')?.[1] ?? 0) - 1;
        const engine = r.error?.code === 'INVALID_ARGUMENT' || r.error?.code === 'VALIDATION_FAILED';
        if (!r.ok && samples && engine && (refusedAt < 0 || refusedAt >= importing)) {
          const cleanup = samples.offer.operations.length;
          operations.splice(
            importing,
            cleanup,
            ...starterContentAfter(s.state, operations.slice(0, importing), samples.offer, samples.options)
          );
          r = await s.apply({ operations, expectedRevision: pending.revision }, { label, source: 'user' });
        }
        if (!r.ok) {
          if (r.error?.code === 'STALE_REVISION') return stale;
          return {
            ok: false,
            message: `The posts were not imported: ${(r.error?.message ?? 'they could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}`
          };
        }
        this.peers.creation.wordpressStartImported();
        // Whether the blog's link joined the header menu, when one was asked for.
        const made = r.results?.[operations.findIndex((o) => o.type === 'collection.create')];
        // It joins the menu of the site's own language, which is the one to ask whether a WordPress menu replaced (#6312).
        const replaced = (part: MenuPart) => chosen.some((c) => c.part === part && c.rows.nodeId === shellMenu(s.state, part)?.node.id);
        const joined = replaced('header') ? undefined : made?.addedToNavigation;
        const footer = replaced('footer') ? undefined : made?.addedToFooter;
        const first = plan.posts.find((p) => !p.existing) ?? plan.posts[0];
        // The redirects this import added to Site settings (#3779): some start working only once their post is published.
        // One set aside for another Public URL (#5961) is none yet.
        const redirects = redirectRecords(s.state).filter((x) => !isParkedRedirect(x) && !hadRedirects.has(x.oldUrl ?? x.from)).length;
        return {
          ok: true,
          imported: n,
          updated,
          ...(keep.size ? { kept: keep.size } : {}),
          ...(pagesKept.size ? { keptPages: pagesKept.size } : {}),
          importedPages: newPages,
          updatedPages,
          pages: plan.pages.map((page) => pageDestination(page, plan.mount)),
          pictureIssues: [...pictureIssues.values()],
          ...(picturesLeft.size ? { picturesLeft: [...picturesLeft.values()] } : {}),
          // What the review asked to check, kept for the receipt (#5953).
          ...(() => {
            const checks = [
              ...plan.posts.map((p) => ({
                ...postDestination(p),
                notes: [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes].filter(Boolean)
              })),
              ...plan.pages.map((p) => ({
                ...pageDestination(p, plan.mount),
                notes: [p.draftReason ? `Kept as a draft: ${p.draftReason}.` : '', ...p.notes].filter(Boolean)
              }))
            ].filter((c) => c.notes.length);
            return checks.length ? { checks } : {};
          })(),
          // Whose readers' comments stayed on the old site (#6284), to go back for.
          ...(() => {
            const readerComments = commentThreads(plan).map(({ title, comments, oldPath, post, page }) => ({
              title,
              comments,
              ...(oldPath ? { was: oldPath } : {}),
              ...(post ? { at: postDestination(post) } : page ? { at: pageDestination(page, plan.mount) } : {})
            }));
            return readerComments.length ? { readerComments } : {};
          })(),
          redirects,
          entryId: r.entryId,
          revision: r.revision,
          firstEntryId: first?.entryId,
          ...(withMenus ? { menus: chosenNames } : {}),
          ...(typeof joined === 'boolean' ? { addedToNavigation: joined } : {}),
          ...(typeof footer === 'boolean' ? { addedToFooter: footer } : {}),
          ...(notes.length ? { notes } : {}),
          ...(siteFiles ? { siteFiles } : {})
        };
      })
    );
  }

  /**
   * Add a plain website's own files to the library (#4562): its stylesheets, together in one ZIP file under their paths
   * in the folder, and the fonts and pictures they use, each on its own. Each is read from the very file the review
   * found (`reader`), and one that changed since, or the library refuses, is said with why while the rest come. A
   * picture a page shows too is the one record (`byFile`). Null once the project began closing.
   */
  private async addSiteFiles(
    dir: string,
    files: SourceSiteFiles,
    reader: () => Promise<PictureReader>,
    ctx: {
      known: AssetRecord[];
      byFile: Map<string, string>;
      createdAt: string;
      open: () => boolean;
      stillOpen: () => void;
      fence: () => WriteFence;
    }
  ): Promise<{ added: AssetRecord[]; failed: Array<{ file: string; reason: string }> } | null> {
    const added: AssetRecord[] = [];
    const failed: Array<{ file: string; reason: string }> = [];
    const reason = (e: unknown) => {
      const message = (e as Error).message;
      const said = /^.*? was not imported(?::| because)\s*/.exec(message);
      return said ? message.slice(said[0].length) : message;
    };
    const keep = (record: AssetRecord, existing: boolean, name: string) => {
      if (existing) return;
      record.originalName = originalNameOf(name);
      record.name = defaultAssetName(record);
      added.push(record);
      ctx.known.push(record);
    };
    const read = (f: SiteFile, max: number) => reader().then((r) => r.read(f.path, f.stamp, max));
    // The stylesheets, as the folder names them: one ZIP file keeps them all.
    const sheets: Array<{ name: string; data: Buffer }> = [];
    for (const f of files.stylesheets) {
      if (!ctx.open()) return null;
      try {
        sheets.push({ name: f.rel, data: (await read(f, MAX_STYLESHEET_BYTES)).bytes });
      } catch (e) {
        failed.push({ file: f.rel, reason: reason(e) });
      }
    }
    if (sheets.length) {
      try {
        const bytes = await zipEntries(sheets);
        const { record, existing } = await importFileBytes(
          dir,
          WEBSITE_STYLESHEETS,
          bytes,
          ctx.known,
          ctx.fence(),
          ctx.stillOpen,
          ctx.createdAt
        );
        keep(record, existing, WEBSITE_STYLESHEETS);
      } catch (e) {
        if (!ctx.open()) return null;
        failed.push({ file: WEBSITE_STYLESHEETS, reason: reason(e) });
      }
    }
    // The pictures they use, as a page's are added: one a page shows too is already in.
    for (const f of files.pictures) {
      if (!ctx.open()) return null;
      const at = `source\n${f.path}\n${f.stamp ?? ''}`;
      if (ctx.byFile.has(at)) continue;
      const ext = extname(f.path).toLowerCase();
      try {
        const mime = pictureMime(ext);
        if (!mime) throw new Error('it is not a picture the library takes.');
        const got = await read(f, MAX_PICTURE_BYTES);
        if (!ctx.open()) return null;
        const name = basename(f.path).slice(0, -ext.length).replace(/[-_]+/g, ' ').trim() || 'Image';
        const { record, existing } =
          mime === 'image/svg+xml'
            ? await importFileBytes(dir, got.name, got.bytes, ctx.known, ctx.fence(), ctx.stillOpen, ctx.createdAt)
            : await importPackageImage(dir, { name, mime, ext, bytes: got.bytes }, ctx.known, ctx.fence(), ctx.createdAt);
        keep(record, existing, got.name);
        ctx.byFile.set(at, record.id);
      } catch (e) {
        failed.push({ file: f.rel, reason: reason(e) });
      }
    }
    // The fonts, as Assets adds a font file: read as the review found it, and checked for its family, weight and style.
    if (files.fonts.length) {
      const temp = await fs.mkdtemp(join(tmpdir(), 'siteorigin-fonts-'));
      try {
        for (const [i, f] of files.fonts.entries()) {
          if (!ctx.open()) return null;
          try {
            const got = await read(f, MAX_PICTURE_BYTES);
            const at = join(temp, String(i));
            await fs.mkdir(at);
            const path = join(at, got.name);
            await fs.writeFile(path, got.bytes);
            const [out] = await importAssetBatch(dir, [{ path, opts: { createdAt: ctx.createdAt } }], ctx.known, ctx.fence(), {
              parallel: 1,
              go: ctx.open
            });
            if (!out) return null;
            if ('error' in out) throw out.error;
            keep(out.record, out.existing, got.name);
          } catch (e) {
            failed.push({ file: f.rel, reason: reason(e) });
          }
        }
      } finally {
        await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    return { added, failed };
  }
}
