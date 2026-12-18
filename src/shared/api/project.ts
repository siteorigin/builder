/** The open project's snapshot, saving, creating and opening one, and trust. Part of `@shared/api`. */
import type { BackupStatus } from '../backup';
import type { ChatScreenshot } from '../chat-screenshots';
import type { CommentPinsState } from '../comment-pins';
import type { ExportedForms, FirstStepsRecord } from '../first-steps-record';
import type { KeptPageInfo } from '../kept-page';
import type { PerformanceStatus } from '../performance';
import type { PersonalizeRecord } from '../personalize';
import type { PreviewStartMark } from '../preview-start';
import type { StartupBrief } from '../startup-brief';
import type { AltReview, ElementRef, ProjectState } from '../types';
import type { ChatDraftTarget, ChatMode, ChatTextFile } from './chat';
import type { Diagnostic, MissingAssetFiles } from './diagnostics';
import type { HistoryInfo, UnversionedWork, VersionsInfo } from './history';
import type { ThemeUpdates } from './outside';
import type { PublishStatus, RecentExport, UnexportedChanges } from './publishing';
import type { SourceSyncStatus } from './sources';

export type RuntimeState =
  | { state: 'idle' }
  | { state: 'preparing'; message: string }
  /**
   * `attempt` numbers a start its process speaks for (Restart names it, so a click never ends a newer one); `steps`,
   * the steps it has begun, the last one under way (#3264). Neither is there while no process speaks for it yet.
   */
  | { state: 'starting'; attempt?: number; steps?: PreviewStartMark[] }
  | { state: 'ready'; url: string }
  | { state: 'error'; message: string; detail?: string }
  /** No preview can run for this project here (a newer format); nothing to retry. */
  | { state: 'unavailable'; message: string };

/**
 * A copy of one version of a file in conflict, saved when the author chose the other version in Project health, so
 * the version that was not used can still be found, read and taken back. Or of a document missing from the folder that
 * only a record a sync brought back names (SavedDocuments.came).
 */
export interface SavedCopy {
  id: string;
  /** The project file it is a copy of. */
  path: string;
  /** canonical: a project document; generated: a file SiteOrigin Studio makes from the pages. */
  kind: 'canonical' | 'generated';
  /**
   * external: the file as it was edited outside the app; builder: SiteOrigin Studio's version; attempted: the version
   * an AI request tried to save before it was rolled back around the external edit.
   */
  side: 'external' | 'builder' | 'attempted';
  /** When it was saved, in milliseconds since 1970. */
  savedAt: number;
  /** Where the copy is, relative to the project folder. */
  file: string;
  /** The version had no file (an AI request that removed it): nothing was written to `file`. */
  removed?: boolean;
}

/**
 * A cloud drive's conflict copy of a project document found beside it (#3836): `home (conflicted copy).json`,
 * `home-LAPTOP.json`, `home 2.json`. The project opens with the original; the copy stays where it is until the author
 * compares the two and chooses which to keep.
 */
export interface CloudCopy {
  /** The copy, relative to the project folder: a folder for a component or a collection, a file for anything else. */
  path: string;
  /** The project document (a folder, for a component or a collection) it is a copy of. */
  original: string;
  /** `document`: one of the project's single documents (its site settings, its brief), told by `original`. */
  kind: 'page' | 'entry' | 'component' | 'collection' | 'document';
  /** The original is not there (removed since the drive made the copy): keeping the copy puts it back. */
  originalMissing?: true;
}

/** A version of a file as text to show, or why it is not shown as text. */
export type FileText =
  | { state: 'text'; text: string }
  | { state: 'missing' }
  /** `size`: its bytes, where the reader knows them, so a file not shown as text can still say how it differs. */
  | { state: 'binary'; size?: number }
  | { state: 'too-large'; size?: number }
  | { state: 'unreadable' };

