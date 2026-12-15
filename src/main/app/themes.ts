/**
 * The themes: the packs checked at launch, the theme catalogue, installs from it, and the releases kept for projects.
 */
import { app, net } from 'electron';
import { join, basename } from 'node:path';
import { readdir, lstat } from 'node:fs/promises';
import { perf } from '../perf';
import { themeRelease, findTheme, keptReleases, listThemes } from '@catalogue/index';
import { keptReleaseFolders, dropUnneededKept } from '../packs/install-recovery';
import { keptReleasesToDrop, KEPT_GRACE_MS } from '../packs/kept-releases';
import { resourcesDir } from '../controller';
import {
  loadInstalledPacks,
  installedCatalogue,
  committedPackIds,
  reviewedWithout,
  shippedPackCode,
  packRoots,
  launchPackRoots,
  preparePacks,
  commitPacks
} from '../packs/installed';
import { devPackDirs, withoutInstalled, pinnedReleaseDisplaced } from '../packs/dev-packs';
import type { InstallOptions, InstallResult } from '../packs/install-file';
import { updateTurn, installCatalogueRelease } from '../packs/install-catalogue';
import { missingThemeOffer } from '../packs/missing-theme';
import { themeHolds } from '../packs/theme-holds';
import { reusesBeyond } from '../packs/loader';
import { createPacksGate } from '../packs/gate';
import { type ThemeCatalogue, createThemeCatalogue } from '../packs/theme-catalogue';
import { fileCatalogueStore, catalogueCacheFile, memoryCatalogueStore } from '../packs/theme-catalogue-cache';
import { type ThemeCatalogueSource, themeCatalogueSource } from '../packs/theme-catalogue-source';
import { type CatalogueImages, createCatalogueImages, CATALOGUE_IMAGES_DIR } from '../packs/catalogue-images';
import { createAppDownloads } from '../app-downloads';
import { savedFontsDir } from '../saved-fonts';
import { templateFiles } from '../controller/lifecycle';
import { safeFetch } from '../safe-fetch';
import { usePackThreads } from '../packs/loader';
import { recentThemeReleases } from '../settings';
import { runThreadTask, trimThreadPool } from '../thread-client';
import { downloadStarterTools } from '../runtime/manager';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_ID_RE, PACK_VERSION_RE, PACK_FORMAT } from '@catalogue/pack';
import type { ThemeInstallRequest, ThemeInstallResult, ThemeInstallProgress, MissingThemeOffer } from '@catalogue/theme-catalogue';
import { installedUnloaded, guestInstallAnswer } from '@catalogue/host-themes';
import { win } from './state';
import { automated } from './launch';
import { controller } from './services';
import { logging, mainLog } from './log';

// Theme releases are read and hashed on the task threads, not the main process's event loop (#4289).
usePackThreads({ run: runThreadTask, trim: trimThreadPool });
/**
 * The theme packs, verified once per run while the first editor window loads (packs/gate.ts): every request the
 * editor makes waits for them (handle()), so nothing reaches a pack before it is verified.
 */
export const packs = createPacksGate(async () => {
  const end = perf.span('launch.loadPacks');
  try {
    await loadInstalledPacks(themeRoots());
  } catch (e) {
    console.error('The theme packs could not be loaded:', e);
    throw e;
  } finally {
    end();
  }
  // Once they are loaded, the earlier releases kept that no project needs now go (#5350), in turn with the theme changes.
  void collectKeptReleases();
});
/** Installs and removals of themes, one at a time, each with the reload that follows it. */
let themeQueue: Promise<unknown> = Promise.resolve();
export function themeChanges<T>(run: () => Promise<T>): Promise<T> {
  const next = themeQueue.then(run, run);
  themeQueue = next.catch(() => undefined);
  return next;
}

/**
 * Whether a theme the open project needs (`needed`: its own, and an AI run's checkpoint's) reuses code that `reviewed`
 * does not hold, so it would stop loading once a theme it borrows from is replaced or removed: the release under its ID,
 * and, for a removal (`pinned`), the exact release each of them pins, a kept earlier one included (#5350). An update
 * keeps the release it replaces, whose code then stays.
 */
