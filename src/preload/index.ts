import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { BuilderApi } from '@shared/api';
import { editorScheme } from '@shared/appearance';
import { PERF_ARG } from '@shared/perf';
import { chromePlatform } from '@shared/chrome-platform';
import { createBridge } from './bridge';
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

// Every request's method, built from the IPC contract (bridge.ts): each calls its own channel.
const bridge = createBridge((channel, ...args) => ipcRenderer.invoke(channel, ...args));
// The renderer gives back what a closed project left, never while a project is being opened, made or joined (release-gate.ts).
const releaseGate = createReleaseGate(() => webFrame.clearCache());
ipcRenderer.on('project:closed', () => releaseGate.closed());
const ALLOWED_EVENTS = new Set([
  'project:changed',
  'project:closed',
  'editorial:review-changed',
  'create:progress',
  'review:progress',
  'export:progress',
  'posts:readProgress',
  'hosting:progress',
  'runtime:status',
  'packages:progress',
  'preview:load-failed',
  'project-check:update',
  'ai:event',
  'ai:followSite',
  'ai:bundledModel',
  'app:editorModels',
  'ai:personalizeProgress',
  'ai:startupChat',
  'appearance',
  'locale',
  'dictation:models',
  'dictation:event',
  'preview-control:request',
  'menu:command',
  'menu:view-command',
  'menu:history',
  'menu:paste-plain',
  'menu:open',
  'deep-link:request',
  'input:key',
  'input:escape-up',
  'lifecycle:request',
  'projects:unpacking',
  'projects:downloading',
  'projects:opening',
  'live:state',
  'live:request',
  'live:presence',
  'live:element-lock',
  'remote:state',
  'remote:changed',
  'remote:reload',
  'remote:presence',
  'remote:ai',
  'remote:notes',
  'remote:undone',
  'remote:element-lock',
  'notes:changed',
  'library:changed',
  'packs:changed',
  'theme-catalog:changed',
  'app:downloadProgress',
  'packs:installProgress',
  'preview:reduced-motion-lost'
]);

const projects = bridge.namespace('projects');
const remote = bridge.namespace('remote');
const project = bridge.namespace('project');
const api: BuilderApi = {
  ...bridge.top(),
  platform: chromePlatform(process.argv, process.platform),
  zoomFactor: () => webFrame.getZoomFactor(),
  app: { ...bridge.namespace('app'), releaseMemory: () => releaseGate.release() },
  edit: bridge.namespace('edit'),
  figma: bridge.namespace('figma'),
  help: bridge.namespace('help'),
  dialogs: { ...bridge.namespace('dialogs'), chooseImages: async () => [] },
  projects: {
    ...projects,
    create: releaseGate.during(projects.create),
    open: releaseGate.during(projects.open),
    trustAndOpen: releaseGate.during(projects.trustAndOpen)
  },
  project: {
    ...project,
    unlock: releaseGate.during(project.unlock),
    installMissingTheme: releaseGate.during(project.installMissingTheme),
    // Files to send off this computer are only ever ones the author dropped or chose: a page names File objects, whose
    // paths are read here, and never writes a path itself (#4643). Without files, the main process asks with a chooser.
    mediaHostUpload: (request: { id: string; folder: string; files?: File[] }, opening: string) =>
      ipcRenderer.invoke(
        'project:mediaHostUpload',
        {
          id: request?.id,
          folder: request?.folder,
          ...(request?.files ? { paths: Array.from(request.files, (f) => webUtils.getPathForFile(f)) } : {})
        },
        opening
      ),
    mediaHostReplace: (request: { id: string; key: string; file?: File }, opening: string) =>
      ipcRenderer.invoke(
        'project:mediaHostReplace',
        { id: request?.id, key: request?.key, ...(request?.file ? { path: webUtils.getPathForFile(request.file) } : {}) },
        opening
      )
  } as BuilderApi['project'],
  ai: {
    ...bridge.namespace('ai'),
    // The renderer may supply only a File from the drop. Resolve its path on this side of the bridge.
    choosePageFolder: (file?: File) =>
      file === undefined
        ? ipcRenderer.invoke('ai:choosePageFolder')
        : ipcRenderer.invoke('ai:choosePageFolder', webUtils.getPathForFile(file))
  } as BuilderApi['ai'],
  notes: bridge.namespace('notes'),
  live: bridge.namespace('live'),
  // Audio is sent, not asked: a batch every eighth of a second.
  dictation: {
    ...bridge.namespace('dictation'),
    audio: (session: number, samples: Float32Array) => ipcRenderer.send('dictation:audio', session, samples)
  },
  remote: { ...remote, join: releaseGate.during(remote.join) },
  on: ((channel: string, cb: (payload: unknown) => void) => {
    if (!ALLOWED_EVENTS.has(channel)) throw new Error(`Unknown channel ${channel}`);
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }) as BuilderApi['on'],
  previewControlResult: (requestId, result) => ipcRenderer.send('preview-control:result', requestId, result),
  setPreviewScheme: (scheme) => ipcRenderer.send('preview:scheme', scheme),
  trace: (area, message) => ipcRenderer.send('app:trace', area, message),
  menuReady: () => ipcRenderer.send('menu:ready'),
  menuReceived: (id) => ipcRenderer.send('menu:received', id),
  menuViewState: (state) => ipcRenderer.send('menu:view-state', state),
  menuDialogState: (state) => ipcRenderer.send('menu:dialog-state', state),
  leaveResult: (requestId, answer) => ipcRenderer.send('lifecycle:result', requestId, answer),
  pathForFile: (file: File) => webUtils.getPathForFile(file)
};

contextBridge.exposeInMainWorld('builder', api);
// Timing marks (src/shared/perf.ts), offered only while they are on: the main process gives this window PERF_ARG then.
if (process.argv.includes(PERF_ARG))
  contextBridge.exposeInMainWorld('builderPerf', { send: (record: unknown) => ipcRenderer.send('perf:record', record) });
// Development-only hooks; the main process registers these handlers only in unpackaged builds.
contextBridge.exposeInMainWorld('builderTest', bridge.namespace('test'));
