/** BuilderApi's `projects` namespace. Part of `@shared/api`. */
import type { RecentChoice } from '../../recent-places';
import type { SiteDiscovery, WebsiteStart, WordPressStart } from '../content-import';
import type {
  CreateProjectOptions,
  DamagedProject,
  DifferentProject,
  DuplicateProjectOptions,
  DuplicateProjectResult,
  InterruptedUnpack,
  NearbyProject,
  RepairProjectResult,
  StarterRefusal,
  TrustRequest,
  UnpackCancel,
  WebsiteTools
} from '../project';
import type { RecentProject } from '../settings';

/** `window.builder.projects`: finding, creating and opening projects. */
export type BuilderProjectsApi = {
  recents(): Promise<RecentProject[]>;
  /** The recent projects as the App menu offers them (#4146): names, pins and whether each is still there, nothing more. */
  recentChoices(): Promise<RecentChoice[]>;
  removeRecent(dir: string): Promise<void>;
  /** Pin a listed project so it stays on the list and above the rest, or unpin it (#259); false if it is not listed. */
  pinRecent(dir: string, pinned: boolean): Promise<boolean>;
  /**
   * Make a project and open it; `workspaceKey`: the opening it made, once it is open (#3698). `starterRefused`: the
   * engine can't make the starting point on the installed release it names, as `message` says, and nothing was made
   * (#5142).
   */
  create(opts: CreateProjectOptions): Promise<{ ok: boolean; message?: string; workspaceKey?: string; starterRefused?: StarterRefusal }>;
  /**
   * Why a new project named `name` can't be made in `parentDir`, as Create would say it, or null (#4562): checked while
   * New project is filled in. `about`: the name to change (a folder of it is there), or the folder. `source`: the
   * folder or file it starts from, which the project is never made inside. `folder`: the folder it would be made in,
   * when it isn't the one the name gives (CreateProjectOptions.folder); one already taken is then about the folder.
   */
  checkCreateDestination(
    name: string,
    parentDir: string,
    source?: string,
    folder?: string
  ): Promise<{ about: 'name' | 'location'; message: string } | null>;
  /**
   * The folder for a redesigned copy of the site `name` on the theme `themeName`, in `parentDir` (#5929): the first of
   * redesignFolderName's with nothing there. Nothing is made.
   */
  suggestRedesignFolder(name: string, themeName: string, parentDir: string): Promise<string>;
  /**
   * Cancel the new project being made: the one whose create call named `attempt` (#4991), or without one, the latest
   * begun. An attempt that has ended cancels nothing.
   */
  cancelCreate(attempt?: string): Promise<void>;
  /**
   * Whether creating a project downloads website tools, checked the way setup checks it. `hold`: an id of the New
   * project form's own, which holds the starter's tools being set up ahead of Create from the ones shipped with the
   * app, until releaseWebsiteTools (#4393).
   */
  websiteTools(hold?: string): Promise<WebsiteTools>;
  /** The New project form `hold` has closed: the tools set up for it stop, unless a Create waits on them. */
  releaseWebsiteTools(hold: string): Promise<void>;
  /**
   * Open a project folder or project ZIP file; with no path the author chooses one (`folder`: a folder, on Windows and
   * Linux). `replaces` is a missing recent entry's folder: once the chosen project opens, the entry is dropped if it
   * listed the same project (#217). Pass it on to trustAndOpen when the project asks for trust first. A chosen folder
   * that is not a project comes back with `nearby` when a project beside it is the one most likely meant (#1433).
   * `dropped`: `dir` was dragged onto Welcome (#2406), so it was chosen by hand, and a folder or file that is not a
   * project is answered as one chosen in the picker is, rather than as a listed project that has gone; one Import reads
   * as a WordPress site comes back as `wordpress`, for a new project to start from (#3698). `page`: the address of
   * the page to show once it is open, from a siteorigin:// link (#4578), carried through the trust prompt.
   * With `replaces`, a project that is not the one looked for comes back as `different` (#6371), not opened; asked for
   * again with its ID as `separately`, it opens beside the missing entry, which stays.
   */
  open(
    dir?: string,
    opts?: { folder?: boolean; replaces?: string; separately?: string; dropped?: boolean; recent?: boolean; page?: string }
  ): Promise<{
    ok: boolean;
    message?: string;
    needsTrust?: TrustRequest;
    nearby?: NearbyProject;
    damaged?: DamagedProject;
    wordpress?: WordPressStart;
    website?: WebsiteStart;
    /** A folder dropped on the window, handed to the app or chosen with Open project… that holds projects or websites
     *  further down (#4563): they are offered to choose from, each opened again as a drop. */
    sites?: SiteDiscovery;
    /** With `recent` (Open Recent, #4146), `dir` holds no project any more: nothing was opened or said, and the screen
     *  looks for it with Find folder… (#217). */
    missing?: true;
    /** Chosen for a missing recent entry (`replaces`), it is another project (#6371); `message` says so in a sentence. */
    different?: DifferentProject;
  }>;
  /**
   * Start from a WordPress site (#3698): the author chooses a file, which comes back when Import reads it as a WordPress
   * site, for a new project to start from. Otherwise `message` says what it is; neither: the chooser was closed.
   */
  chooseWordPress(): Promise<{ ok: true; wordpress: WordPressStart } | { ok: false; message?: string }>;
  /**
   * Start from a website folder (#4562): the author chooses a folder, which comes back when Import reads it as a plain
   * static website, for a new project to start from. Otherwise `message` says what it is; neither: the chooser was closed.
   */
  chooseWebsiteFolder(): Promise<{ ok: true; website: WebsiteStart } | { ok: false; message?: string }>;
  /**
   * The picture kept of the first page of the project at `dir` (#1766), as it is on disk, to have ready while it
   * opens: shown only once the opening's snapshot names it (`keptPage`). Asking also begins the check of it.
   */
  keptPicture(dir: string): Promise<{ token: string; type: string; bytes: Uint8Array } | null>;
  /**
   * The same picture, for the newest project's card on Welcome: the site's first screen as it was last left on this
   * computer. Null when none is kept (never opened here, let go to make room, or the folder is gone). Asking begins
   * no check of it.
   */
  recentPicture(dir: string): Promise<{ token: string; type: string; bytes: Uint8Array } | null>;
  /**
   * Call off a project ZIP file being unpacked: the open then answers { ok: false } and nothing is left behind,
   * unless the answer is 'late' (UnpackCancel): the project was already moving into its folder, and if it gets there
   * the open goes on to ask for trust as usual. With the `id` of a download of a project's files from a cloud drive
   * (Downloading), call off that open instead, if it is still downloading: it answers { ok: false }, and what was
   * downloaded stays on this computer; the call itself then answers null.
   */
  cancelOpen(download?: number): Promise<UnpackCancel>;
  /** What unpackings of project ZIP files left when the app was stopped before they were done (#6451), newest first. */
  interruptedUnpacks(): Promise<InterruptedUnpack[]>;
  /**
   * Clear what one of them left: the hidden folder goes to the Trash and the empty one is removed. When files there
   * were added or changed since, or a folder can't go, nothing more is done and `message` says why.
   */
  clearUnpack(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Leave what one of them left where it is, and list it no more. */
  dismissUnpack(id: string): Promise<void>;
  /**
   * The recent project whose card the pointer or keyboard focus has come to rest on, or null once none is (#1767): its
   * preview starts, for an open of it to take over. Only one is ever started, and only when its open would start it.
   */
  warm(dir: string | null): Promise<void>;
  trustAndOpen(
    dir: string,
    opts?: { replaces?: string; projectId?: string; page?: string }
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }>;
  /**
   * Restore the project at `dir`, which would not open, from its saved version `version` (#3837), keeping the
   * documents it holds now aside in .siteorigin/recovery/. Nothing is opened: the caller opens it as it opens any
   * project. Refused while another app holds the project, or while it is the project open here.
   */
  repair(dir: string, version: string): Promise<RepairProjectResult>;
  /** ok is false when the author chose to keep editing a change that could not be saved. */
  close(): Promise<{ ok: boolean }>;
  /**
   * Delete the project just made from a WordPress site on Welcome, open as `opening`, whose site couldn't be read
   * (#4106): it is closed and its folder moved to the Trash, as long as this app made that folder for it and it is
   * still the one open. Not ok, with a message, when anything else is asked or the Trash refuses; no message when the
   * author kept editing.
   */
  discardWordPressStart(opening: string): Promise<{ ok: boolean; message?: string }>;
  /** Copy the open project's source to a new folder, which is trusted and listed in Recent projects; the open project stays open. */
  duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult>;
  reveal(path?: string): Promise<void>;
};