export function neededThemeReusesBeyond(reviewed: ReadonlySet<string>, needed = controller.themeIdsInUse(), pinned = false): boolean {
  const exact = pinned ? controller.themeReleasesInUse().map((r) => themeRelease(r.id, r.digest)) : [];
  return [...needed.map((id) => findTheme(id)), ...exact].some((theme) => reusesBeyond(theme, reviewed));
}

/**
 * Load the themes again after one was installed or removed, and tell the editor and the theme catalogue: new projects,
 * Insert and Add page offer it at once. A project already open keeps the components it has; the next theme update
 * check sees the new release.
 */
async function registerThemes(): Promise<void> {
  // The development folders' releases as they were last read (#3781): only reloading them reads them again.
  const catalogue = await loadInstalledPacks(themeRoots(), { rescanDev: false });
  if (win && !win.isDestroyed()) win.webContents.send('packs:changed', catalogue);
  themeCatalogueService().installedChanged();
  // Release only the preview files exclusive to a theme that was removed or replaced.
  void catalogueImagesService()
    .downloads.retain(new Set(catalogue.packs.map((p) => p.digest ?? '')))
    .catch((e) => console.warn(e));
  // A live session's guests are told again which releases the host's sections come from (#4995): a theme the project
  // mixes sections in from may now be another copy, at the same revision of the project.
  controller.live.editorChanged();
}

/** After a theme change was registered: the open project follows a development release an installed one replaced. */
async function afterThemesRegistered(): Promise<void> {
  // An installed theme with a development release's ID takes its place: the open project is made from it again.
  if (devThemes().length) await controller.themesReloaded();
  // The open project's snapshot is sent again, worked out against the themes there are now: a project open read-only is
  // checked by them (#5060), its checks waiting while none is installed, and any project's theme updates are worked out
  // again (#4997), since a theme whose sections it mixes in may be a newer release now. A project closing is sent none.
  else if (controller.session && !controller.isClosing) controller.broadcast();
}

/**
 * The digests of the releases SiteOrigin withdrew, as the newest catalogue index verified says (docs/themes.md,
 * Revocation): a release replaced by a newer one is not kept for projects once it is among them (#5350), and one kept
 * already goes at the next collection. Revocations only ever accumulate.
 */
const revokedDigests = new Set<string>();

/**
 * Let go of the earlier releases kept for projects that no project needs now (packs/kept-releases.ts), with the themes
 * as registered and no opening or edit under way. True when any went: the themes are registered again then.
 */
async function dropUnneededKeptReleases(): Promise<boolean> {
  const { userDir } = installedCatalogue();
  if (!userDir) return false;
  // Nothing kept, nothing to collect: the recent projects' locks aren't read while openings wait.
  const folders = await keptReleaseFolders(userDir);
  if (!folders.length) return false;
  // The themes installed, by their folders: a release that failed to load this time is still installed. A themes folder
  // that can't be read collects nothing.
  const installedFolders = await readdir(userDir, { withFileTypes: true }).then(
    (entries) => entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name),
    () => null
  );
  if (!installedFolders) return false;
  // A recent project whose lock didn't answer in time, or a recent list that can't be read: every kept release counts as
  // one a recent project records, so only those unneeded whatever the projects record (withdrawn, or of a theme no longer
  // installed) are counted unneeded this time.
  const recent = await recentThemeReleases().catch(() => null);
  const unneeded = keptReleasesToDrop({
    folders,
    kept: keptReleases(),
    current: listThemes(),
    installedFolders,
    inUse: controller.themeReleasesInUse(),
    recent: recent?.settled ? recent.pins : folders,
    revoked: (digest) => revokedDigests.has(digest)
  });
  // A withdrawn one nothing open uses goes now; any other once no project has needed it for KEPT_GRACE_MS.
  return dropUnneededKept(userDir, {
    folders,
    unneeded,
    revoked: (digest) => revokedDigests.has(digest),
    now: Date.now(),
    graceMs: KEPT_GRACE_MS
  });
}

