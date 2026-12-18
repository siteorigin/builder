/** Exporting a website and publishing it: results, progress and what has changed since. Part of `@shared/api`. */
import type { HostingProviderId } from '../hosting';
import type { ReviewPage } from '../review-edition';
import type { EditorDestination } from './editor';

/** Exports are written as a new folder or a single ZIP file. */
export type ExportFormat = 'folder' | 'zip';

/**
 * How a website export is made: `cloudflarePages` puts the check Cloudflare Pages runs in front of a Password protected
 * static website (#2619, #3101); without it, its files leave the password to the host (#2620).
 */
export interface StaticExportOptions {
  cloudflarePages?: boolean;
  /** The snapshot's designPuts as it was asked for (#5406). */
  designSeen?: number;
}

/** Which of a project's private documents an editable export is asked to carry (#2194). */
export interface ExportNotesChoice {
  brief: boolean;
  tasks: boolean;
}

/** The author's own word to send them: given for one opening (workspaceKey), and only for those the dialog named. */
export interface ExportNotesConsent extends ExportNotesChoice {
  workspaceKey: string;
}

/** One note about an export, in the order the export said it, with where to fix what it describes when it can be fixed. */
export interface ExportNote {
  message: string;
  destination?: EditorDestination;
  /**
   * A note about one thing in one place (a form on a page), in parts (#5946): the place, as the message names it first
   * ("Kontakt"), what it is ("contact form"), what is wrong ("Not connected to a form service.") and what to do about
   * it. Notes with the same words are said once over, with each place leading to its own.
   */
  place?: string;
  subject?: string;
  cause?: string;
  remedy?: string;
  /**
   * What to do, said for several forms at once, when it isn't the remedy made on each of them: a change made once for
   * the site, or each form's own. Without it, the dialog says to open each form and make the remedy.
   */
  remedySeveral?: string;
  /**
   * Said before anything else worth checking, with its warning mark, wherever the export is shown (#6865): what changes
   * who can open the website, which the author needs to know before the files go to anyone.
   */
  beforeSharing?: true;
}

/** A page of a delivered website, at its address on the website (under the base path) and with its title, and why. */
export interface ExportCheckedPage {
  route: string;
  title: string;
  /** Why it was not checked, or what it showed: lower case, with no closing full stop ("the export ran out of time to open it"). */
  detail: string;
}

/**
 * What the browser check of a delivered website left to do (#1890): the pages it could not open, which nobody has
 * yet seen start in a browser, and those a later check found showing the site's error page. Kept with the export it
 * describes, under an id of its own, so checking the pages again updates that delivery and no other.
 */
export interface ExportBrowserCheck {
  id: string;
  /** How many pages the website has to check, all told. */
  total: number;
  /** The site's public address path ('' or "/studio"): where the pages are once it is served. */
  basePath: string;
  /** Built as a Node.js server, which only starting it serves. */
  nodeServer?: boolean;
  unchecked: ExportCheckedPage[];
  failed: ExportCheckedPage[];
  /**
   * Where in `unchecked` the next check begins: just after the pages the last one had time to begin, so pages that
   * keep running out of time never keep the rest from being checked.
   */
  next?: number;
}

/** Checking a delivered website's unchecked pages again: what is left to check now, or why it could not be done. */
export type RecheckExportResult = { ok: true; check: ExportBrowserCheck; passed: number } | { ok: false; message: string };

/** A production build's failure when nothing in its output names where it was: no page, address or component (#1395). */
export const BUILD_FAILED_UNPLACED = 'The production build failed.';

/** What a website export the author called off says (#1891): it delivered nothing, and touched nothing delivered before. */
export const EXPORT_CANCELLED = 'Website export canceled. Nothing was saved, and earlier exports are unchanged.';