/**
 * How a file conflict is settled: the file on disk kept, SiteOrigin Studio's version restored, a design's file made code, a
 * deleted code component's component removed, or (a project document) the two versions merged difference by
 * difference (#4624).
 */
export type ConflictChoice = 'keep' | 'restore' | 'convert' | 'remove' | 'merge';

/**
 * A live session's copy editor's way into the host's project (#1318): the project stays read-only to it but for the
 * words of the text on its pages and the copy and pictures of the components placed there that the host lets a copy
 * editor change. The host checks every edit again (engine/copy-editor.ts).
 */
export interface CopyOnlyGrant {
  /** By design, the properties of a placed component a copy editor may change (engine/copy-editor.ts copyEditableProps). */
  props: Record<string, string[]>;
  /** Editing is paused for now (the host reconnecting, its AI making changes): the read-only reason says why. */
  paused: boolean;
}

/** Which conversation's design the site holds (ProjectSnapshot.canvasBranch, #5398). */
export interface CanvasBranch {
  /** The conversation whose branch the site's saves go to: a branch's design is applied onto it (#5177). */
  conversationId: string;
  /**
   * Whether the site is known to be that conversation's design. Not while it holds what no branch's design is (changed
   * outside the app since the project last saw it), or a design its own couldn't be read in place of: the site is then
   * no branch's to show as on the canvas, though its saves still go to that conversation.
   */
  known: boolean;
}