/** Collect the kept releases no project needs (dropUnneededKeptReleases) in turn with the theme changes. */
function collectKeptReleases(): Promise<void> {
  return themeChanges(() => changeThemesQuietly(dropUnneededKeptReleases, (dropped) => dropped)).then(
    () => undefined,
    (e: unknown) => console.warn(`The kept theme releases could not be collected: ${(e as Error).message}`)
  );
}

/**
 * Change the installed themes (`change`, then registering them) with no project opening meanwhile (theme-holds.ts) and
 * no edit of the open project under way (whileProjectQuiet), so the guard sees every theme a project holds and nothing
 * generates from the themes between the change and their registration. A change also lets go of the earlier releases
 * kept that no project needs now (#5350). The open project follows afterwards, since that takes its own turn.
 */
export async function changeThemesQuietly<T>(change: () => Promise<T>, changed: (result: T) => boolean, signal?: AbortSignal): Promise<T> {
  const result = await themeHolds.change(
    () =>
      controller.whileProjectQuiet(async () => {
        const r = await change();
        if (changed(r)) {
          await registerThemes();
          if (change !== dropUnneededKeptReleases && (await dropUnneededKeptReleases().catch(() => false))) await registerThemes();
        }
        return r;
      }),
    signal
  );
  // The change has landed and is registered: the open project failing to follow it does not undo that.
  if (changed(result))
    await afterThemesRegistered().catch((e: unknown) => console.error('The open project could not follow the themes:', e));
  return result;
}

/**
 * The guards every install of a theme is held to, whether from a file or the catalogue, made in the install's turn of
 * the theme changes: the catalogue of themes is as the changes queued before it left it, and the project and its AI
 * run are asked at the moment the release would go in place. `verb` is what the person asked for, as a refusal says it:
 * an install, or an update of an installed theme (#4997).
 */
export function installGuards(
  signal?: AbortSignal,
  verb: 'install' | 'update' = 'install'
): Required<Pick<InstallOptions, 'committed' | 'reviewedWithout' | 'installedVersion' | 'inUse' | 'whileQuiet' | 'keep'>> {
  const cat = installedCatalogue();
  // The release replaced is kept for the projects that adopted it (#5350), unless SiteOrigin withdrew it; one the open
  // project or an AI run's checkpoint uses is kept whatever else holds, as collection keeps it, so a revocation arriving
  // while the install runs never takes it from under them.
  const keep = (id: string, digest: string) =>
    !revokedDigests.has(digest) || controller.themeReleasesInUse().some((r) => r.id === id && r.digest === digest);
  return {
    committed: committedPackIds(),
    reviewedWithout,
    installedVersion: (id) => cat.packs.find((p) => p.id === id && p.source === 'user')?.version,
    keep,
    // The open project is pinned to its theme's release (and an AI run's checkpoint to its own): replacing it under the
    // project would stop it saving, unless the project keeps the release it adopted (#5350), which `keep` always keeps.
    // So would replacing the release whose code its theme reuses. A project open read-only for want of its theme is not
    // held to it (#4993): installing the release it needs repairs it.
    inUse: (id, reviewed) => {
      const kept = controller.themeIdsInstallsKeep();
      if (kept.includes(id) && controller.adoptedReleaseFor(id) === null)
        return `The open project uses this theme. Open another project first, then ${verb} it.`;
      if (reviewed && neededThemeReusesBeyond(reviewed, kept))
        return `The open project’s theme reuses code from this theme. Open another project first, then ${verb} it.`;
      return null;
    },
    // Canceled while it waits for an opening to end, it gives up its turn (installPackFile reads that as canceled).
    whileQuiet: (swap) => changeThemesQuietly(swap, (done: InstallResult) => done.ok, signal)
  };
}

/** Installs from the catalogue under way, by the editor's name for each: Cancel aborts its signal. */
export const catalogueInstalls = new Map<string, { abort: AbortController; settled: Promise<void> }>();
/** Stop every install from the catalogue under way, and wait for each to remove what it downloaded. */
export const stopCatalogueInstalls = (): Promise<unknown> =>
  Promise.all([...catalogueInstalls.values()].map((install) => (install.abort.abort(), install.settled)));

