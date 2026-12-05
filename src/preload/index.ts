import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { BuilderApi } from '@shared/api';
import { editorScheme } from '@shared/appearance';
import { PERF_ARG } from '@shared/perf';
import { chromePlatform } from '@shared/chrome-platform';
import { createReleaseGate } from './release-gate';

// The editor's first paint is in its Appearance: its root element is marked as soon as it exists, before any style
// is computed, with the Appearance saved now (asked for on every page load, so a reload is not left with an older
// one). The renderer keeps it up to date from then on (lib/appearance.ts). The preload is compiled with the main
// process code, without the DOM's types: the little it uses of the page is typed here.
interface Page {
  document: { documentElement: { dataset: Record<string, string | undefined> } | null };
  matchMedia(query: string): { matches: boolean };
  MutationObserver: new (cb: () => void) => { observe(target: unknown, opts: { childList: boolean }): void; disconnect(): void };
}
const page = globalThis as unknown as Page;
const appearance: unknown = ipcRenderer.sendSync('app:appearance');
const markAppearance = () => {
  const root = page.document.documentElement;
  if (!root) return false;
  if (!root.dataset.appearance) root.dataset.appearance = editorScheme(appearance, page.matchMedia('(prefers-color-scheme: dark)').matches);
  return true;
};
if (!markAppearance()) {
  const watch = new page.MutationObserver(() => markAppearance() && watch.disconnect());
  watch.observe(page.document, { childList: true });
}

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
// The renderer gives back what a closed project left, never while a project is being opened, made or joined (release-gate.ts).
const releaseGate = createReleaseGate(() => webFrame.clearCache());
const opening = (channel: string) => releaseGate.during(invoke(channel));
ipcRenderer.on('project:closed', () => releaseGate.closed());
const ALLOWED_EVENTS = new Set(['project:changed', 'project:closed', 'create:progress', 'review:progress', 'export:progress', 'hosting:progress', 'runtime:status', 'preview:load-failed', 'project-check:update', 'ai:event', 'appearance', 'inspect:request', 'component-preview:request', 'component-preview:cancel', 'preview-control:request', 'menu:command', 'menu:view-command', 'menu:history', 'menu:paste-plain', 'menu:open', 'input:key', 'lifecycle:request', 'projects:unpacking', 'projects:downloading', 'projects:opening', 'live:state', 'live:request', 'live:presence', 'remote:state', 'remote:changed', 'remote:reload', 'remote:presence', 'remote:ai', 'remote:notes', 'remote:undone', 'notes:changed', 'library:changed', 'packs:changed', 'preview:reduced-motion-lost']);