export interface ProjectSnapshot {
  dir: string;
  /** The running preview shows the shop as visitors see it without a store (#6474, shared/shop-view.ts); else samples. */
  shopView?: 'visitors';
  state: ProjectState;
  revision: number;
  history: HistoryInfo;
  diagnostics: Diagnostic[];
  runtime: RuntimeState;
  recoveryNotes: string[];
  aiBusy: boolean;
  /** The AI request being worked on, while `aiBusy`. */
  aiRunId?: string | null;
  /**
   * Whose design the site holds (#5170), which is not always the conversation the chat has open (#5398): an open that
   * can't put its design there (a request at work in another, Content mode) leaves the site to the one before, and Undo
   * of a switch gives it back. Null while none holds it; absent for a live session's guest.
   */
  canvasBranch?: CanvasBranch | null;
  assetUsage: Record<string, number>;
  /** Library images whose files are missing from the project folder, as last checked. */
  missingAssets: MissingAssetFiles[];
  /**
   * Files changed outside the app. canonical: a project document (keep or restore); generated: a derived file (restore,
   * or, for a design's own file, `convert` into a code component in the design's place).
   */
  conflicts: Array<{
    path: string;
    reason: string;
    kind: 'canonical' | 'generated';
    builderMissing?: boolean;
    /** The file was deleted outside the app: keeping the file on disk keeps it deleted. */
    diskMissing?: boolean;
    aiRun?: boolean;
    convert?: { definitionId: string };
    deletedCode?: { definitionId: string };
  }>;
  /** Copies of the versions the author chose against when settling conflicts, newest first. */
  savedCopies?: SavedCopy[];
  /** The folders repairs of this project kept its files in (#6383), the newest repair first. */
  repairFolders?: RepairFolder[];
  /** The cloud drives' conflict copies found beside the project's documents (#3836), for the author to settle. */
  cloudCopies?: CloudCopy[];
  /**
   * Route modules of pages served as plain HTML that the project's files on disk keep out (its own route files, or
   * generated code edited outside the app), so those pages load their scripts (see generator/static-pages.ts).
   */
  keptPageModules?: string[];
  /**
   * Set when the project is open for inspection only (a newer format, or another app is editing it), or open to a live
   * session's copy editor, who changes only its words and pictures (`copyOnly`).
   */
  readOnly?: {
    reason: string;
    canUnlock: boolean;
    copyOnly?: CopyOnlyGrant;
    /** Its theme is not installed here (#4993): `project.missingTheme` says what can be downloaded for it. */
    themeMissing?: true;
  } | null;
  /** Installed theme components with a newer version in the theme. */
  themeUpdates?: ThemeUpdates;
  localState: LocalWorkspaceState;
  /** Names this opening of the project; workspace saves carry it, so one meant for another opening is dropped. */
  workspaceKey: string;
  /** What this opening of the project exported, newest first. */
  recentExports: RecentExport[];
  /**
   * Whether the project has a copy off this computer, and its automatic backups (#5514): this computer's own, never a
   * live session guest's. Absent until it is known.
   */
  backup?: BackupStatus;
  /** How each external source's last syncs in the editor went (#1859), by source ID: kept on this computer, never in the project. */
  sourceSyncStatus?: Record<string, SourceSyncStatus>;
  /**
   * What a visitor of the website would get that its last export from this computer left out (#2137), with when and
   * where that export went. Absent before the website's first export; null while nothing has changed since.
   */
  unexported?: UnexportedChanges | null;
  /**
   * The Recent exports, by path and time ("<path>\n<exportedAt>"), whose website is no longer the one the project
   * builds now (#6865): each holds the website as it was, of either kind, whatever was exported after it.
   */
  outdatedExports?: string[];
  /** That last website export delivered the holding page alone (Coming soon or Maintenance), so no post is in it (#5709). */
  heldExport?: true;
  /**
   * Where the forms in that last website export send, by goal, of those that can (#6859): Get started asks for another export before a test
   * of one the files don't have as it is now. Absent before the website's first export.
   */
  exportedForms?: ExportedForms;
  /**
   * Whether the live site is up to date with the project, and when and where it was last published (#2649): of the host
   * and the Git repository the project is bound to. Null with neither; absent while not yet read, or open read-only.
   */
  publishStatus?: PublishStatus | null;
  /** What the last website export measured of each page's first visit (#1488), and whether the project changed since. */
  performance?: PerformanceStatus | null;
  /** Named versions of the site saved in this project. */
  versions?: VersionsInfo;
  /**
   * The saved versions the site matches as it is now (#4216): those whose review would find nothing to restore, by ID.
   * Empty when none does; absent while that is still being worked out for the site as it is now.
   */
  matchingVersions?: string[];
  /**
   * Work no saved version holds yet (#4621), for the toolbar's reminder to save a version. Null while the site matches a
   * saved version, and in a project open read-only or whose versions can't be read.
   */
  unversioned?: UnversionedWork | null;
  /** A save that failed, until a later one succeeds (or, when unfinished, until the project is reopened). */
  saveFailure?: SaveFailure | null;
  /**
   * The picture of the first page kept from the project's last opening, which this opening may show while its preview
   * starts (#1766): only when it was made from the files the project holds now. The editor has its bytes from
   * `projects.keptPicture`, by this token.
   */
  keptPage?: KeptPageInfo;
  /**
   * A new project's first page as its starter made it, which this opening may show while the website tools are set up
   * and the preview starts (#3832): its page and address. The editor asks for its picture at the frame it shows it in
   * (`project.starterPicture`). Gone once the project is not as it was made, or the picture has done its part.
   */
  starterPage?: { pageId: string; route: string };
  /**
   * The AI conversation whose design the site holds now (#5406), as the project's History has it (#5168): what is
   * edited, published and exported is that conversation's branch. Absent when none does, or whose it is isn't known.
   */
  designOwner?: string;
  /** Set when the site holds a design no conversation is known to have (a switch that couldn't read its design, say). */
  designUnknown?: true;
  /**
   * How many times another conversation's design has been put on the site (#5406). An export or a publish sends the
   * count it was asked for on as `designSeen`, and stops if another design landed before the project is captured.
   */
  designPuts?: number;
}

/**
 * A save that did not reach the disk. `failed`: nothing of it was written, so the project is as it was before it and
 * the next save that succeeds clears this. `unfinished`: part of it may have been written, so nothing more is saved
 * until Retry in Project health (#3840), or closing and reopening the project, finishes it.
 */
