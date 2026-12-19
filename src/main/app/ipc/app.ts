/**
 * The editor's requests about the app itself: its themes, Help, settings, dictation, native dialogs and Figma.
 */
import { app, shell, dialog } from 'electron';
import { editorModels, followEditorModel } from '../editor-models';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { perf } from '../../perf';
import { externalLink } from '@shared/links';
import { suggestedProjectsFolder } from '../../controller';
import { installedCatalogue, packPreview, shippedPackCode, reviewedWithout } from '../../packs/installed';
import { PACK_FILE_EXTENSION, installPackFile, removeInstalledPack } from '../../packs/install-file';
import { installMissingTheme } from '../../packs/missing-theme';
import type { DeepLinkAnswer } from '@shared/deep-link';
import { tracing, stopTrace } from '../../trace';
import { credentialProtection, setCredentialProtection } from '../../credential-protection';
import {
  loadSettings,
  committedLanguage,
  settingsPatch,
  askedShortcut,
  siteOriginSession,
  updateSettings,
  currentShortcuts
} from '../../settings';
import { localServerKey } from '@shared/local';
import { RELAY_URL_ENV } from '@shared/live/relay-url';
import { searchProjectDesigns } from '@catalogue/design-search';
import { gitRuntime } from '../../git/process';
import { readTableFile, readFigmaFile, readTokenFile } from '../../text-file';
import { figma } from '../../figma';
import { nativeText, nativeLocale } from '../../i18n';
import { endStuckFrame } from '../../preview-frame-process';
import { errorText } from '../../main-errors';
import { PACK_VERSION_RE } from '@catalogue/pack';
import type { CatalogueImagePriority, ThemeInstallRequest, CatalogueReleaseInfo } from '@catalogue/theme-catalogue';
import {
  win,
  motionPreviewOf,
  aiFeaturesOn,
  setAiFeaturesOn,
  developerModeOn,
  setDeveloperModeOn,
  askAiShortcut,
  setAskAiShortcut,
  appearance,
  setAppearance,
  applyWindowAppearance,
  recordingShortcut,
  setRecordingShortcut
} from '../state';
import { appClipboard, controller, helpRequests } from '../services';
import { logging, beginTrace } from '../log';
import { buildDetails, buildMenu, popupApplicationMenu } from '../menu';
import { language, told, editorLocale, followLanguage } from '../language';
import {
  themeCatalogueService,
  themeCatalogue,
  catalogueImagesService,
  appDownloads,
  themeChanges,
  installGuards,
  checkReleaseNamed,
  installFromCatalogue,
  catalogueInstalls,
  currentMissingThemeOffer,
  checkedForOpening,
  changeThemesQuietly,
  neededThemeReusesBeyond,
  reloadDevThemes
} from '../themes';
import {
  startupDesigns,
  cloudTestAborts,
  imageDescriber,
  personalizer,
  startupChat,
  fixAbort,
  testAborts,
  autoAlt,
  refreshAutoAlt
} from '../providers';
import { projectAssistant, hostAi } from '../assistant';
import { dictation, MICROPHONE_SETTINGS } from '../dictation';
import { deepLinks } from '../links';
import { handle } from './handle';