export interface ExportResult {
  ok: boolean;
  path?: string;
  message: string;
  warnings: string[];
  /** The warnings again, with where to fix the ones that can be fixed in the editor. Absent from older results. */
  notes?: ExportNote[];
  /**
   * What an editable project export holds and leaves out (#6865): statements said under its file, never notes to
   * review, so the result's own message stays a short verdict.
   */
  contents?: string[];
  /** An editable project with the published content only (#2140), told apart from a complete one wherever it is shown. */
  publishedOnly?: true;
  /** A failed website build: a report of everything it said, for the author to read and copy into a support request. */
  details?: string;
  revision?: number;
  previewUrl?: string;
  /**
   * A finished website's hosting guidance (how its host shows the not-found page): information for the success screen,
   * never one of the warnings, which are what the author may need to fix.
   */
  hosting?: string;
  /** A website export for Cloudflare Pages: its files carry a _worker.js that only Pages runs (#6840). */
  pagesWorker?: true;
  /** A static website export of a password protected site or pages whose files check no password (#6840). */
  passwordUnchecked?: true;
  /** The library image the export stopped for, so the author can open it in Assets. */
  assetId?: string;
  /** The page a failed website build was working on, so the author can open it to fix it. */
  pageId?: string;
  /** Where to fix what stopped a failed website build, most direct first, each offered as a button beside the result. */
  fixes?: EditorDestination[];
  /**
   * The collection layout a failed website build was working in, when it was building an entry's page or one of the
   * collection's index pages: an entry's layout shown on that entry, or the index layout. Absent for a page.
   */
  layout?: ExportLayoutTarget;
  /** A review build's base path (the site's subfolder, or ''), from the snapshot it was built from: where to serve it. */
  basePath?: string;
  /** A review build's pages, with their titles, from the snapshot it was built from: what a review edition can capture. */
  pages?: ReviewPage[];
  /** A website built as a Node.js server (shared/deploy-target.ts), exported or built for review: served by starting it. */
  nodeServer?: boolean;
  /** The author called the website export off before its files were put in place (#1891): nothing was delivered or recorded. */
  cancelled?: boolean;
  /**
   * A website export whose project has website content it left out (#1892): an edit committed while it was built, by the
   * author or a collaborator. The export delivers the snapshot `revision` stands for; exporting again includes the edit.
   */
  laterEdits?: true;
  /** A delivered website some of whose pages the browser check could not open: never one of the warnings. */
  browserCheck?: ExportBrowserCheck;
}

/** A collection layout an export failure leads to (ExportResult.layout): an entry's layout on that entry, or the index layout. */
export type ExportLayoutTarget =
  { collectionId: string; entryId: string; archive?: never } | { collectionId: string; archive: true; entryId?: never };

/**
 * Where a website export has got to (#1891): preparing the isolated copy it builds from, building it, checking the built
 * files, opening its pages in a browser (`done` of `total` finished), putting the folder or ZIP file together, and
 * saving it where it goes. It can be called off until it is saving.
 */
export type ExportStage =
  | { phase: 'prepare' }
  | { phase: 'tools' }
  | { phase: 'build' }
  | { phase: 'verify' }
  | { phase: 'browser'; done: number; total: number }
  | { phase: 'package' }
  | { phase: 'save' };

/** An `export:progress` event: a stage of the website export asked for with `id` (BuilderApi.project.exportStatic). */
export type ExportProgress = ExportStage & { id: string };

/** An export the open project made since it was opened, so the author can find and compare what they handed off. */
export interface RecentExport {
  /** The finished website, or the editable project. */
  kind: 'site' | 'source';
  format: ExportFormat;
  /** The folder or ZIP file that was written. */
  path: string;
  /** The project revision the export was made from. */
  revision: number;
  /** When the export finished (ISO 8601). */
  exportedAt: string;
  /** A website folder's loopback preview, while it runs; it stops when the project closes. */
  previewUrl?: string;
  /** What the export said about what it delivered, kept so the author can come back to it after fixing something. */
  notes?: ExportNote[];
  /** An editable project that carries the project brief or to-do list, at its author's word (#2194). */
  privateNotes?: true;
  /** An editable project with the published content only (#2140): a handoff, not the complete project. */
  publishedOnly?: true;
  /** A website that sends forms through Netlify Forms, which its preview cannot deliver (#1875). */
  netlifyForms?: boolean;
  /** Website content edited while it was built is missing from it (#1892, ExportResult.laterEdits). */
  laterEdits?: true;
  /** What the browser check left to do on this website, as ExportResult's, updated as its pages are checked again. */
  browserCheck?: ExportBrowserCheck;
  /** A website exported as a Node.js server, started where it is published, not uploaded as it is (#6865). */
  server?: true;
  /** A website with the holding page alone (Coming soon or Maintenance), not the site's pages (#6865). */
  holding?: true;
  /** The starter's sample contact details its website shows, which the author hadn't kept on purpose (#6865). */
  sampleContacts?: string[];
  /**
   * The website it holds, as a digest (websiteSum in main): an export whose digest is no longer the website's has
   * changes since it was made (ProjectSnapshot.outdatedExports).
   */
  sum?: string;
}

/**
 * A part of the website shared by its pages: its header, footer, settings, styles, library, or a component or
 * collection's own settings; or one of the project's own API endpoints, by route (#3052); or an old address something
 * on the website (`name`, as a sentence has it) has taken over from the redirect kept there (#6014).
 */
export type UnexportedSharedPart =
  | { kind: 'header' | 'footer' | 'site' | 'styles' | 'media' }
  | { kind: 'component' | 'collection'; id: string; name: string }
  | { kind: 'endpoint'; route: string; added?: true; removed?: true }
  | { kind: 'address'; route: string; name: string };