export interface SaveFailure {
  /**
   * `failed`: nothing of the save was written. `unfinished`: it stopped part way, and Retry or a reopen finishes it.
   * `partial`: recovery set aside a save that could not be finished after part of it may have reached the files
   * (#6425), until the author has checked them (`project.settlePartialSave`).
   */
  kind: 'failed' | 'unfinished' | 'partial';
  /** The change that was being saved, as history names it, when known. */
  label?: string;
  /** What went wrong, in the system's words. */
  message: string;
  /** For an unfinished save: why the last Retry of it did not finish it, in plain words, until one does. */
  retryError?: string;
}

/**
 * What became of Retry on a save that did not finish (#3840). `finished`: the journal of the save that stopped was
 * finished, so what it saved is in the project now (or held in Project health, where a file changed outside the app
 * meanwhile); otherwise there was none to finish (or it could not be read and was set aside), and an edit it held is made
 * again. `notes`: what finishing it found to tell, as reopening the project tells of it.
 */
export type RetrySaveResult = { ok: true; finished: boolean; notes: string[] } | { ok: false; message: string };

/**
 * What becomes, if the author leaves without it, of a save that stopped with its journal on disk (#6489). `none`: that
 * journal is not there, so reopening finishes nothing of it. `kept`: part of it may already be in the files, or it
 * finishes an AI request, so reopening the project finishes it. `discardable`: nothing of it reached the files, so it can
 * be let go of. `discarded`: let go of, and reopening finishes nothing of it.
 */
export type UnfinishedSaveFate = { ok: true; fate: 'none' | 'kept' | 'discardable' | 'discarded' } | { ok: false; message: string };

/** The largest draft kept (its data as JSON, in UTF-8 bytes): room for the longest text a commit takes, as rich text. */
export const KEPT_DRAFT_BYTES = 2 * 1024 * 1024;

/**
 * Text typed in the editor and not yet in its project, as this computer keeps it (#3839): `kind` says what it is for and
 * `data` is that kind's own record. `seq` orders versions of one draft: an older one never replaces a newer one.
 */
export interface KeptDraft {
  id: string;
  kind: string;
  seq: number;
  /** When it was kept (ms since the epoch). */
  at: number;
  data: unknown;
}