export function registerAppRequests() {
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dev: !app.isPackaged }), { anytime: true });
  // Waits for the packs like the Copy requests that fill it: nothing is held before they are verified, and a copied
  // component names its theme's pack.
  handle('app:heldCopy', () => appClipboard.getStamped());
  // The canvas as a visitor who asks for reduced motion sees it (#3491): this window's own view, never the project's.
  handle('preview:setReducedMotion', (on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Reduced motion is on or off');
    if (!win) return false;
    return motionPreviewOf(win.webContents).set(on);
  });
  // A canvas preview frame that stopped answering (#4510): its process is ended, so the page loaded in its place gets one
  // of its own. Never the editor's.
  handle('app:endPreviewFrame', (frame: unknown, at: unknown) => {
    if (typeof frame !== 'string' || !frame || frame.length > 200) throw new Error('A frame is named');
    if (at !== null && (typeof at !== 'string' || at.length > 4000)) throw new Error('An address or none');
    if (!win) return 'none';
    // A page paused at a breakpoint answers nothing either: while the developer tools are open it is left as it is.
    if (win.webContents.isDevToolsOpened()) return 'debugging';
    return endStuckFrame(win.webContents.mainFrame, frame, at);
  });
  handle('app:catalogue', () => installedCatalogue());
  // The themes the catalogue offers (#4985), from the index verified last: never waits for the network.
  handle('app:themeCatalogue', () => themeCatalogueService().view());
  handle('app:searchDesigns', async (query, typeLabels, scope, held) => {
    const { view, installed } = await startupDesigns();
    return searchProjectDesigns(view, installed, query, typeLabels, scope, held);
  });
  // Checked again now (#4991): a picker's Try again. Joins a check under way, and fetches nothing in a launch that can't.
  handle('app:checkThemeCatalogue', async () => {
    const service = themeCatalogueService();
    // A quit under way waits for the check it may be making (quiesce): none is begun for it to wait on.
    if (!controller.quitting) await service.check();
    return service.view();
  });
  // Welcome on show (#5138): a launch that opens on it checks the catalogue now, not once launch has settled, and a
  // return to it checks again when the last check is a few minutes old. Before the themes are verified, never waiting.
  handle(
    'app:welcomeShown',
    () => {
      if (!controller.quitting) void themeCatalogue?.checkIfDue({ early: true });
    },
    { anytime: true }
  );
  // A cover or full-length render the catalogue offers, by its digest (#5062, #5139): the editor never fetches one itself.
  handle('app:catalogueImage', (sha256: string, priority?: CatalogueImagePriority) => {
    perf.count('catalogue.images');
    return catalogueImagesService().get(sha256, priority);
  });
  // Every picture of a release that lists them in a file of its own (#5877): asked for when a person looks past its covers.
  handle('app:cataloguePreviews', (sha256: string) => catalogueImagesService().previews(sha256));
  handle('app:savedPreviews', () => appDownloads.previews());
  handle('app:savedFonts', () => appDownloads.fonts());
  handle('app:download', (item) => appDownloads.run(item));
  handle('app:cancelDownload', (item) => appDownloads.cancel(item));
  handle('app:removeDownload', (item) => appDownloads.run(item, true));
  // For the failure screens (FailureScreen.tsx): the build to quote in a report, the themes folder, and Quit.
  handle('app:buildDetails', () => buildDetails(), { anytime: true });
  handle('app:showThemesFolder', async () => {
    // Electron's own words when the folder could not be opened, or '' when it was.
    const dir = installedCatalogue().userDir;
    if (!dir) return 'No themes folder';
    try {
      await mkdir(dir, { recursive: true });
    } catch (e) {
      return errorText(e);
    }
    return shell.openPath(dir);
  });
  handle('app:quit', () => app.quit(), { anytime: true });
  // Studio Help (#5805): the app's own documentation, never the project's, and read before any theme is verified.
  handle('help:list', (locale) => helpRequests.list(locale), { anytime: true, deviceOnly: true });
  handle('help:read', (ref, locale) => helpRequests.read(ref, locale), { anytime: true, deviceOnly: true });
  handle('help:search', (request) => helpRequests.search(request), { anytime: true, deviceOnly: true });
  handle('help:cancelSearch', (requestId) => helpRequests.cancelSearch(requestId), { anytime: true, deviceOnly: true });
  handle('packs:preview', (packId: unknown, file: unknown, release: unknown) => packPreview(packId, file, release));
  // My themes: install a theme from its .sopack file, and remove one.
  handle('packs:installFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: nativeText('dialogs.theme.installTitle'),
      properties: ['openFile'],
      filters: [{ name: nativeText('dialogs.theme.fileType'), extensions: [PACK_FILE_EXTENSION.slice(1)] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false as const, message: '', canceled: true };
    return themeChanges(async () => {
      const userDir = installedCatalogue().userDir || join(app.getPath('userData'), 'packs');
      // The first-party releases' code, also while a development release stands in for its theme (#3781). Registered
      // with the swap (installGuards' whileQuiet) once it is in place.
      return installPackFile(r.filePaths[0], userDir, shippedPackCode(), installGuards());
    });
  });
  // The theme catalogue (#4987): install the release a person chose, or a project pins, with its progress as
  // `packs:installProgress`, and cancel one.
  handle('app:installCatalogueTheme', (request: ThemeInstallRequest) => {
    const { requestId, theme, version, digest, ifMissing, update } = request;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) throw new Error('An install is named');
    checkReleaseNamed({ theme, version, digest });
    if (ifMissing !== undefined && typeof ifMissing !== 'boolean') throw new Error('Whether only a missing theme is installed');
    if (update !== undefined && typeof update !== 'boolean') throw new Error('Whether it updates an installed theme');
    return installFromCatalogue({
      requestId,
      theme,
      version,
      digest,
      ...(ifMissing ? { ifMissing } : {}),
      ...(update ? { update } : {}),
      ...(request.guest === true ? { guest: true } : {})
    });
  });
  // Whether the catalogue can install a release a live session's host names (#4995), and its size: from the index
  // verified last, once the saved copy has been read, never waiting for the network.
  handle('app:catalogueThemeRelease', async (want: { theme: string; version: string; digest: string }): Promise<CatalogueReleaseInfo> => {
    const { theme, version, digest } = want;
    checkReleaseNamed({ theme, version, digest });
    const catalogue = themeCatalogueService();
    await catalogue.ready();
    const found = catalogue.release({ theme, version, digest });
    if (!found.ok) return { ok: false, reason: found.code, message: found.reason };
    // The catalogue's own name for the theme, shown in place of whatever the host called it.
    return { ok: true, size: found.release.archive.size, ...(found.name ? { name: found.name } : {}) };
  });
  handle('app:cancelCatalogueThemeInstall', (requestId: string) => {
    catalogueInstalls.get(requestId)?.abort.abort();
  });
  // A project open read-only for want of its theme (#4993): what the catalogue offers for it, and downloading that and
  // reopening the project to edit it. Cancel is app:cancelCatalogueThemeInstall with the same request.
  handle('project:missingTheme', async (opening: string, check?: boolean) => {
    if (controller.missingThemeProject()?.opening !== opening) return null;
    const catalogue = themeCatalogueService();
    await catalogue.ready();
    // Check again, asked for by the person once they are back online: the check under way, or a new one.
    if (check) await catalogue.check();
    // Another project opened while the saved catalogue was read: this request was for the one before.
    if (controller.missingThemeProject()?.opening !== opening) return null;
    const offer = currentMissingThemeOffer();
    // No catalogue yet (its first check waits until launch has settled): checked now, once for each opening, and
    // `theme-catalog:changed` brings the answer.
    if (offer?.state === 'offline' && !checkedForOpening.has(opening)) {
      checkedForOpening.add(opening);
      void catalogue.check();
    }
    return offer;
  });
  handle(
    'project:installMissingTheme',
    (opening: string, request: { requestId: string; version: string; digest: string; update?: boolean }) => {
      const { requestId, version, digest, update } = request;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 100) throw new Error('An install is named');
      if (typeof version !== 'string' || version.length > 64 || !PACK_VERSION_RE.test(version)) throw new Error('A release version');
      if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('A manifest digest');
      if (update !== undefined && typeof update !== 'boolean') throw new Error('Whether it is an update');
      return installMissingTheme(
        { opening, requestId, version, digest, ...(update ? { update: true } : {}) },
        {
          current: () => controller.missingThemeProject(),
          offer: currentMissingThemeOffer,
          install: installFromCatalogue,
          reopen: (key, adopt) => controller.reopenWithTheme(key, adopt)
        }
      );
    }
  );
  handle('packs:remove', async (id: unknown) => {
    if (typeof id !== 'string') return { ok: false, message: 'That theme is not installed.' };
    return themeChanges(() =>
      changeThemesQuietly(
        async (): Promise<{ ok: true } | { ok: false; message: string }> => {
          // Against the project and the themes as the changes queued before it left them, with no opening or edit under
          // way: the themes the project needs (its own, and an AI run's checkpoint's) stay, and so does the code an
          // unsigned one of them reuses.
          if (controller.themeIdsInUse().includes(id))
            return { ok: false, message: 'The open project uses this theme. Open another project first.' };
          if (neededThemeReusesBeyond(reviewedWithout(id), undefined, true))
            return { ok: false, message: 'The open project’s theme reuses code from this theme. Open another project first.' };
          return removeInstalledPack(id, installedCatalogue().userDir);
        },
        (r) => r.ok
      )
    );
  });
  // Settings → Themes: load the development theme folders again after a rebuild (#3781), queued with installs and removals.
  handle('packs:reloadDev', () => themeChanges(reloadDevThemes));
  handle('app:editorModels', async () => (await editorModels((await loadSettings()).settings.ai)).status());
  handle('app:changeEditorModel', async (target, action, precision) =>
    (await editorModels((await loadSettings()).settings.ai)).act(target, action, precision)
  );
  // The language as it is on disk, never one still being written (#4565).
  handle('app:getSettings', async () => ({ ...(await loadSettings()).settings, language: committedLanguage() }));
  // Asked before Welcome's first paint, so it never waits for the theme packs.
  handle('app:editorLocale', () => nativeLocale(), { anytime: true });
  // On System, a language this computer moved to while the app ran is taken up when the app is next brought forward.
  app.on('browser-window-focus', () => {
    if (language === 'system' && told && editorLocale() !== told.locale) void followLanguage(language);
  });
  // Asked by Settings only while it shows Git snapshots: the first ask starts the Git worker and looks for the computer's Git.
  handle('app:gitRuntime', () => gitRuntime());
  handle('app:liveRelayEnv', () => process.env[RELAY_URL_ENV]?.trim() || null);
  handle('app:credentialProtection', () => credentialProtection(app.getPath('userData')));
  // On-device dictation (#4535), from Settings › Dictation and, later, the chat's microphone.
  handle('dictation:status', () => dictation().status());
  handle('dictation:download', (tier: unknown) => dictation().download(tier));
  handle('dictation:pause', (tier: unknown) => dictation().pause(tier));
  handle('dictation:remove', (tier: unknown) => dictation().remove(tier));
  handle('dictation:revealFolder', () => dictation().revealFolder());
  handle('dictation:openMicrophoneSettings', async () => {
    const link = MICROPHONE_SETTINGS[process.platform];
    if (link) await shell.openExternal(link);
  });
  handle('dictation:check', () => dictation().check());
  handle('dictation:start', (options: unknown) => dictation().start(options));
  handle('dictation:stop', (session: unknown, mode: unknown) => dictation().stop(session, mode));
  handle('app:setCredentialProtection', async (on: unknown) => {
    const dir = app.getPath('userData');
    if (typeof on !== 'boolean') return credentialProtection(dir);
    const failed = await setCredentialProtection(dir, on).then(
      () => null,
      (e: unknown) => errorText(e)
    );
    return { ...(await credentialProtection(dir)), ...(failed ? { failed } : {}) };
  });
  handle('app:setSettings', async (raw: unknown) => {
    const patch = settingsPatch(raw);
    // A shortcut that will be refused is refused before anything under way is stopped for this change.
    askedShortcut(patch);
    const before = (await loadSettings()).settings.ai;
    const aiBefore = aiFeaturesOn;
    const nextSize = patch.ai?.editorModel === undefined ? before.editorModel : patch.ai.editorModel;
    const precision = patch.ai?.editorPrecision ?? before.editorPrecision;
    const performance = patch.ai?.editorPerformance ?? before.editorPerformance;
    const memoryTarget = patch.ai?.editorMemoryTarget ?? before.editorMemoryTarget;
    const changingEditor =
      nextSize !== before.editorModel ||
      precision !== before.editorPrecision ||
      performance !== before.editorPerformance ||
      memoryTarget !== before.editorMemoryTarget;
    if (before.enabled && patch.ai?.enabled !== false && before.editorModel && nextSize !== undefined && changingEditor) {
      // A hosted default clears the loaded size. Guard that unload before saving, just like a size change.
      if (!(await (await editorModels(before)).switchSize(nextSize, precision, performance, memoryTarget)))
        return (await loadSettings()).settings;
    }
    // Turning AI features off (#3385) closes admission first, then ends whatever was under way: nothing more goes to
    // any provider, from this computer or for a collaborator.
    const aiOff = before.enabled && patch.ai?.enabled === false;
    if (aiOff) {
      setAiFeaturesOn(false);
      for (const test of cloudTestAborts) test.abort();
      imageDescriber.stopAll();
      personalizer.stopAll();
      startupChat.stop(undefined, 'ai-off');
      // A SiteOrigin AI session being issued stops, and the token in memory is forgotten.
      siteOriginSession().reset();
      // A guest's own request on the host's AI stops with it: nothing more is asked of a provider on its behalf.
      controller.remote.stopOwnAi();
    }
    // Withdrawing permission ends work in progress at once, which would otherwise keep sending to that server. The
    // work may have started on a remote server before the address in use changed, so the address is not checked.
    // Nor is the provider: another may have been chosen while that work runs.
    if (
      aiOff ||
      (before.local.allowRemote === true && patch.ai?.local && 'allowRemote' in patch.ai.local && patch.ai.local.allowRemote !== true)
    ) {
      projectAssistant.current?.stop();
      fixAbort?.abort();
      imageDescriber.stopProvider('local');
      startupChat.stopLocal();
      for (const test of testAborts) test.abort();
    }
    // A local chat's picture goes to the server the chat named (#4267): one being moved stops before Settings change in
    // memory, and again once they are saved, so nothing under way sends to the old address in between.
    const movesLocal =
      patch.ai?.local &&
      'baseURL' in patch.ai.local &&
      localServerKey(String(patch.ai.local.baseURL)) !== localServerKey(before.local.baseURL);
    if (movesLocal) imageDescriber.stopProvider('local');
    let s: Awaited<ReturnType<typeof updateSettings>>;
    let rebuildMenu = false;
    // Turned off, or on for another model (#4269): the description under way stops before Settings change.
    if (aiOff || (patch.ai && 'autoAltText' in patch.ai)) autoAlt.stop();
    try {
      s = await updateSettings(patch);
      // A picture being described for a local chat goes to the server the chat named (#4267): one moved to another
      // address stops it before it is sent, and a description asked for from now on finds the new one and is refused.
      if (localServerKey(s.ai.local.baseURL) !== localServerKey(before.local.baseURL)) imageDescriber.stopProvider('local');
      // Reload and the developer tools come and go with Developer mode.
      if (s.developerMode !== developerModeOn) {
        setDeveloperModeOn(s.developerMode);
        // A packaged build traces while Developer mode is on (a build run from the source always does).
        if (logging && app.isPackaged && developerModeOn && !tracing()) beginTrace();
        else if (logging && app.isPackaged && !developerModeOn) stopTrace();
        rebuildMenu = true;
        // The code workspace's checks run project code only while Developer mode is on.
        if (!s.developerMode) void controller.stopProjectChecks();
      }
    } finally {
      // AI features as main holds them now: a write that failed keeps the change in memory, as the renderer reads back.
      // View > AI Assistant and collaborators' access to this computer's AI come and go with them.
      const committedAi = (await loadSettings()).settings.ai;
      setAiFeaturesOn(committedAi.enabled);
      if (patch.ai && (changingEditor || 'editorModel' in patch.ai || 'enabled' in patch.ai)) await followEditorModel(committedAi);
      if (aiFeaturesOn !== aiBefore) {
        rebuildMenu = true;
        controller.live.aiAvailable(aiFeaturesOn ? hostAi : null);
      }
      // Reconcile View > AI Assistant's accelerator with the committed shortcut, including after a failed save rollback.
      const committedAskAi = currentShortcuts().askAi;
      if (committedAskAi !== askAiShortcut) {
        setAskAiShortcut(committedAskAi);
        rebuildMenu = true;
      }
      if (rebuildMenu) buildMenu();
      // Whether new images are described automatically follows any change to AI Settings (#4269).
      if (patch.ai) refreshAutoAlt();
      // The language on disk: a change still being written, or one whose write failed, is never shown.
      if (committedLanguage() !== told?.language) await followLanguage(committedLanguage());
    }
    // The editor redraws itself; Electron keeps following this computer, so the website preview never changes with it.
    if (s.appearance !== appearance) {
      setAppearance(s.appearance);
      applyWindowAppearance();
      controller.send('appearance', appearance);
    }
    return s;
  });
  // While Settings records a shortcut, the app's menus leave every key to it (Cmd/Ctrl+W, say, is refused there by
  // name rather than closing the window). The editor's page still sees every key press.
  handle('app:recordShortcut', (on: unknown) => {
    setRecordingShortcut(on === true);
    if (win && !win.isDestroyed()) win.webContents.setIgnoreMenuShortcuts(recordingShortcut);
  });
  // The menu button's (and F10's) application menu, for every screen, the failure screens' too (#1355).
  handle('menu:popup', (at: unknown) => popupApplicationMenu(at), { anytime: true });
  handle('app:chooseExternalEditor', () => controller.chooseExternalEditor());
  // The author's answer to a siteorigin:// link (#4578), by the ID it was asked with: the link itself never comes back.
  // Never waits for the themes: a link held unanswered would drop every link after it.
  handle('app:answerDeepLink', (id: number, choice: DeepLinkAnswer) => deepLinks.answer(id, choice), { anytime: true });
  handle(
    'app:openExternal',
    async (url: string) => {
      // Web pages, email addresses and phone numbers only, each checked: the link may come from the previewed site.
      const link = externalLink(url);
      if (link) await shell.openExternal(link.href);
    },
    { anytime: true }
  );
  handle('dialogs:chooseFolder', async (title: string, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('dialogs:chooseTableFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a spreadsheet of rows',
      buttonLabel: 'Read',
      properties: ['openFile'],
      filters: [{ name: 'CSV, TSV or Markdown', extensions: ['csv', 'tsv', 'txt', 'md'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readTableFile(r.filePaths[0]);
  });
  handle('dialogs:chooseFigmaFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a Figma frame’s JSON',
      buttonLabel: 'Import',
      properties: ['openFile'],
      filters: [{ name: 'Figma node JSON', extensions: ['json'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readFigmaFile(r.filePaths[0]);
  });
  handle('dialogs:chooseTokenFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a design tokens file or Figma variables export',
      buttonLabel: 'Read',
      properties: ['openFile'],
      filters: [{ name: 'Design tokens or Figma variables (JSON)', extensions: ['json', 'tokens'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readTokenFile(r.filePaths[0]);
  });
  handle('dialogs:defaultProjectsFolder', () => suggestedProjectsFolder());
  // Insert's Import from Figma by link (#5378): the app's own token, and a frame fetched with it.
  handle('figma:tokenStatus', () => figma.tokenStatus());
  handle('figma:setToken', (token: string | null) => figma.setToken(token));
  // A frame fetched for the project open as its import began brings its pictures into that project's Assets (#5383).
  handle('figma:fetchFrame', (link: string, token: string | null, opening?: string) =>
    figma.fetchFrame(
      link,
      token,
      opening === undefined ? undefined : (images, signal) => controller.stageFigmaImages(opening, images, signal)
    )
  );
  handle('figma:cancelFetch', () => figma.cancelFetch());
}