/** An automated launch never touches the network (theme-catalogue-source.ts): it downloads no theme. */
const offlineFetch: typeof safeFetch = async (url) => ({
  ok: false,
  code: 'refused',
  message: 'An automated launch downloads no themes.',
  host: (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })(),
  redirected: false
});

/** That a release is named by a theme ID, a release version and a manifest digest, as the catalogue names one. */
export function checkReleaseNamed({ theme, version, digest }: { theme: unknown; version: unknown; digest: unknown }): void {
  if (typeof theme !== 'string' || !PACK_ID_RE.test(theme)) throw new Error('A theme ID');
  if (typeof version !== 'string' || version.length > 64 || !PACK_VERSION_RE.test(version)) throw new Error('A release version');
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('A manifest digest');
}

/**
 * Install a theme release from the catalogue (#4987), in turn with the other theme changes: downloaded, checked, put in
 * place and registered, telling the editor how far it has got.
 */
export async function installFromCatalogue(request: ThemeInstallRequest, how?: { beside: true }): Promise<ThemeInstallResult> {
  const { requestId, theme, version } = request;
  if (catalogueInstalls.has(requestId)) return { ok: false, reason: 'busy', message: 'That install is already under way.' };
  // The quit waits for the downloads under way, not for one begun after it.
  if (controller.quitting) return { ok: false, reason: 'refused', message: 'SiteOrigin Studio is quitting.' };
  const abort = new AbortController();
  let settle!: () => void;
  catalogueInstalls.set(requestId, { abort, settled: new Promise<void>((resolve) => (settle = resolve)) });
  const canceled: ThemeInstallResult = { ok: false, canceled: true, message: 'Canceled.' };
  let started = false;
  const tell = (p: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>) => {
    if (win && !win.isDestroyed())
      win.webContents.send('packs:installProgress', { requestId, theme, version, ...p } satisfies ThemeInstallProgress);
  };
  try {
    tell({ phase: 'queued', received: 0, total: 0 });
    const turn = themeChanges(async (): Promise<ThemeInstallResult> => {
      started = true;
      // Canceled while it waited for its turn.
      if (abort.signal.aborted) return canceled;
      const cat = installedCatalogue();
      const userDir = cat.userDir || join(app.getPath('userData'), 'packs');
      // An update replaces SiteOrigin's release installed in the person's themes folder (#4997): one removed while it
      // waited its turn is not installed again, and someone's own release under the theme's ID is never replaced.
      const turn = request.update ? updateTurn(cat.packs, request) : null;
      if (turn && 'refuse' in turn) return { ok: false, reason: 'refused', message: turn.refuse };
      // A live session's guest is given the very release its host names (#4995), never in place of another it has: asked
      // here, against the themes as the changes queued before it left them.
      if (request.guest) {
        const loaded = cat.packs.find((p) => p.id === theme);
        // A copy in the theme's folder that did not load is still the person's, and the install would replace it.
        const unloaded =
          installedUnloaded(cat.refused, userDir, theme) ||
          (!loaded &&
            (await lstat(join(userDir, theme)).then(
              () => true,
              () => false
            )));
        const answer = guestInstallAnswer(request, loaded, unloaded);
        if (answer) return answer;
      }
      return installCatalogueRelease(request, {
        catalogue: themeCatalogueService(),
        fetch: automated ? offlineFetch : safeFetch,
        userDir,
        // The first-party releases' code, also while a development release stands in for its theme (#3781).
        reviewed: shippedPackCode(),
        // A guest's install never replaces what is in the theme's folder unless it is the release loaded from there.
        install: {
          ...installGuards(abort.signal, request.update ? 'update' : 'install'),
          keepUnloaded: request.guest === true,
          // A missing theme's repair puts the release a project adopted beside the newer one installed (#5350).
          ...(how?.beside ? { beside: true } : {})
        },
        signal: abort.signal,
        onProgress: tell,
        // A project made from the catalogue (#4991): a release of the theme loaded by this turn is the one it uses.
        // A development fixture makes no project, so it never stands in for the theme.
        ...(request.ifMissing ? { loaded: (id: string) => installedCatalogue().packs.find((p) => p.id === id && !p.devOnly) } : {}),
        // An update (#4997): a release installed by this turn at its version or a newer one is kept.
        ...(request.update
          ? {
              loaded: () => {
                const turn = updateTurn(installedCatalogue().packs, request);
                return turn && 'keep' in turn ? turn.keep : undefined;
              }
            }
          : {})
      });
    });
    // Canceled before its turn, it answers at once: the turn, when it comes, does nothing.
    const canceledInQueue = new Promise<ThemeInstallResult>((resolve) =>
      abort.signal.addEventListener('abort', () => !started && resolve(canceled), { once: true })
    );
    return await Promise.race([turn, canceledInQueue]);
  } finally {
    catalogueInstalls.delete(requestId);
    settle();
  }
}