export interface LocalWorkspaceState {
  pageId?: string;
  viewport?: number;
  zoom?: number | 'fit';
  leftTab?: string;
  rightTab?: string;
  /**
   * The widths the sidebar and the right side were last given; a small window draws them narrower. The right side has one
   * width, whichever of the AI, the Inspector and Site styles shows (#3021).
   */
  leftWidth?: number;
  rightWidth?: number;
  /** Whether the AI column was showing (#2895). */
  aiOpen?: boolean;
  /** Unsent AI messages, keyed by the conversation they were written in. */
  chatDrafts?: Record<string, string>;
  /** What each unsent message may do, even after another conversation switches between Ask and Edit. */
  chatDraftSettings?: Record<string, { mode: ChatMode; pageOnly?: true; target?: ChatDraftTarget }>;
  /** Library images attached to those unsent messages, by asset ID, keyed the same way. */
  chatImages?: Record<string, string[]>;
  /** Text files attached to those unsent messages (#1925), keyed the same way: kept whole, since nothing else holds them. */
  chatTextFiles?: Record<string, ChatTextFile[]>;
  /** Canvas screenshots attached to those unsent messages (#4538), keyed the same way; their pictures are in the chat folder. */
  chatScreenshots?: Record<string, ChatScreenshot[]>;
  /** The comment pins dropped on the canvas and not yet sent (#4547), with the number the next takes; their crops are in the chat folder. */
  commentPins?: CommentPinsState;
  /** The AI conversations in which the author allowed the whole site, by ID (#1412): they keep it when reopened. */
  chatSiteGrants?: Record<string, true>;
  /** The AI conversation that was open, shown again (with its draft) when the project reopens. */
  chatConversation?: string;
  /** Whether the next AI message was set to be a read-only question, so an unsent question stays one. */
  chatMode?: 'edit' | 'ask';
  /** The starter's sample contact details the author chose to keep, which the export no longer reviews. */
  keptSamples?: string[];
  /**
   * The Public URL the author chose to keep while the site is published at another address (#2641), with that address:
   * either changing asks again. Null once the choice is reviewed again.
   */
  keptPublicUrl?: { url: string; live: string } | null;
  /**
   * The sample content Project health names that the author chose to keep as it is, each at its own place with its own
   * value (pipeline/sample-content.ts, keptSampleKey).
   */
  keptSampleContent?: string[];
  /** What the Component showcase placed to show its designs' defaults and photos, which Project health never names. */
  sampleFixtures?: string[];
  /** The element last selected on each page, by page ID, so a page opened again resumes there (lib/page-place). */
  pagePlaces?: Record<string, ElementRef>;
  /** A new Business site's Get started list (shared/first-steps): what the starter made, and how far the author is. */
  firstSteps?: FirstStepsRecord;
  /** The new starter's Personalize with AI card (#4996): whether it is closed for good, and the answers kept for a retry. */
  personalize?: PersonalizeRecord;
  /**
   * What the author told the startup chat on Welcome about the site (#5341), kept for a project made from one of its
   * recommendations until the author's first request to the assistant takes it, or the author removes it. Only main
   * writes it: a save from the editor never carries it.
   */
  startupBrief?: StartupBrief;
  /** The image replacements whose alt text checks the author has not finished (Assets), oldest first (#1864). */
  altReviews?: SavedAltReview[];
  /**
   * Pictures chosen in an image field that kept the old picture's description, not yet checked, by field (#6482): the
   * Inspector asks again when the project reopens (renderer lib/carried-alts).
   */
  carriedAlts?: Array<{ field: string; assetId: string; alt: string }>;
}

/**
 * An image replacement whose uses kept alt text written for the old picture, or none, for the author to check in
 * Assets (renderer lib/alt-review). Kept until Done, or until every use has been dealt with.
 */
export interface SavedAltReview {
  /** The replacement's History step: undone, its check is hidden; redone, listed again. */
  entryId: string;
  /** The image replaced, and the one shown in its place: the same image when Locate file gave it a new picture. */
  assetId: string;
  withId: string;
  /** The uses to check, with the alt text each was left with. */
  review: AltReview[];
  /**
   * For Locate file, the picture it gave the image (its hash): the check is of that picture, so it is hidden while
   * another one is the image's file (a later Locate file, or this one undone).
   */
  picture?: string;
}

/**
 * A theme that can't make a starting point (#5142), and the installed releases it was checked under (`releasesKey`,
 * catalogue/index.ts): any change to them, a rebuild under the same version included, has it asked afresh.
 */
export interface StarterRefusal {
  themeId: string;
  releases: string;
}

