/**
 * Making a project from a theme that may not be installed yet (#4991): the flow New project's gallery (#4988) and Site
 * styles' theme picker (#4992) call. A theme the catalogue offers is installed first (BuilderApi.app.installCatalogueTheme,
 * #4987), then the project is made from it (projects.create), as one flow whose steps and download progress the dialog
 * shows, and whose Cancel stops whichever step is under way. A theme already installed is made from at once, with no
 * network. A redesign (Site styles) is the same flow, from the project open when it was asked for.
 *
 * What a picker offers comes from projectThemeChoices: the themes installed, and those of the last index the app verified
 * (fresh or a saved copy), with whether one of them can be downloaded now and what to say when it can't (#5137).
 *
 * No React and no store: the caller passes the API, so a test drives it. useProjectThemes (project-themes.ts) is the
 * pickers' hook over it.
 */
import { findTheme } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import {
  installedReleaseListed,
  installedReleaseOffers,
  type ThemeCatalogueEntry,
  type ThemeCatalogueRelease,
  type ThemeCatalogueView,
  type ThemeInstallFailure,
  type ThemeInstallProgress,
  type ThemeInstallResult
} from '@catalogue/theme-catalogue';
import type { CreateProjectOptions, ProgressEvent, StarterRefusal } from '@shared/api';

/**
 * A theme a project can be made from: one installed now, or one the catalogue offers, with the release it would install.
 * An installed theme's `offers` are what the catalogue lists of its release (installedReleaseOffers), which its kits are
 * pictured by where the release carries no covers of its own (#5301): absent when the catalogue offers none of the
 * theme. `exact` when they are the catalogue's copy of the very release installed, not its newest.
 */
export type ProjectThemeChoice =
  | { kind: 'installed'; theme: ThemePack; offers?: CatalogueOffers; exact?: true }
  | { kind: 'available'; theme: ThemeCatalogueEntry; release: ThemeCatalogueRelease };

/**
 * What a picker says about the themes it offers:
 * - `online`: the catalogue is fresh, and every theme it offers can be chosen and downloaded. A check under way (as a
 *   picker opens) says nothing: its answer updates the list in place.
 * - `saved`: the catalogue's themes are those of a copy saved earlier (stale), which can't be checked now: they can be
 *   looked at, and a theme that isn't installed can be downloaded once a check finds the catalogue again;
 * - `offline`: no index can be used now (expired, or none), so only the installed themes are offered, and more are online;
 * - `no-theme`: no theme is installed, and none can be downloaded now (a saved copy's are listed all the same), so one
 *   has to be downloaded first once the catalogue is reached (or installed from a file, which still works).
 * `reason` says why the catalogue can't be used, `canRetry` whether Try again can fetch it, and `checking` whether a
 * check is under way now.
 */
export type ProjectThemeNotice =
  { kind: 'online' } | { kind: 'saved' | 'offline' | 'no-theme'; message: string; reason: string; canRetry: boolean; checking: boolean };

export interface ProjectThemeChoices {
  /** The themes installed, in the order they load, then those the catalogue offers, in its order. */
  choices: ProjectThemeChoice[];
  /**
   * Whether a theme the catalogue offers can be downloaded now: only from a fresh index, a check under way included. A
   * saved copy's themes can be looked at, but a download waits for a check to find the catalogue again (Try again).
   */
  canDownload: boolean;
  notice: ProjectThemeNotice;
}

/** Why the catalogue can't be used now, when its view gives no reason of its own. */
const NOT_CHECKED = 'The theme catalog has not been checked yet.';

/**
 * The themes a project can be made from now. An installed theme is made from as it is installed, its own kits and
 * styles, also when the catalogue has a newer release of it. A theme that isn't installed is offered, with its newest
 * release, from the last index the app verified, fresh or a saved copy (stale), and while it is being checked again: a
 * person can look at anything the app has verified. Only a fresh one lets it be downloaded (`canDownload`). An expired
 * index offers nothing (its themes may have been withdrawn since), and neither does none at all. Development fixtures
 * make no project, so they are never offered.
 */