const api: BuilderApi = {
  platform: chromePlatform(process.argv, process.platform),
  zoomFactor: () => webFrame.getZoomFactor(),
  app: { info: invoke('app:info'), heldCopy: invoke('app:heldCopy'), catalogue: invoke('app:catalogue'), packPreview: invoke('packs:preview'), installTheme: invoke('packs:installFile'), removeTheme: invoke('packs:remove'), themeLicenses: invoke('packs:licenses'), addThemeLicense: invoke('packs:addLicense'), removeThemeLicense: invoke('packs:removeLicense'), themeStore: invoke('packs:store'), getSettings: invoke('app:getSettings'), gitRuntime: invoke('app:gitRuntime'), credentialProtection: invoke('app:credentialProtection'), setCredentialProtection: invoke('app:setCredentialProtection'), setSettings: invoke('app:setSettings'), openExternal: invoke('app:openExternal'), buildDetails: invoke('app:buildDetails'), showThemesFolder: invoke('app:showThemesFolder'), quit: invoke('app:quit'), recordShortcut: invoke('app:recordShortcut'), chooseExternalEditor: invoke('app:chooseExternalEditor'), releaseMemory: () => releaseGate.release() } as BuilderApi['app'],
  edit: { undo: invoke('edit:undo'), redo: invoke('edit:redo'), plainText: invoke('edit:plainText'), pasteAndMatchStyle: invoke('edit:pasteAndMatchStyle') } as BuilderApi['edit'],
  dialogs: { chooseFolder: invoke('dialogs:chooseFolder'), chooseImages: async () => [], chooseTableFile: invoke('dialogs:chooseTableFile'), defaultProjectsFolder: invoke('dialogs:defaultProjectsFolder') } as BuilderApi['dialogs'],
  projects: {
    recents: invoke('projects:recents'),
    removeRecent: invoke('projects:removeRecent'),
    pinRecent: invoke('projects:pinRecent'),
    create: opening('projects:create'),
    cancelCreate: invoke('projects:cancelCreate'),
    websiteTools: invoke('projects:websiteTools'),
    open: opening('projects:open'),
    keptPicture: invoke('projects:keptPicture'),
    cancelOpen: invoke('projects:cancelOpen'),
    warm: invoke('projects:warm'),
    trustAndOpen: opening('projects:trustAndOpen'),
    close: invoke('projects:close'),
    duplicate: invoke('projects:duplicate'),
    reveal: invoke('projects:reveal')
  } as BuilderApi['projects'],
  project: {
    snapshot: invoke('project:snapshot'),
    feed: invoke('project:feed'),
    resync: invoke('project:resync'),
    reloadFromDisk: invoke('project:reloadFromDisk'),
    apply: invoke('project:apply'),
    saveWhileAsking: invoke('project:saveWhileAsking'),
    previewRouteReady: invoke('project:previewRouteReady'),
    warmPreviewRoute: invoke('project:warmPreviewRoute'),
    keepPage: invoke('project:keepPage'),
    keepPlace: invoke('project:keepPlace'),
    copy: invoke('project:copy'),
    copyComponent: invoke('project:copyComponent'),
    undo: invoke('project:undo'),
    undoEntry: invoke('project:undoEntry'),
    reviewAiTurn: invoke('project:reviewAiTurn'),
    aiTurnCaptures: invoke('project:aiTurnCaptures'),
    revertAiTurn: invoke('project:revertAiTurn'),
    redo: invoke('project:redo'),
    stepHistory: invoke('project:stepHistory'),
    reviewImport: invoke('project:reviewImport'),
    importAssets: invoke('project:importAssets'),
    stagePastedImages: invoke('project:stagePastedImages'),
    releasePastedImages: invoke('project:releasePastedImages'),
    downloadImages: invoke('project:downloadImages'),
    exportComponent: invoke('project:exportComponent'),
    importComponent: invoke('project:importComponent'),
    savedComponents: invoke('project:savedComponents'),
    saveComponentToLibrary: invoke('project:saveComponentToLibrary'),
    removeSavedComponent: invoke('project:removeSavedComponent'),
    savedComponentThumb: invoke('project:savedComponentThumb'),
    renameSavedComponent: invoke('project:renameSavedComponent'),
    exportSavedComponent: invoke('project:exportSavedComponent'),
    insertSavedComponent: invoke('project:insertSavedComponent'),
    reviewPostImport: invoke('project:reviewPostImport'),
    refreshPostImport: invoke('project:refreshPostImport'),
    commitPostImport: invoke('project:commitPostImport'),
    cancelPostImport: invoke('project:cancelPostImport'),
    readRecordFile: invoke('project:readRecordFile'),
    exportCollectionCsv: invoke('project:exportCollectionCsv'),
    fontFile: invoke('project:fontFile'),
    addLibraryFont: invoke('project:addLibraryFont'),
    fontLibraryPreview: invoke('project:fontLibraryPreview'),
    fontsourceFamilies: invoke('project:fontsourceFamilies'),
    importThemeSamples: invoke('project:importThemeSamples'),
    testSource: invoke('project:testSource'),
    saveSource: invoke('project:saveSource'),
    syncSource: invoke('project:syncSource'),
    sourceSecretNames: invoke('project:sourceSecretNames'),
    setSourceSecret: invoke('project:setSourceSecret'),
    sourceSecretLinks: invoke('project:sourceSecretLinks'),
    linkSourceSecret: invoke('project:linkSourceSecret'),
    webCopyPlan: invoke('project:webCopyPlan'),
    makeWebCopy: invoke('project:makeWebCopy'),
    editImage: invoke('project:editImage'),
    locateEditSource: invoke('project:locateEditSource'),
    photoMetadata: invoke('project:photoMetadata'),
    locateAsset: invoke('project:locateAsset'),
    regenerateAssetCopies: invoke('project:regenerateAssetCopies'),
    listEndpoints: invoke('project:listEndpoints'),
    readEndpoint: invoke('project:readEndpoint'),
    saveEndpoint: invoke('project:saveEndpoint'),
    createEndpoint: invoke('project:createEndpoint'),
    deleteEndpoint: invoke('project:deleteEndpoint'),
    staticExportEndpoints: invoke('project:staticExportEndpoints'),
    publicEnv: invoke('project:publicEnv'),
    sendEndpointRequest: invoke('project:sendEndpointRequest'),
    stopEndpointRequest: invoke('project:stopEndpointRequest'),
    shopifyCatalogue: invoke('project:shopifyCatalogue'),
    stopShopifyCatalogue: invoke('project:stopShopifyCatalogue'),
    endpointEnvironment: invoke('project:endpointEnvironment'),
    changeEndpointVariable: invoke('project:changeEndpointVariable'),
    reloadEndpointEnvironment: invoke('project:reloadEndpointEnvironment'),
    shopifyStatus: invoke('project:shopifyStatus'),
    shopifyTest: invoke('project:shopifyTest'),
    shopifyCancel: invoke('project:shopifyCancel'),
    shopifySave: invoke('project:shopifySave'),
    shopifyDisconnect: invoke('project:shopifyDisconnect'),
    shopifyInstallEndpoints: invoke('project:shopifyInstallEndpoints'),
    shopifySetPrivateToken: invoke('project:shopifySetPrivateToken'),
    shopifyAllowDemo: invoke('project:shopifyAllowDemo'),
    shopifyRemap: invoke('project:shopifyRemap'),
    checkEndpoint: invoke('project:checkEndpoint'),
    storage: invoke('project:storage'),
    reclaimStorage: invoke('project:reclaimStorage'),
    saveVersion: invoke('project:saveVersion'),
    reviewVersion: invoke('project:reviewVersion'),
    restoreVersion: invoke('project:restoreVersion'),
    renameVersion: invoke('project:renameVersion'),
    pinVersion: invoke('project:pinVersion'),
    deleteVersion: invoke('project:deleteVersion'),
    exportSource: invoke('project:exportSource'),
    exportStatic: invoke('project:exportStatic'),
    stopExport: invoke('project:stopExport'),
    recheckExportPages: invoke('project:recheckExportPages'),
    hostingStatus: invoke('project:hostingStatus'),
    hostingConnect: invoke('project:hostingConnect'),
    hostingDisconnect: invoke('project:hostingDisconnect'),
    hostingConnectionUsers: invoke('project:hostingConnectionUsers'),
    hostingSignIn: invoke('project:hostingSignIn'),
    hostingSignInCancel: invoke('project:hostingSignInCancel'),
    hostingListSites: invoke('project:hostingListSites'),
    hostingCreateSite: invoke('project:hostingCreateSite'),
    hostingBinding: invoke('project:hostingBinding'),
    hostingSetBinding: invoke('project:hostingSetBinding'),
    hostingProductionUrl: invoke('project:hostingProductionUrl'),
    hostingVisitorAccess: invoke('project:hostingVisitorAccess'),
    hostingSetWebServer: invoke('project:hostingSetWebServer'),
    hostingBrowseWebServer: invoke('project:hostingBrowseWebServer'),
    hostingTrustServer: invoke('project:hostingTrustServer'),
    hostingConfirmWebServerApp: invoke('project:hostingConfirmWebServerApp'),
    hostingPublish: invoke('project:hostingPublish'),
    hostingCancel: invoke('project:hostingCancel'),
    hostingRestartApp: invoke('project:hostingRestartApp'),
    hostingCheckLive: invoke('project:hostingCheckLive'),
    publishingFormer: invoke('project:publishingFormer'),
    publishingAdopt: invoke('project:publishingAdopt'),
    hostingEnv: invoke('project:hostingEnv'),
    hostingSetEnv: invoke('project:hostingSetEnv'),
    hostingRemoveEnv: invoke('project:hostingRemoveEnv'),
    hostingDomains: invoke('project:hostingDomains'),
    hostingAddDomain: invoke('project:hostingAddDomain'),
    hostingCheckDomain: invoke('project:hostingCheckDomain'),
    hostingDomainDns: invoke('project:hostingDomainDns'),
    hostingDnsManager: invoke('project:hostingDnsManager'),
    hostingRemoveDomain: invoke('project:hostingRemoveDomain'),
    gitRemoteStatus: invoke('project:gitRemoteStatus'),
    gitRemoteConnect: invoke('project:gitRemoteConnect'),
    gitRemoteDisconnect: invoke('project:gitRemoteDisconnect'),
    gitRemoteCheck: invoke('project:gitRemoteCheck'),
    gitRemotePublish: invoke('project:gitRemotePublish'),
    gitRemoteCancel: invoke('project:gitRemoteCancel'),
    gitPublicationAuthor: invoke('project:gitPublicationAuthor'),
    gitSetPublicationAuthor: invoke('project:gitSetPublicationAuthor'),
    reviewEditions: invoke('project:reviewEditions'),
    captureReviewEdition: invoke('project:captureReviewEdition'),
    stopReviewCapture: invoke('project:stopReviewCapture'),
    exportReviewSheet: invoke('project:exportReviewSheet'),
    deleteReviewEdition: invoke('project:deleteReviewEdition'),
    retryPreview: invoke('project:retryPreview'),
    prepareComponentPreview: invoke('project:prepareComponentPreview'),
    releaseComponentPreview: invoke('project:releaseComponentPreview'),
    componentThumb: invoke('project:componentThumb'),
    repairDependencies: invoke('project:repairDependencies'),
    packages: invoke('project:packages'),
    changePackage: invoke('project:changePackage'),
    readSource: invoke('project:readSource'),
    generatedSource: invoke('project:generatedSource'),
    restoreGenerated: invoke('project:restoreGenerated'),
    resolveConflict: invoke('project:resolveConflict'),
    compareConflict: invoke('project:compareConflict'),
    readSavedCopy: invoke('project:readSavedCopy'),
    dismissSavedCopy: invoke('project:dismissSavedCopy'),
    restoreSavedCopy: invoke('project:restoreSavedCopy'),
    unlock: opening('project:unlock'),
    setEditingMode: invoke('project:setEditingMode'),
    setPublishPostsLive: invoke('project:setPublishPostsLive'),
    saveLocalState: invoke('project:saveLocalState'),
    validateSource: invoke('project:validateSource'),
    flush: invoke('project:flush'),
    codeFiles: invoke('project:codeFiles'),
    readCodeFile: invoke('project:readCodeFile'),
    saveCodeFile: invoke('project:saveCodeFile'),
    createCodeFile: invoke('project:createCodeFile'),
    renameCodeFile: invoke('project:renameCodeFile'),
    deleteCodeFile: invoke('project:deleteCodeFile'),
    openInEditor: invoke('project:openInEditor'),
    runCheck: invoke('project:runCheck'),
    stopCheck: invoke('project:stopCheck'),
    checks: invoke('project:checks'),
    previewLog: invoke('project:previewLog')
  } as BuilderApi['project'],
  ai: {
    providers: invoke('ai:providers'),
    setKey: invoke('ai:setKey'),
    connect: invoke('ai:connect'),
    testProvider: invoke('ai:test'),
    localModels: invoke('ai:localModels'),
    localContext: invoke('ai:localContext'),
    conversations: invoke('ai:conversations'),
    newConversation: invoke('ai:newConversation'),
    openConversation: invoke('ai:openConversation'),
    readConversation: invoke('ai:readConversation'),
    renameConversation: invoke('ai:renameConversation'),
    deleteConversation: invoke('ai:deleteConversation'),
    clearHistory: invoke('ai:clearHistory'),
    send: invoke('ai:send'),
    chooseTextFiles: invoke('ai:chooseTextFiles'),
    saveGeneratedFile: invoke('ai:saveGeneratedFile'),
    stop: invoke('ai:stop'),
    answer: invoke('ai:answer'),
    undoTurn: invoke('ai:undoTurn'),
    fixCode: invoke('ai:fixCode'),
    cancelFix: invoke('ai:cancelFix')
  } as BuilderApi['ai'],
  notes: {
    list: invoke('notes:list'),
    add: invoke('notes:add'),
    resolve: invoke('notes:resolve'),
    delete: invoke('notes:delete')
  } as BuilderApi['notes'],
  live: {
    start: invoke('live:start'),
    stop: invoke('live:stop'),
    admit: invoke('live:admit'),
    decline: invoke('live:decline'),
    setRole: invoke('live:setRole'),
    setGuestExpiry: invoke('live:setGuestExpiry'),
    kick: invoke('live:kick'),
    setLocked: invoke('live:setLocked'),
    setGuestNotes: invoke('live:setGuestNotes'),
    extend: invoke('live:extend'),
    presence: invoke('live:presence'),
    setAi: invoke('live:setAi'),
    state: invoke('live:state')
  } as BuilderApi['live'],
  remote: {
    join: opening('remote:join'),
    leave: invoke('remote:leave'),
    state: invoke('remote:state'),
    snapshot: invoke('remote:snapshot'),
    apply: invoke('remote:apply'),
    presence: invoke('remote:presence'),
    ai: invoke('remote:ai'),
    aiSend: invoke('remote:aiSend'),
    aiStop: invoke('remote:aiStop'),
    aiAnswer: invoke('remote:aiAnswer'),
    notes: invoke('remote:notes'),
    addNote: invoke('remote:addNote'),
    resolveNote: invoke('remote:resolveNote'),
    deleteNote: invoke('remote:deleteNote')
  } as BuilderApi['remote'],
  on: ((channel: string, cb: (payload: unknown) => void) => {
    if (!ALLOWED_EVENTS.has(channel)) throw new Error(`Unknown channel ${channel}`);
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }) as BuilderApi['on'],
  inspectResult: (requestId, report) => ipcRenderer.send('inspect:result', requestId, report),
  componentPreviewResult: (requestId, results) => ipcRenderer.send('component-preview:result', requestId, results),
  previewControlResult: (requestId, result) => ipcRenderer.send('preview-control:result', requestId, result),
  setPreviewReducedMotion: (on) => ipcRenderer.invoke('preview:setReducedMotion', on),
  trace: (area, message) => ipcRenderer.send('app:trace', area, message),
  menuReady: () => ipcRenderer.send('menu:ready'),
  menuReceived: (id) => ipcRenderer.send('menu:received', id),
  menuViewState: (state) => ipcRenderer.send('menu:view-state', state),
  popupMenu: (at) => ipcRenderer.invoke('menu:popup', at),
  leaveResult: (requestId, answer) => ipcRenderer.send('lifecycle:result', requestId, answer),
  pathForFile: (file: File) => webUtils.getPathForFile(file)
};

contextBridge.exposeInMainWorld('builder', api);
// Timing marks (src/shared/perf.ts), offered only while they are on: the main process gives this window PERF_ARG then.
if (process.argv.includes(PERF_ARG)) contextBridge.exposeInMainWorld('builderPerf', { send: (record: unknown) => ipcRenderer.send('perf:record', record) });
// Development-only hooks; the main process registers these handlers only in unpackaged builds.
contextBridge.exposeInMainWorld('builderTest', {
  exportStatic: invoke('test:exportStatic'),
  exportSource: invoke('test:exportSource'),
  preparePublication: invoke('test:preparePublication'),
  publicationStatus: invoke('test:publicationStatus'),
  previewComponent: invoke('test:previewComponent'),
  thumbCaptures: invoke('test:thumbCaptures'),
  inspectLayout: invoke('test:inspectLayout'),
  exportComponent: invoke('test:exportComponent'),
  importComponent: invoke('test:importComponent')
});