export interface CreateProjectOptions {
  name: string;
  parentDir: string;
  /**
   * The folder made for it in `parentDir`, when it isn't the one `name` gives: a redesigned copy keeps the site's name
   * and goes in a folder of its own beside the original (projects.suggestRedesignFolder, #5929).
   */
  folder?: string;
  /** One of the theme's site kits by ID, `blank`, or the dev-only `showcase` (catalogue/starters.ts startersFor). */
  starter: string;
  sampleImages: boolean;
  /** The theme the site starts with; without one, the default theme. Themes of one family can be swapped in Site styles; any other is a redesign. */
  themeId?: string;
  /** One of the theme's style variations, over the kit's own; null: none. */
  variation?: string | null;
  /**
   * A redesign of the open project (engine/redesign.ts): the new site, made from `starter` on `themeId`, takes the open
   * project's site details, collections and entries, and library files. The open project is left as it is.
   */
  redesign?: boolean;
  /**
   * The opening a redesign was asked for in (its snapshot's workspaceKey, #4991): when another project, or another
   * opening of it, is open by the time the creation starts (a theme downloaded first takes a while), nothing is made.
   */
  redesignOpening?: string;
  /** Names this attempt in its progress events, so a dialog follows only its own (another may still be running). */
  attempt?: string;
  /**
   * The folder or file the project starts from (a WordPress site's, or a website's folder, #4562): only read, so the
   * project is never made inside it.
   */
  source?: string;
  /**
   * Made to start from the WordPress site at this path on Welcome (#3698): when that site then can't be read, the project
   * may be deleted again (projects.discardWordPressStart, #4106), if this attempt made its folder.
   */
  wordpressStart?: string;
  /**
   * What the author told the startup chat about the site (#5341), for a project made from one of its recommendations
   * (a site kit, never a redesign or a site started from elsewhere): kept in the new project's workspace state.
   */
  startupBrief?: StartupBrief;
}

/** A copy of the open project, made in `parentDir` in a folder named after `name` (#176). */
export interface DuplicateProjectOptions {
  /**
   * The copy's own name, shown in Recent projects and the toolbar. An exact copy keeps the site's visitor-facing name;
   * a fresh site takes this one.
   */
  name: string;
  parentDir: string;
  /** The snapshot's workspaceKey of the opening Duplicate was chosen in: any other opening refuses it. */
  opening: string;
  /**
   * `copy`: an exact working copy of the site, brief and to-do list included. `fresh`: a new site from this one's
   * structure and styles, with none of its client's details (#2133, engine/fresh-site.ts).
   */
  mode: 'copy' | 'fresh';
}

/**
 * Where a refused Duplicate belongs in its dialog: beside the name (none given, too long, or a folder by that name
 * already there, which another name or folder answers), beside the folder (one that cannot be used, which only
 * another folder answers), or for the whole form.
 */
/**
 * The copy the app holds for the editor's Paste (#3467; main/app-clipboard.ts): the latest Copy, of either kind. Each
 * names the project it was copied in by its folder and its manifest's projectId, together: reopening the project keeps
 * both, Duplicate gives the copy a new projectId, and a copy of the folder made outside the app has another folder.
 * `element`: sections or elements copied from a page; the project that took them holds their content, for that
 * opening only. `component`: a component's design, by its definition ID, pasted as a fresh placement of that same
 * definition; `theme` is set for one installed from a theme (owner 'theme'), with where it came from: the theme's
 * name, and the version the project had and its definitionHash, which a Paste into another project using that theme
 * compares with the version it places there (#3480). One of the project's own is captured as it was copied, with what it places, its styles and its pictures, which the app
 * keeps for a Paste into another project (#3475): `id` names that capture, `role` how Insert places it there, and
 * `origin` where the component first came from (engine/component-package originOf), which a component it lands as there
 * shares. `stays` says why one can't go into another project, when it can't. `inline`: everything it renders is inline,
 * so a Paste into another project puts it inside a selected paragraph or span container, as any other goes beside one.
 */
export type HeldCopy =
  | { kind: 'element'; dir: string; projectId: string }
  | {
      kind: 'component';
      id: string;
      dir: string;
      projectId: string;
      definitionId: string;
      label: string;
      role: 'section' | 'element';
      inline?: true;
      origin?: string;
      stays?: string;
      theme?: ThemeOrigin;
    };

export type ComponentCopy = Extract<HeldCopy, { kind: 'component' }>;

/**
 * A section copied in Webflow's Designer on the system clipboard (#5387), or an HTML snippet copied as text (`kind:
 * 'html'`, #5512), as main reads it for the editor's ⌘V: its payload, or null when there is none or it is too large to
 * paste (`tooLarge`); and its stamp, the same for the same payload left on the clipboard (null when there is none,
 * WEBFLOW_UNREAD when the clipboard couldn't be read), which tells a copy made after a Copy in the editor from the one
 * already there.
 */