export function projectThemeChoices(view: ThemeCatalogueView, installed: readonly ThemePack[], checking = false): ProjectThemeChoices {
  const own = installed.filter((t) => !t.devOnly);
  const choices: ProjectThemeChoice[] = own.map((theme) => {
    const offers = installedReleaseOffers(view, theme);
    const exact = !!offers && installedReleaseListed(view, theme);
    return { kind: 'installed', theme, ...(offers ? { offers } : {}), ...(exact ? { exact: true as const } : {}) };
  });
  const listed = view.state === 'fresh' || view.state === 'stale';
  if (listed) {
    const have = new Set(installed.map((t) => t.id));
    for (const entry of view.themes) {
      const release = entry.releases[0];
      if (release && !have.has(entry.id)) choices.push({ kind: 'available', theme: entry, release });
    }
  }
  if (view.state === 'fresh') return { choices, canDownload: true, notice: { kind: 'online' } };
  const reason = view.reason || NOT_CHECKED;
  const canRetry = view.canCheck;
  // An expired copy can be out of date with a connection, too (its server may confirm it unchanged): what replaces it is
  // a current one, which Try again fetches.
  const expired = view.state === 'expired';
  const notice: ProjectThemeNotice = !own.length
    ? {
        kind: 'no-theme',
        message: !canRetry
          ? 'A theme has to be downloaded before you can make a site. Install a theme from a file to start.'
          : expired
            ? 'A theme has to be downloaded before you can make a site. The saved theme catalog has expired: try again to fetch a current one, or install a theme from a file.'
            : 'A theme has to be downloaded before you can make a site. Connect to the internet, then try again, or install a theme from a file.',
        reason,
        canRetry,
        checking
      }
    : listed
      ? {
          kind: 'saved',
          message: canRetry
            ? 'Showing the themes the theme catalog listed when it was last checked. Connect to the internet, then try again to download one.'
            : 'Showing the themes the theme catalog listed when it was last checked.',
          reason,
          canRetry,
          checking
        }
      : {
          kind: 'offline',
          message: expired
            ? canRetry
              ? 'The saved theme catalog has expired, so only your installed themes are shown. Try again to fetch a current one.'
              : 'The saved theme catalog has expired, so only your installed themes are shown.'
            : canRetry
              ? 'Your installed themes are ready to use. Connect to the internet, then try again to see more from the theme catalog.'
              : 'Your installed themes are ready to use. More are available from the theme catalog online.',
          reason,
          canRetry,
          checking
        };
  return { choices, canDownload: false, notice };
}

/**
 * What to say of a theme that has to be downloaded and can't be now (`canDownload` false): a design chosen from a saved
 * copy, or one chosen before a check found the catalogue out of reach.
 */
export function downloadBlockedText(themeName: string, canRetry: boolean): string {
  return canRetry
    ? `Downloading the ${themeName} theme needs a connection. Connect to the internet, then try again.`
    : `The ${themeName} theme can’t be downloaded in this launch. Install it from a file to use it.`;
}

/** What the flow makes: the chosen theme, and the project as the dialog asks for it. */
export interface CatalogueProjectRequest {
  theme: ProjectThemeChoice;
  /** The project: its name and folder, its site kit (`starter`) and style variation, its sample pictures and so on. */
  project: Omit<CreateProjectOptions, 'themeId' | 'attempt' | 'redesign' | 'redesignOpening'>;
  /** A redesigned copy of the open project (Site styles): the opening it was asked for in (its snapshot's workspaceKey). */
  redesign?: { opening: string };
}

/** Where the flow has got to: the theme's install (queued, downloading with bytes, installing), then the project's own steps. */
export type CatalogueProjectStep = { step: 'theme'; progress: ThemeInstallProgress } | { step: 'project'; progress: ProgressEvent };

/** The theme this flow installed: still installed whatever came of the project after it. */
export interface InstalledTheme {
  id: string;
  name: string;
  version: string;
}

/**
 * What came of the flow, and at which step it stopped:
 * - made: `workspaceKey` names the new project's opening;
 * - `step: 'theme'`: no project was begun; the theme was not installed (`reason` says why), or the choice was not one its
 *   release can make (`choice`), or it was canceled before it went in place;
 * - `step: 'project'`: the theme is there (`installed` when this flow installed it, which stays), and the project was
 *   refused, failed or was canceled, as projects.create answered: `message` is its own (none: the author chose to keep
 *   editing the project open), and `starterRefused` marks a starting point the engine can't make on the theme (#5142).
 *   Canceled, nothing of the project is left.
 */
export type CatalogueProjectResult =
  | { ok: true; workspaceKey?: string; installed: InstalledTheme | null }
  | { ok: false; step: 'theme'; canceled?: true; reason?: ThemeInstallFailure | 'choice'; message: string }
  | { ok: false; step: 'project'; canceled?: true; message?: string; starterRefused?: StarterRefusal; installed: InstalledTheme | null };

