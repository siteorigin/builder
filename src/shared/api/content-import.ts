/** Importing records, content and whole sites into a project. Part of `@shared/api`. */
import type { ApplyResult } from '../ops';
import type { RecordTable } from '../record-table';
import type { PostImportPreview } from './post-import';

/** A file of records read for a collection's import (see reviewContentImport), or why it could not be. */
export type RecordFileResult = { ok: true; table: RecordTable } | { ok: false; message?: string };

/**
 * A collection's import whose records give pictures by their web addresses (#5394), as the review planned it: planned
 * again in the main process against revision `expectedRevision`, its pictures downloaded, then landed with them as one
 * change, or not at all.
 */
export interface RecordImportRequest {
  opening: string;
  /** The editor's name for it, which cancelRecordImport calls it off by. */
  requestId: string;
  collectionId: string;
  table: RecordTable;
  /** Each column's target (RecordTarget), by its place in the file; null leaves it out. */
  mapping: Array<string | null>;
  existing: 'skip' | 'update';
  newStatus: 'draft' | 'published';
  /** Whether a Webflow export's items are matched to the entries they were imported as by their IDs (#6271). */
  matchItems: boolean;
  expectedRevision: number;
  label: string;
}

/** What stops an import with pictures (#5394): said as the review says a record's problem, with the column it marks. */
export interface RecordImportProblem {
  message: string;
  column?: number;
}

/** An import with pictures landed, with what it made and updated; or what stopped it (`message` alone: said in a notice). */
export type RecordImportResult =
  | (ApplyResult & { ok: true; workspaceKey: string; creates: number; published: number; updates: number; pictures: number })
  | { ok: false; message?: string; problems?: RecordImportProblem[] };

/**
 * Where Import was opened (#3695), which only suggests where what it reads goes: collection `collectionId` (null: the
 * project's blog, importBlogId #4200: Posts, made by the import when the project has no collection of articles to take
 * them), from Content, or the site's pages from Pages' options, whose WordPress export's posts go into the blog too.
 */
/**
 * A file Import reads as a WordPress site, given to Welcome to start a new project from (#3698): its path, its name, and
 * the site's own name when the file says it (suggested for the project).
 */
export interface WordPressStart {
  path: string;
  file: string;
  siteName: string | null;
}

/**
 * A folder Import reads as a plain static website, given to Welcome to start a new project from (#4562): its path, its
 * name, and the site's own name when its home page's title says it (suggested for the project).
 */
export interface WebsiteStart {
  path: string;
  folder: string;
  siteName: string | null;
}

/**
 * A site found inside a folder that is neither a project nor a website itself (#4563): a SiteOrigin Studio project to
 * open, or a plain static website to start a new project from (#4562), with the name it is shown by.
 */
export interface DiscoveredSite {
  kind: 'project' | 'website';
  dir: string;
  name: string;
}

/**
 * The sites a dropped or handed-off folder holds a level or more down (#4563), and whether only part of the folder was
 * looked through (a limit on how deep, how many folders or how long was reached, or a folder could not be read).
 */
export interface SiteDiscovery {
  folder: string;
  found: DiscoveredSite[];
  partial: boolean;
}

export interface ContentImportTarget {
  collectionId: string | null;
  pages?: boolean;
}

/**
 * What a file or folder is given to Import by: its path (dropped), or the chooser for one; or a published web page's
 * address (#5395), which Import in Pages' options fetches and reads as one new draft page.
 */
export type ContentImportSource = { path: string } | { choose: 'file' | 'folder' } | { url: string };

/** The longest web page address Import fetches (#5395). */
export const MAX_IMPORT_URL = 2048;

/**
 * A site of the WordPress network a backup holds (#3710), as Import offers it to choose: its blog ID, its name and its
 * address as the site gives them (either empty when it names none), and whether it is the network's main site.
 */
export interface ImportSite {
  id: string;
  name: string;
  address: string;
  main?: true;
}