/** The project's bound publishing target and how the project stands against its last publish there (#2649). */
export interface PublishStatus extends PublishedSince {
  /** Up to date, changes since the last publish (or one that may not have arrived), or nothing published to it yet. */
  state: 'live' | 'changes' | 'never';
  by: 'host' | 'git';
  /** The host as the editor names it, or `Git`. */
  host: string;
  /** Where, in short: the site's address, or the repository's. */
  site: string;
  /** The whole address; before a host's first publish, the name of its site. */
  address: string;
  /** The Git branch it goes to. */
  branch?: string;
  /**
   * The host the project publishes to, whichever target this status speaks of (#2650): Publish changes publishes there,
   * and only while that binding is still the one bound. With its own state and last publish there (#2898), which a Git
   * repository published to since leaves as they were.
   */
  hostTarget?: {
    bindingId: string;
    host: string;
    site: string;
    /** Its whole address, once published there. */
    url?: string;
    provider: HostingProviderId;
    state: 'live' | 'changes' | 'never';
    publishedAt?: string;
    checkFailed?: string;
    /**
     * The entries the site there doesn't have as they are now, by ID: new to it, changed since, or removed from it (a
     * draft again, or deleted). Every other published entry is live as it is. Absent while that can't be known (no
     * record of what was delivered there, or a later delivery it doesn't describe).
     */
    entries?: Record<string, 'new' | 'changed' | 'removed'>;
    /**
     * The preview kept for this target (#3882, #6991): its own address at the host, to share, and when the host made it.
     * Not the live site, which it leaves as it is; there before the first publish live too. `state`: whether the website
     * has changed since the deployment `deployId` was built (#6977), `unknown` while that can't be compared. `same` is no
     * promise that it would build the same, which only publishing the preview live checks.
     */
    preview?: { url: string; createdAt: string; deployId?: string; state?: 'same' | 'changes' | 'unknown' };
  } & PublishedSince;
  /** When it was last published there (ISO 8601): absent before the first. */
  publishedAt?: string;
  /**
   * What the check at the host found after the last publish there, when it didn't pass (smoke.ts): the site is live,
   * but didn't answer as it should. Said until the next publish there, edits saved since or not.
   */
  checkFailed?: string;
  /**
   * The saved version holding what the project's publish target has now (#4216): the host's, or the Git repository's
   * while no host is bound, with where that is. Absent while that isn't known: nothing published there with a version
   * listed, a publish since that was never heard to finish, or a delivery there the record doesn't describe.
   */
  liveVersion?: { id: string; by: 'host' | 'git'; site: string };
  /**
   * The project's named destinations (#4559), in the order they are kept, each with its own state, address and last
   * publish there: what Production's state says is never theirs, nor theirs Production's.
   */
  destinations?: PublishDestinationStatus[];
}

/**
 * How the project stands against its last publish to a target, as the toolbar's Edits waiting and History say it
 * (#5310). Each part is absent while it can't be known: nothing published there yet, or a later delivery there that the
 * record doesn't describe, or one never heard to finish.
 */
export interface PublishedSince {
  /** What changed in the website since that publish. Absent when nothing has. */
  changes?: PublishedChanges;
  /**
   * The change History stood at when what was published was taken (its newest applied change, by ID and revision), or
   * null when no change was applied then: History marks it, whatever has been undone or redone since.
   */
  history?: { id: string; revision: number } | null;
}

/** What changed in the website since its last publish to a target (#5310): its parts, and its hand-written files. */
export interface PublishedChanges extends WebsiteChanges {
  /** The website's own files written by hand (its code) changed too. */
  authored?: true;
}

/**
 * What changed in a website between two of its prints: its published pages and entries, by title as they read now (or
 * as they did, once gone from the website), and the parts their pages share. Drafts, the brief and the to-do list are
 * never in it.
 */
export interface WebsiteChanges {
  pages: Array<{ id: string; title: string; added?: true; removed?: true }>;
  entries: Array<{ id: string; title: string; collectionId: string; added?: true; removed?: true }>;
  shared: UnexportedSharedPart[];
  /** The delivery compared with served only the holding page (Coming soon or Maintenance), so visitors had no page or post of it (#6976). */
  wasHeld?: true;
}

/** A named destination's state (#4559), as the toolbar's Publish menu lists it after Production. */
export interface PublishDestinationStatus {
  id: string;
  name: string;
  /** The host as the editor names it. */
  host: string;
  /** Where, in short: the address it is served at once published there, else the name of its target. */
  site: string;
  state: 'live' | 'changes' | 'never';
  /** Its whole address, once published there. */
  url?: string;
  /** When it was last published there (ISO 8601): absent before the first. */
  publishedAt?: string;
}

/**
 * What changed in the website since it was last exported from this computer (#2137): the published pages and entries,
 * by title as they read now (or as they did, once gone from the website), and the parts their pages share. Drafts, the
 * brief and the to-do list are never in it.
 */
export interface UnexportedChanges extends WebsiteChanges {
  /** The last website export: when it finished (ISO 8601), the folder or ZIP file it wrote, and which. */
  exportedAt: string;
  path: string;
  format: ExportFormat;
}