/** What the flow needs of the API. */
export interface CatalogueProjectApi {
  app: {
    installCatalogueTheme(request: {
      requestId: string;
      theme: string;
      version: string;
      digest: string;
      ifMissing?: boolean;
    }): Promise<ThemeInstallResult>;
    cancelCatalogueThemeInstall(requestId: string): Promise<void>;
  };
  projects: {
    create(opts: CreateProjectOptions): Promise<{ ok: boolean; message?: string; workspaceKey?: string; starterRefused?: StarterRefusal }>;
    cancelCreate(attempt?: string): Promise<void>;
  };
  on(channel: 'packs:installProgress', cb: (progress: ThemeInstallProgress) => void): () => void;
  on(channel: 'create:progress', cb: (progress: ProgressEvent) => void): () => void;
}

export interface CatalogueProjectOptions {
  /** Each step's progress, as it comes: only this flow's own. */
  onStep?: (step: CatalogueProjectStep) => void;
  /**
   * The project's step begun: its creation asked for, the theme in place. It comes before the creation's own first
   * progress, which may wait on main asking to leave the open project, so a dialog's Cancel and steps follow it at once.
   */
  onProjectStart?: () => void;
  /** Whether a theme is installed now: the editor's loaded themes unless given. */
  installed?: (id: string) => boolean;
  /** The name the install and the creation go by in their progress and their Cancel: a new one unless given. */
  id?: string;
}

/** A project being made from the catalogue: what comes of it, and its Cancel. */
export interface CatalogueProjectRun {
  done: Promise<CatalogueProjectResult>;
  /**
   * Stop the step under way: the install, or the creation, named by its own attempt so no other dialog's is touched.
   * Between the steps, the flow stops there. A theme that went in place before the Cancel reached it stays installed,
   * and no project is begun; a project that got too far to stop is made all the same, and `done` says which. Rejects
   * when the request to stop could not be sent: the step goes on, and Cancel may be asked again.
   */
  cancel(): Promise<void>;
}