export interface WebflowClipboard {
  text: string | null;
  tooLarge?: true;
  kind?: 'html';
  stamp: string | null;
}

/** The theme a copied theme component comes with (#3480): the pack and component, and the version copied. */
export interface ThemeOrigin {
  packId: string;
  /** The theme's name, as the author knows it. */
  packName: string;
  componentId: string;
  /** The theme's version the copied project had the component from. */
  version: string;
  /** definitionHash of the component as the copied project had it. */
  hash: string;
}

export type DuplicateProjectResult =
  { ok: true; dir: string; name: string } | { ok: false; field: 'name' | 'location' | 'form'; message: string };

/**
 * A project to ask about before its website tools run, and why it is asked: SiteOrigin Studio has never trusted it in this folder
 * (`new`), trusted it here before its setup files changed (`changed`), or has just unpacked it from a ZIP file into a
 * new folder (`unpacked`).
 */
/**
 * What a project asked about holds (#2406), read before it is trusted (main/project/trust-summary.ts): its page
 * documents, and the code of its own it brings. Each is null when it could not be read, never a guess.
 */
export interface ProjectTrustSummary {
  pages: number | null;
  /** Code components the project owns (a theme's own are not counted). */
  codeComponents: number | null;
  /** API endpoints: +server.js or +server.ts files under src/routes. */
  endpoints: number | null;
  /** External sources with a converter of their own. */
  converters: number | null;
  /** The site's own <head> markup: none, markup without scripts, or scripts. */
  headCode: 'none' | 'markup' | 'scripts' | null;
  /** npm packages beyond the website's own tools. */
  packages: number | null;
}

/** A project to trust before it opens: `summary` says what it holds, when it could be read. */
export type TrustRequest = {
  dir: string;
  name: string;
  reason: 'new' | 'changed' | 'unpacked';
  summary?: ProjectTrustSummary;
  /** The page a siteorigin:// link asked to show (#4578), shown once the project is trusted and open. */
  page?: string;
  /** Chosen with Find folder…, the project asked about (#6371): passed to trustAndOpen, which opens no other. */
  projectId?: string;
};

/**
 * A project chosen with Find folder… that is not the one looked for (#6371), by the two projects' IDs: nothing was
 * opened. `projectId` is the chosen one's, given back as `separately` to open it knowingly; `looking` is the missing
 * Recent projects entry, at the folder it was last in (`here`: this same one, whose row opening takes).
 */
export type DifferentProject = { dir: string; name: string; projectId: string; looking: { dir: string; name: string; here: boolean } };

/** A project beside a chosen folder that is not one (the project it is inside, or the one it holds), which Open project offers to open instead (#1433). */
export type NearbyProject = { dir: string; name: string };

/**
 * A project that was not opened because one of its files could not be read (#2151): its folder, the sentence naming the
 * file and why, what Show in folder reveals (the file, or the project's manifest when the file is not there), its
 * entry's folder on Recent projects when it is listed, and the saved versions it could be restored from to open it
 * (#3837), newest first.
 */
export type DamagedProject = { dir: string; reason: string; reveal: string; recent?: string; versions: RepairVersion[] };

/** A saved version a project that won't open could be restored from (#3837): every document it holds reads back and opens. */
export type RepairVersion = { id: string; name: string; time: string };

/**
 * Restoring a project that won't open from one of its saved versions (#3837): the version's name and the folder the
 * project's own documents were kept in, which is the first attempt's when this one followed an attempt that stopped part
 * way (`retried`, #6383), and `closed` when it was the project open here and was closed for it; or why it could not be
 * restored (nothing was changed but what `message` says).
 */
export type RepairProjectResult =
  { ok: true; name: string; archive: string; retried?: true; closed?: boolean } | { ok: false; message: string };