/** The openings whose missing theme asked for a check of the catalogue: one each, so an offline one asks no more. */
export const checkedForOpening = new Set<string>();

/** What the project open now can do about its missing theme (#4993), from the catalogue as this launch has it. */
export function currentMissingThemeOffer(): MissingThemeOffer | null {
  const project = controller.missingThemeProject();
  return project ? missingThemeOffer(project, themeCatalogueService(), committedPackIds(), (digest) => revokedDigests.has(digest)) : null;
}

/**
 * The development theme folders this launch names (#3781, packs/dev-packs.ts), read once: SITEORIGIN_DEV_PACKS, which a
 * test launch reads only when its launcher passes SITEORIGIN_ALLOW_DEV_PACKS=1 too.
 */
let devThemeDirs: string[] | null = null;
function devThemes(): string[] {
  if (devThemeDirs) return devThemeDirs;
  devThemeDirs = devPackDirs(process.env, { automated, installedDir: join(app.getPath('userData'), 'packs') });
  if (devThemeDirs.length)
    console.warn(
      `Development themes are loaded from ${devThemeDirs.join(', ')}: their releases may bring code of their own, and stand in for the app’s own releases with their IDs.`
    );
  return devThemeDirs;
}

/** Where this launch reads themes from: the development folders it names and the person's installed ones, and the
 * releases committed to a checkout only in an automated launch (launchPackRoots). */
function themeRoots() {
  const userData = app.getPath('userData');
  const roots = packRoots(resourcesDir(), userData, withoutInstalled(devThemes(), join(userData, 'packs')));
  return launchPackRoots(roots, { automated, skipBundled: process.env.SITEORIGIN_SKIP_BUNDLED_PACKS === '1' });
}

/**
 * Load the themes again after a theme author rebuilt a development release (#3781), and tell the editor. A theme the open
 * project needs (its own, or an AI run's checkpoint's) that loaded from a development folder must load from one again:
 * a release part way through being built would otherwise put the shipped theme, or none, under the project, so the
 * themes are kept as they were and the reason is given. The open project then follows the theme as it now is.
 */
export async function reloadDevThemes(): Promise<{ ok: true; loaded: number; refused: number } | { ok: false; message: string }> {
  if (!devThemes().length) return { ok: false, message: 'No development theme folders were named when SiteOrigin Studio started.' };
  const prepared = await preparePacks(themeRoots());
  // Looked at and swapped while no project is opening (theme-holds.ts) and no edit of the open project is on its way: a
  // project that passed its pin check is open by then, and a theme switch landing meanwhile is seen.
  const committed = await themeHolds.change(() =>
    controller.whileProjectQuiet(async () => {
      const before = installedCatalogue();
      for (const id of controller.themeIdsInUse()) {
        const was = before.packs.find((p) => p.id === id);
        if (was?.source !== 'dev' || prepared.catalogue.packs.find((p) => p.id === id)?.source === 'dev') continue;
        const why = prepared.catalogue.refused.find((r) => r.dev && (r.packId === id || basename(r.dir) === id));
        return {
          ok: false as const,
          message: `The development release of ${was.name} did not load, so the themes were not reloaded${why ? `: ${why.reason}` : '.'} Rebuild it, then reload again.`
        };
      }
      // Nor do the reloaded themes go without the release the open project is pinned to (#5459).
      const displaced = pinnedReleaseDisplaced(
        [...before.packs, ...before.kept],
        [...prepared.catalogue.packs, ...prepared.catalogue.kept],
        controller.themeReleasesInUse()
      );
      if (displaced)
        return {
          ok: false as const,
          message: `The open project uses ${displaced.name} ${displaced.version}, and the reloaded themes would use another release of it in its place, so they were not reloaded. Close the project, then reload again.`
        };
      const catalogue = commitPacks(prepared);
      if (win && !win.isDestroyed()) win.webContents.send('packs:changed', catalogue);
      return { ok: true as const, catalogue };
    })
  );
  if (!committed.ok) return committed;
  themeCatalogueService().installedChanged();
  await controller.themesReloaded();
  const { catalogue } = committed;
  return {
    ok: true,
    loaded: catalogue.packs.filter((p) => p.source === 'dev').length,
    refused: catalogue.refused.filter((r) => r.dev).length
  };
}