/**
 * A backup or database dump (#4438) of a whole WordPress network that Import read (#3710): the file's name (`source`)
 * and its sites, one of which the author chooses (chooseImportSite) to review as a backup of that site alone. `id` names the choice, which
 * holds until a site's review takes its place, it is cancelled (cancelPostImport), or another import begins.
 */
export interface ImportSiteChoice {
  id: string;
  source: string;
  sites: ImportSite[];
  /** The file is a database dump of the whole network (#4438) rather than a backup of it. */
  dump?: true;
}

/**
 * A backup Import was given that is protected by a password (#3709), asked for before anything else of it is read:
 * unlockBackup(`id`) reads it with the one the author gives, forgetBackupPassword(`id`) lets it go. Every backup with a
 * password is asked about the same way, whatever plugin made it.
 */
export interface BackupPasswordAsk {
  id: string;
  /** The backup's file name, as the prompt names it. */
  name: string;
  /** The password last given isn't the backup's: the author may try again. */
  wrong: boolean;
}

/**
 * What Import made of a file or folder: a review of its posts and pages, a file of records for collection
 * `collectionId` to map and review, a backup of a WordPress network whose site is chosen first (#3710), a backup whose
 * password is asked for first (`password`, #3709), or why it can't be imported. Neither: the chooser was closed.
 */
export type ContentImportResult =
  | { ok: true; kind: 'posts'; preview: PostImportPreview }
  | { ok: true; kind: 'records'; collectionId: string; table: RecordTable }
  | { ok: true; kind: 'sites'; choice: ImportSiteChoice }
  | { ok: false; message?: string; password?: BackupPasswordAsk; elsewhere?: ImportElsewhere; offers?: ImportOffer[] };

/** Another way to bring in what Import was given, here (#5458): a website's folder or ZIP file, or a page's address. */
export type ImportOffer = 'folder' | 'zip';

/**
 * Where what Import read is imported instead, said with its message (#5458): the whole site (a website's pages, a single
 * web page's site) or a collection of records. With `path`, what was read, which Import there reads again as it opens.
 */
export interface ImportElsewhere {
  to: 'site' | 'records';
  path?: string;
}

/** A collection saved as a spreadsheet (see exportCollectionCsv): where, and how many entries it holds. */
export interface CollectionCsvResult {
  ok: boolean;
  path?: string;
  entries?: number;
  /** What the entries hold that the file doesn't, absent when it holds everything (#6274). */
  leftOut?: SheetOmission[];
  message?: string;
}

/** A field or detail a collection's spreadsheet leaves out, and how much of it the entries hold (`entry`: how many have some). */
export interface SheetOmission {
  label: string;
  unit: 'picture' | 'photo' | 'recording' | 'entry';
  count: number;
}

/** What an import of files into Assets did (importAssets). */
export interface ImportAssetsResult {
  ok: boolean;
  /** The records the files are, each once: new ones, and ones already in the library that a file matched. */
  assetIds: string[];
  /**
   * Each file that arrived, by the path it was given as, and the record it is (#5389): a file that matched one already
   * in the library names that one. A file that could not be added is not here.
   */
  files?: Array<{ path: string; assetId: string }>;
  /** Fonts already in the library whose missing file the import put back (#1425). */
  restoredAssetIds?: string[];
  message?: string;
  note?: string;
}

export interface ImportChoices {
  /** The opening of the project the files were reviewed in (its snapshot's workspaceKey); any other refuses the import. */
  opening: string;
  /** The reviewed photos (convert or offer), with the fingerprint of what the review saw: one that has changed since is skipped. */
  files: Array<{ path: string; fingerprint: string; webCopy: boolean }>;
  /**
   * The image is the author's answer to question `questionId` of AI request `runId` (#1968): it is added while that
   * request waits on that question, beside it as an edit saved while it asks is (#1281), and refused once it no longer does.
   */
  answering?: { runId: string; questionId: string };
  /** The View as preview the files are added in (#5206): their History step says so, as the preview's edits' do. */
  preview?: string;
}