/**
 * A folder an attempt at such a repair kept the project's files in (#6383), relative to the project: made at `at`
 * (milliseconds since 1970), before the saved version named `version` was put back. The first `attempt` of a repair's
 * `attempts` holds the files from before it; a later one holds what an attempt that stopped part way had left. Both 0,
 * with no `version`: the project's list of repairs lost it.
 */
export type RepairFolder = { folder: string; at: number; version: string; attempt: number; attempts: number };

/**
 * A project ZIP file being unpacked: into a new folder in `dir`, named `folder` unless that name is taken (then a
 * number follows it), with `done` of its `total` files written so far.
 */
export type Unpacking = { name: string; dir: string; folder: string; done: number; total: number };

/**
 * What the unpacking dialog's Cancel did (#6450): 'cancelled' removes everything unpacked; 'late' came once the project
 * was already moving into its folder, where it is kept should it get there; null found nothing being unpacked.
 */
export type UnpackCancel = 'cancelled' | 'late' | null;

/**
 * What unpacking the project ZIP file `zip` left when the app was stopped before it was done (#6451), `name` being the
 * project's and `at` when it began (ISO time): `files`, the hidden folder of what was unpacked; `empty`, the empty folder
 * made for the copy; or `finished`, the whole copy, already in its folder but never opened. `copy` is the folder of a
 * working copy of it unpacked there since.
 */
export interface InterruptedUnpack {
  id: string;
  name: string;
  zip: string;
  at: string;
  files?: string;
  empty?: string;
  finished?: string;
  copy?: string;
}

/**
 * The files of the project in `dir` (its folder named `name`) that a cloud drive left in the cloud only, being
 * downloaded before it opens (#3413): `done` of `total` so far, by the download's `id` (what its Cancel names).
 */
export type Downloading = { id: number; name: string; dir: string; done: number; total: number };

/**
 * What creating a project does about its website tools: install them from copies already on this computer, download
 * some of them, or (without a lock to check) possibly download some.
 */
export type WebsiteTools = 'local' | 'download' | 'unknown';

export interface ProgressEvent {
  /** `preview`: the project opening in the editor, its website tools then set up behind it (#3830). */
  step: 'files' | 'preview' | 'done' | 'error';
  message: string;
  detail?: string;
  /** The attempt this is about, as its create call named it. */
  attempt?: string;
}

/** Files and bytes on disk. */
export interface StorageSize {
  files: number;
  bytes: number;
}

/**
 * Freeing the space that removed images and fonts take. History is trimmed from its ends only, so every step
 * that stays still undoes and redoes; the files only the dropped steps could bring back are then deleted.
 */
export interface ReclaimPlan {
  /** Names exactly this plan: a reclaim with another key (the project changed since) is refused. */
  key: string;
  /** The removed files deleted, and the history versions only the dropped steps used. */
  files: StorageSize;
  historyBytes: number;
  /** Undo steps that go, oldest first. They are the oldest steps: everything after them stays undoable. */
  undo: string[];
  /** Redo steps that go, nearest first. They are the furthest ones: those before them can still be redone. */
  redo: string[];
  /** Undo and redo steps that stay. */
  keptUndo: number;
  keptRedo: number;
}

/** What the open project's media and undo history take on disk. */
export interface StorageInfo {
  /** Files the project uses now: library images and fonts with their responsive copies, and files code names. */
  media: StorageSize;
  /** Imported files nothing uses now, kept so that Undo, Redo or recovery can still bring them back. */
  kept: StorageSize;
  /** The saved document versions Undo and Redo restore. */
  history: { steps: number; bytes: number };
  /**
   * Named versions saved in History, with the documents and files each holds. Only deleting a version frees them, but
   * for `historyBytes` (as VersionsInfo), which deleting never frees.
   */
  versions: { count: number; bytes: number; historyBytes?: number };
  /** What freeing up space would do; null when there is nothing to free. */
  reclaim: ReclaimPlan | null;
  /** Why space cannot be freed right now, if so. */
  blocked?: string;
}