/**
 * The theme catalogue (#4985, packs/theme-catalogue.ts), made at its first use: the production catalogue, or the one
 * SITEORIGIN_CATALOGUE_URL names, in a launch a person makes, packaged or from the source, and only a test's fixture in
 * an automated launch (theme-catalogue-source.ts).
 */
export let themeCatalogue: ThemeCatalogue | null = null;
let catalogueSource: ThemeCatalogueSource | null = null;
const launchCatalogueSource = () => (catalogueSource ??= themeCatalogueSource(process.env, { automated }));
export function themeCatalogueService(): ThemeCatalogue {
  if (themeCatalogue) return themeCatalogue;
  const source = launchCatalogueSource();
  themeCatalogue = createThemeCatalogue({
    source,
    fetch: safeFetch,
    // Each catalogue's history is kept apart (theme-catalogue-cache.ts); a fixture's index is the test's own: nothing of it is kept.
    store:
      source.kind === 'remote' ? fileCatalogueStore(join(app.getPath('userData'), catalogueCacheFile(source.url))) : memoryCatalogueStore(),
    app: { version: app.getVersion(), format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
    loaded: () => ({ packs: installedCatalogue().packs, committed: committedPackIds() }),
    onChange: (view) => {
      // Until the themes are verified the editor has asked for nothing of them, and asks once they are.
      if (packs.verified && win && !win.isDestroyed()) win.webContents.send('theme-catalog:changed', view);
      // A release withdrawn since is kept no longer (#5350): collected once the themes are loaded.
      const before = revokedDigests.size;
      for (const r of view.revoked) revokedDigests.add(r.digest);
      if (revokedDigests.size > before && packs.verified) void collectKeptReleases();
    },
    log: (message) => (logging ? mainLog.write('warn', message) : console.warn(message))
  });
  return themeCatalogue;
}

/**
 * The catalogue's covers (#5062, packs/catalogue-images.ts), made at their first use: fetched from the catalogue a
 * launch reads and kept in `userData`, or read from a test's fixture, never fetched, in an automated launch.
 */
export let catalogueImages: CatalogueImages | null = null;
export function catalogueImagesService(): CatalogueImages {
  catalogueImages ??= createCatalogueImages({
    source: launchCatalogueSource(),
    offered: (sha256) => themeCatalogueService().offeredPicture(sha256),
    offeredPreviews: (sha256) => themeCatalogueService().offeredPreviews(sha256),
    offline: () => !net.isOnline(),
    fetch: safeFetch,
    dir: join(app.getPath('userData'), CATALOGUE_IMAGES_DIR),
    log: (message) => (logging ? mainLog.write('warn', message) : console.warn(message))
  });
  return catalogueImages;
}

export const appDownloads = createAppDownloads({
  fonts: savedFontsDir(app.getPath('userData')),
  images: catalogueImagesService,
  themes: () => installedCatalogue().packs,
  view: () => themeCatalogueService().view(),
  tools: (signal) => downloadStarterTools(templateFiles(), signal),
  fetch: automated ? offlineFetch : safeFetch,
  progress: (p) => {
    if (win && !win.isDestroyed()) win.webContents.send('app:downloadProgress', p);
  },
  quitting: () => controller.quitting
});
