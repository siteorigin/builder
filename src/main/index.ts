/**
 * The app's start, loaded by boot.ts: its parts (src/main/app/) are made as this module's imports run, in the order the
 * launch needs them, and this module starts them. It hears the system (links, folders, a second launch, Electron ready
 * or ending) and connects what a project opening changes. Quitting is app/quit.ts.
 */
// First, so the trace (src/main/perf.ts) starts before anything else this module imports is evaluated.
import { perf } from './perf';
import { session as electronSession, app, protocol, net, nativeTheme } from 'electron';
import { join, normalize, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { release } from 'node:os';
import { PERF_GLOBAL } from '@shared/perf';
import { linkInArgs } from './deep-links';
import { takeOverLinks, takeOverFiles } from './early-links';
import { folderInArgs } from './folder-handoff';
import { buildLabel } from './build-info';
import { resumeCredentialProtection } from './credential-protection';
import { loadSettings, onRecentsChanged, onRecentFound } from './settings';
import { runThreadTask, stopThreadPool } from './thread-client';
import { setDeployFileRunner } from './hosting/publish';
import { setPublicationFileRunner } from './publication';
import { setExportCleanRunner } from './export';
import { renderSiteIconsInWorker, stopMediaWorker } from './project/assets';
import { setSiteIconRenderer } from './project/site-icons';
import { setReopenRecords } from './project/reopen-record';
import { setToolsCheck, setToolsStore, sweepToolsStore, stopWarmers } from './runtime/manager';
import { STORE_FOLDER } from './runtime/tools-store';
import { toolsChecker, stopToolsChecks } from './runtime/tools-process';
import { stopPostReads } from './posts-import/process';
import { sourceSpoolRoot, stopSourceSyncs } from './sources/process';
import { gitClient, stopGitWorker } from './git/process';
import { stopCodeIntel } from './code-intel/process';
import { useVersionsGit } from './project/versions-git';
import { sameOrigin } from './player-frames';
import { stopPhotoDecoders } from './project/photo-convert';
import { withEditorHeaders, hardenEditorSession } from './editor-security';
import { setEndpointCheckRunner } from './project/endpoint-checks';
import { sweepSpools } from './sources/spool';
import { EDITORIAL_SPOOL } from './editorial/intake';
import { setNativeLocale, nativeLocale } from './i18n';
import { RECOVERY_HOST } from './recovery-page';
import { errorText } from './main-errors';
import { setStartedUp, reportMainError } from './app/early';
import {
  win,
  installingUpdate,
  healths,
  developerModeOn,
  setDeveloperModeOn,
  aiFeaturesOn,
  setAiFeaturesOn,
  setAskAiShortcut,
  applyWindowAppearance,
  updates
} from './app/state';
import { headless, here, isEditorUrl, BUILD, DEV_URL } from './app/launch';
import { controller, pastedImages, help } from './app/services';
import { onlyInstance, logging, crashLog, beginTrace, launchFolder } from './app/log';
import { started, chooseCommand, markStarted } from './app/commands';
import { updateProjectMenu, buildMenu, refreshRecentMenu, foundDuringRead, menuRecents, setMenuRecents } from './app/menu';
import { language, setLanguage, editorLocale, setTold } from './app/language';
import { themeCatalogueService, themeCatalogue, catalogueImages, catalogueInstalls } from './app/themes';
import { layoutInspector, componentInspector } from './app/inspection';
import { imageDescriber, startupChat, refreshAutoAlt } from './app/providers';
import { compileWorkers } from './app/assistant';
import { followEditorModel, stopEditorModels } from './app/editor-models';
import { dictationService } from './app/dictation';
import { deepLinks, registerLinkScheme } from './app/links';
import { createWindow, recoveryResponse, rendererRoot } from './app/window';
import { startUpdates } from './app/updates';
import { registerIpc } from './app/ipc/index';
import './app/quit';

// Timing marks (scripts/perf/README.md): when this process was created, and that every static import has now run. A
// driver reaches the hooks through a global, to mark the edges of what it measures.
if (perf.on) {
  perf.mark(
    'launch.processStart',
    { clock: process.getCreationTime() === null ? 'timeOrigin' : 'creationTime' },
    process.getCreationTime() ?? performance.timeOrigin
  );
  const importing = performance.getEntriesByName('launch.mainImport')[0];
  if (importing) perf.mark('launch.mainImport', undefined, performance.timeOrigin + importing.startTime);
  perf.mark('launch.mainLoaded');
  (globalThis as Record<symbol, unknown>)[Symbol.for(PERF_GLOBAL)] = perf;
}
/** When the shared store of website tools (#3826) is first swept after launch, and how often after that. */
const TOOLS_SWEEP_DELAY_MS = 60_000;
const TOOLS_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
controller.onOpeningChange = () => {
  // A picture's description belongs to the opening it was asked in: none is sent once that opening has ended.
  imageDescriber.stopAll();
  // The startup chat is Welcome's: a project opening ends its run under way (#5337).
  if (controller.openingKey !== null) startupChat.stop(undefined, 'project-open');
  updateProjectMenu();
};
controller.onRemoteState = () => {
  if (controller.remote.active) startupChat.stop(undefined, 'project-open');
  updateProjectMenu();
};
// The remote shell's canvas loads the host's preview from this computer's loopback server (#766), which serves only
// requests carrying its secret: the editor's own window is given it, and nothing else on this computer is.
controller.remote.onPreviewAccess = (access) => {
  const requests = electronSession.defaultSession.webRequest;
  if (!access) {
    requests.onBeforeSendHeaders(null);
    // What the canvas loaded of the host's preview is kept nowhere once access has ended: not in this computer's cache.
    void electronSession.defaultSession.clearCache().catch(() => undefined);
    return;
  }
  requests.onBeforeSendHeaders({ urls: [`${access.url}/*`] }, (details, done) => {
    const fromEditor = !!win && !win.isDestroyed() && details.webContentsId === win.webContents.id;
    const requestHeaders = { ...details.requestHeaders };
    // Never one of the page's own: a page in the preview cannot set the secret, only fail to have it.
    for (const name of Object.keys(requestHeaders)) if (name.toLowerCase() === access.header) delete requestHeaders[name];
    if (fromEditor && sameOrigin(details.url, access.url)) requestHeaders[access.header] = access.secret;
    done({ requestHeaders });
  });
};

/** A siteorigin:// link handed to the app (#4578): asked about in the editor, whose window comes forward for it. */
function receiveLink(url: string) {
  if (!deepLinks.receive(url)) return;
  const w = win && !win.isDestroyed() ? win : null;
  if (!w || headless) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}
// macOS's links, heard from the start of the launch (early-links.ts). A second instance has quit by now.
if (onlyInstance) takeOverLinks(receiveLink);

/**
 * A folder (or file) the system handed to the app (#4563): dropped on its Dock icon, or named when it was started. Once
 * startup is done it is opened by the screen on show as one dropped on its window is, bringing up a window if there is
 * none, as a File menu command is.
 */
function receiveFolder(path: string) {
  if (installingUpdate) return;
  void started.then(() => chooseCommand('open-path', path));
}
// macOS's folders, dropped on the Dock icon or opened with the app, heard from the start of the launch too.
if (onlyInstance) takeOverFiles(receiveFolder);

// Another process of the app that ended (the GPU, a utility) is recorded, and the editor window left as it is.
app.on('child-process-gone', (_e, d) => {
  const details = { type: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name, serviceName: d.serviceName };
  const health = win && !win.isDestroyed() ? healths.get(win) : undefined;
  if (health) health.childGone(details);
  else if (logging) crashLog.write('health', JSON.stringify({ event: 'child-gone', outcome: 'logged', ...details }));
});

app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
  // The installer has the app: it starts the new version itself.
  if (installingUpdate) return;
  // Started again for a link (Windows and Linux, #4578): it is asked about, and brings up a window if there is none.
  const link = linkInArgs(argv);
  if (link) return receiveLink(link);
  // Started again naming a folder (#4563): it is opened as one dropped on the window is. The launch says which itself,
  // as it read its own arguments (null for none): they are read here only from a launch that said nothing, since this
  // instance's way of starting (packaged, or in development) may not be the other's.
  const said = additionalData !== null && typeof additionalData === 'object' && 'folder' in additionalData;
  const handed = said ? (additionalData as { folder: unknown }).folder : undefined;
  const folder = said
    ? typeof handed === 'string'
      ? handed
      : null
    : folderInArgs({ argv, defaultApp: process.defaultApp === true, cwd: workingDirectory });
  if (folder) return receiveFolder(folder);
  // On macOS the app can be running with no window; launching it again opens one, once startup is done.
  if (!win) {
    void started.then(() => {
      if (!win) void createWindow();
    });
    return;
  }
  if (headless) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app
  .whenReady()
  .then(async () => {
    perf.mark('launch.appReady');
    // Packaged builds carry the icon in the bundle; in development the dock would otherwise show Electron's.
    if (!app.isPackaged && !headless && process.platform === 'darwin') app.dock?.setIcon(join(here, '../../build/icon.png'));
    // Serve the packaged editor from an app-controlled secure origin.
    protocol.handle('app', (req) => {
      const url = new URL(req.url);
      // The recovery screen, when the editor window shows it (window-health.ts).
      if (url.host === RECOVERY_HOST) return recoveryResponse(url);
      // Only the editor's own host is served; app://anything-else is not part of the app.
      if (url.host !== 'editor') return new Response('Not found', { status: 404 });
      const root = rendererRoot();
      const file = normalize(join(root, decodeURIComponent(url.pathname)));
      const rel = relative(root, file);
      if (rel.startsWith('..') || isAbsolute(rel)) return new Response('Not found', { status: 404 });
      // The policy comes as a header too, so the page's own meta tag is never the only thing enforcing it.
      return net.fetch(pathToFileURL(file).toString()).then((res) => withEditorHeaders(res, file));
    });
    // Deny every permission request and check (camera, notifications, etc.) but the few the editor needs (its clipboard
    // writes, and reaching the preview server on this computer), and every download.
    // The microphone only while a dictation holds it (#4535).
    hardenEditorSession(electronSession.defaultSession, isEditorUrl, () => dictationService?.capturing() ?? false);
    // The website's icons are drawn in the media worker, from before any project opens.
    // Named by this build on this system: icons it drew for a project are taken as they are when that project is opened
    // again. The record of them is the app's own, in its profile.
    setSiteIconRenderer(renderSiteIconsInWorker, {
      id: `${app.getVersion()} ${BUILD.commit ?? 'unbundled'} ${BUILD.builtAt ?? ''} ${process.platform} ${release()}`,
      records: join(app.getPath('userData'), 'site-icons')
    });
    // An opening takes the website's files as the last publication left them when the record it kept proves nothing
    // they are made from changed (#4395). Named by this build, and kept only for one that is stamped and not served by
    // the development server, whose rebuilds keep one stamp. Its digests are the app's own, in its profile.
    setReopenRecords(
      BUILD.commit && !DEV_URL
        ? { id: `${app.getVersion()} ${BUILD.commit} ${BUILD.builtAt ?? ''}`, records: join(app.getPath('userData'), 'reopen-records') }
        : null
    );
    // A website handed to a host has each of its files hashed and searched for the user's secrets on the task threads,
    // never on this process (#4285).
    setDeployFileRunner((run) => runThreadTask<typeof import('./thread-tasks/deploy-file').default>('deploy-file', run));
    // An endpoint's or a params module's code is parsed on the task threads, never on this process (#4281).
    setEndpointCheckRunner((run) => runThreadTask<typeof import('./thread-tasks/endpoint-check').default>('endpoint-check', run));
    // A Git publication has each of its files named as Git names it, and searched for the user's secrets and for
    // credentials, on the task threads too (#4288).
    setPublicationFileRunner((run) => runThreadTask<typeof import('./thread-tasks/publication-file').default>('publication-file', run));
    // A website's photos, videos and recordings, and its finished build, are cleaned of their private metadata on the
    // task threads too, as they are exported or published (#4284).
    setExportCleanRunner((run) => runThreadTask<typeof import('./thread-tasks/export-clean').default>('export-clean', run));
    // What a new project's website tools need is worked out in a process of its own, never on this one (#961).
    setToolsCheck((req, signal) => toolsChecker.check(req, signal));
    // Every project's website tools are kept in one store in the app's data folder, each install shared by the projects
    // with its lock (#3826). What no project has used for a while is removed once the app has settled, and daily after;
    // never the entry of the project open now.
    setToolsStore(join(app.getPath('userData'), STORE_FOLDER), () => (controller.session ? [controller.session.dir] : []));
    const sweepTools = () => void sweepToolsStore().catch(() => undefined);
    setTimeout(sweepTools, TOOLS_SWEEP_DELAY_MS).unref();
    setInterval(sweepTools, TOOLS_SWEEP_EVERY_MS).unref();
    // Saved versions go to Git while Git snapshots are on in Settings (#1153), asked at each save; a version already in
    // Git is read through the same worker whatever the setting. Nothing starts the worker until one is.
    useVersionsGit({ enabled: async () => (await loadSettings()).settings.gitSnapshots, repository: (root) => gitClient.repository(root) });
    // Theme packs are verified once the first window is loading (createWindow): every request waits for them (handle()).
    registerIpc();
    const initialSettings = (await loadSettings()).settings;
    setDeveloperModeOn(initialSettings.developerMode);
    setAiFeaturesOn(initialSettings.ai.enabled);
    void followEditorModel(initialSettings.ai).catch(() => {});
    if (!aiFeaturesOn) controller.live.aiAvailable(null);
    refreshAutoAlt();
    setAskAiShortcut(initialSettings.shortcuts.askAi);
    // The menus, the first dialogs and the editor's first paint all read in the saved language.
    setLanguage(initialSettings.language);
    await setNativeLocale(editorLocale());
    setTold({ language, locale: nativeLocale() });
    if (logging && app.isPackaged && developerModeOn) beginTrace();
    // The About panel names this app and its version, not the Electron bundle a development build runs in, with the
    // build beside it (macOS shows `version` in brackets after the version).
    app.setAboutPanelOptions({ applicationName: app.name, applicationVersion: app.getVersion(), version: buildLabel(BUILD) });
    startUpdates();
    // Read from its saved copy now, and checked once launch has settled.
    if (onlyInstance) themeCatalogueService().start();
    // The archives ZIP exports left when the app last ended part way through one (#6373).
    if (onlyInstance) void controller.clearZipLeftovers();
    buildMenu();
    // File → Open Recent follows the list wherever it changes: an opening, Pin, Remove, a rename (#4146).
    onRecentsChanged(refreshRecentMenu);
    // A folder on a slow disk, shown unavailable because its check outlasted the wait, is offered as soon as it answers,
    // with nothing asked of any folder again.
    onRecentFound((dir) => {
      foundDuringRead.add(dir);
      if (!menuRecents.some((r) => r.dir === dir && r.missing)) return;
      setMenuRecents(menuRecents.map((r) => (r.dir === dir ? { ...r, missing: false } : r)));
      buildMenu();
    });
    refreshRecentMenu();
    markStarted();
    setStartedUp(true);
    // siteorigin:// links (#4578): this app registered for them, and the one it was started with (Windows and Linux
    // start the app with the link; macOS sends it as open-url, and the app started with one by hand takes it too).
    registerLinkScheme();
    const coldLink = linkInArgs(process.argv);
    if (coldLink) receiveLink(coldLink);
    // Started naming a folder (#4563): opened once the window's screen is ready, as one dropped on it is.
    else if (launchFolder) receiveFolder(launchFolder);
    // Saved credentials a change of their encryption left plain when the app last stopped.
    resumeCredentialProtection(app.getPath('userData')).catch((e: unknown) =>
      console.warn('Some saved credentials are still to be encrypted:', errorText(e))
    );
    // Pictures a sync was fetching when the app last stopped, never checked or imported (sources/spool.ts).
    void sweepSpools(sourceSpoolRoot());
    // A contributor's pictures that were arriving when the app last stopped, never staged (editorial/intake.ts).
    void sweepSpools(join(app.getPath('userData'), EDITORIAL_SPOOL));
    // Registered once, not per window: macOS brings up a new window after the last one closes.
    // With Appearance on System, the window's backing color follows this computer's setting (the editor follows it itself).
    nativeTheme.on('updated', () => applyWindowAppearance());
    // Registered before the first window loads: a first load that fails must not leave macOS without a way to open one.
    // Only the editor counts: the hidden windows of the AI's checks are never one to show.
    app.on('activate', () => {
      if (!win || win.isDestroyed()) void createWindow();
    });
    await createWindow();
    // A step of startup that fails says so as an uncaught error would: before startup is done, that the app could not start.
  })
  .catch(reportMainError);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// The media worker would be ended with the app anyway; stopping it first settles any import still waiting on it.
app.on('will-quit', () => {
  deepLinks.stop();
  layoutInspector.dispose();
  componentInspector.dispose();
  perf.stop();
  updates?.dispose();
  themeCatalogue?.dispose();
  catalogueImages?.dispose();
  // A theme download under way stops, and leaves nothing behind (what a stop part way leaves, the next launch clears).
  for (const install of catalogueInstalls.values()) install.abort.abort();
  // A sign-in through the browser still waiting for it leaves nothing listening on loopback.
  void controller.hostingSignInCancel();
  pastedImages.removeAll();
  controller.remote.dispose();
  stopMediaWorker();
  compileWorkers.stop();
  // Task threads end with the app's process; stopping them first settles every task still waiting on one.
  stopThreadPool();
  help.stop();
  stopPhotoDecoders();
  stopPostReads();
  // A model download keeps what it has, for Resume next time; the dictation engine ends.
  void dictationService?.dispose();
  stopEditorModels();
  stopSourceSyncs();
  stopGitWorker();
  stopCodeIntel();
  stopToolsChecks();
  // A new project's native modules still loading would outlive the app.
  stopWarmers();
});