const CANCELED = 'Canceled.';
const newId = () => `theme-project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/** The creation's own answer to its Cancel (as New project reads it, ProjectDialogs problemOf). */
const CANCELED_ANSWER = /^Cancell?ed\b/i;

/**
 * Why a theme's release can't make the project asked for, or null: a kit or style variation it doesn't offer. Only an
 * empty site is made by every release; the development showcase is never made from a theme that has to be downloaded.
 */
function choiceProblem(release: ThemeCatalogueRelease, name: string, starter: string, variation: string | null | undefined): string | null {
  const { siteKits, styleVariations } = release.offers;
  // The showcase is the app's own, whatever a release calls a kit.
  if (starter === 'showcase' || (starter !== 'blank' && !siteKits.some((k) => k.id === starter)))
    return `${name} ${release.version} has no site kit "${starter}". Choose another kit.`;
  if (typeof variation === 'string' && !styleVariations.some((v) => v.id === variation))
    return `${name} ${release.version} has no style "${variation}". Choose another style.`;
  return null;
}

/** What came of installing a catalogue theme: the release this run installed (null: one was there by its turn), or why not. */
export type CatalogueInstallResult =
  { ok: true; installed: InstalledTheme | null } | { ok: false; canceled?: true; reason?: ThemeInstallFailure; message: string };

/** A catalogue theme being installed: what comes of it, and its Cancel. */
export interface CatalogueInstallRun {
  done: Promise<CatalogueInstallResult>;
  /** Stop the install. A release that went in place before the Cancel reached it stays installed, and `done` says so. */
  cancel(): Promise<void>;
}

/**
 * Install the release `choice` names (#4991's first step, which Site styles' theme picker also takes on its own, #4992):
 * heard from before it is asked for, its progress only its own, as `options.id` names it. A theme installed by its turn
 * (from a file, another flow) is left as it is (`installed: null`).
 */
export function installCatalogueChoice(
  api: Pick<CatalogueProjectApi, 'app' | 'on'>,
  choice: Extract<ProjectThemeChoice, { kind: 'available' }>,
  options: { id?: string; onProgress?: (progress: ThemeInstallProgress) => void } = {}
): CatalogueInstallRun {
  const id = options.id ?? newId();
  let off: (() => void) | null = null;
  // Answered, there is nothing left to stop.
  let settled = false;
  const run = async (): Promise<CatalogueInstallResult> => {
    try {
      off = api.on('packs:installProgress', (progress) => {
        if (progress.requestId === id) options.onProgress?.(progress);
      });
      const r = await api.app.installCatalogueTheme({
        requestId: id,
        theme: choice.theme.id,
        version: choice.release.version,
        digest: choice.release.digest,
        // When its turn comes the theme may be installed already (from a file, say): that release is the one used.
        ifMissing: true
      });
      if (r.ok) return { ok: true, installed: r.already ? null : { id: r.id, name: r.name, version: r.version } };
      if ('canceled' in r) return { ok: false, canceled: true, message: r.message || CANCELED };
      return { ok: false, reason: r.reason, message: r.message };
    } catch (e) {
      return { ok: false, reason: 'failed', message: `The theme could not be installed: ${errorText(e)}` };
    } finally {
      settled = true;
      off?.();
    }
  };
  return { done: run(), cancel: () => (settled ? Promise.resolve() : api.app.cancelCatalogueThemeInstall(id)) };
}

/**
 * Make a project from `request.theme`, installing it first when it isn't installed. Each step listens for its own
 * progress only while it runs, and Cancel reaches only the step under way (CatalogueProjectRun.cancel). The first step
 * is asked for before this returns.
 */
export function createFromCatalogue(
  api: CatalogueProjectApi,
  request: CatalogueProjectRequest,
  options: CatalogueProjectOptions = {}
): CatalogueProjectRun {
  const { onStep } = options;
  const isInstalled = options.installed ?? ((id: string) => !!findTheme(id));
  const id = options.id ?? newId();
  const { theme: choice, project, redesign } = request;
  const themeId = choice.theme.id;
  let canceled = false;
  /** How to stop the step under way, while one is. */
  let stopping: (() => Promise<void>) | null = null;

  /** Run one step, its progress heard and its Cancel routed to it for as long as it runs, and no longer. */
  const step = async <T>(stop: () => Promise<void>, listen: () => () => void, run: () => Promise<T>): Promise<T> => {
    let off: (() => void) | null = null;
    stopping = stop;
    try {
      // Heard from before it is asked for, so nothing it says is missed.
      off = listen();
      return await run();
    } finally {
      stopping = null;
      off?.();
    }
  };

  const flow = async (): Promise<CatalogueProjectResult> => {
    // Installed by now (from a file, another flow, or a moment ago), it is made from as it is: nothing is downloaded.
    const install = choice.kind === 'available' && !isInstalled(themeId) ? choice : null;
    let installed: InstalledTheme | null = null;
    if (install) {
      const problem = choiceProblem(install.release, install.theme.name, project.starter, project.variation);
      if (problem) return { ok: false, step: 'theme', reason: 'choice', message: problem };
      const run = installCatalogueChoice(api, install, { id, onProgress: (progress) => onStep?.({ step: 'theme', progress }) });
      stopping = run.cancel;
      const r = await run.done;
      stopping = null;
      if (!r.ok) return { ...r, step: 'theme' };
      installed = r.installed;
    }
    // Canceled once the theme was in place, before the project was begun: the theme stays, and nothing else is made.
    if (canceled) return { ok: false, step: 'project', canceled: true, message: CANCELED, installed };

    const r = await step(
      () => api.projects.cancelCreate(id),
      () =>
        api.on('create:progress', (progress) => {
          if (progress.attempt === id) onStep?.({ step: 'project', progress });
        }),
      () => {
        options.onProjectStart?.();
        return api.projects.create({
          ...project,
          themeId,
          ...(redesign ? { redesign: true, redesignOpening: redesign.opening } : {}),
          attempt: id
        });
      }
    ).catch((e: unknown): Awaited<ReturnType<typeof api.projects.create>> => ({
      ok: false,
      message: `The project could not be created: ${errorText(e)}`
    }));
    if (r.ok) return { ok: true, ...(r.workspaceKey ? { workspaceKey: r.workspaceKey } : {}), installed };
    // Canceled is what the creation answers when it was: a refusal of its own, or Keep editing, stays what it was even
    // when a Cancel was asked for meanwhile.
    return {
      ok: false,
      step: 'project',
      ...(r.message !== undefined && CANCELED_ANSWER.test(r.message) ? { canceled: true as const } : {}),
      ...(r.message !== undefined ? { message: r.message } : {}),
      ...(r.starterRefused ? { starterRefused: r.starterRefused } : {}),
      installed
    };
  };

  return {
    done: flow(),
    cancel: () => {
      canceled = true;
      const stop = stopping;
      return stop ? Promise.resolve().then(stop) : Promise.resolve();
    }
  };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
