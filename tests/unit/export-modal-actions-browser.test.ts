/**
 * The Export dialog's two exports in a real browser, with the app's own styles (#1112): however many readiness
 * warnings the dialog lists, both stay in view and in reach while the warnings scroll, down to the smallest window.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { SHOPIFY_UNCONNECTED, shopUnconnectedNote, validateState } from '@pipeline/validate';
import { installComponent, makeInstance } from '@engine/install';
import type { EditOperation } from '@shared/ops';
import { SCHEMA_VERSION, type HandoverPublication, type ProjectState } from '@shared/types';
import { publicationIds, publicationPlan } from '@generator/checks';
import { HOST_MARK_PATHS } from '@shared/host-marks';
import {
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  HOSTING_PROVIDERS,
  HOSTING_PROVIDER_LABELS,
  NETLIFY_TOKEN_URL,
  VERCEL_TOKENS_URL
} from '@shared/hosting';
import { withBuiltin } from './helpers/builtin-form';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://export-modal.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
/**
 * The editor's text is the system's own (--font: SF Pro on macOS, Segoe UI on Windows, whatever Linux has), which
 * set the dialog's lines at different widths, so whether its warnings outgrow a window depended on the computer the
 * test ran on. The page sets them in one font everywhere, Inter (a dependency of the app already), as wide as SF Pro.
 */
const UI_FONT = readFileSync(resolve('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'));
const UI_FONT_CSS = `<style>@font-face { font-family: 'Test UI'; src: url(/ui-font.woff2) format('woff2'); font-weight: 100 900; } :root { --font: 'Test UI', sans-serif; }</style>`;

/** Disconnect's question (#3080), answered with its confirm button (Disconnect, or Sign out for a sign-in) or Cancel. */
const answerDisconnect = (page: Page, answer: 'Disconnect' | 'Sign out' | 'Cancel') =>
  page
    .getByRole('dialog', { name: /^(Disconnect|Sign out of) / })
    .getByRole('button', { name: answer, exact: true })
    .click();

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  "import { flushSync } from 'react-dom';",
  `import { retainRefused } from ${renderer('lib/pending')};`,
  `import { markDraft } from ${renderer('store')};`,
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { useStore } from ${renderer('store')};`,
  // The shown project's notes read as the app reads them (#4037), for a test to start.
  `import { followNotes } from ${renderer('lib/notes-feed')};`,
  'window.__followNotes = followNotes;',
  // The project, made here with the theme packs loaded (tests/unit/setup.ts), as a snapshot brings it.
  'const state = window.__project;',
  // Opened on Export files unless a test asks for the dialog another way (#2497).
  // Developer mode on when a test asks (#2798): the Publish dialog then shows the way it publishes as a choice.
  'if (window.__developer) useStore.setState((s) => ({ settings: { ...s.settings, developerMode: true } }));',
  // A field with no draft of its own to follow (a collection table's cell) keeps text it refused.
  'window.__refuse = (message) => flushSync(() => { markDraft("cell", true); retainRefused("cell", message, { focus: () => undefined, isConnected: true }); });',
  'window.__unfinished = (key, on) => flushSync(() => markDraft(key, on));',
  'window.__setDeveloper = (on) => flushSync(() => useStore.setState((s) => ({ settings: { ...s.settings, developerMode: on } })));',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: window.__ask ?? { kind: 'export', tab: 'files' }, keptSamples: [], firstSteps: window.__steps ?? null, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: window.__recent, unexported: window.__unexported, outdatedExports: window.__outdated, diagnostics: [] } }));",
  "const root = createRoot(document.getElementById('root'));",
  "const draw = (open) => flushSync(() => root.render(h('div', null, open ? h(ExportModal) : null, h(ConfirmHost))));",
  'draw(true);',
  // The dialog closed and opened again, as a button that leads to a setting and Publish do.
  'window.__reopen = () => { draw(false); flushSync(() => useStore.setState({ modal: { kind: "export" } })); draw(true); };',
  // Whether Get started has ticked its last step, for a test that gives the project a list.
  'window.__online = () => !!useStore.getState().firstSteps?.online;',
  // What the dialog hands over to, for a test to read: the dialog itself stays drawn.
  'useStore.subscribe((s) => void ((window.__modal = s.modal), (window.__rightTab = s.rightTab), (window.__site = [s.workspace, s.siteSettingsGroup]), (window.__post = s.post && { ...s.post, tab: s.leftTab, view: s.postView }), (window.__content = [s.leftTab, s.contentCollection])));',
  // How each source's last syncs went (#2812), as the main process reports them after a sync.
  'window.__setSyncStatus = (sourceSyncStatus) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, sourceSyncStatus } })));',
  // What the main process reports later (the preview's state), for a test to send.
  'window.__setRuntime = (runtime) => flushSync(() => useStore.setState({ runtime }));',
  // An edit still being saved, held until the test lets it land: an export waits for it (#1891).
  `import { registerFlush } from ${renderer('lib/pending')};`,
  'window.__holdEdits = () => { let release; const held = new Promise((r) => (release = r)); const gone = registerFlush(() => held); return () => (release(), gone()); };',
  // The project changed meanwhile (by a collaborator, say), for a test to send.
  // Publish changes from the toolbar (#2650), the dialog opened at what it found, and Open details' kept outcome.
  `import { openPublishDialog, publishChanges } from ${renderer('lib/publish-changes')};`,
  `import { keepOutcome } from ${renderer('lib/hosting-run')};`,
  'window.__publishChanges = publishChanges; window.__openPublishDialog = openPublishDialog; window.__keepOutcome = keepOutcome; window.__store = useStore;',
  'window.__reopenAt = (focus) => { draw(false); flushSync(() => useStore.setState({ modal: { kind: "export", focus } })); draw(true); };',
  'window.__setOpening = (workspaceKey) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, workspaceKey } })));',
  'window.__setProject = (state) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state, revision: s.snapshot.revision + 1 } })));',
  'window.__getProject = () => useStore.getState().snapshot.state;',
  // The project opened read-only (another window has it, say), for a test to send.
  'window.__setReadOnly = (reason) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason } } })));',
  // The recent exports the main process lists after an export, or a later check of its pages, for a bridge to send.
  'window.__setRecent = (recentExports) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, recentExports } })));'
].join('\n');

/**
 * Git, the destination beside the hosts on Publish to web, reads its connection and its author as the dialog opens: as
 * the main process answers a project with neither, for a bridge's project calls to end with.
 */
const NO_GIT = `: key === 'gitRemoteStatus' ? async () => ({ ok: true, remote: null })
    : key === 'gitPublicationAuthor' ? async () => ({ ok: true, saved: null, suggested: {} })`;

/** The preload bridge: every call answers nothing, but Git's, which answer no repository. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const project = new Proxy({}, { get: (_, key) => typeof key === 'symbol' ? undefined
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/** The bridge with the website export counted on window.__exports, answering as a build that names nothing would. */
const EXPORT_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__exports = 0;
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportStatic' ? async () => (window.__exports++, { ok: false, message: 'The production build failed.', warnings: ['Error: boom'], details: 'Error: boom' })
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/** The bridge answering the website export as a build stopped by a Head code address outside the site's mount (#1867). */
const MOUNT_BRIDGE = EXPORT_BRIDGE.replace(
  "{ ok: false, message: 'The production build failed.', warnings: ['Error: boom'], details: 'Error: boom' }",
  "{ ok: false, message: 'Head code links to /assets/a.svg, which is outside the website’s address /walk/, so the website cannot be built.', warnings: [], details: 'prerender_path_outside_base', pageId: window.__project.site.homePageId, fixes: [{ kind: 'site', field: 'headCode' }, { kind: 'site', field: 'baseUrl' }] }"
);

/**
 * The bridge for a static website with two endpoints that need a server (#2141): the dialog is told their routes, the
 * export answers as a build adapter-static stopped at them, and turning Developer mode on is recorded on
 * window.__settings.
 */
const ENDPOINTS_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__settings = [];
  const project = new Proxy({}, { get: (_, key) =>
    key === 'staticExportEndpoints' ? async (opening) => (opening === 'w1' ? { ok: true, routes: window.__routes ?? ['/api/search', '/api/posts/[id]'], pageModules: window.__pageModules, complete: true } : { ok: false, message: 'No project is open.' })
    : key === 'publicEnv' ? async () => ({ ok: true, variables: [] })
    : key === 'exportStatic' ? async () => (window.__exports = (window.__exports ?? 0) + 1, { ok: false, message: 'The website is set to Static site, which cannot answer API endpoints that need a server.', warnings: [], details: 'Encountered dynamic routes', fixes: [{ kind: 'siteSection', section: 'site-deployment' }, { kind: 'siteSection', section: 'site-endpoints' }] })
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) =>
    key === 'setSettings' ? async (patch) => (window.__settings.push(patch), { developerMode: !!patch.developerMode, ai: { models: {}, local: {} } })
    : any('app.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge with the store's count for the website card (#3605) held until the test settles it (window.__settle, the
 * last asked), each count and stop recorded on window.__calls.
 */
const COUNT_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__settle = null;
  const project = new Proxy({}, { get: (_, key) =>
    key === 'shopifyCatalogueCount' ? (...a) => new Promise((resolve) => { window.__calls.push(['count', ...a]); window.__settle = resolve; })
    : key === 'stopShopifyCatalogue' ? async (...a) => void window.__calls.push(['stop', ...a])
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge with the website export held until the test settles it (window.__settle), each export and stop recorded on
 * window.__calls, and the export's stages sent by the test with window.__emit (#1891).
 */
const CANCEL_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__settle = null;
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportStatic' ? (...a) => new Promise((resolve) => { window.__calls.push(['export', ...a]); window.__settle = resolve; })
    : key === 'stopExport' ? async (...a) => void window.__calls.push(['stop', ...a])
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  const listeners = new Map();
  const on = (channel, cb) => {
    listeners.set(channel, [...(listeners.get(channel) ?? []), cb]);
    return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((f) => f !== cb));
  };
  window.__emit = (channel, payload) => (listeners.get(channel) ?? []).forEach((cb) => cb(payload));
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'on' ? on : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge with the website export answering in turn from window.__answers (#1892), each call's arguments recorded on
 * window.__calls.
 */
const LATER_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__answers = [
    { ok: true, path: '/exports/test-studio-site', message: 'Exported 1 page.', warnings: [], notes: [], revision: 4, laterEdits: true },
    { ok: false, message: '', warnings: [] },
    { ok: true, path: '/exports/test-studio-site-2', message: 'Exported 1 page.', warnings: [], notes: [], revision: 6 }
  ];
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportStatic' ? async (...a) => (window.__calls.push(a), window.__answers.shift())
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/** The bridge answering each editable export as delivered, its arguments recorded on window.__calls. */
const NOTES_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__answers = [{ ok: false, message: '', warnings: [] }, { ok: false, message: 'Resolve file conflicts before exporting.', warnings: [] }, { ok: true, path: '/exports/test-studio-source', message: 'Editable project exported.', warnings: [], notes: [], revision: 1 }];
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportSource' ? async (...a) => (window.__calls.push(a), window.__answers.shift() ?? { ok: false, message: '', warnings: [] })
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge answering the website export as delivered, with the browser check out of time for 271 of its 600 pages
 * (#1890), listed with its preview; checking them again (recorded on window.__rechecks) finds them all working.
 */
const PARTLY_CHECKED_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const unchecked = Array.from({ length: 271 }, (_, i) => ({ route: '/posts/post-' + (i + 330) + '/', title: 'Post ' + (i + 330), detail: 'the export ran out of time to open it' }));
  const check = { id: 'delivery-1', total: 600, basePath: '/studio', unchecked, failed: [] };
  const row = (browserCheck) => ({ kind: 'site', format: 'folder', path: '/exports/site', exportedAt: '2026-11-29T09:00:00.000Z', revision: 1, notes: [], previewUrl: 'http://127.0.0.1:4000/studio/', browserCheck });
  window.__rechecks = [];
  // The test page is not a secure context, so it has no clipboard of its own: what is copied is kept here.
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void (window.__copied = text) } });
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportStatic' ? async () => (window.__setRecent([row(check)]), { ok: true, path: '/exports/site', message: 'Exported 3 pages and 597 entries from Posts.', warnings: [], notes: [], revision: 1, previewUrl: 'http://127.0.0.1:4000/studio/', browserCheck: check })
    : key === 'recheckExportPages' ? async (id) => {
        window.__rechecks.push(id);
        const done = { ...check, unchecked: [] };
        window.__setRecent([row(done)]);
        return { ok: true, check: done, passed: 271 };
      }
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/** The bridge with the editable export's calls recorded on window.__sourceCalls, each answered as a cancelled chooser (#2140). */
const SOURCE_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__sourceCalls = [];
  const project = new Proxy({}, { get: (_, key) =>
    key === 'exportSource' ? async (...a) => (window.__sourceCalls.push(JSON.stringify(a)), { ok: false, message: '', warnings: [] })
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge with publishing to a Git repository answered (#2289): no connection at first, then the one each connect
 * names; every call recorded on window.__calls, and a check and a publish answered as window.__check and
 * window.__publish say (a check held while window.__holdCheck, until window.__releaseCheck()). Never answers with the token.
 * A check taken in the background while the section is on show (#4622) is recorded as `poll`, held while
 * window.__holdPoll until window.__releasePoll(answer), which answers it with `answer` or else window.__check.
 */
const GIT_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__remote = null;
  window.__check = { ok: true, relation: 'absent', tip: null };
  window.__publish = { ok: true, commit: 'c0ffee1234567890c0ffee1234567890c0ffee12', uploaded: true, reconciled: false };
  window.__pull = { ok: true, commit: 'feed0123456789abcdef0123456789abcdef0123' };
  window.__author = null;
  const project = new Proxy({}, { get: (_, key) =>
    key === 'gitPublicationAuthor' ? async () => (window.__calls.push(['author']), { ok: true, saved: window.__author, suggested: { name: 'Jane Citizen', email: 'jane@example.com' } })
    : key === 'gitSetPublicationAuthor' ? async (a) => (window.__calls.push(['set-author', a]), (window.__author = a), { ok: true, author: a })
    : key === 'gitRemoteStatus' ? async () => (window.__calls.push(['status']), { ok: true, remote: window.__remote })
    : key === 'gitRemoteConnect' ? async (r) => (window.__calls.push(['connect', r]), r.keep !== undefined && r.keep !== window.__remote?.bindingId ? { ok: false, code: 'not-bound', message: 'Not that connection.' } : ((window.__remote = r.keep ? { ...window.__remote, username: r.username } : { bindingId: 'rb_0123456789abcdef01234567', url: r.url, branch: r.branch, acknowledged: null }), { ok: true, remote: window.__remote }))
    : key === 'gitRemoteCheck' ? async (id, o) => o?.background
      ? (window.__calls.push(['poll', id]), (window.__holdPoll ? await new Promise((r) => (window.__releasePoll = r)) : undefined) ?? window.__check)
      : (window.__calls.push(['check', id]), window.__holdCheck && (await new Promise((r) => (window.__releaseCheck = r))), window.__check)
    : key === 'gitRemotePublish' ? async (r) => (window.__calls.push(['publish', r]), window.__publish)
    : key === 'gitRemotePull' ? async (r) => (window.__calls.push(['pull', r]), window.__pull)
    : key === 'gitRemoteCancel' ? async () => void window.__calls.push(['cancel'])
    : key === 'gitRemoteDisconnect' ? async () => (window.__calls.push(['disconnect']), (window.__remote = null), { ok: true, remote: null })
    : key === 'reviewEditions' ? async () => []
    : any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'then' ? undefined : any(String(key))) });
`;

/**
 * The bridge for Publish to web (#2497): Netlify connected, the project publishing to its site test-studio, and each
 * publish held until the test settles it (window.__settlePublish). Every publish asked for, every Cancel publish, and
 * every address opened are kept on window.__publishes and window.__calls; what is copied, on window.__copied. What the
 * main process sends (a publish's stages) is sent by the test with window.__emit. An edit (Static site or Full site,
 * #2525) is kept on window.__applied and lands on the project as the main process would send it back; the endpoints a
 * static site would stop at are window.__routes. The target's address is window.__live as the host would say it (or
 * window.__liveAnswer whole), each read counted on window.__reads and held while window.__readHeld until
 * window.__releaseReads(); the Public URL each publish would build with is kept on window.__builtWith, and what the
 * dialog saves for this computer on window.__local (#2641).
 */
const HOSTING_BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-1', siteName: 'test-studio', mode: 'static', receipt: null };
  window.__connected = ['netlify'];
  window.__teams = [{ id: 'acc-1', name: 'Test team' }];
  window.__sites = [{ id: 'site-1', name: 'test-studio', accountId: 'acc-1', kind: 'site', url: 'https://test-studio.netlify.app/' }, { id: 'site-2', name: 'other-site', accountId: 'acc-1', kind: 'site', url: 'https://other-site.netlify.app/' }];
  window.__publishes = [];
  window.__env = [];
  window.__calls = [];
  window.__other = null;
  // Chosen for its way of publishing: the other way's target is kept; none (null) is none for either.
  window.__bind = (b) => {
    // As the main process keeps it: with the connection it publishes with, the listing's or the host's only one.
    b = b && { connectionId: b.provider === 'cloudflare' ? 'hc_0f0123456789abcdef012345' : 'hc_0123456789abcdef01234567', ...b };
    window.__other = b ? [window.__binding, window.__other].find((x) => x && x.mode !== b.mode) ?? null : null;
    window.__binding = b;
  };
  window.__cancelAnswer = 'requested';
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void (window.__copied = text) } });
  const listeners = new Map();
  const on = (channel, cb) => {
    listeners.set(channel, [...(listeners.get(channel) ?? []), cb]);
    return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((f) => f !== cb));
  };
  window.__emit = (channel, payload) => (listeners.get(channel) ?? []).forEach((cb) => cb(payload));
  // Cloudflare's controls (#2499): its accounts and Pages projects as window.__cf has them, each call kept on
  // window.__calls. A call held by window.__cf.hold[name] waits for window.__cf.release[name](answer?).
  // Netlify's stubs below answer every other host; a call for Cloudflare comes here.
  const cf = {
    hostingConnect: async (provider, token, replace) => {
      window.__calls.push(['connect', provider, token, ...(replace ? [replace] : [])]);
      const held = await window.__cf.wait('connect');
      if (held) return held;
      if (window.__cf.refuse) return { ok: false, code: 'auth-rejected', message: window.__cf.refuse };
      if (!window.__connectedLater) window.__connected = [...window.__connected, provider];
      // Another account's token (#3082): kept beside the one connected, as a connection of its own.
      if (window.__cfAnother && !replace) {
        const both = [{ id: 'hc_0f0123456789abcdef012345', name: 'Studio', method: 'token' }, window.__cfAnother];
        window.__hostAccounts = { ...window.__hostAccounts, [provider]: both };
        return { ok: true, connection: { provider, available: true, connected: true, accounts: both, capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } } }, connectionId: window.__cfAnother.id, accounts: window.__cf.accounts };
      }
      // A sign-in listed for the host before (#2636) is not this token's account.
      if (window.__hostAccounts) delete window.__hostAccounts[provider];
      window.__methods = { ...window.__methods, [provider]: 'token' };
      window.__cf.token = token;
      return { ok: true, connection: { provider, available: true, connected: true, accounts: [{ id: 'hc_0f0123456789abcdef012345', name: 'Studio', method: 'token' }], capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } } }, connectionId: 'hc_0f0123456789abcdef012345', accounts: window.__cf.accounts };
    },
    hostingDisconnect: async (provider, connectionId) => {
      window.__calls.push(['disconnect', provider]);
      // Several tokens saved (#3080): only the one named goes, and the others stay connected.
      const left = (window.__hostAccounts?.[provider] ?? []).filter((a) => a.id !== connectionId);
      if (connectionId && left.length) {
        window.__cf.disconnected = [...(window.__cf.disconnected ?? []), connectionId];
        window.__hostAccounts[provider] = left;
        return { ok: true, connection: { provider, available: true, connected: true, accounts: left, capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } } }, connectionId, accounts: [] };
      }
      window.__connected = window.__connected.filter((p) => p !== provider);
      if (window.__hostAccounts) delete window.__hostAccounts[provider];
      return { ok: true, connection: { provider, available: true, connected: false, accounts: [], capabilities: { targets: {} } }, accounts: [], ...(window.__signOutWarning ? { warning: window.__signOutWarning } : {}), ...(window.__revokeUrl ? { revokeUrl: window.__revokeUrl } : {}) };
    },
    hostingListSites: async (provider, connectionId) => {
      window.__calls.push(['list', provider]);
      // Each token's own answer, where a test saves several (#3080): window.__cf.byToken[connectionId].
      window.__cf.listedWith = [...(window.__cf.listedWith ?? []), connectionId];
      if (window.__cf.byToken?.[connectionId]) return window.__cf.byToken[connectionId];
      const held = await window.__cf.wait('list');
      // A token a test maps to accounts of its own lists only those (window.__cf.tokens[token]).
      const only = window.__cf.tokens?.[window.__cf.token];
      return held ?? window.__cf.listAnswer ?? { ok: true, connectionId: 'hc_0f0123456789abcdef012345', accounts: only ? window.__cf.accounts.filter((a) => only.includes(a.id)) : window.__cf.accounts, sites: window.__cf.sites };
    },
    hostingCreateSite: async (provider, accountId, name, kind) => {
      window.__calls.push(['create', provider, accountId, name, kind]);
      if (window.__cf.createAnswer) return window.__cf.createAnswer;
      // A Pages project and a Worker may share a name: only one of the same kind is taken.
      if (window.__cf.sites.some((s) => s.accountId === accountId && s.name === name && s.kind === kind)) return { ok: false, code: 'invalid', message: 'This Cloudflare account already has a ' + (kind === 'worker' ? 'Worker' : 'Pages project') + ' named ' + name + '. Choose it from the list, or give the new ' + (kind === 'worker' ? 'Worker' : 'project') + ' another name.' };
      const site = { id: name, name, accountId, kind, url: kind === 'worker' ? null : 'https://' + name + '-x.pages.dev' };
      window.__cf.sites = [...window.__cf.sites, site];
      return { ok: true, site };
    },
    hostingSetBinding: async (target) => {
      window.__calls.push(['bind', target]);
      await window.__cf.wait('bind');
      window.__bind(target && { ...target, id: 'hb_cf' + String(window.__calls.length).padStart(20, '0'), receipt: null });
      return { ok: true, binding: window.__binding };
    }
  };
  const base = new Proxy({}, { get: (_, key) =>
    // Browser sign-in (#2636) switched on for the hosts in window.__signIn; an account connected as window.__methods says.
    key === 'hostingStatus' ? async () => ({ ok: true, connections: [...['cloudflare', 'netlify', 'vercel'].map((provider) => ({ provider, available: true, connected: window.__connected.includes(provider), accounts: window.__connected.includes(provider) ? (window.__hostAccounts?.[provider] ?? [{ id: provider === 'cloudflare' ? 'hc_0f0123456789abcdef012345' : 'hc_0123456789abcdef01234567', name: 'Studio', method: window.__methods?.[provider] ?? 'token' }]) : [], ...((window.__signIn ?? []).includes(provider) ? { browserSignIn: true, ...(provider === 'netlify' ? { browserSignInNotice: 'Reaches your whole account.' } : {}) } : {}), capabilities: { targets: provider === 'cloudflare' ? (window.__cfTargets ?? { pages: { modes: ['static'], env: false, domains: false } }) : { site: { modes: ['static', 'full'], env: !window.__noEnv, domains: !!window.__domainsOn, ...(window.__previews ? { previews: true } : {}) } } } })), { provider: 'web-server', available: true, connected: true, accounts: [], capabilities: { targets: window.__webServerTargets ?? { folder: { modes: ['static'], env: false, domains: false } } } }] })
    // A target for each way of publishing (#2530): window.__binding, the one chosen last, and window.__other, the other way's.
    : key === 'hostingBinding' ? async (mode) => ({ ok: true, binding: [window.__binding, window.__other].find((b) => b && (!mode || b.mode === mode)) ?? null })
    // Named destinations (#4559): none, unless a test sets window.__destinations.
    : key === 'hostingDestinations' ? async () => ({ ok: true, destinations: window.__destinations ?? [] })
    : key === 'hostingConnect' ? async (provider, token, replace) => (window.__calls.push(['connect', token, ...(replace ? [replace] : [])]), window.__connectAnswer ?? (window.__connected = ['netlify'], { ok: true, connection: { provider, available: true, connected: true, accounts: [], capabilities: { targets: {} } }, accounts: window.__teams, user: 'Sam Example' }))
    // The recent projects that publish with a connection (#3080), as window.__users has them by its ID.
    : key === 'hostingConnectionUsers' ? async (provider, connectionId) => (window.__calls.push(['users', provider, connectionId]), window.__users?.[connectionId] ?? [])
    : key === 'hostingDisconnect' ? async (provider) => (window.__calls.push(['disconnect', provider]), await window.__holdDisconnect, (window.__connected = []), { ok: true, connection: { provider: 'netlify', available: true, connected: false, accounts: [], capabilities: { targets: {} } }, accounts: [], ...(window.__signOutWarning ? { warning: window.__signOutWarning } : {}), ...(window.__revokeUrl ? { revokeUrl: window.__revokeUrl } : {}) })
    // Signing in through the browser (#2636): held until the test answers it with window.__settleSignIn(answer), or
    // 'reject'; Cancel answers it as called off, as the main process does.
    : key === 'hostingSignIn' ? (provider, request) => new Promise((resolve, reject) => { window.__calls.push(request === undefined ? ['signIn', provider] : ['signIn', provider, request]); window.__settleSignIn = (answer) => ((window.__settleSignIn = undefined), answer === 'reject' ? reject(new Error('The main process went away.')) : resolve(answer)); })
    : key === 'hostingSignInCancel' ? async () => (window.__calls.push(['signInCancel']), window.__settleSignIn ? (window.__settleSignIn({ ok: false, code: 'cancelled', message: 'The sign-in was called off.' }), 'requested') : 'not-found')
    : key === 'hostingListSites' ? async (provider, connectionId) => window.__listAnswers?.[connectionId] ?? window.__listAnswer ?? { ok: true, user: 'Sam Example', accounts: window.__teams, sites: window.__sites }
    : key === 'hostingCreateSite' ? (...args) => new Promise((resolve) => { window.__calls.push(['create', ...args]); window.__settleCreate = resolve; })
    : key === 'hostingSetBinding' ? (target, options) => new Promise((resolve) => { window.__calls.push(['bind', target, ...(options ? [options] : [])]); window.__settleBind = (answer) => resolve(answer ?? { ok: true, binding: (window.__bind({ id: 'hb_fedcba9876543210fedcba98', ...target, receipt: null }), window.__binding) }); })
    : key === 'hostingPublish' ? (request) => new Promise((resolve) => { window.__publishes.push(request); window.__builtWith.push(window.__getProject().site.baseUrl ?? null); window.__settlePublish = resolve; })
    // A web server's Node.js app restarted and checked again (#3340), settled as a publish is.
    : key === 'hostingRestartApp' ? (request) => new Promise((resolve) => { (window.__restarts ??= []).push(request); window.__settlePublish = resolve; })
    // Who the target is open to (#2815): window.__visitorAccess.
    : key === 'hostingVisitorAccess' ? async (mode, bindingId) => ((window.__visitorCalls ??= []).push(['visitorAccess', mode, bindingId]), { ok: true, access: window.__visitorAccess ?? 'unknown' })
    : key === 'hostingProductionUrl' ? async (bindingId) => {
        window.__reads++;
        window.__readFor = bindingId;
        if (window.__readHeld) await new Promise((r) => (window.__readsHeld = [...(window.__readsHeld ?? []), r]));
        if (window.__liveAnswer === 'reject') throw new Error('The main process went away.');
        return window.__liveAnswer ?? { ok: true, url: window.__live };
      }
    : key === 'saveLocalState' ? async (patch) => void window.__local.push(patch)
    : key === 'hostingCancel' ? async (id) => (window.__calls.push(['cancel', id]), window.__cancelAnswer)
    : key === 'hostingCheckLive' ? async (id) => (window.__calls.push(['checkLive', id]), window.__checkLive)
    // The author's own web server (#2659): a folder bound with its password, which the editor never gets back. Test and
    // connect (#3161) is held while window.__setHold is set, and answered by window.__setAnswer(request) when it gives one.
    : key === 'hostingSetWebServer' ? async (request) => {
        window.__calls.push(['setWebServer', { ...request }]);
        if (window.__setHold) await new Promise((r) => (window.__settleSet = r));
        const answer = window.__setAnswer?.(request);
        if (answer) return answer;
        const port = request.port ?? (request.protocol === 'sftp' ? 22 : 21);
        // A full site's target is a Node.js app (#3339), named by its folder.
        const app = request.mode === 'full';
        window.__bind({ id: app ? 'hb_5a5a5a5a5a5a5a5a5a5a5a5a' : 'hb_5e5e5e5e5e5e5e5e5e5e5e5e', provider: 'web-server', accountId: request.protocol + '://' + request.username + '@' + request.host + ':' + port, kind: app ? 'app' : 'folder', siteId: app ? request.appRoot : request.folder, siteName: request.publicUrl.replace('https://', ''), mode: app ? 'full' : 'static', receipt: null, replaces: null, server: { protocol: request.protocol, host: request.host, port, username: request.username, folder: app && request.folder.endsWith('/') ? request.folder.slice(0, -1) : request.folder, publicUrl: request.publicUrl, auth: request.auth, trustedFingerprint: request.trustedFingerprint ?? null }, ...(app ? { app: { root: request.appRoot, startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: { confirmed: false }, nodeUnavailable: null } } : {}) });
        // What the server can run (#3336), with the host report to copy.
        return { ok: true, binding: window.__binding, existingSite: !!window.__existingSite, hostReport: window.__hostReport ?? { status: 'unknown', reason: 'no-commands', text: 'SiteOrigin Studio host report\\nProtocol: ' + request.protocol.toUpperCase() + '\\nFolder: ' + request.folder + '\\n' } };
      }
    // Its folders (#2660): each browse is answered by window.__browseAnswer(request), held while window.__browseHold is set.
    : key === 'hostingBrowseWebServer' ? async (request) => {
        window.__calls.push(['browse', { ...request }]);
        if (window.__browseHold) await new Promise((r) => (window.__settleBrowse = r));
        window.__browsesAnswered = (window.__browsesAnswered ?? 0) + 1;
        return window.__browseAnswer(request);
      }
    // The author's word that the app is set up in cPanel (#3343): kept for the target it was shown for. Held while
    // window.__confirmHold is set, until window.__settleConfirm(answer?); refused with window.__confirmAnswer.
    : key === 'hostingConfirmWebServerApp' ? async (id, setup) => {
        window.__calls.push(['confirmApp', id, setup]);
        const held = window.__confirmHold ? await new Promise((r) => (window.__settleConfirm = r)) : undefined;
        const answer = held ?? window.__confirmAnswer;
        if (answer) return answer;
        window.__binding = { ...window.__binding, app: { ...window.__binding.app, manualSetup: { confirmed: true } } };
        return { ok: true, binding: window.__binding };
      }
    : key === 'hostingTrustServer' ? async (id, fingerprint) => {
        window.__calls.push(['trust', id, fingerprint]);
        // Held by window.__trustHold until window.__settleTrust() is called.
        if (window.__trustHold) await new Promise((r) => (window.__settleTrust = r));
        // A changed identity of a server whose Node.js app the author said is set up asks for their word again (#3343).
        const was = window.__binding.server.trustedFingerprint;
        const app = window.__binding.app;
        window.__binding = { ...window.__binding, server: { ...window.__binding.server, trustedFingerprint: fingerprint }, ...(app && app.manualSetup && app.manualSetup.confirmed && was && was !== fingerprint ? { app: { ...app, manualSetup: { confirmed: false } } } : {}) };
        return { ok: true, binding: window.__binding };
      }
    // A full site's variables (#2526): window.__env as the host and .env have them. A read held by window.__envHold
    // waits for window.__envReads.shift()(); a set held by window.__setHold for window.__settleSet(answer?). A value
    // in .env that looks like one for development (#3203), window.__devValue[name] = { warning, confirm }, is asked
    // about until it is sent with that confirmation.
    : key === 'hostingEnv' ? async (bindingId) => {
        window.__calls.push(['env', bindingId]);
        if (window.__envHold) await new Promise((r) => (window.__envReads = [...(window.__envReads ?? []), r]));
        return window.__envAnswer ?? { ok: true, variables: window.__env.map((v) => ({ ...v })) };
      }
    // A static website's public variables on this computer (#3041): window.__publicEnv, or window.__publicEnvAnswer;
    // each read's opening in window.__publicEnvReads.
    : key === 'publicEnv' ? async (opening) => {
        window.__publicEnvReads = [...(window.__publicEnvReads ?? []), opening];
        return window.__publicEnvAnswer ?? { ok: true, variables: (window.__publicEnv ?? []).map((v) => ({ ...v })) };
      }
    : key === 'hostingSetEnv' ? async (request) => {
        window.__calls.push(['setEnv', { ...request }]);
        const dev = request.source === 'local' && window.__devValue?.[request.name];
        if (dev && request.allow !== dev.confirm) return { ok: false, code: 'dev-value', warning: dev.warning, confirm: dev.confirm, message: request.name + ' in this project’s .env looks like a test key.' };
        const held = window.__setHold ? await new Promise((r) => (window.__settleSet = r)) : undefined;
        if (held) return held;
        const v = window.__env.find((x) => x.name === request.name);
        v.host = true;
        return { ok: true, variable: { ...v } };
      }
    // A removal (#3202), held by window.__removeHold until window.__settleRemove(answer?).
    : key === 'hostingRemoveEnv' ? async (request) => {
        window.__calls.push(['removeEnv', { ...request }]);
        const held = window.__removeHold ? await new Promise((r) => (window.__settleRemove = r)) : undefined;
        if (held) return held;
        const v = window.__env.find((x) => x.name === request.name);
        v.host = false;
        return { ok: true, variable: { ...v } };
      }
    : key === 'staticExportEndpoints' ? async () => {
        // Held while window.__scanHeld, each scan answering once window.__releaseScans() is called.
        if (window.__scanHeld) await new Promise((r) => (window.__scansHeld = [...(window.__scansHeld ?? []), r]));
        window.__scans = (window.__scans ?? 0) + 1;
        return { ok: true, routes: window.__routes ?? [], pageModules: window.__pageModules, complete: window.__complete ?? true, ...(window.__hook ? { hook: window.__hook } : {}) };
      }
    : key === 'apply' ? async (batch, opts) => {
        window.__applied.push({ operations: batch.operations, opening: opts?.opening, label: opts?.label });
        // Held while window.__applyHeld, until window.__releaseApply(); refused while window.__refuseApply.
        if (window.__applyHeld) await new Promise((r) => (window.__releaseApply = r));
        if (window.__refuseApply) return { ok: false, error: { code: 'STALE_REVISION', message: 'The project moved on.' } };
        const site = { ...window.__getProject().site };
        for (const op of batch.operations) if (op.type === 'site.update' && 'deployTarget' in op) op.deployTarget ? (site.deployTarget = op.deployTarget) : delete site.deployTarget;
        for (const op of batch.operations) if (op.type === 'site.update' && 'baseUrl' in op) op.baseUrl ? (site.baseUrl = op.baseUrl) : delete site.baseUrl;
        window.__setProject({ ...window.__getProject(), site });
        return { ok: true, revision: 2, results: batch.operations.map(() => ({})) };
      }
    // The author's own domains (#2645): window.__domains as the host has them, each call kept on window.__calls.
    // window.__addAnswer(request) answers an add in the host's place; window.__makeDomain makes the one it adds.
    : key === 'hostingDomains' ? async (bindingId) => {
        window.__calls.push(['domains', bindingId]);
        const snapshot = structuredClone(window.__domains);
        const answer = window.__domainsAnswer;
        if (window.__holdDomains) await new Promise((r) => (window.__domainsHeld ??= []).push(r));
        if (answer) return typeof answer === 'function' ? answer(bindingId) : answer;
        return { ok: true, domains: snapshot };
      }
    // Who runs the DNS of the records (#3330): window.__dnsManager(names), or unknown, as a failed lookup is.
    : key === 'hostingDnsManager' ? async (names) => (window.__dnsAsked.push(names), window.__dnsManager ? window.__dnsManager(names) : null)
    : key === 'hostingAddDomain' ? async (request) => {
        window.__calls.push(['addDomain', { ...request }]);
        if (window.__addAnswer) return window.__addAnswer(request);
        const d = window.__domains.find((x) => x.name === request.name) ?? window.__makeDomain(request.name);
        if (!window.__domains.includes(d)) window.__domains = [...window.__domains, d];
        return { ok: true, domain: structuredClone(d) };
      }
    : key === 'hostingCheckDomain' ? async (request) => {
        window.__calls.push(['checkDomain', { ...request }]);
        if (window.__holdCheck) await new Promise((r) => (window.__checksHeld ??= []).push(r));
        if (window.__checkAnswer) return window.__checkAnswer(request);
        const d = window.__domains.find((x) => x.name === request.name);
        return d ? { ok: true, domain: structuredClone(d) } : { ok: false, code: 'not-found', message: 'Not there.' };
      }
    // What removing a domain would do to its DNS (#3326): window.__dns, held while window.__holdDns.
    : key === 'hostingDomainDns' ? async (request) => {
        window.__calls.push(['domainDns', { ...request }]);
        if (window.__holdDns) await new Promise((r) => (window.__dnsHeld ??= []).push(r));
        // A plain value is the domain's own record (#3326); the redirect from its www (#3328) is given whole when it matters.
        // The records adding it replaced (#3327), from window.__restoreOf, and a confirmation the editor sends back only
        // with records it offered to put back.
        const dns = (window.__dnsOf ?? {})[request.name] ?? window.__dns ?? 'kept';
        const restore = (window.__restoreOf ?? {})[request.name];
        return { ok: true, dns: typeof dns === 'string' ? { record: dns, www: 'kept' } : dns, ...(restore ? { restore } : {}), confirm: request.name[0].toUpperCase().repeat(43) };
      }
    : key === 'hostingRemoveDomain' ? async (request) => {
        window.__calls.push(['removeDomain', { ...request }]);
        if (window.__holdRemove) await new Promise((r) => (window.__removesHeld ??= []).push(r));
        if (window.__removeAnswer) return window.__removeAnswer(request);
        window.__domains = window.__domains.filter((x) => x.name !== request.name);
        return { ok: true };
      }
    : key === 'reviewEditions' ? async () => []
    ${NO_GIT}
    : any('project.' + String(key)) });
  window.__domains = [];
  window.__dnsAsked = [];
  window.__makeDomain = (name) => name.split('.').length === 2
    ? { name, status: 'waiting-dns', records: [{ type: 'ALIAS', name, value: 'apex-loadbalancer.netlify.com', or: [{ type: 'A', name, value: '75.2.60.5' }] }], needsManagedDns: false }
    : { name, status: 'waiting-dns', records: [{ type: 'CNAME', name, value: 'test-studio.netlify.app' }], needsManagedDns: false };
  window.__applied = [];
  window.__live = 'https://test-studio.netlify.app/';
  window.__reads = 0;
  window.__builtWith = [];
  window.__local = [];
  window.__releaseReads = () => ((window.__readHeld = false), (window.__readsHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseScans = () => ((window.__scanHeld = false), (window.__scansHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseDomains = () => ((window.__holdDomains = false), (window.__domainsHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseNextDomains = () => (window.__domainsHeld ?? []).shift()?.();
  window.__releaseChecks = () => ((window.__holdCheck = false), (window.__checksHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseDns = () => ((window.__holdDns = false), (window.__dnsHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseRemoves = () => ((window.__holdRemove = false), (window.__removesHeld ?? []).splice(0).forEach((r) => r()));
  window.__releaseNextRemove = () => (window.__removesHeld ?? []).shift()?.();
  const project = new Proxy({}, { get: (_, key) => Object.hasOwn(cf, key) ? (...args) => ((key === 'hostingSetBinding' ? args[0]?.provider : args[0]) === 'cloudflare' ? cf[key] : base[key])(...args) : base[key] });
  window.__cf = {
    accounts: [{ id: 'acc-a', name: 'Studio' }, { id: 'acc-b', name: 'Agency' }],
    // As Cloudflare's Pages projects are, each is named by its name: the same name in two accounts is the same ID.
    sites: [
      { id: 'studio-site', name: 'studio-site', accountId: 'acc-a', kind: 'pages', url: 'https://studio-site.pages.dev' },
      { id: 'studio-site', name: 'studio-site', accountId: 'acc-b', kind: 'pages', url: 'https://studio-site-b.pages.dev' },
      { id: 'studio-api', name: 'studio-api', accountId: 'acc-a', kind: 'worker', url: null }
    ],
    hold: {},
    release: {},
    // Every call held, in order, on window.__cf.held[name]; window.__cf.release[name] answers the latest.
    held: {},
    wait: (name) => (window.__cf.hold[name] ? new Promise((r) => ((window.__cf.release[name] = r), (window.__cf.held[name] = [...(window.__cf.held[name] ?? []), r]))) : Promise.resolve(undefined))
  };
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'on' ? on : key === 'then' ? undefined : any(String(key))) });
`;

/** The project's SEO report (#4300) with nothing to say, for the dialog alone. */
const QUIET_SEO = [
  'const quiet = { state: null, report: { audit: { ok: true, findings: [] }, documents: [], overview: [] } };',
  'export const useSeoReport = () => quiet;',
  'export const seoReports = { settled: () => Promise.resolve(quiet), snapshot: () => ({ opening: "", current: quiet, pending: false }), live: () => true };'
].join('\n');

/** A site with a Public URL set, so the note about a missing one (#4214) isn't what a test about something else sees. */
const withPublicUrl = (s: ProjectState): ProjectState => ({ ...s, site: { ...s.site, baseUrl: 'https://studio.example' } });

async function bundle(quiet = false): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'export-modal',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : quiet && id.endsWith('/lib/seo-report-cache') && importer?.endsWith('ExportModal.tsx') ? '\0seo' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0seo' ? QUIET_SEO : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Export dialog did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  if (!styles.includes('.export-card')) throw new Error('the Export dialog’s styles did not bundle');
  return { script: chunk.code, styles };
}

/** Where to publish (#2866): a select-only combobox, its options the destinations. */
const destinationSelect = (page: Page) => page.getByTestId('publish-destination').getByRole('combobox');
/** A destination's option named so, read whether or not the list is open: its list is in the body (#3774). */
const destinationOption = (page: Page, name: string, includeHidden = true) =>
  page.getByTestId('publish-destination-list').getByRole('option', { name: new RegExp(`^${name}( |$)`), includeHidden });
/** Chooses a destination as an author does: the select opened, the option pressed. */
const chooseDestination = async (page: Page, name: string) => {
  if ((await destinationSelect(page).getAttribute('aria-expanded')) !== 'true') await destinationSelect(page).click();
  await destinationOption(page, name, false).click();
};
/**
 * Every row of boxed controls showing in the Publish dialog shares one height (#2986): buttons, icon buttons, fields and
 * selects that sit side by side (overlapping vertically, wrapped or not) match. The violations are returned so
 * a failure names the controls.
 */
const uneven = (page: Page) =>
  page.evaluate<string[]>(`(() => {
    const root = document.querySelector('[role="dialog"][aria-modal="true"]');
    if (!root) return ['no dialog'];
    const rect = (el) => el.getBoundingClientRect();
    const controls = [...root.querySelectorAll('button.btn, button.icon-btn, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select')].filter((el) => {
      const r = rect(el);
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.classList.contains('btn-ghost');
    });
    const name = (el) => el.tagName.toLowerCase() + ' “' + (el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || '').trim().slice(0, 40) + '”';
    const out = [];
    for (const a of controls) {
      for (const b of controls) {
        if (a === b) continue;
        const ra = rect(a);
        const rb = rect(b);
        if (ra.top < rb.bottom - 1 && rb.top < ra.bottom - 1 && Math.abs(ra.height - rb.height) > 0.5) out.push(name(a) + ' (' + ra.height + 'px) beside ' + name(b) + ' (' + rb.height + 'px)');
      }
    }
    return [...new Set(out)];
  })()`);
/** Whether a destination can be chosen now: the select is free and the option itself isn't unavailable. */
const destinationChoosable = async (page: Page, name: string) =>
  !(await destinationSelect(page).isDisabled()) && (await destinationOption(page, name).getAttribute('aria-disabled')) !== 'true';

/**
 * A host card's site already there: its row's own button, Use this site (one published to before) or Replace this site…
 * (#2866). Counted whether or not the fold it is in is open, so a button that should not be there is never missed.
 */
/**
 * Another account opened on a host's card (#3082): one heading naming the host, the token made before it is pasted,
 * Cancel beside Test and connect, and no line saying "the other account".
 */
const addAccountSteps = async (card: Locator, host: string, field: string, make: string) => {
  await card.getByTestId('host-account-add').click();
  await card.getByLabel(field, { exact: true }).waitFor();
  expect(await card.locator('.host-accounts-heading').innerText()).toBe(`Add another ${host} account`);
  expect(await card.locator('.host-panel-form > p').count()).toBe(0);
  const steps = card.getByRole('list', { name: `Add another ${host} account`, exact: true }).locator(':scope > li');
  expect(await steps.count()).toBe(2);
  expect(await steps.nth(0).getByRole('button', { name: make }).count()).toBe(1);
  expect(await steps.nth(1).getByLabel(field, { exact: true }).count()).toBe(1);
  expect(await card.locator('.host-panel-row > button').allInnerTexts()).toEqual(['Test and connect', 'Cancel']);
  expect(await card.innerText()).not.toMatch(/the other account|stays connected/i);
  // Focus is on the step to take first: making the token.
  await expect
    .poll(() =>
      card.page().evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
    )
    .toBe(make);
};

/** Cancel beside Test and connect closes the steps, with nothing typed kept, and focus goes back to what opened them. */
const cancelAddAccount = async (card: Locator, field: string) => {
  // With nothing pasted, Test and connect waits for a token instead of answering the empty field with an error.
  const test = card.locator('.host-panel-row').getByRole('button', { name: 'Test and connect', exact: true });
  expect(await test.getAttribute('aria-disabled')).toBe('true');
  // Enter in the empty field asks nothing either.
  await card.getByLabel(field, { exact: true }).press('Enter');
  expect(await card.getByRole('alert').count()).toBe(0);
  await card.getByLabel(field, { exact: true }).fill('token-typed-then-cancelled');
  await card.locator('.host-panel-row').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => card.getByLabel(field, { exact: true }).count()).toBe(0);
  await expect.poll(() => card.page().evaluate(`document.activeElement?.dataset.testid`)).toBe('host-account-add');
  expect(await card.locator('.host-accounts-heading').count()).toBe(0);
  expect(await card.getByRole('alert').count()).toBe(0);
  await card.getByTestId('host-account-add').click();
  expect(await card.getByLabel(field, { exact: true }).inputValue()).toBe('');
  expect(await card.getByRole('alert').count()).toBe(0);
};

// A row's button is named with its site (its action, then the site's name), so each is told apart.
const SITE_ACTION = /^(Use this site|Replace this site…) \S/;
const siteButton = (list: Locator, name: string) =>
  list
    .locator('li', { has: list.page().locator('strong', { hasText: new RegExp(`^${name}$`) }) })
    .getByRole('button', { name: SITE_ACTION, includeHidden: true });
/** Opens a host card's fold of the sites already on the host (Use a site already on …), if it is there and closed. */
const openSites = async (card: Locator) => {
  const fold = card.locator('details.host-panel-list');
  if ((await fold.count()) && (await fold.getAttribute('open')) === null) await fold.locator('summary').click();
};
/** Chooses a site already on the host, as an author does: the fold opened, the site's own button pressed. */
const chooseSite = async (card: Locator, list: Locator, name: string) => {
  await openSites(card);
  await siteButton(list, name).click();
};

/** Before you publish starts folded to one line (#2736): opened, as an author reading what it lists would. */
const openChecks = async (page: Page) => {
  const toggle = page.getByTestId('publish-checks').locator('.publish-checks-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  expect(await toggle.getAttribute('aria-expanded')).toBe('true');
};

describe.skipIf(!browserInstalled)('Export dialog actions (#1112)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let quietBuilt: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const project = JSON.stringify(createStarterState('business', 'Test Studio', false)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, quietBuilt, browser] = await Promise.all([bundle(), bundle(true), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const quietProject = JSON.stringify(withPublicUrl(createStarterState('blank', 'Test Studio', false))).replace(/</g, '\\u003c');
  const history = JSON.stringify(
    Array.from({ length: 6 }, (_, i) => ({
      kind: 'source',
      format: 'folder',
      path: `/exports/test-studio-${i}`,
      exportedAt: '2026-01-01T00:00:00.000Z',
      revision: 1,
      notes: []
    }))
  );

  /**
   * A draft page Internal bridge plan, linked from Home and from the text of a published post (#1884): the website export
   * waits on both links.
   */
  const draftLinked = (() => {
    const start = createStarterState('blank', 'Test Studio', false);
    const home = { kind: 'page' as const, id: start.site.homePageId };
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_plan', title: 'Internal bridge plan', route: '/bridge-plan/' },
      { type: 'page.update', pageId: 'pg_plan', draft: true },
      { type: 'node.insert', newNodeId: 'n_plan', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLabel', value: 'Bridge plan' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } },
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_notes',
        title: 'Riverside inspection notes',
        publishedAt: '2026-11-01',
        draft: false,
        body: ['Read [the bridge plan](/bridge-plan/) first.']
      }
    ]);
    return state;
  })();

  const open = async (
    width: number,
    height: number,
    {
      quiet = false,
      bridge = BRIDGE,
      state,
      recent,
      unexported,
      outdated,
      ask,
      clock = false
    }: {
      quiet?: boolean;
      bridge?: string;
      state?: ProjectState;
      recent?: object[];
      unexported?: object | null;
      /** The exports main judges older than the project now (snapshot.outdatedExports), by path and time (#6865). */
      outdated?: string[];
      ask?: object;
      /** The page's timers under the test's control. */ clock?: boolean;
    } = {}
  ) => {
    // One page at a time: a test that opens the dialog again leaves none behind, whose memory would add up.
    await page?.context().close();
    page = await (await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })).newPage();
    if (clock) await page.clock.install();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: (quiet ? quietBuilt : built).script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: (quiet ? quietBuilt : built).styles });
      if (path === '/ui-font.woff2') return route.fulfill({ contentType: 'font/woff2', body: UI_FONT });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css">${UI_FONT_CSS}<body><div id="root"></div><script>${bridge}window.__project = ${state ? JSON.stringify(state).replace(/</g, '\\u003c') : quiet ? quietProject : project}; window.__recent = ${recent ? JSON.stringify(recent).replace(/</g, '\\u003c') : quiet ? history : '[]'}; window.__unexported = ${unexported !== undefined ? JSON.stringify(unexported).replace(/</g, '\\u003c') : 'undefined'}; window.__outdated = ${outdated ? JSON.stringify(outdated).replace(/</g, '\\u003c') : 'undefined'}; window.__ask = ${ask ? JSON.stringify(ask) : 'undefined'};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page
      .locator(ask ? '[role="tablist"]' : '.export-card')
      .first()
      .waitFor();
    await page.evaluate(`document.fonts.load("16px 'Test UI'").then(() => document.fonts.ready).then(() => true)`);
    // The dialog pops in: measured once it is where it stays.
    await page.waitForFunction('document.getAnimations().every((a) => a.playState !== "running")');
  };

  /** A short window starts with each review folded: all of them are opened, as an author reading them would. */
  const openReviews = async () => {
    const folded = page.locator('.export-review-toggle[aria-expanded="false"]');
    while (await folded.count()) await folded.first().click();
  };

  /** Whether each export can be seen and clicked where it is now: its corners are on top, inside the window. */
  const inReach = () =>
    page.evaluate<boolean[]>(`[...document.querySelectorAll('.export-card')].map((card) => {
      const r = card.getBoundingClientRect();
      return r.height > 0 && [[r.left + 8, r.top + 4], [r.right - 8, r.bottom - 4]].every(([x, y]) => card.contains(document.elementFromPoint(x, y)));
    })`);

  /** Scroll whatever holds the warnings to one end, and say whether anything did scroll. */
  const scrollWarnings = (to: 'top' | 'bottom') =>
    page.evaluate<boolean>(`(() => {
      let scrolled = false;
      for (let el = document.querySelector('[data-testid="export-sample-contacts"]')?.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
        el.scrollTop = ${to === 'top' ? 0 : 'el.scrollHeight'};
        scrolled = true;
      }
      return scrolled;
    })()`);

  // The smallest window the app allows (src/main/app/window.ts), and the common laptop size in the report.
  it.each([
    [1100, 640],
    [1440, 760]
  ])('keeps both exports in reach at %i×%i while the warnings scroll', async (width, height) => {
    await open(width, height);
    await openReviews();
    // The case is the real one: both kinds of warning are listed, and both exports can be started.
    expect(await page.locator('[data-testid="export-sample-contacts"], [data-testid^="export-sample-email"]').count()).toBeGreaterThan(1);
    expect(await page.locator('.export-card:not([aria-disabled="true"])').count()).toBe(2);
    expect(await inReach()).toEqual([true, true]);
    // The case is the real one: there is more above the exports than the dialog has room for.
    expect(await scrollWarnings('bottom')).toBe(true);
    expect(await inReach()).toEqual([true, true]);
    await scrollWarnings('top');
    expect(await inReach()).toEqual([true, true]);
  });

  it('puts the exports side by side in the smallest window, with Close on the row below', async () => {
    await open(1100, 700);
    const [site, source, close] = await Promise.all(
      ['.export-card:not(.secondary)', '.export-card.secondary', '.modal-foot > button'].map(
        async (s) => (await page.locator(s).boundingBox())!
      )
    );
    expect(source.y).toBe(site.y);
    expect(close.y).toBeGreaterThanOrEqual(site.y + site.height);
    expect(close.y + close.height).toBeLessThanOrEqual(700);
  });

  // #1632: a dialog tall enough to fill the window sits centred, not hung from a gap at the top.
  it.each([
    ['a plain window', 1100, 700, 0],
    ['under tall notices', 1100, 700, 360]
  ])('centres a tall dialog between its margins, %s (#1632)', async (_, width, height, band) => {
    await open(width, height);
    await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '${band}px')`);
    await openReviews();
    const modal = (await page.locator('.modal').boundingBox())!;
    const above = modal.y;
    const below = height - (modal.y + modal.height);
    expect(Math.abs(above - below)).toBeLessThanOrEqual(band ? Math.max(0, band - 32) + 1 : 1);
    expect(above).toBeGreaterThanOrEqual(31);
    expect(below).toBeGreaterThanOrEqual(Math.max(31, band));
  });

  it('keeps the dialog header in view when the notices leave less room than the dialog needs (#1632)', async () => {
    await open(1100, 300);
    await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '230px')`);
    expect((await page.locator('.modal-head h2').boundingBox())!.y).toBeGreaterThanOrEqual(0);
  });

  // Where the header, the exports and a strip of body don't fit: zoomed to 150% and 200% in the smallest window, and
  // that window under a tall stack of notices (the band Toasts measures).
  it.each([
    ['zoomed to 733×466', 733, 466, 0],
    ['zoomed to 550×350', 550, 350, 0],
    ['under tall notices', 1100, 700, 360]
  ])('keeps every warning and both exports within reach %s', async (_, width, height, band) => {
    await open(width, height);
    await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '${band}px')`);
    await openReviews();
    // The warnings keep room of their own, and what doesn't fit is the person's to scroll to: a clipped dialog can
    // still be scrolled by focus, so the wheel is what proves it.
    expect(await page.evaluate<number>(`document.querySelector('.modal-body').clientHeight`)).toBeGreaterThanOrEqual(100);
    const head = (await page.locator('.modal-head h2').boundingBox())!;
    await page.mouse.move(head.x + 4, head.y + 4);
    await page.mouse.wheel(0, 2000);
    await expect
      .poll(() =>
        page.evaluate<boolean>(
          `(() => { const b = document.querySelector('.modal-foot > button'); const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`
        )
      )
      .toBe(true);
    // The review opened last still has focus, which focusing again would not scroll to.
    await page.evaluate(`document.activeElement?.blur()`);
    const controls = page.locator('.modal :is(.export-review-actions button, .export-card, .modal-foot > button)');
    const count = await controls.count();
    expect(count).toBeGreaterThan(8);
    for (let i = 0; i < count; i++) {
      await controls.nth(i).focus();
      expect(
        await page.evaluate<boolean>(
          `(() => { const el = document.activeElement; const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 12))); })()`
        ),
        `control ${i} is in view once focused`
      ).toBe(true);
    }
  });

  // The app's own window when it first opens (src/main/app/window.ts).
  it('shows a site with no notes only the export choice, with its pages on the website card (#1288)', async () => {
    await open(1480, 920, { quiet: true });
    expect(await page.locator('.export-review, [data-testid="export-health-summary"], [data-testid="export-samples-kept"]').count()).toBe(
      0
    );
    const pages = page.locator('.export-card:not(.secondary) [data-testid="export-pages"]');
    expect(await pages.innerText()).toMatch(/^The website publishes \d+ pages?: /);
    // The choice sits in the body now (#2736): the pages are said on the website card alone, never again beside it.
    expect(await page.locator('.modal [data-testid="export-pages"]').count()).toBe(1);
    expect(await page.locator('[data-testid="export-pages"]:not(.export-card *)').count()).toBe(0);
    // The website card promises what the export takes out of photos, videos and recordings alike (#2197).
    expect(await page.getByTestId('export-photo-privacy').innerText()).toBe(
      'Removes where photos, videos and recordings were made, and the camera and device details. Credits, copyright, orientation and color stay.'
    );
    expect(await inReach()).toEqual([true, true]);
  });

  it('says the website also publishes a collection’s index with nothing on it, until an entry is published (#4213)', async () => {
    const state = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring01', title: 'Spring kilns', publishedAt: '2026-01-12', draft: true }
    ] as EditOperation[]).state;
    await open(1480, 920, { quiet: true, state });
    const line = page.getByTestId('export-pages');
    expect(await line.innerText()).toBe(
      'The website publishes 3 pages: Home, About and Contact. It also publishes an empty index for Posts at /blog/.'
    );
    expect(await page.getByTestId('export-drafts').innerText()).toBe(
      '1 draft entry from Posts is left out. Drafts stay in your project and go in the editable project.'
    );
    // Published, the entry is what the index lists.
    await page.evaluate(
      `(() => { const p = structuredClone(window.__getProject()); p.collections.posts.entries.en_spring01.draft = false; window.__setProject(p); })()`
    );
    await expect
      .poll(() => line.innerText())
      .toBe('The website publishes 3 pages: Home, About and Contact. It also publishes 1 entry from Posts.');
  });

  it('says what the editable project carries beyond the website, and exports published content only when asked (#2140)', async () => {
    const start = createStarterState('blank', 'Test Studio', false);
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_plan', title: 'Internal plan' },
      { type: 'page.update', pageId: 'pg_plan', draft: true },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon', publishedAt: '2026-11-01', draft: true }
    ]);
    state.assets.assets.a_team = {
      id: 'a_team',
      name: 'Team',
      file: 'static/assets/team-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00.000Z',
      edit: {
        rotate: 90,
        source: { file: 'static/assets/team-0a0b0c0d.jpg', mime: 'image/jpeg', bytes: 1, hash: 'h', width: 1, height: 1 }
      }
    };
    await open(1480, 920, { quiet: true, state, bridge: SOURCE_BRIDGE });
    const card = page.locator('.export-card.secondary');
    expect(await card.getByTestId('export-source-extras').innerText()).toBe(
      'Also includes 1 draft page, 1 draft entry and the original of 1 cropped or rotated image.'
    );
    expect(await card.getByTestId('export-source-photo-privacy').innerText()).toBe(
      'Photos stay exactly as imported, including any location they record.'
    );
    await card.click();
    await page.waitForFunction('window.__sourceCalls.length === 1');

    const choice = page.getByRole('switch', { name: 'Published content only' });
    expect(await choice.isChecked()).toBe(false);
    await choice.click();
    expect(await choice.isChecked()).toBe(true);
    expect(await card.getByTestId('export-source-extras').count()).toBe(0);
    expect(await card.innerText()).toContain('Drafts, unused library files and the originals of cropped images are left out.');
    expect(await card.getByTestId('export-source-photo-privacy').innerText()).toBe(
      'Removes where photos, videos and recordings were made, and the camera and device details.'
    );
    // The two cards agree on where the drafts go (#5830): the website card no longer says the editable project keeps
    // them, and the editable card counts what it leaves out.
    expect(await card.getByTestId('export-source-drafts').innerText()).toBe(
      'Leaves out 1 draft page and 1 draft entry from Posts. Your project keeps them.'
    );
    const websiteDrafts = page.getByTestId('export-drafts');
    expect(await websiteDrafts.innerText()).toContain('Drafts stay in your project; the editable project leaves them out too.');
    await choice.click();
    expect(await websiteDrafts.innerText()).toContain('Drafts stay in your project and go in the editable project.');
    expect(await card.getByTestId('export-source-drafts').count()).toBe(0);
    await choice.click();
    await card.click();
    await page.waitForFunction('window.__sourceCalls.length === 2');
    expect(await page.evaluate('window.__sourceCalls')).toEqual(['["folder"]', '["folder",null,{"publishedOnly":true}]']);
    expect(await inReach()).toEqual([true, true]);
  });

  it('locks the design of the exported copy alone, changing nothing of the open project (#6992)', async () => {
    // Every change of the open project's own mode recorded: none is made from here.
    const bridge = SOURCE_BRIDGE.replace(
      "key === 'reviewEditions' ?",
      "key === 'setEditingMode' ? async (...a) => ((window.__modeCalls ??= []).push(a), { ok: true }) : key === 'reviewEditions' ?"
    );
    const described = async (name: string) => {
      const ids = ((await page.getByRole('switch', { name }).getAttribute('aria-describedby')) ?? '').split(' ').filter(Boolean);
      return (await Promise.all(ids.map((id) => page.locator(`[id="${id}"]`).textContent()))).join(' ');
    };
    const name = 'Lock design in the exported copy';
    await open(1480, 920, { quiet: true, bridge });
    const card = page.locator('.export-card.secondary');
    const lock = page.getByRole('switch', { name });
    expect(await lock.isChecked()).toBe(false);
    expect(await lock.isDisabled()).toBe(false);
    expect(await described(name)).toBe(
      'The copy opens with its layout and styles locked, for a client to change the words and pictures. This project stays as it is.'
    );
    await lock.click();
    expect(await lock.isChecked()).toBe(true);
    await card.click();
    await page.waitForFunction('window.__sourceCalls.length === 1');
    // With Published content only, both go.
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await card.click();
    await page.waitForFunction('window.__sourceCalls.length === 2');
    expect(await page.evaluate('window.__sourceCalls')).toEqual([
      '["folder",null,{"lockDesign":true}]',
      '["folder",null,{"publishedOnly":true,"lockDesign":true}]'
    ]);
    expect(await page.evaluate('window.__modeCalls ?? []')).toEqual([]);

    // A project already locked hands its lock on to every copy: shown, not changed, here, and nothing extra is asked for.
    const locked = createStarterState('blank', 'Test Studio', false);
    locked.manifest.editingMode = 'content';
    await open(1480, 920, { quiet: true, bridge, state: locked });
    const fixed = page.getByRole('switch', { name });
    expect(await fixed.isChecked()).toBe(true);
    expect(await fixed.isDisabled()).toBe(true);
    expect(await described(name)).toBe(
      'This project’s design is locked, so the copy opens locked too. Unlock it in Site settings › Project.'
    );
    await page.locator('.export-card.secondary').click();
    await page.waitForFunction('window.__sourceCalls.length === 1');
    expect(await page.evaluate('window.__sourceCalls')).toEqual(['["folder"]']);
    expect(await page.evaluate('window.__modeCalls ?? []')).toEqual([]);
  });

  it('holds back the published-only editable export, as the website, while a published page links to a draft (#2140)', async () => {
    await open(1480, 920, { quiet: true, state: draftLinked, bridge: SOURCE_BRIDGE });
    const card = page.locator('.export-card.secondary');
    expect(await card.getAttribute('aria-disabled')).toBeNull();
    await page.getByRole('switch', { name: 'Published content only' }).click();
    expect(await card.getAttribute('aria-disabled')).toBe('true');
    expect((await card.getAttribute('aria-describedby'))!.split(' ')).toEqual([
      'export-draft-links-summary',
      await card.locator('.export-card-body').getAttribute('id')
    ]);
    expect(await page.locator('#export-draft-links-summary').innerText()).toContain(
      'They stop the editable project with published content only too.'
    );
    await card.dispatchEvent('click');
    expect(await page.evaluate('window.__sourceCalls.length')).toBe(0);
    // Turned off, the complete project goes as before.
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await card.click();
    await page.waitForFunction('window.__sourceCalls.length === 1');
    expect(await page.evaluate('window.__sourceCalls')).toEqual(['["folder"]']);
  });

  it('names a Site search that asks SearchSocket with no address before the export, leading to Site search (#1903)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const state = applyOperations(blank, [
      { type: 'node.insert', owner: { kind: 'page', id: blank.site.homePageId }, componentId: 'site.search' },
      { type: 'site.update', search: { provider: 'searchsocket' } } as EditOperation
    ]).state;
    await open(1480, 920, { quiet: true, state });
    // Folded, the one line says what there is to check.
    expect(await page.locator('#publish-checks-line .publish-checks-lead').innerText()).toBe('Site search doesn’t work yet.');
    await openChecks(page);
    // Its own section among what visitors would meet (#5946).
    const box = page.getByTestId('export-visitor-review').getByTestId('export-search-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('Site search visitors can’t use');
    const row = box.getByTestId('export-search-note');
    expect(await row.locator('.export-review-what').innerText()).toMatch(
      /^Site search uses Upstash search \(SearchSocket\), but no Search address is set, so every search on the website fails\./
    );
    expect(await row.getByRole('button', { name: 'Go to Site search' }).count()).toBe(1);
    // Nothing stops the export.
    expect(await inReach()).toEqual([true, true]);
  });

  it('counts a connected store’s products and collections on the website card, asking again only for a new count (#3605)', async () => {
    const blank = createStarterState('business', 'Test Studio', false);
    const store = {
      connectionId: 'shop-live1',
      provider: 'shopify',
      mode: 'live',
      shopDomain: 'harbour-lane.myshopify.com',
      apiVersion: '2026-10'
    };
    const state = { ...blank, site: { ...blank.site, shopify: store } } as ProjectState;
    await open(1480, 920, { quiet: true, state, bridge: COUNT_BRIDGE });
    const line = page.getByTestId('export-pages');
    const calls = () => page.evaluate<unknown[][]>('window.__calls');
    // Named while the store is counted.
    await expect.poll(calls).toEqual([['count', 'w1', expect.stringMatching(/^export-count-/)]]);
    expect(await line.innerText()).toBe(
      'The website publishes 3 pages: Home, About and Contact. It also publishes the shop, with pages for the store’s products and collections, up to 500 of each.'
    );
    await page.evaluate(
      `window.__settle({ ok: true, connectionId: 'shop-live1', products: { count: 48, more: false }, collections: { count: 7, more: false } })`
    );
    await expect
      .poll(() => line.innerText())
      .toBe(
        'The website publishes 3 pages: Home, About and Contact. It also publishes the shop, with pages for 48 products and 7 collections.'
      );
    // Built in visitors' browsers instead: nothing is counted, and the count is stopped.
    const first = ((await calls())[0] as string[])[2];
    await page.evaluate(
      `window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, storefront: { prerender: false } } })`
    );
    await expect
      .poll(() => line.innerText())
      .toBe(
        'The website publishes 3 pages: Home, About and Contact. It also publishes the shop. The store’s product and collection pages load in visitors’ browsers.'
      );
    expect((await calls()).slice(1)).toEqual([['stop', first]]);
    // Built again: counted again, never shown the count from before, which may be out of date.
    await page.evaluate(`window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, storefront: {} } })`);
    await expect.poll(async () => (await calls()).length).toBe(3);
    expect(await line.innerText()).toContain('up to 500 of each.');
    // A store that doesn't answer leaves it uncounted.
    await page.evaluate(`window.__settle({ ok: false, message: 'The store could not answer. Try again.' })`);
    expect(await line.innerText()).toContain('up to 500 of each.');
    // Closing the dialog stops a count still under way.
    await page.evaluate('window.__reopen()');
    await expect.poll(async () => (await calls()).length).toBe(5);
    const asked = (await calls()).map((c) => c[0]);
    expect(asked).toEqual(['count', 'stop', 'count', 'stop', 'count']);
    expect((await calls())[3]).toEqual(['stop', ((await calls())[2] as string[])[2]]);
    expect(errors).toEqual([]);
  });

  it('names a header notice past its end date before the export, leading to its End date (#2136)', async () => {
    const blank = createStarterState('business', 'Test Studio', false);
    const header = blank.site.shell.header.rootIds[0];
    const set = (prop: string, value: string): EditOperation => ({
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: header,
      prop,
      value
    });
    const state = applyOperations(blank, [set('notice', 'Closed for the holidays'), set('noticeEndDate', '2020-01-02')]).state;
    await open(1480, 920, { quiet: true, state });
    // The folded line leads with what keeps visitors away (the starter's contact details) and counts the rest inside,
    // not on the line (#2866): the notice is behind the fold.
    expect(await page.locator('#publish-checks-line .publish-checks-lead').innerText()).toBe(
      'Your website still includes sample contact details.'
    );
    // Counted under Optional in the order the fold lists them: the Public URL Export files names first, then the notice.
    expect(await page.getByTestId('publish-checks-optional').innerText()).toBe(
      'These checks don’t prevent exporting. Optional: no usable Public URL and 1 expired header notice.'
    );
    await openChecks(page);
    const box = page.getByTestId('export-notice-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('A header notice has passed its end date');
    const row = box.getByTestId('export-notice-note');
    expect(await row.count()).toBe(1);
    expect(await row.locator('.export-review-what').innerText()).toBe(
      'Header: the notice “Closed for the holidays” ended on 2020-01-02, but the website still shows it. Update or clear the notice, or change its end date.'
    );
    // Nothing stops the export.
    expect(await inReach()).toEqual([true, true]);
    await row.getByRole('button', { name: 'Go to field' }).click();
    await page.waitForFunction('window.__modal === null');
  });

  it('names a code component property with a local address before the export, leading to its field, without stopping it (#3042)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const made = applyOperations(blank, [
      {
        type: 'component.createCode',
        name: 'Opening hours',
        source: '<script>let { apiUrl } = $props();</script>\n<p>{apiUrl}</p>\n',
        properties: { apiUrl: { type: 'string', label: 'API URL', default: '' } }
      } as EditOperation
    ]);
    const home = { kind: 'page' as const, id: blank.site.homePageId };
    const state = applyOperations(made.state, [
      {
        type: 'node.insert',
        owner: home,
        parentId: null,
        definitionId: made.results[0].definitionId as string,
        newNodeId: 'n_hours'
      } as EditOperation,
      {
        type: 'instance.setProp',
        owner: home,
        nodeId: 'n_hours',
        prop: 'apiUrl',
        value: 'http://127.0.0.1:63554/static/hours-and-specials.json'
      }
    ]).state;
    await open(1480, 920, { quiet: true, state });
    expect(await page.locator('#publish-checks-line .publish-checks-lead').innerText()).toBe(
      '1 code component setting uses a local address visitors can’t reach.'
    );
    await openChecks(page);
    const box = page.getByTestId('export-local-url-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('A code component uses a local address');
    const row = box.getByTestId('export-local-url-note');
    expect(await row.count()).toBe(1);
    expect(await row.locator('.export-review-what').innerText()).toBe(
      `${state.pages[home.id].title}: the “API URL” of Opening hours uses the local address 127.0.0.1, which only this computer can reach, so it fails for every visitor to the website. Change it to a public address, or leave it for a local test.`
    );
    // Nothing stops the export.
    expect(await inReach()).toEqual([true, true]);
    await row.getByRole('button', { name: 'Go to field' }).click();
    await page.waitForFunction('window.__modal === null');
  });

  it('says once that the shop has no store connected, leading to its settings, without stopping the export (#5881)', async () => {
    const state = createStarterState('showcase', 'Shop', false, 'foundation');
    await open(1480, 920, { quiet: true, state });
    expect(await page.locator('#publish-checks-line .publish-checks-lead').innerText()).toContain('The shop has no store connected');
    await openChecks(page);
    const box = page.getByTestId('export-shop-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('The shop has no store connected');
    const row = box.getByTestId('export-shop-note');
    expect(await row.count()).toBe(1);
    expect(await row.locator('.export-review-what').innerText()).toMatch(
      /^The site is not connected to a Shopify store, so visitors will see no products in the 5 shop sections on Pricing\./
    );
    expect(await inReach()).toEqual([true, true]);
    // Its sections are said here, so Project health's count leaves them out; a draft's, said nowhere else, is counted.
    const found = validateState(state).filter((d) => d.code === SHOPIFY_UNCONNECTED);
    expect(found).toHaveLength(5);
    const send = (list: unknown[]) =>
      page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, diagnostics: ${JSON.stringify(list)} } }))`);
    await send(found);
    // Project health's own warnings are counted on their own line beside what visitors would meet (#5946).
    const counted = page.getByTestId('export-health-due');
    expect(await counted.count()).toBe(0);
    await send([...found, { ...found[0], owner: { kind: 'page', id: 'pg_draft' } }]);
    await expect.poll(() => counted.innerText()).toMatch(/^1 warning in Project health\.\s*Review warnings$/);
    // Asked for from the toolbar with the fold put away, the fold opens at its action.
    const toggle = page.getByTestId('publish-checks').locator('.publish-checks-toggle');
    await toggle.click();
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
    await page.evaluate("window.__store.setState({ modal: { kind: 'export', tab: 'files', focus: 'shop' } })");
    await page.waitForFunction("document.activeElement?.textContent === 'Go to Shopify store'");
    expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    await row.getByRole('button', { name: 'Go to Shopify store' }).click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__site')).toEqual(['site', expect.any(String)]);
  });

  it('keeps the shop’s note on an earlier export until a store is connected, then says to export again (#5881)', async () => {
    const state = createStarterState('showcase', 'Shop', false, 'foundation');
    const recent = [
      {
        kind: 'site',
        format: 'folder',
        path: '/exports/shop',
        exportedAt: '2026-12-14T09:00:00.000Z',
        revision: 1,
        notes: [shopUnconnectedNote(state)]
      }
    ];
    await open(1480, 920, { quiet: true, state, recent, bridge: COUNT_BRIDGE });
    const line = page.getByRole('region', { name: 'Recent exports' }).locator('.export-note-line');
    expect(await line.getByRole('button', { name: 'Go to Shopify store' }).count()).toBe(1);
    const connection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };
    await page.evaluate(`window.__setProject(${JSON.stringify({ ...state, site: { ...state.site, shopify: connection } })})`);
    expect(await line.innerText()).toContain('Shopify store connected since this export. Export again so visitors see its products.');
    expect(await line.getByRole('button').count()).toBe(0);
  });

  it('names a collection whose source’s last sync failed on both tabs, without stopping either, until a sync succeeds (#2812)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const made = applyOperations(blank, [{ type: 'collection.create', collectionId: 'catalog', name: 'Catalog' } as EditOperation]).state;
    const state = {
      ...made,
      collections: {
        ...made.collections,
        catalog: { ...made.collections.catalog, settings: { ...made.collections.catalog.settings, sourceId: 'stock' } }
      },
      sources: {
        stock: {
          schemaVersion: 1,
          id: 'stock',
          name: 'Stock API',
          adapter: 'rest',
          collectionId: 'catalog',
          config: { url: 'https://example.com/items' }
        }
      }
    } as unknown as ProjectState;
    // Publishing to a Netlify site whose address is already the Public URL: Publish to web shows what is worth
    // checking under its target card, and only once there is a target (#2866).
    state.site.baseUrl = 'https://test-studio.netlify.app';
    await open(1480, 920, { quiet: true, state, bridge: HOSTING_BRIDGE });
    expect(await page.getByTestId('export-source-sync-review').count()).toBe(0);
    await page.evaluate(
      `window.__setSyncStatus({ stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'network' } } })`
    );
    expect(await page.locator('#publish-checks-line').innerText()).toMatch(/\b1 failed source sync\b/);
    await openChecks(page);
    const box = page.getByTestId('export-source-sync-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('A source’s last sync failed');
    const row = box.getByTestId('export-source-sync-note');
    expect(await row.locator('.export-review-what').innerText()).toMatch(
      /^Catalog: the last sync from Stock API failed on .+\. The source could not be reached, or did not send its records\. Publishing uses the entries from the last sync that succeeded, on .+\.$/
    );
    expect(await Promise.all([0, 1].map((i) => row.locator('time').nth(i).getAttribute('datetime')))).toEqual([
      '2026-11-29T14:05:00.000Z',
      '2026-11-28T09:30:00.000Z'
    ]);
    // Nothing stops the export, and Publish to web says it too.
    expect(await inReach()).toEqual([true, true]);
    await page.getByRole('tab', { name: 'Publish to web' }).click();
    expect(await page.getByRole('tab', { name: 'Publish to web' }).getAttribute('aria-selected')).toBe('true');
    await openChecks(page);
    expect(await page.getByTestId('export-source-sync-note').count()).toBe(1);
    // A sync that succeeds since clears it.
    await page.evaluate(`window.__setSyncStatus({ stock: { lastSuccessAt: '2026-11-30T08:00:00.000Z' } })`);
    expect(await page.getByTestId('export-source-sync-review').count()).toBe(0);
    // Failing again, it leads to the collection in Content, where the sync is tried again.
    await page.evaluate(
      `window.__setSyncStatus({ stock: { lastSuccessAt: '2026-11-30T08:00:00.000Z', lastFailure: { at: '2026-11-30T09:00:00.000Z', code: 'auth' } } })`
    );
    expect(await page.getByTestId('export-source-sync-note').locator('.export-review-what').innerText()).toMatch(
      /^Catalog: the last sync from Stock API failed on .+\. The source refused its credentials\./
    );
    // Publish changes stops at it with the dialog up and the fold put away: the fold opens, at its way to the collection.
    const toggle = page.getByTestId('publish-checks').locator('.publish-checks-toggle');
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
    const atRow = `document.activeElement?.textContent === 'Open collection' && !!document.activeElement.closest('[data-testid="export-source-sync-note"]')`;
    await page.evaluate("window.__store.setState({ modal: { kind: 'export', focus: 'source-sync' } })");
    await page.waitForFunction(atRow);
    expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    // So does a dialog opened at it.
    await page.evaluate("window.__reopenAt('source-sync')");
    await page.waitForFunction(atRow);
    await page.getByTestId('export-source-sync-note').getByRole('button', { name: 'Open collection' }).click();
    await page.waitForFunction('window.__modal === null');
    await page.waitForFunction("window.__content?.[0] === 'posts' && window.__content?.[1] === 'catalog'");
    expect(errors).toEqual([]);
  });

  it('says a failed sync’s entries stay in the project’s files while Coming soon is on, and a first sync that never landed brought none (#2812)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const made = applyOperations(blank, [
      { type: 'collection.create', collectionId: 'catalog', name: 'Catalog' } as EditOperation,
      { type: 'collection.create', collectionId: 'team', name: 'Team' } as EditOperation,
      { type: 'site.update', visibility: 'coming-soon' } as EditOperation
    ]).state;
    const source = (id: string, name: string, collectionId: string) => ({
      schemaVersion: 1,
      id,
      name,
      adapter: 'rest',
      collectionId,
      config: { url: 'https://example.com/items' }
    });
    const state = {
      ...made,
      collections: {
        ...made.collections,
        catalog: { ...made.collections.catalog, settings: { ...made.collections.catalog.settings, sourceId: 'stock' } }
      },
      sources: { stock: source('stock', 'Stock API', 'catalog'), crew: source('crew', 'Crew API', 'team') }
    } as unknown as ProjectState;
    await open(1480, 920, { quiet: true, state });
    await page.evaluate(
      `window.__setSyncStatus({ stock: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'network' } }, crew: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'auth' } } })`
    );
    expect(await page.locator('#publish-checks-line').innerText()).toMatch(/\b2 failed source syncs\b/);
    await openChecks(page);
    const box = page.getByTestId('export-source-sync-review');
    expect(await box.locator('.export-review-head').innerText()).toBe('Sources’ last syncs failed');
    expect(await box.getByTestId('export-source-sync-note').locator('.export-review-what').allInnerTexts()).toEqual([
      expect.stringMatching(
        /^Catalog: the last sync from Stock API failed on .+\. The source could not be reached, or did not send its records\. Exported project files keep the entries from an earlier sync\. The website shows the holding page alone while it is on\.$/
      ),
      expect.stringMatching(
        /^Team: the last sync from Crew API failed on .+\. The source refused its credentials\. No entries from the source have come through yet\.$/
      )
    ]);
    expect(errors).toEqual([]);
  });

  it('reminds of open project tasks before the export, leading to the to-do list (#2315)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const state: ProjectState = {
      ...withPublicUrl(blank),
      tasks: {
        schemaVersion: 1,
        items: [
          { id: 'task_aaaa', title: 'Replace the quote', done: false },
          { id: 'task_bbbb', title: 'Legal page', done: false },
          { id: 'task_cccc', title: 'Done one', done: true }
        ]
      }
    };
    await open(1480, 920, { quiet: true, state });
    expect(await page.locator('#publish-checks-line').innerText()).toMatch(/\b2 open tasks\b/);
    await openChecks(page);
    const line = page.getByTestId('export-tasks-summary');
    expect(await line.locator('span').first().innerText()).toBe('2 open tasks are still on your project to-do list.');
    // Nothing stops the export.
    expect(await inReach()).toEqual([true, true]);
    await line.getByRole('button', { name: 'View tasks' }).click();
    expect(
      await page.evaluate(
        '(() => { const s = window.__store.getState(); return { modal: s.modal, rightTab: s.rightTab, notesOpen: s.notesOpen, notesFocusRequest: s.notesFocusRequest }; })()'
      )
    ).toEqual({ modal: null, rightTab: 'inspect', notesOpen: true, notesFocusRequest: { opening: 'w1', target: 'tasks' } });
  });

  it('reminds of open pinned notes until they are resolved, leading to Notes (#4037)', async () => {
    const state = withPublicUrl(createStarterState('blank', 'Test Studio', false));
    await open(1480, 920, { quiet: true, state });
    const note = (id: string, resolved: boolean) => ({
      id,
      pageId: state.site.homePageId,
      target: null,
      text: `Note ${id}`,
      authorName: 'Client',
      authorRole: 'viewer',
      createdAt: 0,
      resolved
    });
    const setNotes = (notes: object[], opening = 'w1') =>
      page.evaluate(`window.__store.setState({ notes: ${JSON.stringify({ notes, guestNotes: true, opening })} })`);
    const line = page.getByTestId('export-notes-summary');
    // Nothing else is listed, so without an open note there is no Before you publish at all.
    expect(await page.getByTestId('publish-checks').count()).toBe(0);
    // Notes read for another opening of a project are not this one's.
    await setNotes([note('a', false)], 'w0');
    expect(await page.getByTestId('publish-checks').count()).toBe(0);

    await setNotes([note('c', true), note('a', false), note('b', false)]);
    await page.getByTestId('publish-checks').waitFor();
    expect(await page.locator('#publish-checks-line').innerText()).toMatch(/\b2 open pinned notes\b/i);
    await openChecks(page);
    expect(await line.locator('span').first().innerText()).toBe('2 pinned notes are still open.');
    await setNotes([note('a', false), note('b', true)]);
    await expect.poll(() => line.locator('span').first().innerText()).toBe('1 pinned note is still open.');
    await line.getByRole('button', { name: 'View notes' }).focus();
    await setNotes([note('a', true), note('b', true)]);
    await expect.poll(() => line.count()).toBe(0);
    expect(await page.getByTestId('publish-checks').count()).toBe(0);
    await expect.poll(() => page.evaluate<boolean>('document.activeElement !== document.body')).toBe(true);

    // Beside an open task the fold stays, and only the notes line goes once they are resolved.
    await page.evaluate(
      `window.__setProject({ ...window.__getProject(), tasks: { schemaVersion: 1, items: [{ id: 'task_aaaa', title: 'Legal page', done: false }] } })`
    );
    await setNotes([note('a', false)]);
    await openChecks(page);
    await line.waitFor();
    await setNotes([note('a', true)]);
    await expect.poll(() => line.count()).toBe(0);
    expect(await page.getByTestId('export-tasks-summary').count()).toBe(1);

    await setNotes([note('a', false)]);
    await line.getByRole('button', { name: 'View notes' }).click();
    expect(
      await page.evaluate(
        '(() => { const s = window.__store.getState(); return { modal: s.modal, notesOpen: s.notesOpen, notesFocusRequest: s.notesFocusRequest }; })()'
      )
    ).toEqual({ modal: null, notesOpen: true, notesFocusRequest: { opening: 'w1', target: 'notes' } });
  });

  it('reads the notes again as it opens, after a read that failed, and says them on Publish to web too (#4037)', async () => {
    const state = withPublicUrl(createStarterState('blank', 'Test Studio', false));
    state.site.baseUrl = 'https://test-studio.netlify.app';
    const note = { id: 'a', pageId: state.site.homePageId, target: null, text: 'Note', authorName: 'Client', createdAt: 0 };
    const bridge = `${HOSTING_BRIDGE}
      const hosted = window.builder;
      window.__noteReads = 0;
      const notes = { list: async () => {
        if (!window.__noteReads++) throw new Error('not read');
        return { notes: [${JSON.stringify({ ...note, authorRole: 'viewer', resolved: false })}], guestNotes: true };
      } };
      window.builder = new Proxy({}, { get: (_, key) => (key === 'notes' ? notes : hosted[key]) });
    `;
    await open(1480, 920, { quiet: true, state, bridge });
    await page.evaluate('void window.__followNotes()');
    await page.waitForFunction('window.__noteReads === 1');
    await page.evaluate('window.__reopen()');
    await page.getByRole('tab', { name: 'Publish to web' }).click();
    await openChecks(page);
    const line = page.getByTestId('export-notes-summary');
    await line.waitFor();
    expect(await line.locator('span').first().innerText()).toBe('1 pinned note is still open.');
    expect(await line.getByRole('button', { name: 'View notes' }).count()).toBe(1);
  });

  it('says Coming soon is on above both tabs, exports the holding page past links to drafts, and leads back to Site visibility (#2616)', async () => {
    const state = applyOperations(draftLinked, [{ type: 'site.update', visibility: 'coming-soon' } as EditOperation]).state;
    await open(1480, 920, { quiet: true, state, bridge: EXPORT_BRIDGE });
    const line = page.getByTestId('export-site-visibility');
    expect(await line.locator('span').first().innerText()).toBe('Coming soon is on: visitors see one page.');
    expect(await page.getByTestId('export-pages').innerText()).toBe('The holding page alone, at every address, while Coming soon is on.');
    // The holding page is all the website holds, so links to drafts on the whole site's pages stop nothing.
    expect(await page.getByTestId('export-draft-links').count()).toBe(0);
    expect(await inReach()).toEqual([true, true]);
    const site = page.locator('.export-card:not(.secondary)');
    expect(await site.getAttribute('aria-disabled')).toBeNull();
    expect(await site.getAttribute('aria-describedby')).toBe(await site.locator('.export-card-body').getAttribute('id'));
    // They still stop the editable project with published content only, which carries the whole site.
    await page.getByRole('switch', { name: 'Published content only' }).click();
    expect(await page.locator('#export-draft-links-summary').innerText()).toMatch(
      /^2 links to a draft stop the editable project with published content only\./
    );
    expect(await page.locator('.export-card.secondary').getAttribute('aria-disabled')).toBe('true');
    expect(await site.getAttribute('aria-disabled')).toBeNull();
    await page.getByRole('switch', { name: 'Published content only' }).click();
    // The website export starts.
    await site.click();
    await page.waitForFunction('window.__exports === 1');
    await page.getByRole('tab', { name: /Export files/ }).waitFor();
    await page.getByTestId('export-site-visibility').getByRole('button', { name: 'Change' }).click();
    await page.waitForFunction('window.__modal === null');
  });

  it('says nothing of Site visibility while the site is Public (#2616)', async () => {
    await open(1480, 920, { quiet: true });
    expect(await page.getByTestId('export-site-visibility').count()).toBe(0);
  });

  const withNotes = (base: 'blank' | 'business'): ProjectState => ({
    ...createStarterState(base, 'Test Studio', false),
    brief: { schemaVersion: 1, notes: 'The hall key is with Ana.' },
    tasks: { schemaVersion: 1, items: [{ id: 'task_aaaa', title: 'Done one', done: true }] }
  });

  const consent = { workspaceKey: 'w1', brief: true, tasks: true };
  const notesBox = (name = 'the project brief and to-do list') =>
    page.getByRole('checkbox', { name: `Include ${name} in the editable project`, exact: true });

  it('sends the brief and to-do list with the editable project only when ticked, and unticks once they have gone (#2194)', async () => {
    await open(1480, 920, { quiet: true, bridge: NOTES_BRIDGE, state: withNotes('blank') });
    const box = notesBox();
    const source = page.locator('.export-card.secondary');
    const calls = () => page.evaluate<unknown[][]>('window.__calls');
    const exportOnce = async (n: number) => {
      await source.click();
      await expect.poll(async () => (await calls()).length).toBe(n);
      await expect.poll(() => page.locator('.export-progress.is-idle').count()).toBe(1);
    };
    expect(await box.isChecked()).toBe(false);
    await box.check();
    // The card says it goes with the notes, to whoever can't see the tick.
    const described = await page.evaluate<string[]>(
      `document.querySelector('.export-card.secondary').getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id)?.textContent)`
    );
    expect(described).toHaveLength(2);
    expect(described[0]).toMatch(/^Your site’s editable project/);
    expect(described[1]).toBe('Include the project brief and to-do list in the editable project');
    // The folder chooser cancelled, then an export that fails: the choice stays for another try.
    await exportOnce(1);
    expect(await box.isChecked()).toBe(true);
    await exportOnce(2);
    expect(await box.isChecked()).toBe(true);
    await exportOnce(3);
    expect(await calls()).toEqual([
      ['folder', consent],
      ['folder', consent],
      ['folder', consent]
    ]);
    await page.getByRole('button', { name: 'Back to export options' }).click();
    expect(await box.isChecked()).toBe(false);
    // Described by what it holds alone, the notes no longer among it.
    expect(await source.getAttribute('aria-describedby')).toBe(await source.locator('.export-card-body').getAttribute('id'));
    await exportOnce(4);
    expect((await calls())[3]).toEqual(['folder']);
  });

  it('withdraws the tick for good when what it named changes, or another project opens (#2194)', async () => {
    const both = withNotes('blank');
    const { brief: _brief, ...listed } = both;
    await open(1480, 920, { quiet: true, bridge: NOTES_BRIDGE, state: listed });
    const set = (state: ProjectState) => page.evaluate(`window.__setProject(${JSON.stringify(state)})`);
    await notesBox('the to-do list').check();
    // A brief that arrives was never named.
    await set(both);
    expect(await notesBox().isChecked()).toBe(false);
    // Gone again, the earlier tick does not come back.
    await set(listed);
    expect(await notesBox('the to-do list').isChecked()).toBe(false);
    await notesBox('the to-do list').check();
    await page.evaluate(`window.__setOpening('w2')`);
    expect(await notesBox('the to-do list').isChecked()).toBe(false);
    await page.evaluate(`window.__setOpening('w1')`);
    expect(await notesBox('the to-do list').isChecked()).toBe(false);
    await page.locator('.export-card.secondary').click();
    await expect.poll(() => page.evaluate<unknown[][]>('window.__calls')).toEqual([['folder']]);
  });

  it('sends nothing the tick no longer names once the edits still saving have landed (#2194)', async () => {
    const both = withNotes('blank');
    const { brief: _brief, ...listed } = both;
    await open(1480, 920, { quiet: true, bridge: NOTES_BRIDGE, state: listed });
    await notesBox('the to-do list').check();
    await page.evaluate('void (window.__release = window.__holdEdits())');
    await page.locator('.export-card.secondary').click();
    await page.evaluate(`window.__setProject(${JSON.stringify(both)})`);
    await page.evaluate('window.__release()');
    await expect.poll(() => page.evaluate<unknown[][]>('window.__calls')).toEqual([['folder']]);
  });

  it('offers only what the project holds, and nothing for a project with no brief or tasks (#2194)', async () => {
    const { brief: _brief, ...listed } = withNotes('blank');
    await open(1480, 920, { quiet: true, state: listed });
    expect(await notesBox('the to-do list').count()).toBe(1);
    await page.context().close();
    const { tasks: _tasks, ...briefed } = withNotes('blank');
    await open(1480, 920, { quiet: true, state: briefed });
    expect(await notesBox('the project brief').count()).toBe(1);
    await page.context().close();
    await open(1480, 920, { quiet: true });
    expect(await page.locator('.export-private-notes').count()).toBe(0);
  });

  it.each([
    [1100, 640],
    [1100, 700]
  ])('keeps both exports and the notes choice in reach at %i×%i (#2194)', async (width, height) => {
    await open(width, height, { state: withNotes('business') });
    await openReviews();
    expect(await inReach()).toEqual([true, true]);
    const box = (await page.locator('.export-private-notes').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate<number>(`document.querySelector('.modal-body').clientHeight`)).toBeGreaterThanOrEqual(100);
    expect(await scrollWarnings('bottom')).toBe(true);
    expect(await inReach()).toEqual([true, true]);
  });

  it.each([
    [733, 466],
    [550, 350]
  ])('brings the notes choice into view and takes a click, zoomed to %i×%i (#2194)', async (width, height) => {
    await open(width, height, { state: withNotes('business') });
    const box = notesBox();
    await box.focus();
    expect(
      await page.evaluate<boolean>(
        `(() => { const el = document.activeElement; const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`
      )
    ).toBe(true);
    await box.click();
    expect(await box.isChecked()).toBe(true);
  });

  it('says which website changes its last export left out, when and where it went, and marks that export (#2137)', async () => {
    const exportedAt = '2026-09-14T10:42:00.000Z';
    // An editable project exported since, the website export the changes are compared with, and an older one at another folder.
    const recent = [
      {
        kind: 'source',
        format: 'folder',
        path: '/exports/test-studio-source',
        exportedAt: '2026-09-15T09:00:00.000Z',
        revision: 5,
        notes: []
      },
      { kind: 'site', format: 'folder', path: '/exports/test-studio-site', exportedAt, revision: 3, notes: [] },
      {
        kind: 'site',
        format: 'folder',
        path: '/exports/test-studio-old',
        exportedAt: '2026-08-01T10:42:00.000Z',
        revision: 1,
        notes: [],
        laterEdits: true
      }
    ];
    const unexported = {
      exportedAt,
      path: '/exports/test-studio-site',
      format: 'folder',
      pages: [
        { id: 'pg_home', title: 'Home' },
        { id: 'pg_sale', title: 'Spring sale', removed: true }
      ],
      entries: [],
      shared: [{ kind: 'header' }]
    };
    // Main judges each export by the website it holds (#6865): here, the one the note names.
    await open(1480, 920, { quiet: true, recent, unexported, outdated: [`/exports/test-studio-site\n${exportedAt}`] });
    const note = page.getByTestId('export-unexported');
    expect(await note.locator('strong').first().innerText()).toBe('Website changes not exported yet');
    expect(await note.locator('time').getAttribute('dateTime')).toBe(exportedAt);
    // The folder gives way from its start; the app's tooltip, not a native title, shows the whole path (#2973).
    expect(await note.locator('.export-path').getAttribute('title')).toBeNull();
    await note.locator('.export-path').hover();
    await expect.poll(() => page.locator('.tip').innerText()).toBe('/exports/test-studio-site');
    expect(await page.getByTestId('export-unexported-changed').innerText()).toBe('Changed since then: “Home” and the header.');
    expect(await page.getByTestId('export-unexported-removed').innerText()).toBe('Removed since then: “Spring sale”.');
    expect(await note.innerText()).toContain('Export the website again to include them.');
    // Information, not a fault: both exports can still be started, and the export it compares with says so.
    expect(await note.getAttribute('class')).toMatch(/\binfo\b/);
    expect(await inReach()).toEqual([true, true]);
    const heads = await page.locator('.export-history li .export-file-title').allInnerTexts();
    expect(heads.map((h) => /Newer changes not exported/.test(h))).toEqual([false, true, false]);
    // What was edited while an older export was built is no comparison with the website now.
    expect(heads.some((h) => /later edits missing/.test(h))).toBe(false);
    expect(await page.locator('.export-card[aria-disabled="true"]').count()).toBe(0);
  });

  it('says nothing of unexported changes when the website has none (#2137)', async () => {
    await open(1480, 920, {
      quiet: true,
      recent: [
        {
          kind: 'site',
          format: 'folder',
          path: '/exports/site',
          exportedAt: '2026-09-14T10:42:00.000Z',
          revision: 3,
          notes: [],
          laterEdits: true
        }
      ],
      unexported: null
    });
    expect(await page.getByTestId('export-unexported').count()).toBe(0);
    expect(await page.locator('.export-history li .export-file').first().innerText()).not.toMatch(/not exported|missing/i);
  });

  it('shows no task reminder once every task is done (#2315)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const state: ProjectState = { ...blank, tasks: { schemaVersion: 1, items: [{ id: 'task_aaaa', title: 'Done one', done: true }] } };
    await open(1480, 920, { quiet: true, state });
    expect(await page.getByTestId('export-tasks-summary').count()).toBe(0);
  });

  it('says before the files are exported what a missing Public URL leaves out, leading to the field (#4214)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    await open(1480, 920, { quiet: true, state: blank });
    // With nothing visitors would meet, the line says only what is optional (#5946).
    expect(await page.locator('#publish-checks-line').innerText()).toBe('Only optional checks remain: no usable Public URL.');
    await openChecks(page);
    const note = page.getByTestId('export-public-url-note');
    expect(await note.innerText()).toMatch(
      /^No public site URL is set, so the export will leave out canonical links, social image URLs and the sitemap\./
    );
    expect(await note.getByRole('button').count()).toBe(1);
    // A usable address shows nothing new.
    await open(1480, 920, { quiet: true, state: withPublicUrl(blank) });
    expect(await page.getByTestId('export-public-url-review').count()).toBe(0);
    expect(await page.getByTestId('publish-checks').count()).toBe(0);
  });

  it('puts what keeps visitors away in one box, and the rest of Project health on one line (#1288)', async () => {
    await open(1480, 920);
    // Export is in view as the dialog opens, before anything is scrolled.
    expect(await page.evaluate<number>(`document.querySelector('.modal-body').scrollTop`)).toBe(0);
    expect(await inReach()).toEqual([true, true]);
    const box = page.getByTestId('export-visitor-review');
    expect(await page.locator('.export-review:not([data-testid="export-public-url-review"])').count()).toBe(1);
    expect(await page.locator('.modal').innerText()).not.toMatch(/won’t stop the export/);
    // The sample details are one line with one action, Before you publish folded (#2736); their own choices wait
    // behind it.
    const checks = page.getByTestId('publish-checks');
    expect(await checks.locator('#publish-checks-line .publish-checks-lead').innerText()).toBe(
      'Your website still includes sample contact details.'
    );
    const review = checks.getByRole('button', { name: /^Before you publish/ });
    expect(await review.getAttribute('aria-expanded')).toBe('false');
    expect(await review.locator(':scope > .disclosure-mark').count()).toBe(1);
    const samples = box.getByTestId('export-sample-contacts');
    expect(await samples.getByRole('button', { name: 'Keep it' }).count()).toBe(0);
    await review.click();
    expect(await samples.locator('.export-review-head').innerText()).toMatch(/^Sample contact details/);
    expect(await samples.locator('.export-samples-list').innerText()).toContain('hello@example.com');
    expect(await samples.getByRole('button', { name: 'Keep it' }).count()).toBeGreaterThan(1);
    expect(await samples.getByRole('button', { name: 'Replace everywhere…' }).count()).toBe(
      await samples.getByRole('button', { name: 'Keep it' }).count()
    );
    // The lead names only what is still under review (#6858).
    await samples.getByTestId('export-sample-email').getByRole('button', { name: 'Keep it' }).click();
    await samples.getByTestId('export-sample-phone').getByRole('button', { name: 'Keep it' }).click();
    await expect
      .poll(() => checks.locator('#publish-checks-line .publish-checks-lead').innerText())
      .toBe('Your website still includes a sample street address.');
    // Search and sharing are counted, and fixed in Project health.
    const health = page.getByTestId('export-health-summary');
    expect(await health.innerText()).toMatch(/^\d+ search and sharing suggestions?( and \d+ more notes?)?\.\s*Review in Project health$/);
    expect(await page.getByRole('button', { name: /^Go to (Published by|sharing image)/ }).count()).toBe(0);
    await health.getByRole('button', { name: 'Review in Project health' }).click();
    await expect.poll(() => page.evaluate(`window.__modal`)).toEqual({ kind: 'health', section: 'seo' });
  });

  it('offers Site details for each sample contact detail the publisher has none of (#4114)', async () => {
    const state = createStarterState('business', 'Test Studio', false);
    state.site.identity = { email: 'studio@example.org' };
    await open(1480, 920, { quiet: true, state });
    await openChecks(page);
    const choices = (kind: string) => page.getByTestId(`export-sample-${kind}`).locator('.export-review-actions button').allInnerTexts();
    // The publisher's own email leaves its row as before; the empty telephone and address lead to Site details too,
    // after Replace everywhere… (#5946).
    expect(await choices('email')).toEqual(['Replace everywhere…', 'Keep it']);
    expect(await choices('phone')).toEqual(['Replace everywhere…', 'Go to Site details', 'Keep it']);
    expect(await choices('address')).toEqual(['Replace everywhere…', 'Go to Site details', 'Keep it']);
    await page.getByTestId('export-sample-phone').getByRole('button', { name: 'Go to Site details' }).click();
    await expect.poll(() => page.evaluate('[window.__modal, window.__store.getState().leftTab]')).toEqual([null, 'site']);
    expect(await page.evaluate('window.__store.getState().siteSettingsGroup')).toBe('details');
  });

  it('leads Before you publish with Project health’s warnings, as warnings, and opens Project health at them (#4050)', async () => {
    await open(1480, 920, { quiet: true, bridge: CANCEL_BRIDGE });
    // Findings as the project's snapshot brings them, for the issue's kind of case: a blank page and two empty
    // sections, a note, and sample content the pages still show.
    const owner = { kind: 'page', id: 'pg_home' };
    const diagnostics = [
      { severity: 'warning', code: 'PAGE_EMPTY', message: 'Menu: the page is blank.', owner },
      { severity: 'warning', code: 'SECTION_EMPTY', message: 'Home: the Map section is empty.', owner, nodeId: 'n_map' },
      { severity: 'warning', code: 'SECTION_EMPTY', message: 'Home: the Gallery section is empty.', owner, nodeId: 'n_g' },
      { severity: 'info', code: 'IMAGE_ALT', message: 'An image has no description.' },
      { severity: 'warning', code: 'SAMPLE_STARTER_COPY', message: 'Home: starter copy.', owner, nodeId: 'n_copy' }
    ];
    const send = (found: object[]) =>
      page.evaluate(
        `window.__store.setState((s) => ({ modal: { kind: 'export', tab: 'files' }, snapshot: { ...s.snapshot, diagnostics: ${JSON.stringify(found)} } }))`
      );
    // The ink a warning's mark takes, as the theme resolves it, and the ink an element has.
    const amber = () =>
      page.evaluate<string>(
        `(() => { const el = document.createElement('span'); el.style.color = 'var(--amber)'; document.querySelector('.modal').append(el); const c = getComputedStyle(el).color; el.remove(); return c; })()`
      );
    const ink = (selector: string) => page.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).color`);
    await send(diagnostics);
    const checks = page.getByTestId('publish-checks');
    const toggle = checks.locator('.publish-checks-toggle');
    const lead = checks.locator('#publish-checks-line .publish-checks-lead');
    const mark = checks.locator('.publish-checks-mark');
    // Folded, the line leads with the warnings, with a warning's mark in amber, and names the sample content after them.
    await expect.poll(() => lead.innerText()).toBe('3 warnings in Project health.');
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
    expect(await page.getByTestId('publish-checks-optional').innerText()).toMatch(
      /^These checks don’t prevent \w+\. Optional: .*1 sample item\.$/
    );
    expect(await checks.getAttribute('class')).toContain('is-advisory');
    expect(await mark.getAttribute('class')).toContain('lucide-triangle-alert');
    expect(await ink('.publish-checks-mark')).toBe(await amber());
    // Open, the warnings have a line of their own, with the same mark, and are never called notes (#5946); the note is
    // counted apart, under Optional, with no mark.
    await openChecks(page);
    const due = page.getByTestId('export-health-due');
    const health = page.getByTestId('export-health-summary');
    expect(await due.innerText()).toMatch(/^3 warnings in Project health\.\s*Review warnings$/);
    expect(await due.locator('.export-health-mark.lucide-triangle-alert').count()).toBe(1);
    expect(await ink('.export-health-mark')).toBe(await amber());
    expect(await health.innerText()).toMatch(/^1 note\.\s*Review in Project health$/);
    expect(await health.locator('.export-health-mark').count()).toBe(0);
    await due.getByRole('button', { name: 'Review warnings' }).click();
    await expect.poll(() => page.evaluate(`window.__modal`)).toEqual({ kind: 'health', section: 'warnings' });
    // Notes alone carry no mark, and open Project health at its summary, as before.
    await send(diagnostics.slice(3, 4));
    await expect.poll(() => due.count()).toBe(0);
    await expect.poll(() => health.innerText()).toMatch(/^1 note\.\s*Review in Project health$/);
    expect(await health.locator('.export-health-mark').count()).toBe(0);
    expect(await checks.getAttribute('class')).not.toContain('is-advisory');
    expect(await mark.count()).toBe(0);
    await health.getByRole('button', { name: 'Review in Project health' }).click();
    await expect.poll(() => page.evaluate(`window.__modal`)).toEqual({ kind: 'health' });
    // A problem of the project's own (a link to a removed section) leads, in the status bar's words, and opens Project
    // health at its summary; after an export the result calls them problems and warnings, as the status bar and Project
    // health do.
    await send([...diagnostics, { severity: 'error', code: 'LINK_SECTION_MISSING', message: 'Home: a link goes to a removed section.' }]);
    await expect.poll(() => lead.innerText()).toBe('1 problem and 3 warnings in Project health.');
    expect(await due.innerText()).toMatch(/^1 problem and 3 warnings in Project health\.\s*Review problems$/);
    await due.getByRole('button', { name: 'Review problems' }).click();
    await expect.poll(() => page.evaluate(`window.__modal`)).toEqual({ kind: 'health' });
    await send([...diagnostics, { severity: 'error', code: 'LINK_SECTION_MISSING', message: 'Home: a link goes to a removed section.' }]);
    await page.locator('.export-card:not(.secondary)').click();
    await expect.poll(() => page.evaluate('typeof window.__settle')).toBe('function');
    await page.evaluate(
      `window.__settle({ ok: true, path: '/exports/test-studio-site', message: 'Exported 1 page.', warnings: [], notes: [] })`
    );
    // Counted under Project health's name in the receipt's Also worth checking (#6865), each with its way there.
    const also = page.locator('.export-done .export-also');
    await expect.poll(() => also.count()).toBe(1);
    expect(await also.innerText()).toMatch(/In Project health:\s+1 problem and 3 warnings to check\s+Review in Project health/);
    expect(await page.locator('.export-done').innerText()).not.toMatch(/notes? to check/);
    expect(errors).toEqual([]);
  });

  it('counts a new Blank site’s empty Home page as the status bar does: to review, not a warning, until the website has gone out (#4080)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    await open(1480, 920, { quiet: true, state: blank });
    const home = {
      severity: 'warning',
      code: 'PAGE_EMPTY',
      message: 'Home: the page is blank.',
      owner: { kind: 'page', id: blank.site.homePageId }
    };
    await page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, diagnostics: ${JSON.stringify([home])} } }))`);
    await openChecks(page);
    const health = page.getByTestId('export-health-summary');
    const due = page.getByTestId('export-health-due');
    await expect.poll(() => health.innerText()).toMatch(/^1 note\.\s*Review in Project health$/);
    expect(await health.locator('.export-health-mark').count()).toBe(0);
    expect(await due.count()).toBe(0);
    // Once the website has gone out, it is a warning again, as in the status bar: on the warnings' own line, with
    // their mark, and no longer counted as a note (#5946).
    await page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, unexported: null } }))`);
    await expect.poll(() => due.innerText()).toMatch(/^1 warning in Project health\.\s*Review warnings$/);
    expect(await due.locator('.export-health-mark').count()).toBe(1);
    expect(await health.count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('opens a published post that links to a draft in the writer, as Project health does, and the page link in the inspector (#1884)', async () => {
    const links = publicationPlan(draftLinked).draftLinks;
    // The case is the real one: the website waits on a link from Home and one in the post's text, to the same draft.
    expect(links.map((l) => l.owner.kind).sort()).toEqual(['entry', 'page']);
    await open(1480, 920, { quiet: true, state: draftLinked });
    expect(await page.locator('.export-card:not(.secondary)').getAttribute('aria-disabled')).toBe('true');
    const rows = page.locator('.export-draft-links > li');
    expect(await rows.count()).toBe(2);
    const post = rows.filter({ hasText: 'Riverside inspection notes' });
    expect(
      await rows
        .filter({ hasText: /^\S.* on Home: / })
        .getByRole('button', { name: /^Open .* in the inspector$/ })
        .count()
    ).toBe(1);
    const go = post.getByRole('button', { name: /^Open post: Riverside inspection notes/ });
    expect(await go.innerText()).toBe('Open post');
    await go.click();
    await expect
      .poll(() => page.evaluate(`window.__post`))
      .toEqual({ collectionId: 'posts', entryId: 'en_notes', tab: 'posts', view: 'write' });
    expect(await page.evaluate(`window.__modal`)).toBeNull();
  });

  /** A published Home linking once to a draft page. */
  const oneDraftLink = (() => {
    const start = createStarterState('blank', 'Test Studio', false);
    const home = { kind: 'page' as const, id: start.site.homePageId };
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_plan', title: 'Plan', route: '/plan/' },
      { type: 'page.update', pageId: 'pg_plan', draft: true },
      { type: 'node.insert', newNodeId: 'n_plan', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } }
    ] as EditOperation[]);
    return state;
  })();

  /** Whether the element is on top, inside the window, where it is now: asked without scrolling to it. */
  const onTop = (selector: string) =>
    page.evaluate<boolean>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el?.getBoundingClientRect();
      return !!r && r.height > 0 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`);

  it('says above the cards why Website files is unavailable, with its fix, once the banner has scrolled away (#2752)', async () => {
    await open(1440, 900, { quiet: true, state: oneDraftLink, ask: { kind: 'export' } });
    // The author's way there: the tab strip is brought to the top of the body, and Export files chosen.
    await page.evaluate(`document.querySelector('[role="tablist"]').scrollIntoView({ block: 'start' })`);
    await page.getByRole('tab', { name: 'Export files' }).click();
    await page.evaluate(`document.querySelector('[role="tablist"]').scrollIntoView({ block: 'start' })`);
    // The case is the real one: the banner's summary is out of sight.
    expect(await onTop('#export-draft-links-summary')).toBe(false);
    const why = page.getByTestId('export-why');
    expect(await why.locator('span').innerText()).toBe('A link to a draft stops the website export.');
    expect(await onTop('[data-testid="export-why"] > span')).toBe(true);
    expect(await onTop('[data-testid="export-why"] button')).toBe(true);
    // Directly above the card it explains, which keeps its description.
    const card = page.locator('.export-card:not(.secondary)');
    expect(await page.locator('[data-testid="export-why"] + .export-site-group > .export-card:not(.secondary)').count()).toBe(1);
    expect((await card.getAttribute('aria-describedby'))!.split(' ')[0]).toBe('export-draft-links-summary');
    expect(await page.locator('#export-draft-links-summary').count()).toBe(1);
    const fix = why.getByRole('button', { name: /^Open to fix: \S.* on Home: / });
    await fix.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(`[window.__modal, window.__rightTab]`)).toEqual([null, 'inspect']);
    expect(await page.evaluate('window.__store.getState().selection')).toEqual({
      owner: { kind: 'page', id: oneDraftLink.site.homePageId },
      instancePath: [],
      nodeId: 'n_plan'
    });
  });

  it('opens the post from above the cards when its text holds the only link (#2752)', async () => {
    const posted = applyOperations(draftLinked, [
      { type: 'node.remove', owner: { kind: 'page', id: draftLinked.site.homePageId }, nodeId: 'n_plan' } as EditOperation
    ]).state;
    await open(1480, 920, { quiet: true, state: posted });
    await page
      .getByTestId('export-why')
      .getByRole('button', { name: /^Open post to fix: Riverside inspection notes/ })
      .click();
    await expect
      .poll(() => page.evaluate(`window.__post`))
      .toEqual({ collectionId: 'posts', entryId: 'en_notes', tab: 'posts', view: 'write' });
  });

  // The smallest window, where the banner's list is folded, and a roomy one, where it is already open.
  it.each([
    [1100, 640],
    [1440, 900]
  ])('shows and focuses the links to drafts from above the cards at %i×%i (#2752)', async (width, height) => {
    await open(width, height, { quiet: true, state: draftLinked });
    const why = page.getByTestId('export-why');
    expect(await why.locator('span').innerText()).toBe('2 links to a draft stop the website export.');
    expect(await inReach()).toEqual([true, true]);
    expect(await page.locator('.export-draft-links').isVisible()).toBe(height > 640);
    const [line, site, source] = await Promise.all(
      ['[data-testid="export-why"]', '.export-card:not(.secondary)', '.export-card.secondary'].map(
        async (s) => (await page.locator(s).boundingBox())!
      )
    );
    expect(line.y + line.height).toBeLessThanOrEqual(Math.min(site.y, source.y));
    expect(source.y === site.y).toBe(height === 640);
    // Pressed twice: an unfolded list is brought back to just the same.
    for (let press = 0; press < 2; press++) {
      await page.evaluate(`document.querySelector('.modal-body').scrollTop = 1e6`);
      await why.getByRole('button', { name: 'Show links to drafts' }).click();
      await expect.poll(() => page.evaluate(`!!document.activeElement?.closest('.export-draft-links > li:first-child')`)).toBe(true);
      expect(await onTop('.export-draft-links > li:first-child button')).toBe(true);
      expect(await onTop('#export-draft-links-summary strong')).toBe(true);
    }
    expect(await page.getByRole('tab', { name: 'Export files' }).getAttribute('aria-selected')).toBe('true');
  });

  it('names above the cards which export each cause stops, and drops the line once it is cleared (#2752)', async () => {
    const held = applyOperations(draftLinked, [{ type: 'site.update', visibility: 'coming-soon' } as EditOperation]).state;
    await open(1480, 920, { quiet: true, state: held });
    const lines = page.getByTestId('export-why').locator('span');
    expect(await lines.count()).toBe(0);
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await page.evaluate(`window.__setRuntime({ state: 'preparing', message: 'Setting up website tools…' })`);
    expect(await lines.allInnerTexts()).toEqual([
      '2 links to a draft stop the editable project with published content only.',
      'The website export waits for the website tools to be set up.'
    ]);
    // The website's own wait goes as the tools are ready.
    await page.evaluate(`window.__setRuntime({ state: 'ready' })`);
    expect(await lines.allInnerTexts()).toEqual(['2 links to a draft stop the editable project with published content only.']);
    await page.getByRole('switch', { name: 'Published content only' }).click();
    expect(await lines.count()).toBe(0);
    await page.getByRole('switch', { name: 'Published content only' }).click();
    // A conflict comes before the links, the AI before the conflict, and read-only before all of them.
    await page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, conflicts: [{ path: 'siteorigin/site.json' }] } }))`);
    expect(await lines.allInnerTexts()).toEqual(['A problem with the project’s files stops both exports.']);
    await page.getByTestId('export-why').getByRole('button', { name: 'Open project health' }).click();
    expect(await page.evaluate('window.__modal')).toEqual({ kind: 'health' });
    await page.evaluate(`window.__store.setState({ modal: { kind: 'export', tab: 'files' }, runStatus: 'running' })`);
    expect(await lines.allInnerTexts()).toEqual(['Exporting waits until the AI finishes its changes.']);
    await page.evaluate(`window.__store.setState({ runStatus: 'awaiting-input' })`);
    expect(await lines.allInnerTexts()).toEqual(['Exporting waits until you answer the AI in the AI panel and it finishes.']);
    // Read-only has to be cleared before either of those can be.
    await page.evaluate(`window.__setReadOnly('Another window has it open.')`);
    expect(await lines.allInnerTexts()).toEqual(['The project is open read-only, so neither export can start.']);
    expect(await page.getByTestId('export-why').getByRole('button').count()).toBe(0);
  });

  it('never says only optional checks remain while something stops the website, and does again once it is cleared (#6842)', async () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    // An open task, and no Public URL on Export files: optional checks alone.
    const tasked = (s: ProjectState): ProjectState => ({
      ...s,
      tasks: { schemaVersion: 1, items: [{ id: 'task_aaaa', title: 'Ask Ana for the hall key', done: false }] }
    });
    const line = () => poll(() => page.locator('#publish-checks-line').innerText());
    const poll = <T>(fn: () => Promise<T>) => expect.poll(fn, { timeout: 5_000 });
    const unsaved = () => page.getByTestId('export-blocked-unsaved');
    const set = (patch: string) => page.evaluate(`window.__store.setState(${patch})`);
    const snapshot = (patch: string) => set(`(s) => ({ snapshot: { ...s.snapshot, ${patch} } })`);
    const tab = (name: string) => page.getByRole('tab', { name }).click();
    const files = {
      clear: 'Only optional checks remain: no usable Public URL and 1 open task.',
      stopped: 'Optional: no usable Public URL and 1 open task.'
    };
    await open(1480, 920, { quiet: true, state: tasked(blank) });
    await line().toBe(files.clear);

    // A field whose text can't be saved: said above both tabs, with the checks still there to read.
    await set(`{ checkRefusal: 'What you typed in Number can’t be saved.', checkRefusalShown: false }`);
    await poll(() => unsaved().innerText()).toContain('What you typed in Number can’t be saved.');
    expect(await unsaved().getByRole('button').count()).toBe(0);
    await line().toBe(files.stopped);
    await openChecks(page);
    expect(await page.getByTestId('export-public-url-note').isVisible()).toBe(true);
    await tab('Publish to web');
    expect(await unsaved().isVisible()).toBe(true);
    await tab('Export files');
    await set(`{ checkRefusal: undefined }`);
    await poll(() => unsaved().count()).toBe(0);
    await line().toBe(files.clear);
    // The tools still being set up beside it: their note promises no export once they are ready.
    await page.evaluate(`window.__setRuntime({ state: 'preparing', message: 'Setting up website tools…' })`);
    const tools = page.getByTestId('export-blocked-tools');
    await poll(() => tools.innerText()).toContain('can be exported');
    await set(`{ checkRefusal: 'What you typed in Number can’t be saved.' }`);
    await poll(() => tools.innerText()).not.toContain('can be exported');
    await set(`{ checkRefusal: undefined }`);
    await page.evaluate(`window.__setRuntime({ state: 'ready' })`);
    await line().toBe(files.clear);
    // Text too long to save; an edit still being typed, which saves as it is left, stops nothing.
    await set(`{ drafting: 1, refusedDrafts: 1, refusedNote: 'What you typed in Text is too long.' }`);
    await poll(() => unsaved().innerText()).toContain('What you typed in Text is too long.');
    await line().toBe(files.stopped);
    await set(`{ drafting: 1, refusedDrafts: 0, refusedNote: undefined }`);
    await poll(() => unsaved().count()).toBe(0);
    await line().toBe(files.clear);

    // Saved problems: a file conflict, and a save that failed.
    for (const [on, off] of [
      [`conflicts: [{ path: 'siteorigin/site.json' }]`, 'conflicts: []'],
      [`saveFailure: { message: 'The disk is full.' }`, 'saveFailure: null']
    ]) {
      await snapshot(on);
      await line().toBe(files.stopped);
      await snapshot(off);
      await line().toBe(files.clear);
    }

    // Links to a draft, beside a field's text: the editable project is not said to be ready to export.
    await open(1480, 920, { quiet: true, state: tasked(draftLinked) });
    await line().toBe(files.stopped);
    const links = page.locator('#export-draft-links-summary');
    expect(await links.innerText()).toContain('The editable project can still be exported.');
    await set(`{ checkRefusal: 'What you typed in Number can’t be saved.' }`);
    await poll(() => links.innerText()).not.toContain('can still be exported');

    // Held, they stop the editable project with published content only.
    const held = applyOperations(draftLinked, [{ type: 'site.update', visibility: 'coming-soon' } as EditOperation]).state;
    await open(1480, 920, { quiet: true, state: tasked(held) });
    const cleared = await page.locator('#publish-checks-line').innerText();
    expect(cleared).toMatch(/^Only optional checks remain: /);
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await line().toMatch(/^Optional: /);
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await line().toBe(cleared);

    // A link to a section its page doesn't have, which the website's build stops on.
    const home = { kind: 'page' as const, id: blank.site.homePageId };
    const { state } = applyOperations(blank, [
      { type: 'node.insert', newNodeId: 'n_link', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_link', prop: 'primaryLabel', value: 'Prices' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_link', prop: 'primaryLink', value: { type: 'anchor', target: 'prices' } }
    ] as EditOperation[]);
    await open(1480, 920, { quiet: true, state: tasked(state) });
    expect(await page.getByTestId('export-section-links').count()).toBe(1);
    await line().toBe(files.stopped);
  });

  it('keeps the way back to a refused table cell once the export it stopped says so, and tells of a page not added (#6842)', async () => {
    await open(1480, 920, { quiet: true, state: createStarterState('blank', 'Test Studio', false) });
    const unsaved = page.getByTestId('export-blocked-unsaved');
    await page.evaluate(`window.__unfinished('page-add', true)`);
    expect(await unsaved.innerText()).toContain('The page you started adding has not been created yet.');
    await page.evaluate(`window.__unfinished('page-add', false)`);
    expect(await unsaved.count()).toBe(0);
    await page.evaluate(`window.__refuse('What you typed in Price can’t be saved.')`);
    await page.locator('.export-card:not(.secondary)').click();
    await page.locator('.export-failure').waitFor();
    await page.getByRole('button', { name: 'Go to the field' }).click();
    await page.waitForFunction('window.__modal === null');
  });

  it('gives no all-clear while an endpoint stops a static website (#6842)', async () => {
    await open(1480, 920, { quiet: true, bridge: ENDPOINTS_BRIDGE, state: createStarterState('blank', 'Test Studio', false) });
    await page.getByTestId('export-server-endpoints').waitFor();
    await expect.poll(() => page.locator('#publish-checks-line').innerText()).toBe('Optional: no usable Public URL.');
  });

  it('gives no all-clear while the password an export would check is not set (#6842)', async () => {
    const start = createStarterState('blank', 'Test Studio', false);
    const line = () => expect.poll(() => page.locator('#publish-checks-line').innerText());
    const locked = (deployTarget: 'node' | 'static'): ProjectState => ({
      ...start,
      site: { ...start.site, visibility: 'password', deployTarget }
    });
    await open(1480, 920, { quiet: true, state: locked('node') });
    await line().toMatch(/^Optional: /);
    // Files for any host check none, until they are asked to on Cloudflare Pages.
    await open(1480, 920, { quiet: true, state: locked('static') });
    await line().toMatch(/^Only optional checks remain: /);
    await page.getByTestId('export-pages-gate').getByRole('switch').click();
    await line().toMatch(/^Optional: /);
    // A page of a Public site that asks for one: its warning leads, and is never called harmless.
    const about = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_club', title: 'Members', route: '/members/' }
    ] as EditOperation[]).state;
    const pages = { ...about.pages, pg_club: { ...about.pages.pg_club, passwordProtected: true } } as ProjectState['pages'];
    await open(1480, 920, { quiet: true, state: { ...about, pages, site: { ...about.site, deployTarget: 'node' } } });
    await line().toContain('password protected pages');
    expect(await page.locator('#publish-checks-line').innerText()).not.toContain('don’t prevent');
  });

  it('never says the checks don’t prevent exporting while something else does, and says so again after (#6842)', async () => {
    const warning = { severity: 'warning', code: 'EMPTY_SECTION', message: 'A section is empty.' };
    await open(1480, 920, { quiet: true, state: createStarterState('blank', 'Test Studio', false) });
    const line = () => expect.poll(() => page.locator('#publish-checks-line').innerText(), { timeout: 5_000 });
    const snapshot = (patch: string) => page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, ${patch} } }))`);
    await snapshot(`diagnostics: ${JSON.stringify([warning])}`);
    await line().toContain('These checks don’t prevent exporting. Optional: no usable Public URL.');
    await snapshot(`conflicts: [{ path: 'siteorigin/site.json' }]`);
    await line().not.toContain('don’t prevent');
    await line().toContain('Optional: no usable Public URL.');
    await snapshot('conflicts: []');
    await line().toContain('These checks don’t prevent exporting.');
  });

  it('says one line for links to drafts that stop both exports (#2752)', async () => {
    await open(1480, 920, { quiet: true, state: draftLinked });
    await page.getByRole('switch', { name: 'Published content only' }).click();
    await page.evaluate(`window.__setRuntime({ state: 'preparing', message: 'Setting up website tools…' })`);
    expect(await page.getByTestId('export-why').locator('span').allInnerTexts()).toEqual(['2 links to a draft stop both exports.']);
  });

  it('names a link to a scheduled entry as that, with when to export, not as a draft (#6021)', async () => {
    const scheduled = applyOperations(draftLinked, [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_notes',
        publishAt: '2099-05-14T11:05:00.000Z'
      },
      { type: 'node.remove', owner: { kind: 'page', id: draftLinked.site.homePageId }, nodeId: 'n_plan' },
      { type: 'page.update', pageId: 'pg_plan', draft: false },
      {
        type: 'node.insert',
        newNodeId: 'n_read',
        owner: { kind: 'page', id: draftLinked.site.homePageId },
        parentId: null,
        componentId: 'cta.banner'
      },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: draftLinked.site.homePageId },
        nodeId: 'n_read',
        prop: 'primaryLink',
        value: { type: 'entry', target: 'en_notes' }
      }
    ] as EditOperation[]).state;
    await open(1480, 920, { quiet: true, state: scheduled });
    expect(await page.getByTestId('export-why').locator('span').innerText()).toBe('A link to a scheduled entry stops the website export.');
    const banner = await page.getByTestId('export-draft-links').innerText();
    expect(banner).toContain('Change it, or wait until May 14, 2099');
    expect(banner).toContain('scheduled for May 14, 2099');
    expect(banner).not.toMatch(/draft|publish the/i);
  });

  it('moves focus on when the fix above the cards goes with its link (#2752)', async () => {
    await open(1480, 920, { quiet: true, state: oneDraftLink });
    await page.getByTestId('export-why').getByRole('button').focus();
    await page.evaluate(`window.__setProject(${JSON.stringify(createStarterState('blank', 'Test Studio', false))})`);
    expect(await page.getByTestId('export-why').count()).toBe(0);
    await expect
      .poll(() =>
        page.evaluate(
          `document.activeElement?.matches('[role="radio"][aria-checked="true"], [role="tab"][aria-selected="true"], .export-dialog button')`
        )
      )
      .toBe(true);
  });

  it('moves focus to Stop keeping them once the last sample detail is kept (#1288)', async () => {
    await open(1100, 700);
    await openChecks(page);
    for (let left = await page.getByRole('button', { name: 'Keep it' }).count(); left > 0; left--) {
      await page.getByRole('button', { name: 'Keep it' }).first().focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => page.getByRole('button', { name: 'Keep it' }).count()).toBe(left - 1);
    }
    expect(await page.getByTestId('export-visitor-review').count()).toBe(0);
    await expect.poll(() => page.evaluate<string>(`document.activeElement?.textContent?.trim() ?? ''`)).toBe('Stop keeping them');
    expect(await inReach()).toEqual([true, true]);
  });

  it('holds the website export while the website tools are set up, and not while the preview only starts (#1395)', async () => {
    await open(1480, 920, { quiet: true, bridge: EXPORT_BRIDGE });
    const site = page.locator('.export-card:not(.secondary)');
    const source = page.locator('.export-card.secondary');
    await page.evaluate(`window.__setRuntime({ state: 'preparing', message: 'Setting up website tools…' })`);
    const note = page.getByTestId('export-blocked-tools');
    expect(await note.innerText()).toMatch(
      /still setting up the website tools\. The website can be exported once they are ready; the editable project can be exported now\./
    );
    expect(await site.getAttribute('aria-disabled')).toBe('true');
    expect((await site.getAttribute('aria-describedby'))!.split(' ')[0]).toBe('export-blocked-tools');
    expect(await source.getAttribute('aria-disabled')).toBeNull();
    // The dialog says why as it opens on it.
    expect(await page.getByRole('dialog').getAttribute('aria-describedby')).toBe('export-blocked-tools');
    // Clicked all the same, it starts nothing.
    await site.dispatchEvent('click');
    expect(await site.locator('.export-card-end').innerText()).not.toMatch(/Building/);
    // Tools ready, preview still starting: the website exports.
    await page.evaluate(`window.__setRuntime({ state: 'starting' })`);
    expect(await note.count()).toBe(0);
    expect(await site.getAttribute('aria-disabled')).toBeNull();
    await site.click();
    // A failure that names no page or component is never told to check one.
    const result = page.locator('.export-result');
    await expect.poll(() => result.count()).toBe(1);
    // Only the click made once the tools were ready started an export.
    expect(await page.evaluate<number>('window.__exports')).toBe(1);
    expect(await result.innerText()).toMatch(/Try exporting again\./);
    expect(await result.innerText()).not.toMatch(/named above/);
  });

  it('says beside a website preview that it cannot send the Netlify forms its export has (#1875)', async () => {
    const row = (i: number, netlifyForms?: boolean) => ({
      kind: 'site',
      format: 'folder',
      path: `/exports/site-${i}`,
      exportedAt: '2026-01-01T00:00:00.000Z',
      revision: 1,
      notes: [],
      previewUrl: `http://127.0.0.1:${4000 + i}/`,
      ...(netlifyForms ? { netlifyForms } : {})
    });
    await open(1100, 700, { quiet: true, recent: [row(0, true), row(1)] });
    const hints = await page.locator('.export-history-hint').allTextContents();
    expect(hints).toEqual([
      'This preview is only on this computer, and runs until you close this project. It can’t send Netlify forms: to test delivery, send them from the site published on Netlify.',
      'This preview is only on this computer, and runs until you close this project.'
    ]);
    // Read with the preview button it describes.
    const described = await page.getByRole('button', { name: 'Preview in browser' }).first().getAttribute('aria-describedby');
    expect(await page.locator(`#${described!.split(' ').at(-1)}`).textContent()).toContain('Netlify forms');
  });

  it('leads a build stopped by Head code to Head code and Public URL, ahead of any page (#1867, #2896)', async () => {
    await open(1480, 920, { quiet: true, bridge: MOUNT_BRIDGE });
    await page.evaluate(`window.__setRuntime({ state: 'starting' })`);
    await page.locator('.export-card:not(.secondary)').click();
    const result = page.locator('.export-result');
    await expect.poll(() => result.count()).toBe(1);
    expect(await result.innerText()).toContain('/assets/a.svg');
    const fixes = page.locator('.build-details .export-fix');
    expect(await fixes.allInnerTexts()).toEqual(['Go to Head code', 'Go to Public URL']);
    expect(await fixes.first().getAttribute('class')).toContain('btn-primary');
    expect(await page.getByTestId('export-build-details-text').isVisible()).toBe(false);
    expect(await result.innerText()).not.toMatch(/named above/);
    // The page the build named is where it stopped, not what to change: no button for it.
    expect(await page.locator('.build-details').innerText()).not.toMatch(/Open the .* page/);
    await fixes.first().click();
    await expect.poll(() => page.evaluate('window.__modal')).toBeNull();
    // Head code is in Site settings, with Integrations and code.
    expect(await page.evaluate('window.__site')).toEqual(['site', 'code']);
  });

  it('names the live page that needs a server without sending the author to API endpoints', async () => {
    await open(1480, 920, {
      quiet: true,
      bridge: `window.__routes = []; window.__pageModules = ['src/routes/live/+page.server.ts'];${ENDPOINTS_BRIDGE}`
    });
    const note = page.getByTestId('export-server-endpoints');
    await note.waitFor();
    expect(await note.innerText()).toContain('src/routes/live/+page.server.ts');
    expect(await note.innerText()).not.toContain('API endpoints');
    expect(await note.getByRole('button').count()).toBe(1);
  });

  it('warns before a static website export of endpoints that need a server, and leads to Deployment by turning Developer mode on (#2141)', async () => {
    await open(1480, 920, { quiet: true, bridge: ENDPOINTS_BRIDGE });
    const note = page.getByTestId('export-server-endpoints');
    await note.waitFor();
    expect(await note.innerText()).toContain('2 API endpoints may need a server.');
    expect(await note.innerText()).toContain('/api/search and /api/posts/[id]');
    // Read with the website export it is about.
    expect(await page.locator('.export-card:not(.secondary)').getAttribute('aria-describedby')).toContain(
      'export-server-endpoints-summary'
    );
    const fixes = note.locator('button');
    expect(await fixes.allInnerTexts()).toEqual([
      'Turn on Developer mode and open Deployment',
      'Turn on Developer mode and open API endpoints'
    ]);
    // A warning, not a block: the website can still be exported, and the build says what it found.
    await page.locator('.export-card:not(.secondary)').click();
    const result = page.locator('.export-result');
    await expect.poll(() => result.count()).toBe(1);
    const failed = page.locator('.build-details .export-fix');
    expect(await failed.allInnerTexts()).toEqual([
      'Turn on Developer mode and open Deployment',
      'Turn on Developer mode and open API endpoints'
    ]);
    await failed.first().click();
    await expect.poll(() => page.evaluate('window.__settings')).toEqual([{ developerMode: true }]);
    await expect.poll(() => page.evaluate('window.__modal')).toBeNull();
    // Deployment is in Site settings, with API endpoints.
    expect(await page.evaluate('window.__site')).toEqual(['site', 'deployment']);
    expect(errors).toEqual([]);
  });

  it('stops a static website export at an endpoint the warning did not name yet, and names it (#2141)', async () => {
    await open(1480, 920, { quiet: true, bridge: `window.__routes = [];${ENDPOINTS_BRIDGE}` });
    // Nothing to warn of when the dialog opened; an endpoint made since is found as the export is asked for.
    await page.evaluate('window.__routes = ["/api/search"]');
    await page.locator('.export-card:not(.secondary)').click();
    const note = page.getByTestId('export-server-endpoints');
    await note.waitFor();
    expect(await page.evaluate('window.__exports ?? 0')).toBe(0);
    expect(await note.innerText()).toContain('An API endpoint may need a server.');
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Turn on Developer mode and open Deployment');
    // Asked again, knowing: it goes ahead.
    await page.locator('.export-card:not(.secondary)').click();
    await expect.poll(() => page.evaluate('window.__exports')).toBe(1);
    await page.locator('.export-result').waitFor();
  });

  it('leads from the warning itself to API endpoints, turning Developer mode on (#2141)', async () => {
    await open(1480, 920, { quiet: true, bridge: ENDPOINTS_BRIDGE });
    const note = page.getByTestId('export-server-endpoints');
    await note.waitFor();
    await note.getByRole('button', { name: 'Turn on Developer mode and open API endpoints' }).click();
    await expect.poll(() => page.evaluate('window.__settings')).toEqual([{ developerMode: true }]);
    await expect.poll(() => page.evaluate('window.__modal')).toBeNull();
    expect(await page.evaluate('window.__site')).toEqual(['site', 'deployment']);
  });

  it('says in the receipt that edits saved during the build are missing, and exports the updated website from it (#1892)', async () => {
    const earlier = {
      kind: 'site',
      format: 'folder',
      path: '/exports/test-studio-site-0',
      exportedAt: '2026-01-01T00:00:00.000Z',
      revision: 2,
      notes: [],
      laterEdits: true
    };
    const start = createStarterState('blank', 'Test Studio', false);
    const published = applyOperations(start, [{ type: 'page.create', pageId: 'pg_later', title: 'Later page', route: '/later/' }]).state;
    expect(publicationIds(publicationPlan(published))).toContain('pg_later');
    const unexported = {
      exportedAt: earlier.exportedAt,
      path: earlier.path,
      format: 'folder',
      pages: [{ id: start.site.homePageId, title: 'Home' }],
      entries: [],
      shared: []
    };
    await open(1100, 700, {
      quiet: true,
      bridge: LATER_BRIDGE,
      recent: [earlier],
      state: start,
      unexported,
      outdated: [`${earlier.path}\n${earlier.exportedAt}`]
    });
    // Recent exports says of the last website export that it is older than the project now (#2137, #6865), beside its
    // name, not what was edited while it was built.
    const row = page.locator('.export-history li .export-file').first();
    expect(await row.locator('.export-file-title').innerText()).toMatch(/Newer changes not exported$/);
    expect(await row.innerText()).toMatch(/revision 2/);
    expect(await row.innerText()).not.toMatch(/missing/i);
    await page.locator('.export-card:not(.secondary)').click();
    const later = page.getByTestId('export-later-edits');
    await later.waitFor();
    // In the receipt itself, beside the headline, and never under "Nothing to fix."
    expect(await page.locator('.export-result').innerText()).toMatch(
      /^Exported 1 page\.\s+Later edits are missing\. Changes saved while the website was being built aren’t in these files\./
    );
    expect(await page.locator('.export-clean').count()).toBe(0);
    // A folder picker cancelled keeps the receipt, with focus back on its button.
    const again = page.getByRole('button', { name: 'Export updated website' });
    await again.click();
    await page.waitForFunction(
      `document.activeElement?.tagName === 'BUTTON' && document.activeElement.closest('[data-testid="export-later-edits"]') !== null`
    );
    expect(await later.count()).toBe(1);
    // A collaborator publishes a new page meanwhile, which the receipt does not show: the retry exports the pages the
    // author was shown, and the main process stops on the difference rather than publishing it unseen.
    await page.evaluate(`window.__setProject(${JSON.stringify(published).replace(/</g, '\\u003c')})`);
    // Exported again, the new receipt has nothing missing.
    await again.click();
    await page.locator('.export-clean').waitFor();
    expect(await later.count()).toBe(0);
    // Each time the website export, in the format chosen and with the pages the dialog showed.
    const calls = await page.evaluate<unknown[][]>('window.__calls');
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c[0])).toEqual(['folder', 'folder', 'folder']);
    expect(calls[0][1]).toEqual(publicationIds(publicationPlan(start)));
    expect(calls[0][1]).not.toContain('pg_later');
    expect(calls[1][1]).toEqual(calls[0][1]);
    expect(calls[2][1]).toEqual(calls[0][1]);
  });

  it('offers the password check for Cloudflare Pages beside a Password protected website’s export, off until chosen (#3101)', async () => {
    const start = createStarterState('blank', 'Test Studio', false);
    const password = { iterations: 100000, salt: 'AAAAAAAAAAAAAAAAAAAAAA', hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
    const locked = { ...start, site: { ...start.site, visibility: 'password' as const, password } };
    await open(1100, 700, { quiet: true, bridge: LATER_BRIDGE, state: locked });
    const gate = page.getByTestId('export-pages-gate').getByRole('switch', { name: 'Check the password on Cloudflare Pages' });
    const status = page.locator('#export-site-visibility-line');
    expect(await gate.getAttribute('aria-checked')).toBe('false');
    // Off, the files check no password, and the dialog never says visitors need one.
    expect(await status.innerText()).toContain('the website’s files check no password unless they are exported for Cloudflare Pages');
    await gate.click();
    expect(await gate.getAttribute('aria-checked')).toBe('true');
    expect(await status.innerText()).toBe('Password protected is on: visitors need the password to see the site.');
    // Chosen, it lasts only while the site is a Password protected static website.
    const project = (site: object) =>
      `window.__setProject(${JSON.stringify({ ...locked, site: { ...locked.site, ...site } }).replace(/</g, '\\u003c')})`;
    await page.evaluate(project({ visibility: 'public' }));
    expect(await page.getByTestId('export-pages-gate').count()).toBe(0);
    await page.evaluate(project({}));
    expect(await gate.getAttribute('aria-checked')).toBe('false');
    await gate.click();
    await page.locator('.export-card:not(.secondary)').click();
    await expect.poll(() => page.evaluate<unknown[][]>('window.__calls.length')).toBe(1);
    // The website export, asked for with the check that holds the password's hash.
    expect((await page.evaluate<unknown[][]>('window.__calls'))[0][3]).toEqual({ cloudflarePages: true });
  });

  it('says in the receipt that the files are on this computer, and leads to Publish to web before the setup steps (#6840)', async () => {
    const steps = 'Addresses your site does not have show its not-found page, 404.html.';
    const zipped = {
      kind: 'site',
      format: 'zip',
      path: '/exports/site.zip',
      exportedAt: '2026-11-29T09:00:00.000Z',
      revision: 1,
      notes: []
    };
    const answer = { ok: true, warnings: [], notes: [], revision: 1, hosting: steps };
    const cases = [
      { result: { path: '/exports/site' }, says: 'or upload what is inside the folder to your web host.', folded: true },
      {
        result: { path: zipped.path },
        says: 'or extract the ZIP file and upload what is inside it to your web host.',
        folded: true
      },
      {
        result: { path: '/exports/site', pagesWorker: true },
        says: 'or upload the whole folder to a Cloudflare Pages project, since these files are made for it.',
        folded: true
      },
      { result: { path: '/exports/site', nodeServer: true }, says: 'or run this server on your own host.', folded: false },
      {
        result: { path: zipped.path, nodeServer: true },
        says: 'or extract the ZIP file and run this server on your own host.',
        folded: false
      },
      {
        result: { path: zipped.path, pagesWorker: true },
        says: 'or extract the ZIP file and upload the whole folder to a Cloudflare Pages project, since these files are made for it.',
        folded: true
      },
      {
        result: { path: '/exports/site', passwordUnchecked: true },
        says: 'or upload what is inside the folder to your web host.',
        adds: ' These files check no password, so turn on your host’s own password protection before you upload them.',
        folded: true
      },
      {
        result: { path: '/exports/site', previewUrl: 'http://127.0.0.1:4000/' },
        recent: [{ ...zipped, format: 'folder', path: '/exports/site', previewUrl: 'http://127.0.0.1:4000/' }],
        says: 'or upload what is inside the folder to your web host.',
        folded: true
      }
    ];
    for (const { result, recent, says, adds = '', folded } of cases) {
      await open(1100, 700, { quiet: true, bridge: LATER_BRIDGE, ...(recent ? { recent } : {}) });
      await page.evaluate(`window.__answers = [${JSON.stringify({ ...answer, message: 'Exported 1 page.', ...result })}]`);
      await page.locator('.export-card:not(.secondary)').click();
      const guide = page.getByTestId('export-hosting');
      await expect.poll(() => guide.count()).toBe(1);
      expect(await guide.innerText()).toContain(
        `These files are on your computer. To get a link for customers, use Publish to web, ${says} Without a web host, Publish to web offers free hosting services.${adds}`
      );
      if (recent)
        expect(await page.locator('.export-receipt .export-history-hint').innerText()).toBe(
          'This preview is only on this computer, and runs until you close this project.'
        );
      // Read out with the result, which takes the focus.
      const describedBy = await page.locator('.export-result').getAttribute('aria-describedby');
      expect(await page.locator(`[id="${describedBy}"]`).innerText()).toContain('These files are on your computer.');
      // A static website's host setup is folded under what it holds; a server's start instructions never are.
      expect(await guide.getByText(steps).isVisible()).toBe(!folded);
      expect(await guide.getByText('cPanel, subfolder and not-found page steps', { exact: true }).count()).toBe(folded ? 1 : 0);
      await guide.getByRole('button', { name: 'Open Publish to web' }).click();
      const tab = page.getByRole('tab', { name: 'Publish to web' });
      expect(await tab.getAttribute('aria-selected')).toBe('true');
      expect(await page.evaluate<string>('document.activeElement?.textContent?.trim()')).toBe('Publish to web');
      // The receipt is still there to come back to, and nothing was published.
      await page.getByRole('tab', { name: 'Export files' }).click();
      expect(await guide.isVisible()).toBe(true);
      await page.context().close();
    }
  });

  it('offers no password check for Cloudflare Pages to a public website or a Node.js server (#3101)', async () => {
    const start = createStarterState('blank', 'Test Studio', false);
    await open(1100, 700, { quiet: true, bridge: LATER_BRIDGE, state: start });
    expect(await page.getByTestId('export-pages-gate').count()).toBe(0);
    // A Node.js server checks its password itself, wherever it runs.
    await page.evaluate(
      `window.__setProject(${JSON.stringify({ ...start, site: { ...start.site, visibility: 'password', deployTarget: 'node' } }).replace(/</g, '\\u003c')})`
    );
    expect(await page.getByTestId('export-pages-gate').count()).toBe(0);
    await page.locator('.export-card:not(.secondary)').click();
    await expect.poll(() => page.evaluate<unknown[][]>('window.__calls.length')).toBe(1);
    expect((await page.evaluate<unknown[][]>('window.__calls'))[0][3]).toEqual({});
  });

  it('says in the result that the browser check is incomplete, lists every unchecked page, and checks them again from the same delivery (#1890)', async () => {
    await open(1480, 920, { quiet: true, bridge: PARTLY_CHECKED_BRIDGE });
    await page.locator('.export-card:not(.secondary)').click();
    const result = page.locator('.export-result');
    await expect.poll(() => result.count()).toBe(1);
    // Delivered, and apart from that, the check left undone: never "Nothing to fix.", never one note among the others.
    expect(await result.innerText()).toContain('Exported 3 pages and 597 entries from Posts.');
    expect(await page.getByTestId('export-browser-check-status').innerText()).toBe(
      'Browser check incomplete: 271 of 600 pages weren’t confirmed to show their content in a browser. The files were delivered.'
    );
    expect(await result.innerText()).not.toMatch(/Nothing to fix|note/);
    // Every page, under the site's base path, to read or copy.
    const panel = page.getByTestId('export-browser-check');
    expect(await panel.locator('li').count()).toBe(271);
    const fold = panel.getByRole('button', { name: 'The 271 pages' });
    await fold.click();
    expect(await fold.getAttribute('aria-expanded')).toBe('true');
    // A stop of its own, so the long list scrolls from the keyboard, under what its pages mean.
    expect(await panel.getByRole('group', { name: 'Pages to check' }).getAttribute('tabindex')).toBe('0');
    expect(await panel.locator('h4').innerText()).toBe('Still to check');
    expect(await panel.locator('li').last().locator('.fact > :not(.sr-only)').allInnerTexts()).toEqual([
      'Post 600',
      '/studio/posts/post-600/',
      'the export ran out of time to open it'
    ]);
    await panel.getByRole('button', { name: 'Copy the 271 paths still to check' }).click();
    await expect.poll(() => panel.getByRole('status').innerText()).toBe('Copied 271 page paths to the clipboard.');
    const copied = (await page.evaluate<string>('window.__copied')).split('\n');
    expect(copied).toHaveLength(271);
    expect([copied[0], copied[270]]).toEqual(['/studio/posts/post-330/', '/studio/posts/post-600/']);
    // Checked again from the same delivery: the result says so, and the earlier list is gone.
    await panel.getByRole('button', { name: 'Check these pages again' }).click();
    await expect
      .poll(() => page.getByTestId('export-browser-check-status').innerText())
      .toBe('All 600 pages have now been checked in a browser.');
    expect(await page.evaluate('window.__rechecks')).toEqual(['delivery-1']);
    // What the check said stays, with focus, once its button goes with the last page.
    expect(await panel.getByRole('status').innerText()).toBe('271 pages opened as they should.');
    expect(await panel.getByRole('button').count()).toBe(0);
    expect(await page.evaluate<string>('document.activeElement.dataset.testid')).toBe('export-browser-check');
    // The export just made is the result, never a Recent exports row too, so its check is said once.
    expect(await page.locator('.export-history').count()).toBe(0);
    expect(await page.getByTestId('export-browser-check-status').count()).toBe(1);
  });

  it('lists an earlier export’s unchecked pages in its row, with how to check a ZIP file by hand (#1890)', async () => {
    const check = {
      id: 'zip-1',
      total: 4,
      basePath: '',
      unchecked: [{ route: '/about/', title: 'About', detail: 'the page did not finish starting in time' }],
      failed: []
    };
    await open(1100, 700, {
      quiet: true,
      recent: [
        {
          kind: 'site',
          format: 'zip',
          path: '/exports/site.zip',
          exportedAt: '2026-01-01T00:00:00.000Z',
          revision: 1,
          notes: [],
          browserCheck: check
        }
      ]
    });
    const row = page.locator('.export-history li').first();
    expect(await row.innerText()).toContain('Browser check incomplete: 1 of 4 pages wasn’t confirmed to show its content in a browser');
    expect(await row.innerText()).toContain(
      'Unzip the file, serve the unzipped folder from a web server, then open the page’s path after the server’s address in a browser to check that it shows its content.'
    );
    expect(await row.locator('li .fact > :not(.sr-only)').allInnerTexts()).toEqual([
      'About',
      '/about/',
      'the page did not finish starting in time'
    ]);
    expect(await row.getByRole('button', { name: /Check/ }).count()).toBe(0);
  });

  it('opens on the format, not on a recent export below, when there is nothing to see to', async () => {
    await open(1100, 700, { quiet: true });
    expect(await page.locator('.export-history li').count()).toBe(6);
    expect(await page.evaluate<string>(`document.activeElement.textContent`)).toBe('Folder');
    expect(await page.evaluate<number>(`document.querySelector('.modal-body').scrollTop`)).toBe(0);
  });

  it('points Export files to Client review, which opens as a dialog of its own for the project open (#5931)', async () => {
    await open(1100, 900, { quiet: true });
    const row = page.locator('.export-client-review');
    expect(await row.count()).toBe(1);
    expect(await row.locator('strong').innerText()).toBe('Client review');
    // The section it replaced is gone: nothing of a round is chosen or captured here.
    expect(await page.locator('.client-review, .client-review-pages').count()).toBe(0);
    await row.getByRole('button', { name: 'Open Client review' }).click();
    await expect
      .poll(() => page.evaluate(`window.__modal && { kind: window.__modal.kind, opening: window.__modal.opening }`))
      .toEqual({ kind: 'client-review', opening: 'w1' });
  });

  it('says each stage of a website export and calls it off with Escape or Cancel export, back on the options as they were (#1891)', async () => {
    await open(1100, 900, { quiet: true, bridge: CANCEL_BRIDGE });
    const site = page.locator('.export-card:not(.secondary)');
    const progress = page.locator('.export-progress');
    const cancelButton = page.locator('.modal-foot').getByRole('button', { name: 'Cancel export' });
    const closeButton = page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true });
    const notice = page.getByTestId('export-cancelled');
    const calls = () => page.evaluate<unknown[][]>('window.__calls');
    // Sent, then drawn: the next frame shows whatever it changed.
    const emit = (p: object) =>
      page.evaluate(
        `window.__emit('export:progress', ${JSON.stringify(p)}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`
      );
    const focused = () =>
      page.evaluate<string>(
        `document.activeElement?.closest('.export-card:not(.secondary)') ? 'website card' : document.activeElement?.closest('.export-result') ? 'result' : document.activeElement?.textContent?.trim() ?? ''`
      );
    await page.getByRole('radio', { name: 'ZIP file' }).click();
    // An earlier report: a build that failed.
    await site.click();
    await expect.poll(async () => (await calls()).length).toBe(1);
    await page.evaluate(
      `window.__settle({ ok: false, message: 'The production build failed.', warnings: ['Error: boom'], details: 'Error: boom' })`
    );
    const report = await page.locator('.export-result').getAttribute('data-report');
    expect(report).toBeTruthy();
    // Exported again from the keyboard: it says where it has got to, and Cancel export stands in Close's place.
    await site.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await calls()).length).toBe(2);
    const [, format, , id] = (await calls())[1] as [string, string, unknown, string];
    expect(format).toBe('zip');
    expect(id).toMatch(/\S/);
    expect(await progress.innerText()).toContain('Preparing your website…');
    expect(await closeButton.count()).toBe(0);
    expect(await cancelButton.getAttribute('aria-disabled')).toBeNull();
    // Another export's stage says nothing here.
    await emit({ id: 'another', phase: 'save' });
    expect(await progress.innerText()).toContain('Preparing your website…');
    await emit({ id, phase: 'build' });
    await expect.poll(() => progress.innerText()).toContain('Building your website…');
    await emit({ id, phase: 'verify' });
    await expect.poll(() => progress.innerText()).toContain('Checking the built files…');
    await emit({ id, phase: 'browser', done: 3, total: 10 });
    await expect.poll(() => progress.innerText()).toContain('Checking each page in a browser…');
    expect(await progress.innerText()).toContain('3 of 10 pages done');
    // The stage is announced as it starts; the count is read with the banner, never announced page by page.
    const announced = progress.getByRole('status');
    expect(await announced.innerText()).toContain('Checking each page in a browser…');
    expect(await announced.innerText()).not.toContain('3 of 10');
    expect(await progress.locator('.export-progress-count').getAttribute('aria-hidden')).toBeNull();
    await emit({ id, phase: 'package' });
    expect(await progress.innerText()).toContain('Putting the ZIP file together…');
    // Focus stays on the card that started it; Escape calls it off, once, and the dialog stays open.
    expect(await focused()).toBe('website card');
    await page.keyboard.down('Escape');
    await expect.poll(() => progress.innerText()).toContain('Canceling the export…');
    expect((await calls()).filter((c) => c[0] === 'stop')).toEqual([['stop', id]]);
    expect(await cancelButton.getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByRole('dialog').count()).toBe(1);
    // Called off: said beside the options, which are as they were, focus back on the card. The earlier report goes,
    // so it is never announced again as if it were this attempt's.
    await page.evaluate(
      `window.__settle({ ok: false, cancelled: true, message: 'Website export canceled. Nothing was saved, and earlier exports are unchanged.', warnings: [] })`
    );
    await expect.poll(() => notice.innerText()).toBe('Website export canceled. Nothing was saved, and earlier exports are unchanged.');
    expect(await progress.innerText()).toBe('');
    expect(await page.locator('.export-result').count()).toBe(0);
    expect(await page.getByRole('radio', { name: 'ZIP file' }).getAttribute('aria-checked')).toBe('true');
    await expect.poll(focused).toBe('website card');
    expect(await cancelButton.count()).toBe(0);
    expect(await closeButton.isDisabled()).toBe(false);
    // Escape still held from the cancel: its repeats never close the dialog it left open.
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    // (The dialog is drawn whatever the store says: what it handed over to is what tells.)
    expect(await page.evaluate('window.__modal === null')).toBe(false);
    // Exported again: the note goes, the export just called off says nothing, and once it is saving, it can no longer
    // be called off.
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await calls()).length).toBe(4);
    const again = ((await calls())[3] as string[])[3];
    expect(again).not.toBe(id);
    expect(await notice.innerText()).toBe('');
    await emit({ id, phase: 'browser', done: 9, total: 10 });
    expect(await progress.innerText()).toContain('Preparing your website…');
    await emit({ id: again, phase: 'save' });
    await expect.poll(() => progress.innerText()).toContain('Saving the export…');
    expect(await cancelButton.getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Escape');
    await cancelButton.click({ force: true });
    expect((await calls()).filter((c) => c[0] === 'stop')).toHaveLength(1);
    // Done: focus on the receipt, as ever.
    await page.evaluate(
      `window.__settle({ ok: true, path: '/exports/test-studio-site.zip', message: 'Exported 1 page as a ZIP file.', warnings: [], notes: [] })`
    );
    await expect.poll(focused).toBe('result');
    expect(await notice.innerText()).toBe('');
  });

  it('never asks for a website export called off while its edits are still being saved (#1891)', async () => {
    await open(1100, 900, { quiet: true, bridge: CANCEL_BRIDGE });
    const site = page.locator('.export-card:not(.secondary)');
    const release = await page.evaluateHandle('window.__holdEdits()');
    await site.click();
    await expect.poll(() => page.locator('.export-progress').innerText()).toContain('Preparing your website…');
    await page.locator('.modal-foot').getByRole('button', { name: 'Cancel export' }).click();
    await expect.poll(() => page.locator('.export-progress').innerText()).toContain('Canceling the export…');
    // Once the edits land, the export called off is never asked for.
    await release.evaluate((f: () => void) => f());
    await expect
      .poll(() => page.getByTestId('export-cancelled').innerText())
      .toBe('Website export canceled. Nothing was saved, and earlier exports are unchanged.');
    expect(await page.evaluate('window.__calls')).toEqual([]);
    expect(await page.locator('.export-progress').innerText()).toBe('');
    await expect.poll(() => page.evaluate(`!!document.activeElement?.closest('.export-card:not(.secondary)')`)).toBe(true);
  });

  /** Git, among Publish to web's destinations (#2497): chosen, and another shown in its place. */
  const gitDestination = () => destinationOption(page, 'Git repository');
  const chooseGit = async () => {
    await chooseDestination(page, 'Git repository');
    await expect.poll(() => gitDestination().getAttribute('aria-selected')).toBe('true');
    await page.getByTestId('git-publish').waitFor();
  };
  const showAnotherDestination = async () => {
    await destinationSelect(page).click();
    const other = page.getByTestId('publish-destination-list').getByRole('option').first();
    const name = (await other.getAttribute('aria-labelledby'))!;
    await other.click();
    await expect.poll(() => page.locator(`[aria-labelledby="${name}"]`).getAttribute('aria-selected')).toBe('true');
    await page.getByTestId('git-publish').waitFor({ state: 'hidden' });
  };

  it('connects a Git repository to a chosen branch, says what the branch holds, and publishes after the edits land (#2289)', async () => {
    // Publishing to a Git repository is one of Publish to web's destinations, beside the hosts (#2497).
    // With a Get started list, whose last step a publish ticks (#2664).
    await open(1100, 900, {
      quiet: true,
      bridge: `${GIT_BRIDGE}window.__steps = { start: { name: '', themeId: '', colorIds: [], colors: '', madeDark: {}, pages: [], headings: [] } };`,
      ask: { kind: 'export' }
    });
    const section = page.getByTestId('git-publish');
    // Read as the dialog opens, chosen or not.
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['status'], ['author']]);
    await chooseGit();
    // The branch, with who publishes, is folded under the connection's own fields.
    await section.locator('summary', { hasText: 'Branch and author' }).click();
    const branch = section.getByLabel('Branch');
    // Left empty, the branch is chosen on connecting (#2662).
    expect(await branch.inputValue()).toBe('');
    // A full ref name, or nothing given, is said before anything is asked.
    await branch.fill('refs/heads/main');
    await expect.poll(() => section.getByRole('alert').innerText()).toContain('without “refs/heads/”');
    await branch.fill('main');
    await section.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => section.getByRole('alert').innerText()).toContain('https:// address');
    // With focus on the field it is about.
    const urlId = await section.getByLabel('Repository address').getAttribute('id');
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe(urlId);
    await section.getByLabel('Repository address').fill('https://git.example/team/site.git');
    await section.getByLabel('User name').fill('publisher');
    await section.getByLabel('Access token').fill('tok_0123456789abcdef');
    // Who publishes is asked with the connection, filled from the user's Git settings (#2662).
    expect(await section.getByLabel('Your name').inputValue()).toBe('Jane Citizen');
    expect(await section.getByLabel('Email').inputValue()).toBe('jane@example.com');
    await section.getByRole('button', { name: 'Test and connect' }).click();
    // Connected first; who publishes is saved once the repository took the sign-in, then what the branch holds is asked
    // before Push is offered.
    await expect
      .poll(async () =>
        (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'connect' || c[0] === 'set-author' || c[0] === 'check')
      )
      .toEqual([
        ['connect', { url: 'https://git.example/team/site.git', username: 'publisher', token: 'tok_0123456789abcdef', branch: 'main' }],
        ['set-author', { name: 'Jane Citizen', email: 'jane@example.com' }],
        ['check', 'rb_0123456789abcdef01234567']
      ]);
    // A branch that isn't there yet needs no choice: nothing is said beyond Connected.
    await expect
      .poll(() => section.locator('.git-publish-progress [role="status"]').textContent())
      .toBe('Connected. Pushing sends the website’s source to the branch “main”.');
    expect(await section.getByTestId('git-publish-outcome').count()).toBe(0);
    await expect
      .poll(() => section.getByTestId('git-publish-binding').innerText())
      .toContain('Pushes to the branch main of git.example/team/site.git');
    expect(await section.locator('input[type="password"]').count(), 'the token is not kept in the form').toBe(0);
    await expect.poll(() => section.getByTestId('git-publish-author').innerText()).toContain('Commits by Jane Citizen <jane@example.com>.');
    // Nothing is published while who publishes is being changed: Push to branch isn't offered until it is saved or closed.
    await section.getByTestId('git-publish-author').getByRole('button', { name: 'Change' }).click();
    await section.getByRole('button', { name: 'Save author' }).waitFor();
    expect(await section.getByRole('button', { name: 'Push to branch', exact: true }).count()).toBe(0);
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish')).toEqual([]);
    await section.getByRole('button', { name: 'Save author' }).click();
    await expect.poll(() => section.getByTestId('git-publish-author').innerText()).toContain('Commits by Jane Citizen <jane@example.com>.');
    // (A check of the branch in the background, held back while the author was edited, may come after it: #4622.)
    expect(await page.evaluate(`window.__calls.filter((c) => c[0] !== 'poll').at(-1)`)).toEqual([
      'set-author',
      { name: 'Jane Citizen', email: 'jane@example.com' }
    ]);

    // A branch with history of its own is said to be left as it is, before publishing.
    await page.evaluate(`window.__check = { ok: true, relation: 'diverged', tip: 'abcdef0123456789abcdef0123456789abcdef01' }`);
    await section.getByRole('button', { name: 'Check branch' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('holds history this project didn’t push');
    expect(await section.getByTestId('git-publish-outcome').innerText()).toContain('its earlier commits (to abcdef0) are kept beneath');
    // Its own block says what to do: choose another branch first, or publish over it. Push isn't offered beside it.
    expect(await section.getByRole('button', { name: 'Choose another branch' }).getAttribute('class')).toContain('btn-primary');
    expect(await section.getByRole('button', { name: 'Publish over “main”' }).count()).toBe(1);
    expect(await section.getByRole('button', { name: 'Push to branch', exact: true }).count()).toBe(0);
    // Its buttons and Check branch share one height, as does every other row in the panel (#2986).
    expect(await uneven(page)).toEqual([]);
    expect(await section.getByTestId('git-publish-outcome').locator('[role="alert"]').count()).toBe(1);
    expect(await page.evaluate('window.__calls.at(-1)'), 'the connection shown is the one checked').toEqual([
      'check',
      'rb_0123456789abcdef01234567'
    ]);
    // Another destination shown, then Git chosen again: what the check said stays.
    await showAnotherDestination();
    expect(await section.isVisible()).toBe(false);
    await chooseGit();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('holds history this project didn’t push');
    // Cleared at the host since: checked again, Push is offered once more.
    await page.evaluate(`window.__check = { ok: true, relation: 'absent', tip: null }`);
    await section.getByRole('button', { name: 'Check branch' }).click();
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain('The branch “main” isn’t in the repository yet. Pushing makes it.');

    // Stopped while its edits are still being saved (Escape, as the dialog's own way out): it is never asked for. The
    // branch is empty again, so pushing to it asks nothing (#4623).
    await page.evaluate(`window.__check = { ok: true, relation: 'absent', tip: null, local: null }`);
    const held = await page.evaluateHandle('window.__holdEdits()');
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => section.getByRole('button', { name: 'Stop pushing' }).count()).toBe(1);
    await page.keyboard.press('Escape');
    // Free again at once, though the edits are still being saved.
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushing was stopped, so nothing was sent.');
    expect(await page.evaluate('window.__online()'), 'a stopped publish ticks nothing').toBe(false);
    // The other tab, and the exports on it, can be chosen again (#2497).
    expect(await page.getByRole('tab', { name: 'Export files' }).getAttribute('aria-disabled')).toBeNull();
    // Published again before those edits land: only this publish is asked for, never the one stopped.
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await held.evaluate((f: () => void) => f());
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushed to “main”');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish' || c[0] === 'cancel')).toHaveLength(1);
    await page.evaluate(`window.__calls = window.__calls.filter((c) => c[0] !== 'publish')`);

    // Publishing waits for the edits still being saved, then asks for the connection shown.
    const release = await page.evaluateHandle('window.__holdEdits()');
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => section.locator('.git-publish-progress').innerText()).toContain('Preparing the push');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish')).toEqual([]);
    // Everything else in the dialog waits for it.
    expect(await page.getByRole('tab', { name: 'Export files' }).getAttribute('aria-disabled')).toBe('true');
    await release.evaluate((f: () => void) => f());
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushed to “main” (c0ffee1).');
    expect(await page.evaluate('window.__online()'), 'a Git publish ticks the Get started step').toBe(true);
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish')).toEqual([
      ['publish', { bindingId: 'rb_0123456789abcdef01234567', opening: 'w1' }]
    ]);
    // Nothing pushed before: importing the repository at a host is what comes next, so its links open and Push is no
    // longer the primary action.
    expect(await section.getByTestId('git-publish-outcome').innerText()).toContain(
      'Next, import the repository at a host that builds from it, with “main” as its production branch: the links are below.'
    );
    expect(await section.getByTestId('git-publish-hosts').getAttribute('open')).not.toBeNull();
    expect(await section.getByRole('button', { name: 'Push to branch', exact: true }).getAttribute('class')).not.toContain('btn-primary');
    // Focus stays on Push to branch, still there: the result is announced where it is said.
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Push to branch');

    // A refusal from the host is said with what to do.
    await page.evaluate(
      `window.__publish = { ok: false, code: 'diverged', message: 'The branch at the host holds history of its own, which this project did not push, so nothing was sent and the branch was left as it is.', actual: null }`
    );
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('such as gh-pages');
    expect(await section.getByTestId('git-publish-recovery').count(), 'nothing to publish over without the commit').toBe(0);

    // A branch that went on without this project says what can be done (#3896): pushes made elsewhere are pulled here,
    const SHOWN = 'rb_0123456789abcdef01234567';
    await page.evaluate(
      `window.__check = { ok: true, relation: 'ahead', tip: 'feed0123456789abcdef0123456789abcdef0123', local: 'c0ffee1234567890c0ffee1234567890c0ffee12' }`
    );
    await section.getByRole('button', { name: 'Check branch' }).click();
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain('Another computer has pushed to “main” (now at feed012) since this one did.');
    expect(await section.getByRole('button', { name: 'Pull from branch' }).getAttribute('class')).toContain('btn-primary');
    await section.getByRole('button', { name: 'Pull from branch' }).click();
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain('Pulled “main” (feed012). The next push builds on it.');
    expect(await page.evaluate('window.__calls.at(-1)')).toEqual([
      'pull',
      {
        bindingId: SHOWN,
        opening: 'w1',
        local: 'c0ffee1234567890c0ffee1234567890c0ffee12',
        tip: 'feed0123456789abcdef0123456789abcdef0123'
      }
    ]);
    // and the host's own history is published over only at the author's word, from a refused push as from a check.
    await page.evaluate(
      `window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: 'abcdef0123456789abcdef0123456789abcdef01' }; window.__check = { ok: true, relation: 'absent', tip: null, local: null }`
    );
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('holds history this project didn’t push');
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain(
        'or publish over this one: its files are replaced by your website, and its earlier commits (to abcdef0) are kept beneath.'
      );
    await page.evaluate(
      `window.__publish = { ok: true, commit: 'c0ffee1234567890c0ffee1234567890c0ffee12', uploaded: true, reconciled: false }; window.__check = { ok: true, relation: 'diverged', tip: 'abcdef0123456789abcdef0123456789abcdef01', local: null }`
    );
    // Asked first, every time (#4623).
    await section.getByRole('button', { name: 'Publish over “main”' }).click();
    await page.getByRole('dialog', { name: 'Publish over “main”?' }).getByRole('button', { name: 'Publish over “main”' }).click();
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain('Published over “main” (c0ffee1). Its earlier history is kept beneath it.');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish').at(-1)).toEqual([
      'publish',
      { bindingId: SHOWN, opening: 'w1', over: 'abcdef0123456789abcdef0123456789abcdef01' }
    ]);

    await section.getByRole('button', { name: 'Disconnect' }).click();
    await expect.poll(() => section.getByLabel('Branch').inputValue()).toBe('main');
    expect(await page.evaluate('window.__calls.at(-1)')).toEqual(['disconnect']);
  });

  it('pushes a site with a server for the host it is imported into, which adds that host’s build tools, then opens the host (#3820)', async () => {
    const remote = `window.__remote = { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' };`;
    await open(1100, 900, { quiet: true, bridge: GIT_BRIDGE + remote, ask: { kind: 'export' } });
    await page.evaluate("window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: 'node' } })");
    await chooseGit();
    const section = page.getByTestId('git-publish');
    const hosts = section.getByTestId('git-publish-hosts');
    await hosts.locator('summary').click();
    expect(await hosts.innerText()).toContain('Push and import adds them to the project if it lacks them');
    await hosts.getByRole('button', { name: 'Push and import to Vercel' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Vercel is open in your browser');
    const calls = await page.evaluate<unknown[][]>('window.__calls');
    expect(calls.filter((c) => c[0] === 'publish')).toEqual([
      ['publish', { bindingId: 'rb_0123456789abcdef01234567', opening: 'w1', host: 'vercel' }]
    ]);
    expect(calls.filter((c) => c[0] === 'open')).toEqual([['open', 'https://vercel.com/new']]);
    // Refused (offline, say): the reason is said, and the host's page is not opened.
    await page.evaluate(
      `window.__publish = { ok: false, code: 'tools', message: 'The build tools for Netlify couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.' }`
    );
    await hosts.getByRole('button', { name: 'Push and import to Netlify' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('couldn’t be downloaded (ENOTFOUND)');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'open')).toEqual([
      ['open', 'https://vercel.com/new']
    ]);
    // A branch with history of its own, published over for the host it was pushed for (#3896): still for that host.
    await page.evaluate(
      `window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: 'abcdef0123456789abcdef0123456789abcdef01' }`
    );
    await hosts.getByRole('button', { name: 'Push and import to Netlify' }).click();
    const publishOver = section.getByRole('button', { name: 'Publish over “main”' });
    await publishOver.waitFor();
    await page.evaluate(
      `window.__publish = { ok: true, commit: 'c0ffee1234567890c0ffee1234567890c0ffee12', uploaded: true, reconciled: false }; window.__check = { ok: true, relation: 'diverged', tip: 'abcdef0123456789abcdef0123456789abcdef01', local: null }`
    );
    await publishOver.click();
    await page.getByRole('dialog', { name: 'Publish over “main”?' }).getByRole('button', { name: 'Publish over “main”' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Netlify is open in your browser');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish').at(-1)).toEqual([
      'publish',
      { bindingId: 'rb_0123456789abcdef01234567', opening: 'w1', host: 'netlify', over: 'abcdef0123456789abcdef0123456789abcdef01' }
    ]);
    // Found by the check before a push to main (#4623) rather than by a refused push: still for the host asked for.
    const pushed = (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish').length;
    await page.evaluate(
      `window.__check = { ok: true, relation: 'diverged', tip: 'feed0123456789abcdef0123456789abcdef0123', local: null }`
    );
    await hosts.getByRole('button', { name: 'Push and import to Vercel' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('holds history this project didn’t push');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish')).toHaveLength(pushed);
    await publishOver.click();
    await page.getByRole('dialog', { name: 'Publish over “main”?' }).getByRole('button', { name: 'Publish over “main”' }).click();
    await expect.poll(() => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === 'publish')`)).toHaveLength(pushed + 1);
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish').at(-1)).toEqual([
      'publish',
      { bindingId: 'rb_0123456789abcdef01234567', opening: 'w1', host: 'vercel', over: 'feed0123456789abcdef0123456789abcdef0123' }
    ]);
  });

  it('asks before pushing to a shared branch with history or publishing over a branch’s own history, checking it first (#4623)', async () => {
    const TIP = 'c0ffee1234567890c0ffee1234567890c0ffee12';
    const OTHER = 'abcdef0123456789abcdef0123456789abcdef01';
    const MOVED = 'beef0123456789abcdef0123456789abcdef0123';
    const AGAIN = '0dd0123456789abcdef0123456789abcdef01234';
    const SHOWN = 'rb_0123456789abcdef01234567';
    const remote = `window.__remote = { bindingId: '${SHOWN}', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' }; window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' };`;
    await open(1100, 900, { quiet: true, bridge: GIT_BRIDGE + remote, ask: { kind: 'export' } });
    await chooseGit();
    const section = page.getByTestId('git-publish');
    const push = section.getByRole('button', { name: 'Push to branch', exact: true });
    const calls = (kind: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === '${kind}')`);
    const sharedQuestion = page.getByRole('dialog', { name: 'Push to “main”?' });
    // Checked in the background as Git is shown (#4622): what it found is said before anything is pushed.
    const opening = 'The branch “main” holds this project’s latest push (c0ffee1).';
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain(opening);
    expect(await calls('poll')).toEqual([['poll', SHOWN]]);

    // main holding commits: checked again, then asked, before anything is prepared or sent; clicked twice at once, once.
    await page.evaluate(
      `(() => { const b = [...document.querySelectorAll('[data-testid="git-publish"] button')].find((e) => e.textContent.trim() === 'Push to branch'); b.click(); b.click(); })()`
    );
    await sharedQuestion.waitFor();
    expect(await calls('check')).toEqual([['check', SHOWN]]);
    expect(await sharedQuestion.innerText()).toContain('main at c0ffee1');
    expect(await sharedQuestion.getByRole('checkbox', { name: 'Don’t ask again for “main” in this project' }).isChecked()).toBe(false);
    // Cancel: nothing sent, nothing more said, and the section free again.
    await sharedQuestion.getByRole('button', { name: 'Cancel' }).click();
    await sharedQuestion.waitFor({ state: 'hidden' });
    await expect.poll(() => push.getAttribute('aria-disabled')).toBeNull();
    expect(await calls('publish')).toEqual([]);
    expect(await section.getByTestId('git-publish-outcome').innerText()).toContain(opening);
    // The box ticked, then cancelled: nothing kept.
    await push.click();
    await sharedQuestion.getByRole('checkbox', { name: 'Don’t ask again for “main” in this project' }).check();
    await sharedQuestion.getByRole('button', { name: 'Cancel' }).click();
    await sharedQuestion.waitFor({ state: 'hidden' });
    expect(await page.evaluate(`Object.keys(localStorage).filter((k) => k.startsWith('git-shared-branch-ok:'))`)).toEqual([]);
    await expect.poll(() => push.getAttribute('aria-disabled')).toBeNull();
    // Escape answers the question, not the Publish dialog under it.
    await push.click();
    await sharedQuestion.waitFor();
    await page.keyboard.press('Escape');
    await sharedQuestion.waitFor({ state: 'hidden' });
    await expect.poll(() => push.getAttribute('aria-disabled')).toBeNull();
    expect(await section.isVisible()).toBe(true);
    expect(await calls('publish')).toEqual([]);

    // A yes once, the box left as it is: pushed with the yes, and asked again next time.
    await push.click();
    await sharedQuestion.getByRole('button', { name: 'Push to “main”' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushed to “main” (c0ffee1).');
    expect(await calls('publish')).toEqual([['publish', { bindingId: SHOWN, opening: 'w1', sharedBranchConfirmed: true }]]);
    await push.click();
    await sharedQuestion.waitFor();
    // The box ticked: kept for this project and branch, and never asked again.
    await sharedQuestion.getByRole('checkbox', { name: 'Don’t ask again for “main” in this project' }).check();
    await sharedQuestion.getByRole('button', { name: 'Push to “main”' }).click();
    await expect.poll(async () => (await calls('publish')).length).toBe(2);
    expect(
      await page.evaluate(
        `Object.keys(localStorage).filter((k) => k.startsWith('git-shared-branch-ok:') && k.includes('https://git.example/team/site.git') && k.includes('"main"'))`
      )
    ).toHaveLength(1);
    await expect.poll(() => push.getAttribute('aria-disabled')).toBeNull();
    const checked = (await calls('check')).length;
    await push.click();
    await expect.poll(async () => (await calls('publish')).length).toBe(3);
    expect((await calls('publish')).at(-1)).toEqual(['publish', { bindingId: SHOWN, opening: 'w1', sharedBranchConfirmed: true }]);
    expect((await calls('check')).length, 'a remembered yes checks nothing').toBe(checked);
    expect(await sharedQuestion.count()).toBe(0);

    // Publishing over the branch's own history is asked every time, about the commit it is at now.
    await expect.poll(() => push.getAttribute('aria-disabled')).toBeNull();
    await page.evaluate(`window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: '${OTHER}' }`);
    await push.click();
    const publishOver = section.getByRole('button', { name: 'Publish over “main”' });
    await publishOver.waitFor();
    await page.evaluate(
      `window.__check = { ok: true, relation: 'diverged', tip: '${MOVED}', local: null }; window.__publish = { ok: true, commit: '${TIP}', uploaded: true, reconciled: false }`
    );
    const overQuestion = page.getByRole('dialog', { name: 'Publish over “main”?' });
    await publishOver.click();
    await overQuestion.waitFor();
    // The branch, and the commit superseded as the fresh check found it.
    expect(await overQuestion.innerText()).toContain('main at beef012');
    expect(await overQuestion.innerText()).toContain('Its earlier commits stay in its history');
    expect(await overQuestion.getByRole('checkbox').count(), 'never one to stop asking').toBe(0);
    // Cancel: what the section said, and its way out, stay as they were.
    await overQuestion.getByRole('button', { name: 'Cancel' }).click();
    await overQuestion.waitFor({ state: 'hidden' });
    await expect.poll(() => publishOver.getAttribute('aria-disabled')).toBeNull();
    expect(await section.getByTestId('git-publish-outcome').innerText()).toContain('holds history this project didn’t push');
    expect((await calls('publish')).length, 'nothing sent on Cancel').toBe(4);
    // Asked again, the branch moved on once more: asked about, and published over, the commit the question named.
    await page.evaluate(`window.__check = { ok: true, relation: 'diverged', tip: '${AGAIN}', local: null }`);
    await publishOver.click();
    await overQuestion.waitFor();
    expect(await overQuestion.innerText()).toContain('main at 0dd0123');
    await overQuestion.getByRole('button', { name: 'Publish over “main”' }).click();
    await expect
      .poll(() => section.getByTestId('git-publish-outcome').innerText())
      .toContain('Published over “main” (c0ffee1). Its earlier history is kept beneath it.');
    expect((await calls('publish')).at(-1)).toEqual(['publish', { bindingId: SHOWN, opening: 'w1', over: AGAIN }]);

    // The branch no longer its own way when checked again: what it holds is said, and nothing is asked or sent.
    await page.evaluate(`window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: '${OTHER}' }`);
    await push.click();
    await publishOver.waitFor();
    const published = (await calls('publish')).length;
    await page.evaluate(`window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' }`);
    await publishOver.click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('holds this project’s latest push (c0ffee1)');
    expect(await overQuestion.count()).toBe(0);
    expect((await calls('publish')).length).toBe(published);

    // Stopped while the branch is checked again, and clicked twice: checked once, then never asked, never sent.
    await page.evaluate(`window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: '${OTHER}' }`);
    await push.click();
    await publishOver.waitFor();
    await page.evaluate(`window.__check = { ok: true, relation: 'diverged', tip: '${OTHER}', local: null }; window.__holdCheck = true`);
    const before = (await calls('check')).length;
    await publishOver.click();
    await expect
      .poll(() => section.locator('.git-publish-progress [role="status"]').innerText())
      .toContain('Asking the host what the branch holds');
    // Its button goes while the push asks: a second click has nothing to land on.
    expect(await publishOver.count()).toBe(0);
    expect((await calls('check')).length).toBe(before + 1);
    await section.getByRole('button', { name: 'Stop pushing' }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushing was stopped, so nothing was sent.');
    // The check is called off with it, so it holds nothing up at the main process.
    expect((await page.evaluate<unknown[][]>('window.__calls')).at(-1)).toEqual(['cancel']);
    // Any question opened from here on, however briefly, is counted.
    await page.evaluate(
      `window.__asked = 0; new MutationObserver(() => { if (document.querySelector('#confirm-body')) window.__asked++; }).observe(document.body, { childList: true, subtree: true })`
    );
    await page.evaluate('window.__holdCheck = false; window.__releaseCheck()');
    await page.waitForTimeout(300);
    expect(await page.evaluate('window.__asked')).toBe(0);
    expect(await overQuestion.count()).toBe(0);
    expect((await calls('publish')).length).toBe(published + 1);
  });

  it('pushes to a branch that is not shared, or one empty so far, without asking (#4623)', async () => {
    const SHOWN = 'rb_0123456789abcdef01234567';
    const remote = `window.__remote = { bindingId: '${SHOWN}', url: 'https://git.example/team/site.git', branch: 'gh-pages', acknowledged: null }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' }; window.__check = { ok: true, relation: 'current', tip: 'c0ffee1234567890c0ffee1234567890c0ffee12', local: null };`;
    await open(1100, 900, { quiet: true, bridge: GIT_BRIDGE + remote, ask: { kind: 'export' } });
    await chooseGit();
    const section = page.getByTestId('git-publish');
    await section.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => section.getByTestId('git-publish-outcome').innerText()).toContain('Pushed to “gh-pages”');
    const calls = await page.evaluate<unknown[][]>('window.__calls');
    expect(calls.filter((c) => c[0] === 'publish')).toEqual([['publish', { bindingId: SHOWN, opening: 'w1' }]]);
    expect(
      calls.filter((c) => c[0] === 'check'),
      'a branch that is not shared is not checked first'
    ).toEqual([]);

    // main, empty so far: checked, and pushed without a question.
    await page.context().close();
    await open(1100, 900, {
      quiet: true,
      bridge: `${GIT_BRIDGE}window.__remote = { bindingId: '${SHOWN}', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' };`,
      ask: { kind: 'export' }
    });
    await chooseGit();
    const again = page.getByTestId('git-publish');
    await again.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => again.getByTestId('git-publish-outcome').innerText()).toContain('Pushed to “main”');
    const after = await page.evaluate<unknown[][]>('window.__calls');
    expect(after.filter((c) => c[0] === 'check')).toEqual([['check', SHOWN]]);
    expect(after.filter((c) => c[0] === 'publish')).toEqual([['publish', { bindingId: SHOWN, opening: 'w1' }]]);
    expect(await page.getByRole('dialog', { name: 'Push to “main”?' }).count()).toBe(0);
  });

  it('offers a way on from each failure, said where the focus goes, and updates a refused token in place (#4625)', async () => {
    const SHOWN = 'rb_0123456789abcdef01234567';
    const TIP = 'c0ffee1234567890c0ffee1234567890c0ffee12';
    const ELSEWHERE = 'beef0123456789abcdef0123456789abcdef0123';
    const acknowledged = { commit: TIP, at: new Date().toISOString() };
    const remote = `window.__remote = { bindingId: '${SHOWN}', url: 'https://git.example/team/site.git', branch: 'gh-pages', username: 'publisher', acknowledged: ${JSON.stringify(acknowledged)} }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' }; window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' };`;
    await open(1100, 900, { quiet: true, bridge: GIT_BRIDGE + remote, ask: { kind: 'export' } });
    await chooseGit();
    const section = page.getByTestId('git-publish');
    const outcome = section.getByTestId('git-publish-outcome');
    const push = section.getByRole('button', { name: 'Push to branch', exact: true });
    const calls = (kind: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === '${kind}')`);
    const focused = () =>
      page.evaluate(`document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.textContent?.trim()`);
    const pushed = `window.__publish = { ok: true, commit: '${TIP}', uploaded: true, reconciled: false }`;
    await expect.poll(() => outcome.innerText()).toContain('holds this project’s latest push (c0ffee1)');

    // A host out of reach or out of time, or a branch another Git held: Try again pushes once more, as it was asked.
    for (const code of ['unreachable', 'timeout', 'locked']) {
      await page.evaluate(`window.__publish = { ok: false, code: '${code}', message: 'It stopped (${code}).' }`);
      const before = (await calls('publish')).length;
      await push.click();
      await expect.poll(() => outcome.innerText()).toContain(`It stopped (${code}).`);
      // The focus goes to what it said, so it is read out with its way on; Push gives way to Try again.
      await expect.poll(focused).toBe('git-publish-outcome');
      expect(await push.count()).toBe(0);
      const retry = section.getByRole('button', { name: 'Try again' });
      expect(await retry.getAttribute('class')).toContain('btn-primary');
      expect(await section.getByRole('button', { name: 'Check branch' }).count()).toBe(1);
      await page.evaluate(pushed);
      await retry.click();
      await expect.poll(() => outcome.innerText()).toContain('Pushed to “gh-pages” (c0ffee1).');
      expect((await calls('publish')).slice(before)).toEqual([
        ['publish', { bindingId: SHOWN, opening: 'w1' }],
        ['publish', { bindingId: SHOWN, opening: 'w1' }]
      ]);
    }

    // A push whose reply was lost: Check branch now asks the host, and sends nothing.
    await page.evaluate(`window.__publish = { ok: false, code: 'outcome-unknown', message: 'The host’s reply was lost.' }`);
    await push.click();
    await expect.poll(() => outcome.innerText()).toContain('The host’s reply was lost. Check the branch to see whether it arrived.');
    await expect.poll(focused).toBe('git-publish-outcome');
    expect(await section.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    const published = (await calls('publish')).length;
    const checked = (await calls('check')).length;
    await section.getByRole('button', { name: 'Check branch now' }).click();
    await expect.poll(() => outcome.innerText()).toContain('holds this project’s latest push (c0ffee1)');
    expect(await calls('check')).toHaveLength(checked + 1);
    expect(await calls('publish')).toHaveLength(published);
    await expect.poll(() => push.count()).toBe(1);

    // Refused by the host (a protected branch, a hook): said with why, and another branch is a click away. Cancel brings
    // the failure back, with the focus where it was.
    await page.evaluate(`window.__publish = { ok: false, code: 'rejected', message: 'The host refused the update to its branch.' }`);
    await push.click();
    await expect.poll(() => outcome.innerText()).toContain('The host refused the update to its branch.');
    expect(await outcome.innerText()).toContain('“gh-pages” is protected');
    expect(await outcome.innerText()).toContain('a hook on the repository');
    await expect.poll(focused).toBe('git-publish-outcome');
    await section.getByRole('button', { name: 'Choose another branch' }).click();
    const branchField = section.getByLabel('Branch', { exact: true });
    await branchField.waitFor();
    expect(await outcome.count(), 'the failure waits while the branch is chosen').toBe(0);
    await section.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => outcome.innerText()).toContain('The host refused the update to its branch.');
    await expect.poll(focused).toBe('Choose another branch');

    // A check that couldn't reach the host: Try again checks again.
    await page.evaluate(`window.__check = { ok: false, code: 'unreachable', message: 'The host could not be reached.' }`);
    await section.getByRole('button', { name: 'Check branch' }).click();
    await expect.poll(() => outcome.innerText()).toContain('The host could not be reached.');
    await expect.poll(focused).toBe('git-publish-outcome');
    expect(await section.getByRole('button', { name: 'Check branch' }).count(), 'Try again is the check').toBe(0);
    await page.evaluate(`window.__check = { ok: true, relation: 'ahead', tip: '${ELSEWHERE}', local: '${TIP}' }`);
    const before = (await calls('check')).length;
    await section.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => outcome.innerText()).toContain('Another computer has pushed to “gh-pages”');
    expect(await calls('check')).toHaveLength(before + 1);
    // Try again went with the failure: the focus is on Check branch, beside what the check found.
    await expect.poll(focused).toBe('Check branch');

    // A pull out of time: Try again pulls the same commits again.
    await page.evaluate(`window.__pull = { ok: false, code: 'timeout', message: 'The host took too long.' }`);
    await section.getByRole('button', { name: 'Pull from branch' }).click();
    await expect.poll(() => outcome.innerText()).toContain('The host took too long.');
    await expect.poll(focused).toBe('git-publish-outcome');
    await page.evaluate(`window.__pull = { ok: true, commit: '${ELSEWHERE}' }`);
    await section.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => outcome.innerText()).toContain('Pulled “gh-pages” (beef012).');
    expect(await calls('pull')).toEqual([
      ['pull', { bindingId: SHOWN, opening: 'w1', local: TIP, tip: ELSEWHERE }],
      ['pull', { bindingId: SHOWN, opening: 'w1', local: TIP, tip: ELSEWHERE }]
    ]);

    // Publishing over the branch's own history, stopped by a host out of reach: Try again asks again, about the commit
    // the branch is at, and publishes over it.
    const OTHER = 'abcdef0123456789abcdef0123456789abcdef01';
    await page.evaluate(`window.__publish = { ok: false, code: 'diverged', message: 'Refused.', actual: '${OTHER}' }`);
    await push.click();
    // The push goes out only once the edits have settled: its refusal is said before the next answers are set.
    await expect.poll(() => outcome.innerText()).toContain('holds history this project didn’t push');
    await page.evaluate(
      `window.__check = { ok: true, relation: 'diverged', tip: '${OTHER}', local: null }; window.__publish = { ok: false, code: 'unreachable', message: 'It stopped (over).' }`
    );
    const overQuestion = page.getByRole('dialog', { name: 'Publish over “gh-pages”?' });
    await section.getByRole('button', { name: 'Publish over “gh-pages”' }).click();
    await overQuestion.getByRole('button', { name: 'Publish over “gh-pages”' }).click();
    await expect.poll(() => outcome.innerText()).toContain('It stopped (over).');
    await page.evaluate(pushed);
    await section.getByRole('button', { name: 'Try again' }).click();
    await overQuestion.getByRole('button', { name: 'Publish over “gh-pages”' }).click();
    await expect.poll(() => outcome.innerText()).toContain('Published over “gh-pages” (c0ffee1).');
    expect((await calls('publish')).slice(-2)).toEqual([
      ['publish', { bindingId: SHOWN, opening: 'w1', over: OTHER }],
      ['publish', { bindingId: SHOWN, opening: 'w1', over: OTHER }]
    ]);

    // A failure that doing it again won't get past is said, with the focus, and no Try again.
    await page.evaluate(`window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' }`);
    await page.evaluate(`window.__publish = { ok: false, code: 'failed', message: 'The push could not be made.' }`);
    await push.click();
    await expect.poll(() => outcome.innerText()).toContain('The push could not be made.');
    await expect.poll(focused).toBe('git-publish-outcome');
    expect(await section.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect(await push.count()).toBe(1);

    // The saved token refused: the refusal has the focus, and Update access token keeps the connection, its branch and
    // its last push, asking only for the new token.
    await page.evaluate(
      `window.__publish = { ok: false, code: 'auth-rejected', message: 'The host refused the credential, so nothing was pushed.' }`
    );
    await push.click();
    await section.getByTestId('git-publish-refused').waitFor();
    await expect.poll(focused).toBe('git-publish-refused');
    await section.getByRole('button', { name: 'Update access token' }).click();
    expect(await section.getByLabel('User name').inputValue()).toBe('publisher');
    // The token field takes the focus a frame later, which would take the typing meant for the user name if it came first.
    await expect.poll(() => section.getByLabel('New access token').and(page.locator(':focus')).count()).toBe(1);
    await section.getByLabel('User name').fill('deploy-bot');
    await section.getByLabel('New access token').fill('tok_fedcba9876543210');
    await section.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => outcome.innerText()).toContain('Access token updated. Pushing signs in with the new one.');
    expect((await calls('connect')).at(-1)).toEqual([
      'connect',
      { url: 'https://git.example/team/site.git', username: 'deploy-bot', token: 'tok_fedcba9876543210', branch: 'gh-pages', keep: SHOWN }
    ]);
    expect(await section.getByTestId('git-publish-state').innerText()).toContain('Connected as deploy-bot');
    expect(await section.getByTestId('git-publish-binding').innerText()).toContain(
      'Pushes to the branch gh-pages of git.example/team/site.git'
    );
    expect(await section.getByTestId('git-publish-binding').innerText()).toContain('(c0ffee1)');
    expect(await calls('disconnect')).toEqual([]);

    // A shared branch's check before the question, refused or out of reach, is said as any is: never a bare failure.
    await page.context().close();
    await open(1100, 900, {
      quiet: true,
      bridge: GIT_BRIDGE + remote.replace("branch: 'gh-pages'", "branch: 'main'"),
      ask: { kind: 'export' }
    });
    await chooseGit();
    const main = page.getByTestId('git-publish');
    await expect.poll(() => main.getByTestId('git-publish-outcome').innerText()).toContain('holds this project’s latest push');
    await page.evaluate(`window.__check = { ok: false, code: 'unreachable', message: 'The host could not be reached.' }`);
    await main.getByRole('button', { name: 'Push to branch', exact: true }).click();
    await expect.poll(() => main.getByTestId('git-publish-outcome').innerText()).toContain('The host could not be reached.');
    await expect.poll(focused).toBe('git-publish-outcome');
    // Try again is the push, asked about again once the branch is checked.
    await page.evaluate(`window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' }`);
    await main.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('dialog', { name: 'Push to “main”?' }).getByRole('button', { name: 'Cancel' }).click();
    // Cancelled: what was said stays, with Try again.
    await expect.poll(() => main.getByTestId('git-publish-outcome').innerText()).toContain('The host could not be reached.');
    await page.evaluate(`window.__check = { ok: false, code: 'auth-rejected', message: 'The host refused the saved sign-in.' }`);
    await main.getByRole('button', { name: 'Try again' }).click();
    await main.getByTestId('git-publish-refused').waitFor();
    expect(await main.getByRole('button', { name: 'Update access token' }).count()).toBe(1);
    expect(await calls('publish')).toEqual([]);
  });

  describe('what the branch holds, checked again while Git is on show (#4622)', () => {
    const SHOWN = 'rb_0123456789abcdef01234567';
    const TIP = 'c0ffee1234567890c0ffee1234567890c0ffee12';
    const ELSEWHERE = 'beef0123456789abcdef0123456789abcdef0123';
    const AHEAD = `{ ok: true, relation: 'ahead', tip: '${ELSEWHERE}', local: '${TIP}' }`;
    const DIVERGED = `{ ok: true, relation: 'diverged', tip: '${ELSEWHERE}', local: null }`;
    // gh-pages: a branch that is not shared, so a push asks nothing first (#4623).
    const connected = (setup = '') =>
      `${GIT_BRIDGE}window.__remote = { bindingId: '${SHOWN}', url: 'https://git.example/team/site.git', branch: 'gh-pages', acknowledged: null }; window.__author = { name: 'Jane Citizen', email: 'jane@example.com' }; window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' };${setup}`;
    const calls = (kind: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === '${kind}')`);
    const section = () => page.getByTestId('git-publish');
    const said = () => section().getByTestId('git-publish-outcome').innerText();
    const focusWindow = () => page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    const CURRENT = 'The branch “gh-pages” holds this project’s latest push (c0ffee1).';

    it('checks as Git is shown, on the window’s focus and every minute, showing nothing busy, and offers Pull once another computer pushed', async () => {
      await open(1100, 900, {
        quiet: true,
        clock: true,
        bridge: connected('window.__holdPoll = true;'),
        ask: { kind: 'export', tab: 'files' }
      });
      // Read as the dialog opens, but not checked until Git is on show.
      await expect.poll(() => calls('status')).toHaveLength(1);
      await page.clock.runFor(120_000);
      expect(await calls('poll')).toEqual([]);
      await page.getByRole('tab', { name: 'Publish to web' }).click();
      await chooseGit();
      await expect.poll(() => calls('poll')).toEqual([['poll', SHOWN]]);
      // Asked in the background: nothing is shown busy, and nothing waits on it.
      expect(await section().locator('.git-publish-progress').innerText()).not.toContain('Asking the host');
      expect(await section().getByRole('button', { name: 'Push to branch', exact: true }).getAttribute('aria-disabled')).toBeNull();
      expect(await section().getByRole('button', { name: 'Check branch' }).getAttribute('aria-disabled')).toBeNull();
      expect(await page.getByRole('tab', { name: 'Export files' }).getAttribute('aria-disabled')).toBeNull();
      await page.evaluate('window.__holdPoll = false; window.__releasePoll()');
      await expect.poll(said).toContain(CURRENT);

      // A burst of focus soon after asks nothing; once the gap has passed, it asks once.
      await focusWindow();
      expect(await calls('poll')).toHaveLength(1);
      await page.clock.runFor(5_000);
      await focusWindow();
      await focusWindow();
      await focusWindow();
      await expect.poll(() => calls('poll')).toHaveLength(2);
      await page.clock.runFor(1_000);
      expect(await calls('poll')).toHaveLength(2);

      // Another computer pushed: the next minute's check says so, with Pull offered, and nothing is sent or written. Check,
      // which had the focus, moves into the block with Pull: the focus goes with it.
      await section().getByRole('button', { name: 'Check branch' }).focus();
      await page.evaluate(`window.__check = ${AHEAD}`);
      await page.clock.runFor(60_000);
      await expect.poll(() => calls('poll')).toHaveLength(3);
      await expect.poll(said).toContain('Another computer has pushed to “gh-pages” (now at beef012) since this one did.');
      expect(await section().getByRole('button', { name: 'Pull from branch' }).count()).toBe(1);
      await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Check branch');
      // Checked by hand while the host can't be reached: said as a failure, in place of Pull, until the next check finds
      // the same pushes again and offers Pull once more.
      await page.evaluate(`window.__check = { ok: false, code: 'unreachable', message: 'The host could not be reached.' }`);
      await section().getByRole('button', { name: 'Check branch' }).click();
      await expect.poll(said).toContain('The host could not be reached.');
      expect(await section().getByRole('button', { name: 'Pull from branch' }).count()).toBe(0);
      await page.evaluate(`window.__check = ${AHEAD}`);
      await page.clock.runFor(60_000);
      await expect.poll(() => calls('poll')).toHaveLength(4);
      await expect.poll(() => section().getByRole('button', { name: 'Pull from branch' }).count()).toBe(1);
      expect(
        (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => !['status', 'author', 'poll', 'check'].includes(c[0] as string))
      ).toEqual([]);

      // Another tab on show: no more checks, on the minute or on focus.
      await page.getByRole('tab', { name: 'Export files' }).click();
      await page.clock.runFor(180_000);
      await focusWindow();
      expect(await calls('poll')).toHaveLength(4);
    });

    it('keeps what it said through a check that couldn’t reach the host, asking one at a time, and stops on a refused sign-in', async () => {
      await open(1100, 900, { quiet: true, clock: true, bridge: connected(), ask: { kind: 'export' } });
      await chooseGit();
      await expect.poll(said).toContain(CURRENT);
      expect(await calls('poll')).toHaveLength(1);

      // Held past two minutes and a burst of focus: one check under way, never another beside it.
      await page.evaluate('window.__holdPoll = true');
      await page.clock.runFor(60_000);
      await expect.poll(() => calls('poll')).toHaveLength(2);
      await page.clock.runFor(60_000);
      await focusWindow();
      await focusWindow();
      expect(await calls('poll')).toHaveLength(2);
      // The host couldn't be reached: said quietly, under what was said before, which stays.
      await page.evaluate(`window.__releasePoll({ ok: false, code: 'unreachable', message: 'The host could not be reached.' })`);
      await expect.poll(() => section().getByTestId('git-publish-poll-note').innerText()).toContain('couldn’t be reached');
      expect(await said()).toContain(CURRENT);
      expect(await section().locator('[role="alert"]').count()).toBe(0);
      // Reached again: the note goes.
      await page.evaluate('window.__holdPoll = false');
      await page.clock.runFor(60_000);
      await expect.poll(() => section().getByTestId('git-publish-poll-note').count()).toBe(0);
      expect(await said()).toContain(CURRENT);

      // The saved sign-in refused: said by the head, with Update access token, and not asked again on its own.
      await page.evaluate(`window.__check = { ok: false, code: 'auth-rejected', message: 'The host refused the saved sign-in.' }`);
      await page.clock.runFor(60_000);
      await expect.poll(() => section().getByTestId('git-publish-refused').count()).toBe(1);
      expect(await section().getByRole('button', { name: 'Update access token' }).count()).toBe(1);
      const polls = (await calls('poll')).length;
      await page.clock.runFor(180_000);
      await focusWindow();
      expect(await calls('poll')).toHaveLength(polls);
    });

    it('lets an answer go once the author started something since, or Git, the branch or the project is no longer shown', async () => {
      await open(1100, 900, { quiet: true, clock: true, bridge: connected(), ask: { kind: 'export' } });
      await chooseGit();
      await expect.poll(said).toContain(CURRENT);
      await page.evaluate('window.__holdPoll = true');
      const held = async (n: number) => {
        await page.clock.runFor(60_000);
        await expect.poll(async () => (await calls('poll')).length).toBe(n);
      };

      // Check branch while one is held: the author's check is what is said, and the held one's answer is let go.
      await held(2);
      await section().getByRole('button', { name: 'Check branch' }).click();
      await expect.poll(() => calls('check')).toEqual([['check', SHOWN]]);
      await expect.poll(said).toContain(CURRENT);
      await page.evaluate(`window.__releasePoll(${DIVERGED})`);
      await page.clock.runFor(1_000);
      expect(await said()).toContain(CURRENT);
      expect(await section().getByRole('button', { name: 'Publish over “gh-pages”' }).count()).toBe(0);

      // Pushed while one is held: what the push said stays, whatever the held one found.
      await held(3);
      await section().getByRole('button', { name: 'Push to branch', exact: true }).click();
      await expect.poll(said).toContain('Pushed to “gh-pages”');
      await page.evaluate(`window.__releasePoll(${DIVERGED})`);
      await page.clock.runFor(1_000);
      expect(await said()).toContain('Pushed to “gh-pages”');
      // The next check finds nothing new: what the push said still stays.
      await page.evaluate('window.__holdPoll = false');
      await page.clock.runFor(60_000);
      await expect.poll(async () => (await calls('poll')).length).toBe(4);
      expect(await said()).toContain('Pushed to “gh-pages”');

      // Push had the focus, and a check finds history of its own: Push goes, and the choice offered in its place has it.
      await section().getByRole('button', { name: 'Push to branch', exact: true }).focus();
      await page.evaluate(`window.__check = ${DIVERGED}`);
      await page.clock.runFor(60_000);
      await expect.poll(() => section().getByRole('button', { name: 'Choose another branch' }).count()).toBe(1);
      await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Choose another branch');
      await page.evaluate(`window.__check = { ok: true, relation: 'current', tip: '${TIP}', local: '${TIP}' }`);
      await page.clock.runFor(60_000);
      await expect.poll(() => section().getByRole('button', { name: 'Push to branch', exact: true }).count()).toBe(1);

      // Another destination shown while one is held: its answer is let go, and nothing more is asked meanwhile.
      await page.evaluate('window.__holdPoll = true');
      await held(7);
      await showAnotherDestination();
      await page.evaluate(`window.__releasePoll(${DIVERGED})`);
      await page.clock.runFor(180_000);
      await focusWindow();
      expect(await calls('poll')).toHaveLength(7);
      expect(await section().textContent()).not.toContain('holds history this project didn’t push');

      // Hidden and shown again while one is held: its answer is of the showing before, so it is let go and asked again.
      await page.evaluate('window.__holdPoll = true');
      await chooseGit();
      await held(8);
      await showAnotherDestination();
      await chooseGit();
      expect(await calls('poll')).toHaveLength(8);
      await page.evaluate(`window.__holdPoll = false; window.__releasePoll(${DIVERGED})`);
      await expect.poll(async () => (await calls('poll')).length).toBe(9);
      await page.clock.runFor(1_000);
      expect(await section().textContent()).not.toContain('holds history this project didn’t push');

      // Another project opened while one is held: its answer is never shown for this one.
      await page.evaluate('window.__holdPoll = true');
      await held(10);
      // (The new opening's own check is answered at once, as the branch is now: only the held one finds it diverged.)
      await page.evaluate(`window.__stale = window.__releasePoll; window.__holdPoll = false; window.__setOpening('w2')`);
      await page.evaluate(`window.__stale(${DIVERGED})`);
      await page.clock.runFor(1_000);
      expect(await page.getByTestId('git-publish').textContent()).not.toContain('holds history this project didn’t push');
    });
  });

  it('asks who publishes, leaves the branch to be chosen on connecting, and links the hosts that build from the repository (#2662)', async () => {
    await open(1100, 900, { quiet: true, bridge: GIT_BRIDGE, ask: { kind: 'export' } });
    await chooseGit();
    const section = page.getByTestId('git-publish');
    // The hosts, each with its import page, folded under the destination.
    const hosts = section.getByTestId('git-publish-hosts');
    await hosts.locator('summary').click();
    for (const [name, url] of [
      ['Cloudflare', 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'],
      ['Netlify', 'https://app.netlify.com/start'],
      ['Vercel', 'https://vercel.com/new']
    ]) {
      await hosts.getByRole('button', { name: `Import to ${name}` }).click();
      await expect.poll(() => page.evaluate('window.__calls.at(-1)')).toEqual(['open', url]);
    }
    expect(await hosts.innerText()).toContain('Build it at Cloudflare, Netlify or Vercel');
    expect(await hosts.innerText()).toContain('Each can build the site from this repository and publish it on every push');
    // Asked with the connection, under Branch and author: filled from the user's Git settings, and refused when it is
    // not an address, without asking the main process.
    await section.locator('summary', { hasText: 'Branch and author' }).click();
    const email = section.getByLabel('Email');
    await expect.poll(() => email.inputValue()).toBe('jane@example.com');
    expect(await section.getByLabel('Your name').inputValue()).toBe('Jane Citizen');
    await section.getByLabel('Repository address').fill('https://git.example/team/site.git');
    await section.getByLabel('User name').fill('publisher');
    await section.getByLabel('Access token').fill('tok_0123456789abcdef');
    for (const bad of ['jane', 'jane@example.com,']) {
      await email.fill(bad);
      await section.getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => section.getByRole('alert').innerText()).toContain('Give one email address');
    }
    expect(
      (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'set-author' || c[0] === 'connect'),
      'nothing refused is saved, nor connected'
    ).toEqual([]);
    await email.fill('jane@studio.example');
    // No branch named: none is sent, and the one the main process chose is shown.
    await section.getByRole('button', { name: 'Test and connect' }).click();
    await expect
      .poll(() => page.evaluate(`window.__calls.find((c) => c[0] === 'connect')`))
      .toEqual(['connect', { url: 'https://git.example/team/site.git', username: 'publisher', token: 'tok_0123456789abcdef' }]);
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'set-author')).toEqual([
      ['set-author', { name: 'Jane Citizen', email: 'jane@studio.example' }]
    ]);
    const author = section.getByTestId('git-publish-author');
    await expect.poll(() => author.innerText()).toContain('jane@studio.example');
    // Changed later, then left as it was.
    await author.getByRole('button', { name: 'Change' }).click();
    await section.getByLabel('Email').fill('other@example.com');
    await section.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => section.getByTestId('git-publish-author').innerText()).toContain('jane@studio.example');
    // Another destination shown and Git chosen again, Change starts from what is saved.
    await showAnotherDestination();
    await chooseGit();
    await section.getByTestId('git-publish-author').getByRole('button', { name: 'Change' }).click();
    await expect.poll(() => section.getByLabel('Email').inputValue()).toBe('jane@studio.example');
    await section.getByRole('button', { name: 'Cancel' }).click();
    expect(
      (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'set-author'),
      'nothing left as it was is saved'
    ).toHaveLength(1);

    // A repository connected before anyone said who publishes: nothing is published until it is said (#2662).
    await page.context().close();
    await open(1100, 900, {
      quiet: true,
      bridge: `${GIT_BRIDGE}window.__remote = { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null };`,
      ask: { kind: 'export' }
    });
    const again = page.getByTestId('git-publish');
    await chooseGit();
    await expect.poll(() => again.getByTestId('git-publish-binding').innerText()).toContain('main');
    // Push to branch isn't offered until it is said: Save author is what to do next.
    expect(await again.getByRole('button', { name: 'Push to branch', exact: true }).count()).toBe(0);
    expect(await again.getByRole('button', { name: 'Save author' }).getAttribute('class')).toContain('btn-primary');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'publish')).toEqual([]);
    await again.getByRole('button', { name: 'Save author' }).click();
    await expect.poll(() => again.getByTestId('git-publish-author').innerText()).toContain('Commits by Jane Citizen <jane@example.com>.');
    // (A check of the branch in the background, held back while the author was edited, may come after it: #4622.)
    expect(await page.evaluate(`window.__calls.filter((c) => c[0] !== 'poll').at(-1)`)).toEqual([
      'set-author',
      { name: 'Jane Citizen', email: 'jane@example.com' }
    ]);
    expect(await again.getByRole('button', { name: 'Push to branch', exact: true }).getAttribute('aria-disabled')).toBeNull();
  });
});

describe.skipIf(!browserInstalled)('Publish dialog tabs and Publish to web (#2497)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const RECEIPT = {
    url: 'https://test-studio.netlify.app',
    revision: 7,
    publishedAt: '2026-11-30T09:00:00.000Z',
    deployId: 'dep-2',
    digest: 'a'.repeat(64),
    kind: 'site',
    mode: 'static',
    forms: {}
  };

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(true), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** The target's address as a Public URL keeps it. */
  const LIVE = 'https://test-studio.netlify.app';
  /** A website whose Public URL is already its target's address, so a publish has nothing to set or ask (#2641). */
  const blank = (baseUrl: string | undefined = LIVE) => {
    const state = createStarterState('blank', 'Test Studio', false);
    state.site.baseUrl = baseUrl;
    return state;
  };
  const open = async ({
    state = blank(),
    ask = { kind: 'export' },
    bridge = HOSTING_BRIDGE,
    setup = '',
    clock = false,
    clockTime,
    locale,
    timezoneId,
    developer = true,
    height = 900
  }: {
    height?: number;
    state?: ProjectState;
    ask?: object;
    bridge?: string;
    setup?: string;
    /** The page's timers under the test's control. */ clock?: boolean;
    clockTime?: string;
    locale?: string;
    timezoneId?: string;
    /** Developer mode, where the way it publishes is chosen (#2798): off, it is picked from the site's server code. */ developer?: boolean;
  } = {}) => {
    page = await (
      await browser.newContext({
        viewport: { width: 1100, height },
        reducedMotion: 'reduce',
        ...(locale ? { locale } : {}),
        ...(timezoneId ? { timezoneId } : {})
      })
    ).newPage();
    if (clock || clockTime) await page.clock.install(clockTime ? { time: new Date(clockTime) } : undefined);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${bridge}${developer ? 'window.__developer = true;' : ''}${setup}window.__project = ${JSON.stringify(state).replace(/</g, '\\u003c')}; window.__recent = []; window.__ask = ${JSON.stringify(ask)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('tablist', { name: 'Publish your website' }).waitFor();
  };
  const STEPS = `window.__steps = { start: { name: '', themeId: '', colorIds: [], colors: '', madeDark: {}, pages: [], headings: [] } };`;
  const tab = (name: string) => page.getByRole('tab', { name });
  const banner = () => page.locator('.export-progress').innerText();
  /** Publish, Publish again or Publishing…: not Change where it publishes, the card's last line (#2866). */
  const publishButton = () => page.getByTestId('publish-target').getByRole('button', { name: /^Publish/ });
  /** The fields of cPanel's Setup Node.js App a guide gives values for (#3343), each as [its name, the value shown]. */
  const fields = async (at: Locator) => {
    const rows = at.getByTestId('web-server-app-field');
    const values = await rows.locator('.web-server-app-value > code, .web-server-app-value > .faint').allInnerTexts();
    return (await rows.locator('dt').allInnerTexts()).map((name, i) => [name, values[i]]);
  };
  /** Those of an app at the root of books.co.za, in apps/books. */
  const ROOT_APP_FIELDS = [
    ['Node.js version', '22.17.0 or newer'],
    ['Application mode', 'Production'],
    ['Application root', 'apps/books'],
    ['Application URL', 'books.co.za'],
    ['Application URL path', 'Empty'],
    ['Application startup file', 'app.cjs']
  ];
  /** The publish asked for last: its ID is what its stages and Cancel publish carry. */
  const lastPublish = () =>
    page.evaluate<{ bindingId: string; mode: string; id: string; published?: string[]; force?: boolean }>('window.__publishes.at(-1)');
  /** Opens the fold of notes under a live receipt, named by its summary: whether it opened. */
  const unfold = async (summary: string) => {
    const fold = page.getByTestId('publish-outcome').getByTestId('publish-more');
    expect(await fold.locator('summary').innerText()).toBe(summary);
    await fold.locator('summary').click();
    return (await fold.getAttribute('open')) !== null;
  };
  /** What screen readers are told of a publish's outcome: at once (an alert) or politely (a status). */
  const alerted = async () => {
    const region = page.getByTestId('publish-alert');
    expect(await region.getAttribute('role')).toBe('alert');
    return (await region.textContent())?.trim() ?? '';
  };
  const announced = async () => {
    const region = page.getByTestId('publish-announce');
    expect(await region.getAttribute('role')).toBe('status');
    return (await region.textContent())?.trim() ?? '';
  };

  it('opens a static website on Publish to web, with the readiness checks shared by both tabs and no hosting notice', async () => {
    await open({ state: createStarterState('business', 'Test Studio', false) });
    expect(await page.getByRole('dialog', { name: 'Publish your website' }).count()).toBe(1);
    expect(await tab('Publish to web').getAttribute('aria-selected')).toBe('true');
    expect(await tab('Export files').getAttribute('aria-selected')).toBe('false');
    expect(await page.locator('body').innerText()).not.toContain('SiteOrigin Hosting');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
    // The starter's sample contact details are a readiness check, in Before you publish (folded to one line until
    // opened, #2736): on Publish to web under the target card, after the task (#2866); on Export files above the tabs.
    expect(await page.locator('[data-testid="publish-target"] ~ .publish-after-target').getByTestId('publish-checks').isVisible()).toBe(
      true
    );
    await openChecks(page);
    const contacts = page.getByTestId('export-sample-contacts');
    expect(await contacts.isVisible()).toBe(true);
    // Neither export card is offered on Publish to web; both are on Export files, unchanged. (Both tabs stay mounted,
    // #2736, so the cards are there but hidden.)
    expect(await page.locator('.export-card:visible').count()).toBe(0);
    await tab('Export files').click();
    expect(await tab('Export files').getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('.export-card').count()).toBe(2);
    await openChecks(page);
    // On Export files the checks follow the export's own choices, under the tab strip rather than above it.
    expect(await page.locator('.export-files-after').getByTestId('export-sample-contacts').isVisible()).toBe(true);
    expect(await page.getByTestId('publish-target').isVisible()).toBe(false);
    // The arrow keys move between the tabs, as a tab list's do.
    await tab('Export files').focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => tab('Publish to web').getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Publish to web');
  });

  it('introduces each tab without repeating the app’s name, and says at the foot of Publish to web that the site stays up without it (#2788)', async () => {
    await open();
    const note = page.getByTestId('publish-lock-in');
    expect(await note.isVisible()).toBe(true);
    expect(await note.innerText()).toBe('Your published website keeps working if you stop using or uninstall SiteOrigin Studio.');
    expect(await page.evaluate(`document.querySelector('.publish-panel').lastElementChild.dataset.testid`)).toBe('publish-lock-in');
    // No intro: the tab opens straight on what the website publishes to.
    await expect.poll(() => page.getByRole('tabpanel', { name: 'Publish to web' }).innerText()).toMatch(/^Publishes to test-studio /);
    await tab('Export files').click();
    expect(await note.isVisible()).toBe(false);
    expect(await page.locator('.export-intro').innerText()).toBe(
      'Save your website files for hosting, or an editable project for backup or handoff.'
    );
    const card = page.locator('.export-card.secondary');
    const line = 'Edit visually in SiteOrigin Studio, or edit and build the source code with standard developer tools.';
    expect(await card.innerText()).toMatch(new RegExp(`Your site’s editable project, [^.]+\\. ${line.replace(/\./g, '\\.')}`));
    await page.getByRole('switch', { name: 'Published content only' }).click();
    expect(await card.innerText()).toMatch(
      new RegExp(
        `Your site’s published pages and entries as an editable project, [^.]+\\. ${line.replace(/\./g, '\\.')} Drafts, unused library files and the originals of cropped images are left out\\.`
      )
    );
  });

  /** Where the Publish dialog's parts are, its height, its hold, and the empty body under what it holds (#3430). */
  const geometry = () =>
    page.evaluate<{ top: number; height: number; title: number; tabs: number; close: number; slack: number; held: string }>(`(() => {
      const modal = document.querySelector('.modal');
      const body = modal.querySelector('.modal-body');
      const box = modal.getBoundingClientRect();
      return {
        top: box.top,
        height: box.height,
        title: modal.querySelector('.modal-head h2').getBoundingClientRect().top,
        tabs: modal.querySelector('[role="tablist"]').getBoundingClientRect().top,
        close: modal.querySelector('.modal-foot > button').getBoundingClientRect().top,
        slack: body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom) - modal.querySelector('.export-dialog').getBoundingClientRect().bottom,
        held: modal.style.getPropertyValue('--dialog-held')
      };
    })()`);
  /** Two frames: what a change of size makes the ResizeObserver say has been said. */
  const frames = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');

  // A host already chosen is the shortest Publish to web gets, and Export files the tallest (#3430). An assistive
  // technology activates a tab with a click alone, no press before it; the arrow keys choose one with no click at all.
  it.each([
    ['the pointer', (name: string) => tab(name).click()],
    ['an assistive technology', (name: string) => tab(name).dispatchEvent('click')],
    [
      'the keyboard',
      async () => (await page.locator('[role="tab"][aria-selected="true"]').focus(), await page.keyboard.press('ArrowRight'))
    ]
  ])(
    'fits the tab it opens on, keeps the title and tabs where they are, and never shrinks once a tab is chosen with %s (#3430)',
    async (_, choose) => {
      await open();
      // A window with room above Publish's tallest: its top edge is where that sits centred.
      await page.setViewportSize({ width: 1440, height: 1000 });
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify');
      const first = await geometry();
      expect(Math.abs(first.top - 80)).toBeLessThan(1);
      // No band of empty body under what the tab holds, and nothing held before the author acts.
      expect(Math.abs(first.slack)).toBeLessThan(1);
      expect(first.held).toBe('');
      await choose('Export files');
      await expect.poll(() => tab('Export files').getAttribute('aria-selected')).toBe('true');
      const files = await geometry();
      expect(Math.abs(files.slack)).toBeLessThan(1);
      // Taller, from the same top edge: only Close moves, down. (Publish to web carries its named destinations, #4559, so
      // the gap is the one Export files has over that, not over a bare target.)
      expect(files.height).toBeGreaterThan(first.height + 40);
      expect([files.top, files.title, files.tabs]).toEqual([first.top, first.title, first.tabs]);
      expect(files.close).toBeGreaterThan(first.close);
      // Held once it has been drawn at that height.
      await expect.poll(async () => Math.abs(parseFloat((await geometry()).held) - files.height)).toBeLessThan(0.5);
      // Back on the shorter tab, nothing moves: not the title, the tabs or Close.
      await choose('Publish to web');
      await expect.poll(() => tab('Publish to web').getAttribute('aria-selected')).toBe('true');
      await frames();
      const back = await geometry();
      expect([back.top, back.title, back.tabs, back.height, back.close]).toEqual([
        files.top,
        files.title,
        files.tabs,
        files.height,
        files.close
      ]);
      expect(back.slack).toBeGreaterThan(40);
      // A tall stack of notices leaves less room than it holds: it fits that room, clear of them, and the height it holds
      // comes back with Close when they go.
      await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '600px')`);
      await frames();
      const squeezed = await geometry();
      expect(squeezed.top).toBe(files.top);
      expect(squeezed.height).toBeLessThan(files.height - 100);
      expect(squeezed.top + squeezed.height).toBeLessThanOrEqual(400);
      await page.evaluate(`document.documentElement.style.removeProperty('--toast-band')`);
      await frames();
      const again = await geometry();
      expect([again.top, again.height, again.close]).toEqual([files.top, files.height, files.close]);
    }
  );

  // What loads as it opens (the hosts' connections being checked) settles without leaving its height behind, and keys
  // that only move the focus hold nothing (#3430).
  it('fits what it settles on once the hosts are read, whatever focus keys were pressed meanwhile (#3430)', async () => {
    const held = HOSTING_BRIDGE.replace(
      "key === 'hostingStatus' ? async () =>",
      "key === 'hostingStatus' ? async () => (await new Promise((r) => (window.__releaseStatus = r)), 0) ||"
    );
    expect(held).not.toBe(HOSTING_BRIDGE);
    await open({ bridge: held });
    await expect.poll(() => page.locator('.modal-body').innerText()).toContain('Checking');
    for (const key of ['Tab', 'Shift', 'Shift+Tab', 'Meta', 'Alt', 'Control']) await page.keyboard.press(key);
    const checking = await geometry();
    expect(checking.held).toBe('');
    await page.evaluate('window.__releaseStatus()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify');
    await frames();
    const settled = await geometry();
    // A height of its own, not the one held while checking: what it settles on (with its named destinations, #4559) is
    // taller, and it fits that exactly.
    expect(settled.height).toBeGreaterThan(checking.height);
    expect(Math.abs(settled.slack)).toBeLessThan(1);
    expect([settled.top, settled.title, settled.held]).toEqual([checking.top, checking.title, '']);
  });

  it('says how a publish goes, locks the tabs while it runs, and calls it off with Escape', async () => {
    await open();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const asked = await lastPublish();
    expect(asked.bindingId).toBe('hb_0123456789abcdef01234567');
    // A static site, as the project is set (#2525).
    expect(asked.mode).toBe('static');
    expect(asked.published).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(await banner()).toContain('Preparing your website…');
    await page.evaluate(`window.__emit('hosting:progress', { id: ${JSON.stringify(asked.id)}, stage: 'upload', done: 2, total: 5 })`);
    await expect.poll(banner).toContain('Uploading files…');
    // The banner only announces it on Publish to web: the target card shows how far it is, once.
    expect(await page.locator('.export-progress').getAttribute('class')).toContain('is-idle');
    expect(await page.getByTestId('publish-target-progress').innerText()).toContain('2 of 5 files sent');
    // Only this publish's stages: another one's says nothing here.
    await page.evaluate(`window.__emit('hosting:progress', { id: 'someone-else', stage: 'build' })`);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)))');
    expect(await banner()).toContain('Uploading files…');
    expect(await page.locator('.export-progress').getAttribute('data-publish-stage')).toBe('upload');
    // Neither a click nor a key changes the tab while it runs.
    await tab('Export files').click({ force: true });
    expect(await tab('Publish to web').getAttribute('aria-selected')).toBe('true');
    expect(await tab('Export files').getAttribute('aria-disabled')).toBe('true');
    await tab('Publish to web').focus();
    await page.keyboard.press('ArrowRight');
    expect(await tab('Publish to web').getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('.modal-foot').getByRole('button', { name: 'Close' }).count()).toBe(0);
    // Escape calls it off, by its ID, and the dialog stays.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['cancel', asked.id]]);
    await expect.poll(banner).toContain('Canceling the publish…');
    expect(await page.locator('.modal-foot').getByRole('button', { name: 'Cancel publish' }).getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByRole('dialog', { name: 'Publish your website' }).isVisible()).toBe(true);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'cancelled', message: 'Publishing was canceled before the new version went live. The site at the host is unchanged.', warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('cancelled');
    expect(await outcome.innerText()).toContain('The site at the host is unchanged.');
    await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-outcome');
    expect(await banner()).toBe('');
    // Both tabs can be chosen again.
    expect(await tab('Export files').getAttribute('aria-disabled')).toBeNull();
  });

  it('shows the live address when it went live, to open or copy', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(`window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} }`);
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('live');
    expect(await outcome.innerText()).toContain('Your website is live on Netlify (Studio).');
    expect(await outcome.getByTestId('publish-receipt-url').innerText()).toBe(RECEIPT.url);
    // The result is the receipt shown: the target's own copy of it is not drawn twice.
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Last published');
    expect(await page.getByTestId('publish-receipt').count()).toBe(1);
    await outcome.getByRole('button', { name: 'Open live site' }).click();
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['open', RECEIPT.url]]);
    await outcome.getByRole('button', { name: 'Copy address' }).click();
    await expect.poll(() => page.evaluate('window.__copied')).toBe(RECEIPT.url);
    expect(await outcome.innerText()).toContain('Copied to the clipboard.');
  });

  it('sets up the author’s own web server, accepts its host key, and replaces an old site there with a backup (#2659)', async () => {
    const key = 'SHA256:' + 'h'.repeat(43);
    // Test and connect (#3161): the server's host key is asked about first, and a wrong password is said at the sign-in fields.
    await open({
      setup: `window.__binding = null; window.__setAnswer = (r) => !r.trustedFingerprint ? { ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 is new to SiteOrigin Studio.', identity: { kind: 'host-key', fingerprint: '${key}', changed: false } } : r.password === 'wrong' ? { ok: false, code: 'auth-rejected', message: 'The server at ftp.example.com:22 refused the username, password or key.' } : null;`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    // FTPS first, as most cPanel hosting uses it; SFTP chosen here.
    expect(await panel.getByRole('radio', { name: 'FTPS' }).getAttribute('aria-checked')).toBe('true');
    await panel.getByRole('radio', { name: 'SFTP' }).click();
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    // No folder is assumed: one is chosen or typed before the server is used.
    expect(await panel.getByLabel('Folder', { exact: true }).inputValue()).toBe('');
    await panel.getByLabel('Website address').fill('https://books.co.za/');
    expect(await panel.getByRole('button', { name: 'Use this server' }).count()).toBe(0);
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('Choose the folder the website goes in.');
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(0);
    await panel.getByLabel('Folder', { exact: true }).fill('public_html');
    // While it signs in, the button says so.
    await page.evaluate('window.__setHold = true');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => panel.locator('button[type="submit"]').innerText()).toContain('Testing…');
    // One spinner while it runs, the button's, as each host's Test and connect has it (#3429): the line beside it says
    // what is being done, in words.
    expect(await panel.locator('button[type="submit"] .spinner').count()).toBe(1);
    expect(await panel.locator('.web-server-status .spinner').count()).toBe(0);
    expect(await panel.locator('.web-server-status').innerText()).toBe('Signing in and checking the folder…');
    await page.evaluate('window.__setHold = false; window.__settleSet()');
    // The host key is new: asked about under the button, and nothing is saved until the author trusts it.
    const trust = panel.getByTestId('web-server-trust');
    await expect.poll(() => trust.count()).toBe(1);
    expect(await trust.getByTestId('web-server-fingerprint').innerText()).toBe(key);
    expect(await page.evaluate('window.__binding')).toBeNull();
    expect(await panel.locator('button[type="submit"]').innerText()).toContain('Test and connect');
    // The question is the server's: it stays while the password is changed, and trusting signs in with what is typed.
    await panel.locator('input[type="password"]').fill('wrong');
    expect(await trust.count()).toBe(1);
    await trust.getByRole('button', { name: 'Trust this server' }).click();
    // A refused password is said at the sign-in fields, which are marked, and nothing is saved.
    await expect.poll(() => panel.getByTestId('web-server-refused').innerText()).toContain('refused this user name or password');
    expect(await panel.locator('input[type="password"]').getAttribute('aria-invalid')).toBe('true');
    expect(await page.evaluate('window.__binding')).toBeNull();
    // The identity accepted is kept: the right password connects without asking again.
    await panel.locator('input[type="password"]').fill('s3cret-password');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za on Web server');
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").map((c) => c[1])')).toEqual([
      {
        mode: 'static',
        protocol: 'sftp',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        password: 's3cret-password'
      },
      {
        mode: 'static',
        protocol: 'sftp',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        password: 'wrong',
        trustedFingerprint: key
      },
      {
        mode: 'static',
        protocol: 'sftp',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        password: 's3cret-password',
        trustedFingerprint: key
      }
    ]);
    // The website is built for where it is served: Site details › Public URL is set to the address, as an edit.
    expect(await page.evaluate('window.__applied.map((a) => a.operations)')).toEqual([
      [{ type: 'site.update', baseUrl: 'https://books.co.za' }]
    ]);
    // Saved: the form closes, and the password is not kept on screen.
    expect(await panel.locator('input[type="password"]').count()).toBe(0);
    expect(await page.locator('body').innerHTML()).not.toContain('s3cret-password');
    // The account in the head, where it uploads under it; the target's card says both in one line.
    expect(await panel.innerText()).toContain('Connected as books');
    expect(await panel.innerText()).toContain('SFTP to ftp.example.com, folder public_html');
    expect(await page.getByTestId('publish-target').innerText()).toContain('SFTP to ftp.example.com as books, folder public_html');
    // What Test and connect found the server can run (#3336): its host report, on the saved target's card, copied in
    // one click.
    const card = page.getByTestId('publish-target');
    const report = card.getByTestId('web-server-host-report');
    await report.getByRole('button', { name: 'Copy host report' }).click();
    await expect.poll(() => page.evaluate('window.__copied')).toBe('SiteOrigin Studio host report\nProtocol: SFTP\nFolder: public_html\n');
    await expect.poll(() => report.getByRole('status').innerText()).toBe('Copied.');
    expect(await report.getByRole('status').isVisible()).toBe(true);
    expect(await report.getByRole('button').innerText()).toBe('Copy host report for support');
    // Two copies at once: what the later one came to is said, whatever the earlier one comes to after it.
    await page.evaluate(
      'window.__writes = []; navigator.clipboard.writeText = () => new Promise((resolve, reject) => window.__writes.push({ resolve, reject }))'
    );
    await report.getByRole('button', { name: 'Copy host report' }).click();
    await report.getByRole('button', { name: 'Copy host report' }).click();
    await page.evaluate('window.__writes[1].resolve(); window.__writes[0].reject(new Error("denied"))');
    await expect.poll(() => report.getByRole('status').innerText()).toBe('Copied.');
    expect(await report.getByRole('textbox').count()).toBe(0);
    await page.evaluate('navigator.clipboard.writeText = async (text) => void (window.__copied = text)');
    // While another destination is being chosen, it is offered with the web server's own controls instead, once.
    await card.getByRole('button', { name: 'Change where it publishes' }).click();
    await expect.poll(() => report.count()).toBe(0);
    expect(await panel.getByTestId('web-server-host-report').count()).toBe(1);
    expect(await page.getByTestId('web-server-host-report').count()).toBe(1);
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => report.count()).toBe(1);
    // A clipboard that refuses: the report is shown to select and copy by hand, and said so.
    await page.evaluate("navigator.clipboard.writeText = async () => { throw new Error('denied') }");
    await report.getByRole('button', { name: 'Copy host report' }).click();
    await expect.poll(() => report.getByRole('status').innerText()).toBe('Couldn’t copy it. Select the report below and copy it instead.');
    expect(await report.getByRole('textbox', { name: 'Host report' }).inputValue()).toBe(
      'SiteOrigin Studio host report\nProtocol: SFTP\nFolder: public_html\n'
    );
    await page.evaluate('navigator.clipboard.writeText = async (text) => void (window.__copied = text)');

    // The server's host key changed since: the publish asks to accept it, by its fingerprint, before publishing again.
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const fingerprint = 'SHA256:' + 'k'.repeat(43);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 is new to SiteOrigin Studio.', identity: { kind: 'host-key', fingerprint: '${fingerprint}', changed: false }, warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('trust');
    expect(await outcome.getByTestId('publish-fingerprint').innerText()).toBe(`Host key fingerprint: ${fingerprint}`);
    await outcome.getByRole('button', { name: 'Trust this server and publish' }).click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "trust")')).toEqual([
      ['trust', 'hb_5e5e5e5e5e5e5e5e5e5e5e5e', fingerprint]
    ]);

    // An old site in the folder: tried in a subfolder first, which the form opens on to confirm.
    const existing = `{ ok: false, code: 'existing-site', message: 'The folder public_html on the server already holds a website (index.php, wp-config.php), which looks like a WordPress site, so nothing was uploaded.', found: ['index.php', 'wp-config.php'], warnings: [] }`;
    await page.evaluate(`window.__settlePublish(${existing})`);
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('existing-site');
    await outcome.getByRole('button', { name: 'Try it in a subfolder' }).click();
    await expect.poll(() => panel.getByLabel('Folder').inputValue()).toBe('public_html/new-site');
    expect(await panel.getByLabel('Website address').inputValue()).toBe('https://books.co.za/new-site');
    expect(await panel.getByTestId('web-server-note').innerText()).toContain('subfolder');
    // Saved as it is, the subfolder is made on the server if it isn't there; a folder typed elsewhere, or for another
    // account on the server, never is.
    await page.evaluate(
      `window.__setAnswer = (r) => ({ ok: false, code: 'not-found', message: 'The server has no folder ' + r.folder + ', or won’t list it.' })`
    );
    await panel.getByLabel('Folder', { exact: true }).fill('elsewhere/new-site');
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('The server has no folder elsewhere/new-site');
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/new-site');
    await panel.getByLabel('User name').fill('someone-else');
    // Another account has no saved password: one is asked for at its field before the server is.
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('Enter the password for this account.');
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(4);
    await panel.locator('input[type="password"]').fill('another-password');
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(5);
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('');
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(6);
    expect(
      await page.evaluate(
        'window.__calls.filter((c) => c[0] === "setWebServer").slice(3).map((c) => [c[1].username, c[1].folder, c[1].makeFolder])'
      )
    ).toEqual([
      ['books', 'elsewhere/new-site', undefined],
      ['someone-else', 'public_html/new-site', undefined],
      ['books', 'public_html/new-site', true]
    ]);
    await page.evaluate('window.__setAnswer = null');
    await panel.getByRole('button', { name: 'Cancel' }).click();
    // The subfolder was tried from behind Change (#2866): the target card holds Publish back, with Cancel in its place,
    // until the author is done choosing.
    expect(await publishButton().count()).toBe(0);
    await page.getByTestId('publish-target').getByRole('button', { name: 'Cancel' }).click();

    // Or replaced, backed up first.
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(3);
    await page.evaluate(`window.__settlePublish(${existing})`);
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('existing-site');
    await outcome.getByRole('button', { name: 'Back up and replace the site' }).click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(4);
    expect(await lastPublish()).toMatchObject({ bindingId: 'hb_5e5e5e5e5e5e5e5e5e5e5e5e', mode: 'static', replaceSite: true });
    const receipt = { ...RECEIPT, url: 'https://books.co.za/', kind: 'folder', deployId: 'ws_0123456789abcdef' };
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(receipt)}, receiptSaved: true, firstPublish: true, formTests: [], warnings: [], notes: [], backup: { path: '/data/web-server-backups/ftp.example.com-20261201-090000Z-abcdef', files: 2 } })`
    );
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('live');
    expect(await outcome.innerText()).toContain('Your website is live on Web server.');
    expect(await outcome.getByTestId('publish-backup').innerText()).toContain(
      'The 2 files it replaced were backed up first, to /data/web-server-backups/ftp.example.com-20261201-090000Z-abcdef.'
    );
    // No own-domain step: a web server has no domain screen, and its address is the one typed into its form (#3287).
    const next = page.getByTestId('publish-next');
    expect(await next.getByRole('listitem').allInnerTexts()).toEqual([expect.stringContaining('Check it on your phone')]);
    expect(await next.innerText()).not.toContain('own domain');
    expect(await next.getByRole('button', { name: 'Add a domain' }).count()).toBe(0);
  });

  it('offers to restart a Node.js app that still runs the release before, holding back the first publish’s steps until it answers as the new one (#3340)', async () => {
    const state = blank('https://books.co.za');
    state.site.deployTarget = 'node';
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt: null,
      server: {
        protocol: 'sftp',
        host: 'ftp.example.com',
        port: 22,
        username: 'books',
        folder: 'apps/books',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        trustedFingerprint: null
      },
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0' }
    };
    await open({
      state,
      setup: `window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }; window.__binding = ${JSON.stringify(app)};`
    });
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('books.co.za');
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const still =
      'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.';
    const receipt = {
      url: 'https://books.co.za/',
      revision: 3,
      publishedAt: '2026-12-04T10:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {}
    };
    const waiting = {
      ...receipt,
      smoke: {
        status: 'failed',
        checks: [{ kind: 'release', result: 'failed', path: '/', answer: 'the previous version' }],
        asks: { mount: '', page: '/' }
      }
    };
    await page.evaluate(
      `window.__settlePublish(${JSON.stringify({ ok: false, code: 'smoke-failed', message: still, receipt: waiting, receiptSaved: true, firstPublish: true, formTests: [], warnings: [], notes: [] })})`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('smoke-failed');
    expect(await outcome.getByTestId('publish-unverified').innerText()).toBe(still);
    // Not live for visitors yet: no steps to share it, and the restart is what to do next.
    expect(await page.getByTestId('publish-next').count()).toBe(0);
    const restart = outcome.getByRole('button', { name: 'Restart app and check again' });
    expect(await restart.getAttribute('class')).toContain('btn-primary');
    expect(await restart.getAttribute('aria-describedby')).toBe(await outcome.getByTestId('publish-unverified').getAttribute('id'));
    await restart.click();
    await expect.poll(() => page.evaluate('window.__restarts?.length ?? 0')).toBe(1);
    const asked = await page.evaluate<{ bindingId: string; id: string }>('window.__restarts[0]');
    expect(asked).toEqual({ bindingId: app.id, id: expect.any(String) });
    // Nothing is published: the restart is its own run, in the publish's place, and says so.
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
    await expect.poll(() => page.getByTestId('publish-target-progress').innerText()).toContain('Restarting the app…');
    expect(await page.getByTestId('publish-target-progress').innerText()).toContain('Nothing is built or sent');
    // The server's identity changed since: trusting it restarts the app again, and never publishes the project.
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 shows another host key.', identity: { kind: 'host-key', fingerprint: 'SHA256:${'b'.repeat(43)}', changed: true }, warnings: [] })`
    );
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('trust');
    expect(await outcome.getByRole('button', { name: 'Don’t restart' }).count()).toBe(1);
    await outcome.getByRole('button', { name: 'Trust the new identity and restart the app' }).click();
    await expect.poll(() => page.evaluate('window.__restarts.length')).toBe(2);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "trust").length')).toBe(1);
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish(${JSON.stringify({
        ok: true,
        receipt: {
          ...receipt,
          smoke: {
            status: 'passed',
            checks: [
              { kind: 'release', result: 'passed', path: '/' },
              { kind: 'page', result: 'passed', path: '/' }
            ]
          }
        },
        receiptSaved: true,
        firstPublish: false,
        formTests: [],
        warnings: [],
        notes: []
      })})`
    );
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('live');
    expect(await outcome.getByRole('button', { name: 'Restart app and check again' }).count()).toBe(0);
    expect(await outcome.getByTestId('publish-unverified').count()).toBe(0);
    // The first publish's steps, held back until now, show once the app runs it.
    expect(await page.getByTestId('publish-next').innerText()).toContain('Check it on your phone');
  });

  it('restarts a Node.js app from its target, trusting a changed identity on the way, while a link to a draft stops publishing (#3340)', async () => {
    // Home links to a draft page: the website waits on it.
    const start = blank('https://books.co.za');
    start.site.deployTarget = 'node';
    const home = { kind: 'page' as const, id: start.site.homePageId };
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_plan', title: 'Internal bridge plan', route: '/bridge-plan/' },
      { type: 'page.update', pageId: 'pg_plan', draft: true },
      { type: 'node.insert', newNodeId: 'n_plan', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } }
    ]);
    const receipt = {
      url: 'https://books.co.za/',
      revision: 3,
      publishedAt: '2026-12-04T10:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {},
      smoke: {
        status: 'failed',
        checks: [{ kind: 'release', result: 'failed', path: '/', answer: 'the previous version' }],
        asks: { mount: '', page: '/' }
      }
    };
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt,
      server: {
        protocol: 'sftp',
        host: 'ftp.example.com',
        port: 22,
        username: 'books',
        folder: 'apps/books',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        trustedFingerprint: 'SHA256:' + 'a'.repeat(43)
      }
    };
    const still =
      'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.';
    await open({
      state,
      setup: `window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }; window.__binding = ${JSON.stringify(app)};`
    });
    await page.evaluate(
      `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: { state: 'live', by: 'host', host: 'Your web server', site: 'books.co.za', address: 'https://books.co.za/', hostTarget: { bindingId: '${app.id}', host: 'Your web server', site: 'books.co.za', provider: 'web-server', state: 'live', checkFailed: ${JSON.stringify(still)} } } } }))`
    );
    // The draft link stops publishing, not the restart: nothing of the project is sent.
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    const restart = page.getByTestId('publish-restart-app');
    await expect.poll(() => restart.count()).toBe(1);
    expect(await restart.getAttribute('aria-disabled')).toBeNull();
    await restart.click();
    await expect.poll(() => page.evaluate('window.__restarts?.length ?? 0')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 shows another host key.', identity: { kind: 'host-key', fingerprint: 'SHA256:${'b'.repeat(43)}', changed: true }, warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('trust');
    const trust = outcome.getByRole('button', { name: 'Trust the new identity and restart the app' });
    expect(await trust.getAttribute('aria-disabled')).toBeNull();
    await trust.click();
    await expect.poll(() => page.evaluate('window.__restarts.length')).toBe(2);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
  });

  it('browses the server’s folders from the account’s home, asks about its identity first, and saves the folder and the identity accepted (#2660)', async () => {
    const fingerprint = 'SHA256:' + 'c'.repeat(43);
    await open({
      setup: `window.__binding = null; window.__browseAnswer = (r) => !r.trustedFingerprint ? { ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:21 shows a certificate that does not verify.', identity: { kind: 'certificate', fingerprint: '${fingerprint}', changed: false, reason: 'SELF_SIGNED' } } : r.directory === '.' ? { ok: true, directory: '.', folders: ['mail', 'public_html', 'tmp'], truncated: false } : { ok: true, directory: r.directory, folders: r.directory === 'public_html' ? ['blog'] : [], truncated: false };`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    expect(await panel.innerText()).toContain('Your own web server');
    expect(await panel.innerText()).toContain('cPanel FTP account');
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    await panel.getByRole('button', { name: 'Browse…' }).click();
    const browser = panel.getByTestId('web-server-browser');
    // The first connection asks about the server's identity before signing in.
    await expect.poll(() => browser.getByTestId('web-server-trust').count()).toBe(1);
    expect(await browser.getByTestId('web-server-fingerprint').innerText()).toBe(fingerprint);
    expect(await browser.innerText()).toContain('Certificate fingerprint');
    await browser.getByRole('button', { name: 'Trust this server' }).click();
    // The account's home, with public_html suggested.
    await expect.poll(() => browser.getByTestId('web-server-folders').innerText()).toContain('public_html');
    expect(await browser.getByTestId('web-server-trail').innerText()).toBe('Home');
    expect(
      await browser
        .getByTestId('web-server-folders')
        .getByRole('button', { name: /public_html/ })
        .innerText()
    ).toContain('Suggested');
    expect(await browser.getByRole('button', { name: 'Up one folder' }).getAttribute('aria-disabled')).toBe('true');
    await browser
      .getByTestId('web-server-folders')
      .getByRole('button', { name: /public_html/ })
      .click();
    await expect.poll(() => browser.getByTestId('web-server-trail').innerText()).toBe('Home / public_html');
    expect(await browser.getByTestId('web-server-folders').innerText()).toContain('blog');
    // Into blog and back up again.
    await browser.getByRole('button', { name: /blog/ }).click();
    await expect.poll(() => browser.getByTestId('web-server-trail').innerText()).toBe('Home / public_html / blog');
    await browser.getByRole('button', { name: 'Up one folder' }).click();
    await expect.poll(() => browser.getByTestId('web-server-trail').innerText()).toBe('Home / public_html');
    await browser.getByRole('button', { name: 'Use public_html' }).click();
    const folder = panel.getByLabel('Folder', { exact: true });
    expect(await folder.inputValue()).toBe('public_html');
    expect(await panel.getByTestId('web-server-browser').count()).toBe(0);
    await folder.and(page.locator(':focus')).waitFor();
    const browses = await page.evaluate('window.__calls.filter((c) => c[0] === "browse").map((c) => c[1])');
    expect(browses).toEqual([
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        auth: 'password',
        password: 's3cret-password',
        directory: '.'
      },
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        auth: 'password',
        password: 's3cret-password',
        directory: '.',
        trustedFingerprint: fingerprint
      },
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        auth: 'password',
        password: 's3cret-password',
        directory: 'public_html',
        trustedFingerprint: fingerprint
      },
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        auth: 'password',
        password: 's3cret-password',
        directory: 'public_html/blog',
        trustedFingerprint: fingerprint
      },
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        auth: 'password',
        password: 's3cret-password',
        directory: 'public_html',
        trustedFingerprint: fingerprint
      }
    ]);
    await panel.getByLabel('Website address').fill('https://books.co.za/');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za on Web server');
    // Saved with the identity accepted while browsing, so the first publish doesn't ask again.
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").map((c) => c[1])')).toEqual([
      {
        mode: 'static',
        protocol: 'ftps',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        password: 's3cret-password',
        trustedFingerprint: fingerprint
      }
    ]);
  });

  it('offers to make a folder that isn’t on the server, for the account and folder it was said of alone (#3293)', async () => {
    await open({
      setup: `window.__binding = null; window.__setAnswer = (r) => r.makeFolder ? null : r.folder.startsWith('nowhere/') ? { ok: false, code: 'not-found', message: 'nowhere isn’t on the server, so ' + r.folder + ' can’t be made in it.' } : { ok: false, code: 'not-found', message: r.folder + ' isn’t on the server yet.', canMakeFolder: true };`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/ftps-test');
    await panel.getByLabel('Website address').fill('https://books.co.za/ftps-test');
    const offer = panel.getByTestId('web-server-make-folder');
    const connect = () => panel.getByRole('button', { name: 'Test and connect' }).click();
    await connect();
    await expect.poll(() => offer.count()).toBe(1);
    expect(await offer.innerText()).toContain('public_html/ftps-test isn’t on the server yet.');
    expect(await page.evaluate('window.__binding')).toBeNull();
    // Another folder or user name typed: the offer was never about it.
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/other');
    expect(await offer.count()).toBe(0);
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/ftps-test');
    await panel.getByLabel('User name').fill('someone-else');
    expect(await offer.count()).toBe(0);
    // Put back as it was, the server is asked again first.
    await panel.getByLabel('User name').fill('books');
    expect(await offer.count()).toBe(0);
    // One that can't be made is only said.
    await panel.getByLabel('User name').fill('books');
    await panel.getByLabel('Folder', { exact: true }).fill('nowhere/new');
    await connect();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('nowhere isn’t on the server');
    expect(await offer.count()).toBe(0);
    // Taken up: made, and saved.
    await panel.getByLabel('Folder', { exact: true }).fill('public_html/ftps-test');
    await connect();
    // The server shows another certificate as it is taken up: trusting it goes on to make the folder.
    const changed = 'SHA256:' + 'n'.repeat(43);
    await page.evaluate(
      `window.__setAnswer = (r) => r.trustedFingerprint ? null : { ok: false, code: 'untrusted-server', message: 'The server shows a certificate that does not verify.', identity: { kind: 'certificate', fingerprint: '${changed}', changed: true } }`
    );
    await offer.getByRole('button', { name: 'Make it and connect' }).click();
    await panel.getByRole('button', { name: 'Trust the new identity' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za/ftps-test on Web server');
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").map((c) => [c[1].folder, c[1].makeFolder])')).toEqual(
      [
        ['public_html/ftps-test', undefined],
        ['nowhere/new', undefined],
        ['public_html/ftps-test', undefined],
        ['public_html/ftps-test', true],
        ['public_html/ftps-test', true]
      ]
    );
  });

  it('sets up a Node.js app for a site with a server: its folder and address, never made, and no subfolder to try it in (#3339)', async () => {
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = null; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }; window.__setAnswer = (r) => r.folder === 'apps/gone' ? { ok: false, code: 'not-found', message: 'SiteOrigin Studio can’t open the app’s folder apps/gone with this connection.' } : null;`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    // What cPanel's Setup Node.js App must have first: the app and its Node.js (its startup file is in the step's values).
    expect(await panel.getByTestId('web-server-app-note').innerText()).toMatch(
      /Setup Node\.js App, with Node\.js \d+\.\d+\.\d+ or newer\./
    );
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    await panel.getByLabel('Website address').fill('https://books.co.za/');
    expect(await panel.getByLabel('Folder', { exact: true }).count()).toBe(0);
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect
      .poll(() => panel.getByRole('alert').innerText())
      .toContain('Enter the app’s folder, as cPanel’s Setup Node.js App shows its Application root.');
    // An app folder the connection can't open is said, and never offered to be made.
    await panel.getByLabel('App folder', { exact: true }).fill('apps/gone');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('can’t open the app’s folder apps/gone');
    expect(await panel.getByTestId('web-server-make-folder').count()).toBe(0);
    // Its browse lists the home's folders with none suggested: public_html is a static site's.
    await page.evaluate(
      "window.__browseAnswer = (r) => ({ ok: true, directory: r.directory, folders: ['apps', 'public_html'], truncated: false })"
    );
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await expect.poll(() => panel.getByTestId('web-server-folders').innerText()).toContain('apps');
    expect(await panel.getByTestId('web-server-browser').innerText()).not.toContain('Suggested');
    await panel.getByTestId('web-server-browser').getByRole('button', { name: 'Close', exact: true }).click();
    await panel.getByLabel('App folder', { exact: true }).fill('apps/books/');
    // The Setup Node.js App step (#3343), with this site's values as typed: an app at the root of its domain.
    const draft = panel.getByTestId('web-server-app-setup-draft');
    await expect.poll(() => fields(draft)).toEqual(ROOT_APP_FIELDS);
    await draft.getByRole('button', { name: 'Copy Application root' }).click();
    await expect.poll(() => page.evaluate('window.__copied')).toBe('apps/books');
    expect(await draft.getByRole('button', { name: 'Copy Application URL path' }).count()).toBe(0);
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za on Web server');
    // Saved where SiteOrigin Studio can't run commands: the card shows the step until the author says it is done, and Publish waits.
    const card = page.getByTestId('publish-target');
    const setup = card.getByTestId('web-server-app-setup');
    await expect.poll(() => fields(setup)).toEqual(ROOT_APP_FIELDS);
    expect(await card.innerText()).toContain('Set up its Node.js app in cPanel first, with the values below.');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    // Described by the step it waits for, and pressed anyway: nothing is published.
    const describedBy = (await publishButton().getAttribute('aria-describedby'))!.split(' ');
    expect(
      await page.evaluate<string>(`${JSON.stringify(describedBy)}.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')`)
    ).toContain('Set up the Node.js app in cPanel first.');
    await publishButton().dispatchEvent('click');
    // A word the main process refuses (the app changed since it was shown): said, and the step stays.
    await page.evaluate(
      "window.__confirmAnswer = { ok: false, code: 'not-bound', message: 'The web server’s Node.js app has changed since its values were shown. Check them, then confirm again.' }"
    );
    const confirm = setup.getByRole('button', { name: /^(?:I’ve set up the app|Saving…)$/ });
    await confirm.click();
    await expect.poll(() => setup.getByRole('alert').innerText()).toContain('has changed since its values were shown');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    // Kept, once it is saved: held meanwhile, as the target is while it changes.
    await page.evaluate('window.__confirmAnswer = undefined; window.__confirmHold = true');
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => confirm.innerText()).toContain('Saving…');
    await confirm.dispatchEvent('click');
    await page.evaluate('window.__confirmHold = false; window.__settleConfirm()');
    await expect.poll(() => card.getByTestId('web-server-app-setup').count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // Two words asked for, one at a time: the refused one, then the one kept.
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "confirmApp").map((c) => [c[1], JSON.parse(c[2])])')).toEqual(
      Array(2).fill([
        'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
        ['ftps', 'ftp.example.com', 21, 'books', null, 'apps/books', 'https://books.co.za', 'apps/books', 'app.cjs', '22.17.0']
      ])
    );
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe(null);
    // The button that said it is gone: focus goes on to Publish.
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("publish-go")')).toBe(true);
    // The values stay at hand, folded.
    expect(await card.getByTestId('web-server-app-values').getAttribute('open')).toBe(null);
    const sent = {
      mode: 'full',
      protocol: 'ftps',
      host: 'ftp.example.com',
      username: 'books',
      publicUrl: 'https://books.co.za',
      auth: 'password',
      password: 's3cret-password'
    };
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").map((c) => c[1])')).toEqual([
      { ...sent, folder: 'apps/gone', appRoot: 'apps/gone' },
      { ...sent, folder: 'apps/books/', appRoot: 'apps/books' }
    ]);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "browse").map((c) => c[1].mode)')).toEqual(['full']);
    expect(await panel.innerText()).toContain('Connected as books');
    expect(await panel.innerText()).toContain('FTPS to ftp.example.com, Node.js app in apps/books');
  });

  it('opens the Node.js app’s own form when the site gets a server, from the static site’s server and sign-in, and offers no subfolder for an app (#3339)', async () => {
    const folder = {
      id: 'hb_5e5e5e5e5e5e5e5e5e5e5e5e',
      provider: 'web-server',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'folder',
      siteId: 'public_html',
      siteName: 'books.co.za',
      mode: 'static',
      receipt: null,
      replaces: null,
      server: {
        protocol: 'sftp',
        host: 'ftp.example.com',
        port: 22,
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        trustedFingerprint: 'SHA256:' + 'k'.repeat(43)
      }
    };
    await open({
      setup: `window.__binding = null; window.__bind(${JSON.stringify(folder)}); window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }; window.__setAnswer = (r) => r.folder === 'apps/gone' ? { ok: false, code: 'not-found', message: 'SiteOrigin Studio can’t open the app’s folder apps/gone with this connection.', canMakeFolder: true } : null;`
    });
    const panel = page.getByTestId('web-server-host');
    await expect.poll(() => panel.innerText()).toContain('SFTP to ftp.example.com, folder public_html');
    await page.evaluate("window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: 'node' } })");
    // The app's own form: the static site's server and sign-in, and none of its folder or address.
    await expect.poll(() => panel.getByTestId('web-server-app-note').count()).toBe(1);
    expect(await panel.getByRole('radio', { name: 'SFTP' }).getAttribute('aria-checked')).toBe('true');
    expect(await panel.getByLabel('Server', { exact: true }).inputValue()).toBe('ftp.example.com');
    expect(await panel.getByLabel('User name').inputValue()).toBe('books');
    expect(await panel.getByLabel('App folder', { exact: true }).inputValue()).toBe('');
    // Its password is offered for the very same sign-in alone: not on another port.
    expect(await panel.locator('input[type="password"]').getAttribute('placeholder')).toBe('Saved: leave empty to keep it');
    await panel.getByLabel('Port').fill('2222');
    expect(await panel.locator('input[type="password"]').getAttribute('placeholder')).toBe('');
    await panel.getByLabel('Port').fill('');
    // Nor over FTPS at the same port.
    await panel.getByRole('radio', { name: 'FTPS' }).click();
    await panel.getByLabel('Port').fill('22');
    expect(await panel.locator('input[type="password"]').getAttribute('placeholder')).toBe('');
    await panel.getByRole('radio', { name: 'SFTP' }).click();
    await panel.getByLabel('Port').fill('');
    expect(await panel.locator('input[type="password"]').getAttribute('placeholder')).toBe('Saved: leave empty to keep it');
    await panel.getByLabel('Website address').fill('https://app.books.co.za/');
    // An app folder the connection can't open is never offered to be made, whatever the answer says.
    await panel.getByLabel('App folder', { exact: true }).fill('apps/gone');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => panel.getByRole('alert').innerText()).toContain('can’t open the app’s folder apps/gone');
    expect(await panel.getByTestId('web-server-make-folder').count()).toBe(0);
    // At the home folder, Browse never offers the home folder itself as the app's.
    await page.evaluate(
      "window.__browseAnswer = (r) => ({ ok: true, directory: r.directory, folders: ['apps', 'public_html'], truncated: false })"
    );
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await expect.poll(() => panel.getByTestId('web-server-folders').innerText()).toContain('apps');
    expect(await panel.getByRole('button', { name: 'Use the home folder' }).count()).toBe(0);
    await panel.getByTestId('web-server-browser').getByRole('button', { name: 'Close', exact: true }).click();
    await panel.getByLabel('App folder', { exact: true }).fill('apps/books');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to app.books.co.za on Web server');
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").map((c) => c[1])')).toEqual([
      {
        mode: 'full',
        protocol: 'sftp',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'apps/gone',
        appRoot: 'apps/gone',
        publicUrl: 'https://app.books.co.za',
        auth: 'password'
      },
      {
        mode: 'full',
        protocol: 'sftp',
        host: 'ftp.example.com',
        username: 'books',
        folder: 'apps/books',
        appRoot: 'apps/books',
        publicUrl: 'https://app.books.co.za',
        auth: 'password'
      }
    ]);
    // An app of the author's own there: replaced at the author's word, with no subfolder to try it in.
    await page.getByTestId('web-server-app-setup').getByRole('button', { name: 'I’ve set up the app' }).click();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe(null);
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      "window.__settlePublish({ ok: false, code: 'existing-site', message: 'The app’s folder apps/books on the server already holds an app of its own (package.json), so nothing was uploaded.', found: ['package.json'], warnings: [] })"
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('existing-site');
    expect(await outcome.getByRole('button', { name: 'Try it in a subfolder' }).count()).toBe(0);
    expect(await outcome.getByRole('button', { name: 'Back up and replace the site' }).getAttribute('class')).toContain('btn-primary');
    // Focus comes to the safe answer, so an Enter never replaces the app already there.
    await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Keep existing site');
  });

  it('gives the Setup Node.js App values for an app under a path that an FTP account limited to its folder reaches, and says why a server can’t run one (#3343)', async () => {
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = null; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } }; window.__setAnswer = (r) => r.username === 'nonode' ? { ok: false, code: 'unsupported-target', message: 'A site with a server can’t be published to this server: it has no Setup Node.js App (CloudLinux’s Node.js selector) to run a Node.js app.', hostReport: { status: 'unavailable', reason: 'no-selector', text: 'SiteOrigin Studio host report' } } : null;`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('shop@books.co.za');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    // The account sees the app's folder as its home: Browse offers it, once cPanel's name for it is given apart.
    await panel.locator('summary', { hasText: 'FTP account limited to the app’s folder?' }).click();
    await panel.getByLabel('Application root in cPanel').fill('apps/shop');
    await page.evaluate("window.__browseAnswer = (r) => ({ ok: true, directory: r.directory, folders: ['tmp'], truncated: false })");
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await panel.getByRole('button', { name: 'Use the home folder' }).click();
    expect(await panel.getByLabel('App folder', { exact: true }).inputValue()).toBe('.');
    // Focus goes to the folder chosen a frame later, which would take the typing meant for the next field if it came first.
    await expect.poll(() => panel.getByLabel('App folder', { exact: true }).and(page.locator(':focus')).count()).toBe(1);
    await panel.getByLabel('Website address').fill('https://books.co.za/shop/');
    const draft = panel.getByTestId('web-server-app-setup-draft');
    await expect
      .poll(() => fields(draft))
      .toEqual([
        ['Node.js version', '22.17.0 or newer'],
        ['Application mode', 'Production'],
        ['Application root', 'apps/shop'],
        ['Application URL', 'books.co.za'],
        ['Application URL path', 'shop'],
        ['Application startup file', 'app.cjs']
      ]);
    for (const [what, copied] of [
      ['Application URL path', 'shop'],
      ['Application startup file', 'app.cjs'],
      ['Node.js version', '22.17.0'],
      ['Application mode', 'Production']
    ]) {
      await draft.getByRole('button', { name: `Copy ${what}` }).click();
      await expect.poll(() => page.evaluate('window.__copied')).toBe(copied);
      await expect.poll(() => draft.getByRole('status').allInnerTexts()).toContain(`${what} copied.`);
    }
    // A copy that lands once the value has changed is not said to have copied the value now shown.
    await page.evaluate(
      'window.__writes = []; navigator.clipboard.writeText = () => new Promise((resolve) => window.__writes.push(resolve))'
    );
    await draft.getByRole('button', { name: 'Copy Application URL path' }).click();
    await expect.poll(() => page.evaluate('window.__writes.length')).toBe(1);
    await panel.getByLabel('Website address').fill('https://books.co.za/store/');
    await expect.poll(() => fields(draft)).toContainEqual(['Application URL path', 'store']);
    await page.evaluate('window.__writes[0]()');
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    expect(await draft.getByRole('status').allInnerTexts()).not.toContain('Application URL path copied.');
    // Two copies of the same value, answered out of order: the later one's answer is what is said.
    await page.evaluate(
      'window.__writes = []; navigator.clipboard.writeText = () => new Promise((resolve, reject) => window.__writes.push({ resolve, reject }))'
    );
    for (let i = 0; i < 2; i++) await draft.getByRole('button', { name: 'Copy Application root' }).click();
    await expect.poll(() => page.evaluate('window.__writes.length')).toBe(2);
    await page.evaluate('window.__writes[1].resolve()');
    await expect.poll(() => draft.getByRole('status').allInnerTexts()).toContain('Application root copied.');
    await page.evaluate("window.__writes[0].reject(new Error('late'))");
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    expect(await draft.getByRole('status').allInnerTexts()).toContain('Application root copied.');
    expect(await draft.getByRole('status').allInnerTexts()).not.toContain('Application root couldn’t be copied.');
    await page.evaluate('navigator.clipboard.writeText = async (text) => void (window.__copied = text)');
    await panel.getByLabel('Website address').fill('https://books.co.za/shop/');
    // A server found over SFTP to run no Node.js apps: said in plain words in place of the step, while the form names
    // that account, and nowhere else.
    await panel.getByRole('radio', { name: 'SFTP', exact: true }).click();
    await panel.getByLabel('User name').fill('nonode');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect
      .poll(() => panel.getByTestId('web-server-app-unavailable').innerText())
      .toMatch(/it has no Setup Node\.js App.*Test and connect checks it again\.$/);
    expect(await panel.getByRole('alert').allInnerTexts()).toEqual([expect.stringContaining('it has no Setup Node.js App')]);
    expect(await panel.getByTestId('web-server-app-setup-draft').count()).toBe(0);
    // The same account over FTPS is the same cPanel account; an SFTP service at another port may be another machine.
    await panel.getByRole('radio', { name: 'FTPS', exact: true }).click();
    expect(await panel.getByTestId('web-server-app-unavailable').count()).toBe(1);
    await panel.getByRole('radio', { name: 'SFTP', exact: true }).click();
    await panel.getByLabel('Port', { exact: true }).fill('2222');
    await expect.poll(() => panel.getByTestId('web-server-app-unavailable').count()).toBe(0);
    expect(await panel.getByTestId('web-server-app-setup-draft').count()).toBe(1);
    await panel.getByLabel('Port', { exact: true }).fill('');
    await expect.poll(() => panel.getByTestId('web-server-app-unavailable').count()).toBe(1);
    await panel.getByLabel('User name').fill('shop@books.co.za');
    await expect.poll(() => panel.getByTestId('web-server-app-setup-draft').count()).toBe(1);
    expect(await panel.innerText()).not.toContain('it has no Setup Node.js App');
    // Saved for that account where a test can't tell what it runs: still said, once the form is opened again.
    await panel.getByLabel('User name').fill('nonode');
    await page.evaluate('window.__setAnswer = null');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za/shop on Web server');
    // The web server's form again: from the card, unless the destinations are still open.
    const reopen = async () => {
      const where = page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true });
      if (await where.count()) await where.click();
      await panel.getByRole('button', { name: 'Change', exact: true }).click();
      // Change focuses Server a frame later, which would take the typing meant for the field filled next.
      await expect.poll(() => panel.getByLabel('Server', { exact: true }).and(page.locator(':focus')).count()).toBe(1);
    };
    await reopen();
    await expect
      .poll(() => panel.getByTestId('web-server-app-unavailable').innerText())
      .toMatch(/it has no Setup Node\.js App.*Save changes checks it again\.$/);
    // A test that finds Node.js apps running there, through SFTP at another port: said no more there, nor over FTPS,
    // which the latest test of that account answers for; at the first port, which may be another machine, still said.
    await page.evaluate("window.__hostReport = { status: 'available', reason: null, text: 'SiteOrigin Studio host report' }");
    await panel.getByLabel('Port', { exact: true }).fill('2222');
    await panel.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(3);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer")[2][1].port')).toBe(2222);
    await expect.poll(() => panel.innerText()).toContain('SFTP to ftp.example.com:2222, Node.js app in apps/shop');
    await reopen();
    await expect.poll(() => panel.getByTestId('web-server-app-setup-draft').count()).toBe(1);
    expect(await panel.getByTestId('web-server-app-unavailable').count()).toBe(0);
    await panel.getByRole('radio', { name: 'FTPS', exact: true }).click();
    await expect.poll(() => panel.getByLabel('Port', { exact: true }).inputValue()).not.toBe('22');
    expect(await panel.getByTestId('web-server-app-unavailable').count()).toBe(0);
    expect(await panel.getByTestId('web-server-app-setup-draft').count()).toBe(1);
    await panel.getByRole('radio', { name: 'SFTP', exact: true }).click();
    await panel.getByLabel('Port', { exact: true }).fill('22');
    await expect.poll(() => panel.getByTestId('web-server-app-unavailable').count()).toBe(1);
    expect(
      await page.evaluate(
        'window.__calls.filter((c) => c[0] === "setWebServer").map((c) => [c[1].protocol, c[1].username, c[1].folder, c[1].appRoot])'
      )
    ).toEqual([
      ['sftp', 'nonode', '.', 'apps/shop'],
      ['sftp', 'nonode', '.', 'apps/shop'],
      // The saved home folder, as the form shows it again.
      ['sftp', 'nonode', '.', 'apps/shop']
    ]);
  });

  it('opens the Setup Node.js App step again once no app answered after publishing, and says why a saved app’s server can’t run it (#3343)', async () => {
    const server = {
      protocol: 'ftps',
      host: 'ftp.example.com',
      port: 21,
      username: 'books',
      folder: 'apps/books',
      publicUrl: 'https://books.co.za',
      auth: 'password',
      trustedFingerprint: null
    };
    const smoke = {
      status: 'failed',
      checks: [
        { kind: 'page', result: 'failed', path: '/', answer: 'HTTP 503' },
        { kind: 'not-found', result: 'passed' }
      ]
    };
    const receipt = {
      url: 'https://books.co.za/',
      revision: 1,
      publishedAt: '2026-12-03T00:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {},
      smoke
    };
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      accountId: 'ftps://books@ftp.example.com:21',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt,
      replaces: null,
      server,
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: { confirmed: true }, nodeUnavailable: null }
    };
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = ${JSON.stringify(app)}; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } };`
    });
    const card = page.getByTestId('publish-target');
    const values = card.getByTestId('web-server-app-values');
    await expect.poll(() => values.getAttribute('open')).toBe('');
    expect(await values.innerText()).toContain('Check the Setup Node.js App step');
    expect(await values.innerText()).toContain('The last publish found no app answering at https://books.co.za.');
    expect(await fields(values)).toEqual(ROOT_APP_FIELDS);
    expect(await publishButton().getAttribute('aria-disabled')).toBe(null);
  });

  it('sets each Setup Node.js App hint right under its own value, well apart from the next row (#3515)', async () => {
    const server = {
      protocol: 'ftps',
      host: 'ftp.example.com',
      port: 21,
      username: 'books',
      folder: 'apps/books',
      publicUrl: 'https://books.co.za',
      auth: 'password',
      trustedFingerprint: null
    };
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      accountId: 'ftps://books@ftp.example.com:21',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt: null,
      replaces: null,
      server,
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: { confirmed: true }, nodeUnavailable: null }
    };
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = ${JSON.stringify(app)}; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } };`
    });
    const values = page.getByTestId('publish-target').getByTestId('web-server-app-values');
    await values.locator('summary').click();
    await expect.poll(() => values.getAttribute('open')).toBe('');
    type Measured = {
      top: number;
      copyBottom: number | null;
      valueH: number;
      textH: number;
      valueBottom: number;
      hint: { top: number; bottom: number } | null;
    };
    const rows = await page.evaluate<
      Measured[]
    >(`[...document.querySelectorAll('[data-testid="publish-target"] [data-testid="web-server-app-field"]')].map((el) => {
      const box = (sel) => el.querySelector(sel)?.getBoundingClientRect() ?? null;
      const value = box('.web-server-app-value');
      const text = box('.web-server-app-value > code, .web-server-app-value > .faint');
      const hint = box('.web-server-app-hint');
      return { top: Math.min(box('dt').top, value.top), copyBottom: box('.copy-text')?.bottom ?? null, valueH: value.height, textH: text.height, valueBottom: value.bottom, hint: hint && { top: hint.top, bottom: hint.bottom } };
    })`);
    expect(rows.length).toBe(6);
    for (const [i, row] of rows.entries()) {
      // The Copy button adds no height to the value's line, and stays clear of its hint.
      expect(row.valueH).toBeLessThanOrEqual(row.textH + 1);
      if (row.copyBottom !== null && row.hint) expect(row.copyBottom).toBeLessThanOrEqual(row.hint.top);
      if (!row.hint || i === rows.length - 1) continue;
      const own = row.hint.top - row.valueBottom;
      const next = rows[i + 1].top - row.hint.bottom;
      expect(own).toBeLessThanOrEqual(3);
      expect(next).toBeGreaterThanOrEqual(own + 10);
    }
  });

  it('publishes nothing on trusting a changed identity of a server whose Node.js app the author set up: the step is asked for again (#3343)', async () => {
    const was = 'SHA256:' + 'k'.repeat(43);
    const next = 'SHA256:' + 'n'.repeat(43);
    const server = {
      protocol: 'sftp',
      host: 'ftp.example.com',
      port: 22,
      username: 'books',
      folder: 'apps/books',
      publicUrl: 'https://books.co.za',
      auth: 'password',
      trustedFingerprint: was
    };
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt: null,
      replaces: null,
      server,
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: { confirmed: true }, nodeUnavailable: null }
    };
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = ${JSON.stringify(app)}; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } };`
    });
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 shows another host key.', identity: { kind: 'host-key', fingerprint: '${next}', changed: true }, warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('trust');
    await outcome.getByRole('button', { name: 'Trust the new identity and publish' }).click();
    // Trusted, and then the step, not a publish the main process would refuse.
    await expect.poll(() => page.getByTestId('publish-target').getByTestId('web-server-app-setup').count()).toBe(1);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "trust")')).toEqual([['trust', app.id, next]]);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
  });

  it('says why a saved Node.js app’s server can’t run it, and publishes nothing there (#3343)', async () => {
    const server = {
      protocol: 'sftp',
      host: 'ftp.example.com',
      port: 22,
      username: 'books',
      folder: 'apps/books',
      publicUrl: 'https://books.co.za',
      auth: 'password',
      trustedFingerprint: 'SHA256:' + 'k'.repeat(43)
    };
    const app = {
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      connectionId: 'hc_5a5a5a5a5a5a5a5a5a5a5a5a',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt: null,
      replaces: null,
      server,
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.17.0', manualSetup: null, nodeUnavailable: 'selector-off' }
    };
    const state = blank();
    state.site.deployTarget = 'node';
    await open({
      state,
      setup: `window.__binding = ${JSON.stringify(app)}; window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: false, domains: false } };`
    });
    const card = page.getByTestId('publish-target');
    await expect
      .poll(() => card.getByTestId('web-server-app-unavailable').innerText())
      .toContain('your host has turned Node.js apps off there');
    expect(await card.innerText()).toContain('This server runs no Node.js apps, so the site with a server can’t be published there.');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    expect(await card.getByTestId('web-server-app-setup').count()).toBe(0);
  });

  it('drops a browse’s answer once the server it was asked of changed, and sends no identity accepted for another server (#2660)', async () => {
    const fingerprint = 'SHA256:' + 'd'.repeat(43);
    await open({
      setup: `window.__binding = null; window.__browseAnswer = (r) => ({ ok: true, directory: r.directory, folders: ['public_html'], truncated: false });`
    });
    await chooseDestination(page, 'Web server');
    const panel = page.getByTestId('web-server-host');
    await panel.getByLabel('Server', { exact: true }).fill('ftp.example.com');
    await panel.getByLabel('User name').fill('books');
    await panel.locator('input[type="password"]').fill('s3cret-password');
    await page.evaluate('window.__browseHold = true');
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "browse").length')).toBe(1);
    // Another port while the answer is on its way: the answer is of the server before, and is never shown.
    await panel.getByLabel('Port').fill('2121');
    expect(await panel.getByTestId('web-server-browser').count()).toBe(0);
    await page.evaluate('window.__settleBrowse()');
    // The answer has reached the editor, and React has had frames to show it, were it shown.
    await expect.poll(() => page.evaluate('window.__browsesAnswered')).toBe(1);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    expect(await panel.getByTestId('web-server-browser').count()).toBe(0);
    expect(await panel.innerText()).not.toContain('Suggested');

    // An identity accepted on one port is not sent for another.
    await page.evaluate(
      `window.__browseHold = false; window.__browseAnswer = (r) => !r.trustedFingerprint ? { ok: false, code: 'untrusted-server', message: 'New to SiteOrigin Studio.', identity: { kind: 'certificate', fingerprint: '${fingerprint}', changed: false } } : { ok: true, directory: r.directory, folders: [], truncated: false };`
    );
    await panel.getByRole('button', { name: 'Browse…' }).click();
    await panel.getByTestId('web-server-browser').getByRole('button', { name: 'Trust this server' }).click();
    await expect.poll(() => panel.getByTestId('web-server-browser').innerText()).toContain('No folders here.');
    await panel.getByLabel('Port').fill('21');
    await panel.getByLabel('Folder', { exact: true }).fill('public_html');
    await panel.getByLabel('Website address').fill('https://books.co.za/');
    await panel.getByRole('button', { name: 'Test and connect' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "setWebServer").length')).toBe(1);
    expect(await page.evaluate('window.__calls.find((c) => c[0] === "setWebServer")[1]')).not.toHaveProperty('trustedFingerprint');
  });

  it('publishes nothing when the author says Don’t publish while the server’s identity is being kept (#2659)', async () => {
    const binding = {
      id: 'hb_5e5e5e5e5e5e5e5e5e5e5e5e',
      provider: 'web-server',
      connectionId: 'hc_5e5e5e5e5e5e5e5e5e5e5e5e',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'folder',
      siteId: 'public_html',
      siteName: 'books.co.za',
      mode: 'static',
      receipt: null,
      replaces: null,
      server: {
        protocol: 'sftp',
        host: 'ftp.example.com',
        port: 22,
        username: 'books',
        folder: 'public_html',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        trustedFingerprint: null
      }
    };
    await open({ setup: `window.__binding = ${JSON.stringify(binding)}; window.__trustHold = true;` });
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to books.co.za on Web server');
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const fingerprint = 'SHA256:' + 'k'.repeat(43);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'untrusted-server', message: 'The server at ftp.example.com:22 is new to SiteOrigin Studio.', identity: { kind: 'host-key', fingerprint: '${fingerprint}', changed: false }, warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('trust');
    // Focus comes to the safe answer: trusting a server is never what Enter does.
    await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Don’t publish');
    // The fingerprint is part of what the button is described by.
    const describedBy = (await outcome
      .getByRole('button', { name: 'Trust this server and publish' })
      .getAttribute('aria-describedby'))!.split(' ');
    expect(
      await page.evaluate(`${JSON.stringify(describedBy)}.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')`)
    ).toContain(fingerprint);
    await outcome.getByRole('button', { name: 'Trust this server and publish' }).click();
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "trust").length')).toBe(1);
    await outcome.getByRole('button', { name: 'Don’t publish' }).click();
    await page.evaluate('window.__settleTrust()');
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)))');
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
  });

  const live = (extra: object) =>
    JSON.stringify({
      ok: true,
      receipt: RECEIPT,
      receiptSaved: true,
      firstPublish: false,
      formTests: [],
      warnings: [],
      notes: [],
      ...extra
    });
  const settle = async (result: string) => {
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBeGreaterThan(0);
    await page.evaluate(`window.__settlePublish(${result})`);
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
  };

  it('leads each fixable note of a receipt to its setting, keeping the receipt for the next opening (#2664)', async () => {
    const notes = [
      { message: 'No public site URL is set.', destination: { kind: 'site', field: 'baseUrl' } },
      { message: 'The not-found page uses relative addresses.', destination: { kind: 'site', field: 'notFound' } },
      { message: 'One image has not been chosen yet and shows a placeholder.' }
    ];
    await open({ state: unset(), setup: `${STEPS} window.__liveAnswer = { ok: true, url: null };` });
    expect(await page.evaluate('window.__online()')).toBe(false);
    await publishWhenReady();
    await page.getByTestId('publish-ask-url').getByRole('button', { name: 'Publish without it' }).click();
    await expect.poll(publishes).toBe(1);
    expect(await builtWith()).toEqual([null]);
    await page.evaluate(`window.__settlePublish(${live({ notes, warnings: notes.map((n) => n.message) })})`);
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
    expect(await page.evaluate('window.__online()'), 'a host publish ticks the Get started step').toBe(true);
    // Folded under the receipt, counted on its fold.
    expect(await unfold('3 notes about this publish')).toBe(true);
    const said = page.getByTestId('publish-notes');
    expect(await said.locator('.export-note-line').count()).toBe(3);
    expect(await said.getByRole('button').allInnerTexts()).toEqual(['Go to Public URL', 'Go to Not-found page']);
    // Not a first publish: no next steps.
    expect(await page.getByTestId('publish-next').count()).toBe(0);
    await said.getByRole('button', { name: 'Go to Public URL' }).click();
    await expect.poll(() => page.evaluate('window.__modal')).toBeNull();
    await page.evaluate('window.__reopen()');
    await expect.poll(() => page.getByTestId('publish-notes').locator('.export-note-line').count()).toBe(3);
    // Kept for that one opening: closed any other way, the dialog opens without it.
    await page.evaluate('window.__reopen()');
    await page.getByTestId('publish-target').waitFor();
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
  });

  /** Settled as a first publish, its target holding the receipt the panel reads back, as the app keeps it. */
  const settleFirst = async (extra: object) => {
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBeGreaterThan(0);
    await page.evaluate(`window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} }`);
    await page.evaluate(`window.__settlePublish(${live({ firstPublish: true, ...extra })})`);
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
  };
  const CONTACT = { form: 'contact', title: 'Contact', url: 'https://test-studio.netlify.app/contact/' };
  /** The summary focused, by its text, inside Use your own domain: null for focus anywhere else. */
  const focusedSummary = () =>
    page.evaluate(
      'document.activeElement?.matches("[data-testid=publish-domains] .publish-domains-fold > summary") ? document.activeElement.textContent : null'
    );

  it('lists what to do after a first publish as short steps, each with one button the receipt doesn’t have (#2664, #3526)', async () => {
    await open({ setup: 'window.__domainsOn = true;' });
    await settleFirst({ formTests: [{ page: 'Contact (/contact/)', form: 'contact' }], formPage: CONTACT });
    // Open under the receipt, whose own buttons open the live site and copy its address: no fold to open, and one heading (#3110).
    const receipt = page.getByTestId('publish-outcome').getByTestId('publish-receipt');
    expect(await receipt.getByRole('button', { name: 'Open live site' }).count()).toBe(1);
    expect(await receipt.getByRole('button', { name: 'Copy address' }).count()).toBe(1);
    expect(await page.getByTestId('publish-more').count()).toBe(0);
    const next = page.getByTestId('publish-next');
    expect(await next.isVisible()).toBe(true);
    expect(await page.getByTestId('publish-outcome').getByText('Next steps', { exact: true }).count()).toBe(1);
    // The domain step waits for Use your own domain, below, to have somewhere to add one.
    await expect.poll(() => next.getByRole('listitem').count()).toBe(3);
    const steps = next.getByRole('listitem');
    expect(await steps.allInnerTexts()).toEqual([
      'Check it on your phone\nShow QR code\nScan it to open the live site.',
      'Test your contact form\nOpen the Contact page\nSend one and check that it reaches you.',
      'Connect your own domain\nAdd a domain\nSo people find you at yourname.com, not Netlify’s address. If your domain shows another website now, add it here too. You’ll see what it needs, and when it works.'
    ]);
    // One button each, none of them the receipt's.
    for (let i = 0; i < 3; i++) expect(await steps.nth(i).getByRole('button').count()).toBe(1);
    expect(await next.getByRole('button', { name: /Copy address|Open live site/ }).count()).toBe(0);

    // The QR code of the live address, shown under its step and hidden again.
    const qr = next.getByRole('button', { name: 'Show QR code' });
    expect(await qr.getAttribute('aria-expanded')).toBe('false');
    expect(await next.getByTestId('publish-next-qr').count()).toBe(0);
    await qr.click();
    const hide = next.getByRole('button', { name: 'Hide QR code' });
    expect(await hide.getAttribute('aria-expanded')).toBe('true');
    const code = next.getByRole('img', { name: 'QR code for https://test-studio.netlify.app' });
    expect(await code.isVisible()).toBe(true);
    expect((await code.boundingBox())!.width).toBeGreaterThanOrEqual(140);
    // Dark on white, whatever the theme.
    expect(await code.locator('rect').getAttribute('fill')).toBe('#fff');
    expect(await code.locator('path').getAttribute('fill')).toBe('#000');
    expect((await code.locator('path').getAttribute('d'))!.length).toBeGreaterThan(100);
    expect(
      await page.evaluate(
        `document.getElementById(${JSON.stringify(await hide.getAttribute('aria-controls'))}) === document.querySelector('[data-testid="publish-next-qr"]').parentElement`
      )
    ).toBe(true);
    await hide.click();
    expect(await next.getByTestId('publish-next-qr').count()).toBe(0);

    // The form's page, opened on the live site.
    await next.getByRole('button', { name: 'Open the Contact page' }).click();
    await expect
      .poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "open").map((c) => c[1])'))
      .toEqual(['https://test-studio.netlify.app/contact/']);

    // Add a domain opens Use your own domain, below, at its field: the dialog stays.
    const domains = page.getByTestId('publish-domains');
    expect(await domains.locator('details').first().getAttribute('open')).toBeNull();
    await next.getByRole('button', { name: 'Add a domain' }).click();
    await expect.poll(() => domains.locator('details').first().getAttribute('open')).toBe('');
    // At its own summary, with the field to type the domain into open under it.
    await expect.poll(focusedSummary).toBe('Use your own domain');
    expect(await domains.getByPlaceholder('www.yourbusiness.com').isVisible()).toBe(true);
    expect(await page.evaluate('window.__modal')).not.toBeNull();
  });

  it('leads a first publish’s domain step to the host’s domain settings where they can’t be added here, and leaves out what isn’t there (#3526)', async () => {
    // A host whose domains aren't added from here: the fold says where, and the step opens it at its summary.
    await open();
    await settleFirst({});
    const next = page.getByTestId('publish-next');
    await expect.poll(() => next.getByRole('listitem').count()).toBe(2);
    expect(await next.innerText()).not.toContain('Test your');
    expect(await next.innerText()).toContain('If your domain shows another website now, Netlify’s domain settings say how to move it.');
    await next.getByRole('button', { name: 'Add a domain' }).click();
    const domains = page.getByTestId('publish-domains');
    await expect.poll(() => domains.getByRole('button', { name: /Open Netlify domain settings/ }).isVisible()).toBe(true);
    await expect.poll(focusedSummary).toBe('Use your own domain');
    expect(await domains.locator('details').first().getAttribute('open')).toBe('');

    // A signup form says so in its own words, and a failed check at the host waits for the site to answer.
    await page.context().close();
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBeGreaterThan(0);
    await page.evaluate(
      `window.__settlePublish(${JSON.stringify({ ok: false, code: 'smoke-failed', message: 'The live site answered HTTP 500 at /.', receipt: RECEIPT, receiptSaved: true, warnings: [], notes: [], firstPublish: true, formTests: [{ page: 'News (/news/)', form: 'signup' }], formPage: { form: 'signup', title: 'News', url: 'https://test-studio.netlify.app/news/' } })})`
    );
    await expect.poll(() => page.getByTestId('publish-next').count()).toBe(1);
    expect(await page.getByTestId('publish-next-form').innerText()).toBe(
      'Test your signup form\nOpen the News page\nOnce the live site answers, sign up and check that it reaches you.'
    );
    await page.getByTestId('publish-next-form').getByRole('button', { name: 'Open the News page' }).click();
    await expect
      .poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "open").map((c) => c[1])'))
      .toEqual(['https://test-studio.netlify.app/news/']);

    // The notes stay folded under their own count, the steps open beside them (#3110).
    await page.context().close();
    await open();
    await settle(live({ firstPublish: true, notes: [{ message: 'One image has not been chosen yet and shows a placeholder.' }] }));
    expect(await page.getByTestId('publish-next').isVisible()).toBe(true);
    expect(await unfold('1 note about this publish')).toBe(true);

    // A contact form that can't send there (no service yet, or Netlify Forms on another host) is no test to send (#2657).
    await page.context().close();
    await open();
    await settle(live({ firstPublish: true, formTests: [], formPage: null }));
    expect(await page.getByTestId('publish-next').innerText()).not.toContain('Test your');
  });

  // The Public URL against the target's address (#2641).
  const SET = { operations: [{ type: 'site.update', baseUrl: LIVE }], opening: 'w1', label: 'Set the Public URL' };
  const unset = (baseUrl?: string) => {
    const state = blank();
    state.site.baseUrl = baseUrl;
    return state;
  };
  const applied = () => page.evaluate<unknown[]>('window.__applied');
  const publishes = () => page.evaluate<number>('window.__publishes.length');
  const builtWith = () => page.evaluate<Array<string | null>>('window.__builtWith');
  const publishWhenReady = async () => {
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await publishButton().click();
  };

  it.each([
    ['no Public URL', undefined],
    ['a placeholder one', 'https://example.com'],
    ['this computer’s own', 'https://localhost:4000']
  ])('sets the Public URL to the target’s address before the website is built, with %s (#2641)', async (_, baseUrl) => {
    await open({ state: unset(baseUrl) });
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(0);
    // Asked of the target shown, and no other.
    expect(await page.evaluate('window.__readFor')).toBe('hb_0123456789abcdef01234567');
    // Nothing changes until Publish is asked for.
    expect(await applied()).toEqual([]);
    expect(await page.getByTestId('publish-url-mismatch').count()).toBe(0);
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([SET]);
    expect(await builtWith()).toEqual([LIVE]);
    // Main is told which, to build with no other.
    expect(await lastPublish()).toMatchObject({ publicUrl: LIVE });
    await expect.poll(() => page.getByTestId('publish-url-set').innerText()).toContain(`Your website’s address is now ${LIVE}`);
  });

  it('asks for nothing to be built until the edit has landed, and nothing at all when it is refused (#2641)', async () => {
    await open({ state: unset(), setup: 'window.__applyHeld = true;' });
    await publishWhenReady();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    await page.evaluate('new Promise((r) => setTimeout(r, 100))');
    expect(await publishes()).toBe(0);
    await page.evaluate('window.__applyHeld = false; window.__releaseApply()');
    await expect.poll(publishes).toBe(1);

    await page.context().close();
    await open({ state: unset(), setup: 'window.__refuseApply = true;' });
    await publishWhenReady();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    await expect.poll(banner).toBe('');
    expect(await publishes()).toBe(0);
    expect(await page.getByTestId('publish-url-set').count()).toBe(0);
  });

  it('sets the Public URL before a full site is built too (#2641)', async () => {
    const state = unset();
    state.site.deployTarget = 'node';
    await open({ state, setup: "window.__binding = { ...window.__binding, mode: 'full' };" });
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await builtWith()).toEqual([LIVE]);
  });

  it('asks the host again as it publishes, so an address that changed since the dialog opened is the one set (#2641)', async () => {
    await open({ state: unset() });
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(0);
    await page.evaluate("window.__live = 'https://www.test-studio.org/'");
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await builtWith()).toEqual(['https://www.test-studio.org']);
  });

  it('shows a Public URL that isn’t the live address, and switches to it only when asked (#2641)', async () => {
    await open({ state: unset('https://old.test-studio.org/studio') });
    const note = page.getByTestId('publish-url-mismatch');
    await note.waitFor();
    // The saved address is named as an author reads it, without https:// (#2866).
    expect(await note.innerText()).toContain('are set to point to old.test-studio.org/studio');
    expect(await note.innerText()).toContain(LIVE);
    expect(await note.innerText()).toContain('/studio folder');
    expect(await applied()).toEqual([]);
    await note.getByRole('button', { name: /^Use / }).click();
    await expect.poll(() => note.count()).toBe(0);
    expect(await applied()).toEqual([SET]);
    expect(await page.getByTestId('publish-url-set').innerText()).toContain(LIVE);
    // Undone, the mismatch is said again.
    await page.evaluate(
      "window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, baseUrl: 'https://old.test-studio.org/studio' } })"
    );
    await expect.poll(() => note.count()).toBe(1);
    expect(await page.getByTestId('publish-url-set').count()).toBe(0);
  });

  it('never publishes a site built for a folder to a host that serves it from its root, nor offers to keep that Public URL (#2916)', async () => {
    await open({ state: unset('/handbook') });
    const note = page.getByTestId('publish-url-mismatch');
    await note.waitFor();
    expect(await note.innerText()).toContain('names only a folder');
    expect(await note.innerText()).toContain('not the /handbook folder it is built for');
    expect(await note.getByRole('button', { name: /^Keep / }).count()).toBe(0);
    // Shown and asked again: still nothing is published with it.
    await publishWhenReady();
    await publishWhenReady();
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(1);
    expect(await publishes()).toBe(0);
    expect(await applied()).toEqual([]);
    await note.getByRole('button', { name: /^Use / }).click();
    await expect.poll(() => note.count()).toBe(0);
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await builtWith()).toEqual([LIVE]);
  });

  it('says a Public URL is another address before publishing over it, when Publish is asked before the host answers (#2641)', async () => {
    const own = 'https://www.test-studio.org';
    await open({ state: unset(own), setup: 'window.__readHeld = true;' });
    await publishWhenReady();
    await expect.poll(banner).toContain('Preparing your website…');
    expect(await publishes()).toBe(0);
    await page.evaluate('window.__releaseReads()');
    const note = page.getByTestId('publish-url-mismatch');
    await note.waitFor();
    await expect.poll(banner).toBe('');
    expect(await publishes()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Use test-studio.netlify.app');
    // Said: the next publish goes with the author’s own.
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([]);
    expect(await builtWith()).toEqual([own]);
  });

  it('keeps the author’s own Public URL, publishing with it until either address changes (#2641)', async () => {
    const own = 'https://www.test-studio.org';
    await open({ state: unset(own) });
    const note = page.getByTestId('publish-url-mismatch');
    await note.getByRole('button', { name: /^Keep / }).click();
    const keptLine = page.getByTestId('publish-url-kept');
    await keptLine.waitFor();
    expect(await note.count()).toBe(0);
    expect(await page.evaluate('window.__local.filter((p) => "keptPublicUrl" in p)')).toEqual([
      { keptPublicUrl: { url: own, live: LIVE } }
    ]);
    // The choice is the project's, not this opening's.
    await page.evaluate('window.__reopen()');
    await keptLine.waitFor();
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([]);
    expect(await builtWith()).toEqual([own]);
    await page.evaluate("window.__settlePublish({ ok: false, code: 'failed', message: 'Not now.', warnings: [] })");
    // Another live address asks again.
    await page.evaluate("window.__live = 'https://moved.netlify.app/'");
    await page.evaluate('window.__reopen()');
    await note.waitFor();
    await note.getByRole('button', { name: /^Keep / }).click();
    await keptLine.getByRole('button', { name: 'Review it again' }).click();
    await note.waitFor();
    // Another Public URL asks again too.
    await note.getByRole('button', { name: /^Keep / }).click();
    await keptLine.waitFor();
    await page.evaluate(
      "window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, baseUrl: 'https://shop.test-studio.org' } })"
    );
    await note.waitFor();
    expect(await keptLine.count()).toBe(0);
  });

  it('holds the mismatch’s choices while another site is being chosen (#2641)', async () => {
    await open({ state: unset('https://www.test-studio.org') });
    const note = page.getByTestId('publish-url-mismatch');
    await note.waitFor();
    await changeTarget();
    await chooseNetlifySite('other-site');
    await expect.poll(() => note.getByRole('button', { name: /^Use / }).isDisabled()).toBe(true);
    await page.evaluate('window.__settleBind()');
  });

  it.each([
    [
      'the host can’t say it',
      "{ ok: false, code: 'failed', message: 'The host took too long.' }",
      'couldn’t read it from Netlify. The host took too long.'
    ],
    ['the host has none yet', '{ ok: true, url: null }', 'Netlify has no address for this site yet.'],
    ['the question is lost', "'reject'", 'couldn’t read it from Netlify.'],
    ['the answer is no address', '{ ok: true, url: 42 }', 'couldn’t read it from Netlify.']
  ])('asks for the address before building when %s (#2641)', async (_, answer, why) => {
    await open({ state: unset(), setup: `window.__liveAnswer = ${answer};` });
    await publishWhenReady();
    const asked = page.getByTestId('publish-ask-url');
    await asked.waitFor();
    expect(await asked.innerText()).toContain(why);
    expect(await publishes()).toBe(0);
    const field = asked.getByRole('textbox', { name: 'Public URL' });
    await expect.poll(() => page.evaluate('document.activeElement?.type')).toBe('url');
    for (const [typed, problem] of [
      ['', 'Enter the address visitors will use'],
      ['https://example.com', 'Enter the address visitors will use'],
      ['http://www.test-studio.org', 'https://']
    ]) {
      await field.fill(typed);
      await asked.getByRole('button', { name: 'Save and publish' }).click();
      await expect.poll(() => asked.getByRole('alert').innerText()).toContain(problem);
    }
    expect(await applied()).toEqual([]);
    await field.fill('https://www.test-studio.org/');
    await field.press('Enter');
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([{ ...SET, operations: [{ type: 'site.update', baseUrl: 'https://www.test-studio.org' }] }]);
    expect(await builtWith()).toEqual(['https://www.test-studio.org']);
    expect(await asked.count()).toBe(0);
  });

  it('publishes without a Public URL when the author says so, changing nothing (#2641)', async () => {
    await open({ state: unset(), setup: 'window.__liveAnswer = { ok: true, url: null };' });
    await publishWhenReady();
    await page.getByTestId('publish-ask-url').getByRole('button', { name: 'Publish without it' }).click();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([]);
    expect(await builtWith()).toEqual([null]);
    await page.evaluate("window.__settlePublish({ ok: false, code: 'failed', message: 'Not now.', warnings: [] })");
    // Said of that publish alone: with an address to read now, the next one sets it.
    await page.evaluate('window.__liveAnswer = undefined');
    await publishWhenReady();
    await expect.poll(publishes).toBe(2);
    expect(await builtWith()).toEqual([null, LIVE]);
  });

  it('forgets publishing without an address when that publish stops for something else (#2641)', async () => {
    // Deployment can't follow the pick here (the edit is refused), so the site stays a static one (#2798).
    await open({ state: unset(), setup: 'window.__liveAnswer = { ok: true, url: null }; window.__refuseApply = true;' });
    await publishWhenReady();
    const asked = page.getByTestId('publish-ask-url');
    await asked.waitFor();
    // An endpoint found as it starts stops that publish before anything is asked of the Public URL.
    const release = await page.evaluateHandle('window.__holdEdits()');
    await asked.getByRole('button', { name: 'Publish without it' }).click();
    await page.evaluate("window.__routes = ['/api/late']");
    await release.evaluate((r: () => void) => r());
    await expect.poll(() => page.getByTestId('publish-static-blocked').count()).toBe(1);
    await page.evaluate('window.__routes = []; window.dispatchEvent(new Event("focus"))');
    await publishWhenReady();
    await asked.waitFor();
    expect(await publishes()).toBe(0);
  });

  it('says a Public URL changed to another address while the publish was being prepared (#2641)', async () => {
    await open();
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(0);
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    const release = await page.evaluateHandle('window.__holdEdits()');
    await publishButton().click();
    await page.evaluate(
      "window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, baseUrl: 'https://elsewhere.test-studio.org' } })"
    );
    await release.evaluate((r: () => void) => r());
    await page.getByTestId('publish-url-mismatch').waitFor();
    await expect.poll(banner).toBe('');
    expect(await publishes()).toBe(0);
  });

  it('publishes nothing when another site is chosen while the typed address is being saved (#2641)', async () => {
    await open({ state: unset(), setup: 'window.__liveAnswer = { ok: true, url: null };' });
    await publishWhenReady();
    const asked = page.getByTestId('publish-ask-url');
    await asked.getByRole('textbox').fill('https://www.test-studio.org');
    await page.evaluate('window.__applyHeld = true');
    await asked.getByRole('button', { name: 'Save and publish' }).click();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    await changeTarget();
    await chooseNetlifySite('other-site');
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('other-site');
    await page.evaluate('window.__applyHeld = false; window.__releaseApply()');
    await expect.poll(() => page.evaluate('window.__getProject().site.baseUrl')).toBe('https://www.test-studio.org');
    await page.evaluate('new Promise((r) => setTimeout(r, 200))');
    expect(await publishes()).toBe(0);
  });

  it('does not count a lookup that gave no address as one the author saw (#2641)', async () => {
    const own = 'https://www.test-studio.org';
    await open({ state: unset(own), setup: "window.__liveAnswer = { ok: false, code: 'failed', message: 'The host took too long.' };" });
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(0);
    await page.evaluate('window.__liveAnswer = undefined');
    await publishWhenReady();
    await page.getByTestId('publish-url-mismatch').waitFor();
    await expect.poll(banner).toBe('');
    expect(await publishes()).toBe(0);
  });

  it('asks and sets nothing for a target the project no longer publishes to, leaving main to refuse (#2641)', async () => {
    await open({
      state: unset(),
      setup: "window.__liveAnswer = { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed.' };"
    });
    await publishWhenReady();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([]);
    expect(await page.getByTestId('publish-ask-url').count()).toBe(0);
    expect(await lastPublish()).toMatchObject({ bindingId: 'hb_0123456789abcdef01234567', publicUrl: '' });
  });

  it('sets nothing from the other way’s target when the way it goes out changes before the address is read (#2641)', async () => {
    await open({
      state: unset(),
      setup:
        "window.__other = { ...window.__binding, id: 'hb_ffffffffffffffffffffffff', siteId: 'site-2', siteName: 'other-site', mode: 'full' };"
    });
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    const release = await page.evaluateHandle('window.__holdEdits()');
    await publishButton().click();
    await page.evaluate("window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: 'node' } })");
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('other-site');
    await release.evaluate((r: () => void) => r());
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('unsupported-target');
    expect(await applied()).toEqual([]);
    expect(await publishes()).toBe(0);
  });

  it('forgets what it asked of one target once another has been shown (#2641)', async () => {
    await open({ state: unset(), setup: 'window.__liveAnswer = { ok: true, url: null };' });
    await publishWhenReady();
    const asked = page.getByTestId('publish-ask-url');
    await asked.waitFor();
    const way = (node: boolean) =>
      page.evaluate(
        `window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: ${node ? "'node'" : 'undefined'} } })`
      );
    await way(true);
    await expect.poll(() => asked.count()).toBe(0);
    await way(false);
    await page.getByTestId('publish-target').waitFor();
    expect(await asked.count()).toBe(0);
  });

  it('takes a placeholder out rather than build it into the website, when there is no address (#2641)', async () => {
    await open({ state: unset('https://example.com'), setup: 'window.__liveAnswer = { ok: true, url: null };' });
    await publishWhenReady();
    await page.getByTestId('publish-ask-url').getByRole('button', { name: 'Remove https://example.com and publish' }).click();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([{ ...SET, operations: [{ type: 'site.update', baseUrl: '' }] }]);
    expect(await builtWith()).toEqual([null]);
    expect(await lastPublish()).toMatchObject({ publicUrl: '' });
  });

  for (const [saved, stand, said] of [
    ['https://example.com', 'https://example.com', 'example.com is a placeholder address that is nobody’s website'],
    ['https://books.co.za', 'https://studio.test', 'studio.test is a placeholder address that is nobody’s website']
  ] as const)
    it(`sends a web server folder saved at ${stand} to Website address, offering nothing that can’t publish, with ${saved} as the Public URL (#4728)`, async () => {
      const folder = {
        id: 'hb_5e5e5e5e5e5e5e5e5e5e5e5e',
        connectionId: 'hc_5e5e5e5e5e5e5e5e5e5e5e5e',
        provider: 'web-server',
        accountId: 'sftp://books@ftp.example.com:22',
        kind: 'folder',
        siteId: 'public_html',
        siteName: stand.replace('https://', ''),
        mode: 'static',
        receipt: null,
        replaces: null,
        server: {
          protocol: 'sftp',
          host: 'ftp.example.com',
          port: 22,
          username: 'books',
          folder: 'public_html',
          publicUrl: stand,
          auth: 'password',
          trustedFingerprint: null
        }
      };
      await open({
        state: blank(saved),
        setup: `window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false } }; window.__binding = ${JSON.stringify(folder)}; window.__live = '${stand}';`
      });
      await publishWhenReady();
      const note = page.getByTestId('publish-change-address');
      await note.waitFor();
      expect(await note.innerText()).toContain(said);
      expect(await page.getByTestId('publish-ask-url').count()).toBe(0);
      expect(await note.getByRole('button').allInnerTexts()).toEqual(['Change Website address']);
      // Publish stopped here: focus goes to the one thing that gets past it.
      await expect
        .poll(() =>
          note
            .getByRole('button')
            .evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
        )
        .toBe(true);
      await note.getByRole('button', { name: 'Change Website address' }).click();
      const address = page.getByTestId('publish-host').getByLabel('Website address');
      await expect
        .poll(() =>
          address.evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
        )
        .toBe(true);
      expect(await address.inputValue()).toBe(stand);
      expect(await page.getByTestId('publish-host').getByRole('alert').innerText()).toContain(said);
      expect(await note.count()).toBe(0);
      expect(await applied()).toEqual([]);
      expect(await publishes()).toBe(0);
    });

  it('changes and publishes nothing when called off while the host is asked for the address (#2641)', async () => {
    await open({ state: unset() });
    await expect.poll(() => page.evaluate('window.__reads')).toBeGreaterThan(0);
    await page.evaluate('window.__readHeld = true');
    await publishWhenReady();
    await expect.poll(() => page.evaluate('(window.__readsHeld ?? []).length')).toBe(1);
    await page.keyboard.press('Escape');
    await page.evaluate('window.__releaseReads()');
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('cancelled');
    expect(await applied()).toEqual([]);
    expect(await publishes()).toBe(0);
  });

  it('asks rather than sets the Public URL in Content mode, and still publishes (#2641)', async () => {
    const state = unset();
    state.manifest.editingMode = 'content';
    await open({ state });
    await publishWhenReady();
    const asked = page.getByTestId('publish-ask-url');
    await asked.waitFor();
    expect(await asked.innerText()).toContain('Content mode is on');
    expect(await asked.getByRole('textbox').count()).toBe(0);
    await asked.getByRole('button', { name: 'Publish without it' }).click();
    await expect.poll(publishes).toBe(1);
    expect(await applied()).toEqual([]);
  });

  it('says the live site is already up to date when nothing was sent, and publishes anyway when asked (#2651)', async () => {
    await open({ setup: `window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} };` });
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect((await lastPublish()).force).toBeUndefined();
    await page.evaluate(
      `window.__settlePublish({ ok: true, upToDate: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('up-to-date');
    expect(await outcome.innerText()).toContain('The live site on Netlify (Studio) is already up to date.');
    expect(await outcome.getByTestId('publish-up-to-date').innerText()).toContain('Nothing was sent');
    expect(await outcome.getByTestId('publish-receipt-url').innerText()).toBe(RECEIPT.url);
    // The receipt it names is the target's own, drawn once.
    expect(await page.getByTestId('publish-receipt').count()).toBe(1);

    // Not while a publish runs.
    const anyway = outcome.getByRole('button', { name: 'Publish anyway' });
    expect(await anyway.getAttribute('aria-disabled')).toBeNull();
    await anyway.click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
    expect((await lastPublish()).force).toBe(true);
    const sent = { ...RECEIPT, deployId: 'dep-3', revision: 8 };
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(sent)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
    expect(await page.getByTestId('publish-outcome').innerText()).toContain('Your website is live on Netlify (Studio).');
  });

  it('publishes anyway only to the target said to be up to date, not one chosen elsewhere since (#2651)', async () => {
    await open({ setup: `window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} };` });
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    // Another site chosen for the project meanwhile, as the target read after the result finds it.
    await page.evaluate(
      `window.__binding = { ...window.__binding, id: 'hb_999999999999999999999999', siteId: 'other-site', siteName: 'Other', receipt: null }`
    );
    await page.evaluate(
      `window.__settlePublish({ ok: true, upToDate: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Other');
    // What was said of the target before is not said of this one, and offers nothing to publish anyway.
    expect(await page.getByTestId('publish-anyway').count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
  });

  it('shows the last receipt kept with the target when the dialog opens', async () => {
    await open({ setup: `window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} };` });
    const receipt = page.getByTestId('publish-target').getByTestId('publish-receipt');
    await expect.poll(() => receipt.count()).toBe(1);
    expect(await receipt.getByTestId('publish-receipt-url').innerText()).toBe(RECEIPT.url);
    await receipt.getByRole('button', { name: 'Open live site' }).click();
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['open', RECEIPT.url]]);
  });

  /** The business starter with a Lookbook page whose contact form sends to Netlify Forms (#2657). */
  const netlifyForm = () => {
    const state = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', route: '/lookbook/' }
    ]).state;
    const node = makeInstance(state.components[installComponent(state, 'contact.form')], { provider: 'netlify', formName: 'enquiries' });
    state.pages.pg_lookbook.nodes[node.id] = node;
    state.pages.pg_lookbook.rootIds.push(node.id);
    return state;
  };
  /**
   * Every form finding Before you publish holds, folded or not, each said once over its forms (#5946): what is wrong and
   * what to do, then each kind of form and where it is.
   */
  const formFindings = () => page.getByTestId('export-form-review').locator('.export-form-finding').allTextContents();
  const NETLIFY_ON_VERCEL =
    'Sends to Netlify Forms, which only takes messages for a site hosted on Netlify, so visitors’ messages won’t reach you on Vercel. Choose another form service in its settings.';

  it('warns of a Netlify form when the site publishes to another host, with the way to its form service (#2657)', async () => {
    await open({ state: netlifyForm(), setup: "window.__binding = { ...window.__binding, provider: 'vercel' };" });
    await expect.poll(formFindings).toEqual([`${NETLIFY_ON_VERCEL}Contact form “enquiries” on LookbookGo to form`]);
    // Named on Before you publish's one line, and listed with its way to the form once that is opened (#2736).
    expect(await page.locator('#publish-checks-line').innerText()).toMatch(/\bVisitors can’t send 1 form\./);
    // Under Before you publish, folded to its line until it is opened.
    await openChecks(page);
    const review = page.getByTestId('export-form-review');
    expect(await review.locator('.export-review-lede').innerText()).toBe(NETLIFY_ON_VERCEL);
    const group = review.getByTestId('export-form-group');
    expect(await group.locator('.export-form-kind').innerText()).toBe('Contact form “enquiries” on Lookbook');
    expect(
      await group
        .getByTestId('export-form-note')
        .getByRole('button', { name: 'Go to form, contact form “enquiries” on Lookbook', exact: true })
        .count()
    ).toBe(1);
    // Files exported go wherever the author puts them: the host's note is Publish to web's alone.
    await tab('Export files').click();
    await expect.poll(async () => (await formFindings()).filter((t) => t.includes('Netlify Forms'))).toEqual([]);
  });

  it('says nothing of a Netlify form when the site publishes to Netlify', async () => {
    await open({ state: netlifyForm() });
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
    expect((await formFindings()).filter((t) => t.includes('Netlify Forms'))).toEqual([]);
  });

  it('asks for a test inquiry from the pages of the forms that went live new or changed (#2657)', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [], firstPublish: false, formTests: [{ page: 'Home (/)', form: 'signup' }, { page: 'Contact (/contact/)', form: 'contact' }] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('live');
    // Each page's test called by its own form's kind (#3679).
    expect(await outcome.getByTestId('publish-form-test').innerText()).toBe(
      'Send a test inquiry from Contact (/contact/) and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
  });

  it('names the form’s page among a first publish’s next steps, and says it once (#2657)', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [], firstPublish: true, formTests: [{ page: 'Contact (/contact/)', form: 'contact' }], formPage: { form: 'contact', title: 'Contact', url: 'https://test-studio.netlify.app/contact/' } })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
    const next = page.getByTestId('publish-next');
    await expect.poll(() => next.innerText()).toContain('Test your contact form');
    expect(await next.getByRole('button', { name: 'Open the Contact page' }).count()).toBe(1);
    await next.getByRole('button', { name: 'Open the Contact page' }).click();
    await expect
      .poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "open").map((c) => c[1])'))
      .toEqual(['https://test-studio.netlify.app/contact/']);
    expect(await page.getByTestId('publish-form-test').count()).toBe(0);
  });

  it('asks for no test inquiry when no form changed', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [], firstPublish: false, formTests: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
    expect(await page.getByTestId('publish-form-test').count()).toBe(0);
  });

  it('keeps Cancel publish unavailable once the host has the new version, and ends as the publish does', async () => {
    await open({ setup: "window.__cancelAnswer = 'too-late';" });
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const asked = await lastPublish();
    const stop = page.locator('.modal-foot').getByRole('button', { name: 'Cancel publish' });
    await stop.click();
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['cancel', asked.id]]);
    // Too late to call it off: the button stays unavailable, and Escape asks nothing more.
    await expect.poll(() => stop.getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Escape');
    expect(await page.evaluate('window.__calls.length')).toBe(1);
    // The reply alone says it is being recorded, before its stage arrives.
    await expect.poll(banner).toContain('Recording the new version…');
    await page.evaluate(`window.__emit('hosting:progress', { id: ${JSON.stringify(asked.id)}, stage: 'finalize' })`);
    await expect.poll(banner).toContain('Recording the new version…');
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
  });

  it('calls off a publish when another project opens, and says nothing of it after', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const asked = await lastPublish();
    await page.evaluate(`window.__setOpening('w2')`);
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['cancel', asked.id]]);
    await expect.poll(banner).toBe('');
    // Its answer, when it comes, is for a project no longer open here.
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [] })`
    );
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)))');
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
  });

  it('says a publish failed, with what the host said', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'outcome-unknown', message: 'Publishing stopped during the upload, so the host may or may not have the new version.', warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('outcome-unknown');
    // Said at once, as an alert, and never as a status.
    await expect.poll(() => alerted()).toContain('may or may not have the new version');
    expect(await announced()).toBe('');
    expect(await outcome.innerText()).toContain('may or may not have the new version');
  });

  it('asks before replacing a live site changed at the host, and publishes over that deployment once the author confirms (#2656)', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const live = { deployId: 'dpl_rollback', deployedAt: '2026-11-21T08:05:00.000Z', url: 'https://test-studio.netlify.app/' };
    const message =
      'test-studio has changed at the host since this project last published it: it now serves a version at https://test-studio.netlify.app/, last deployed 2026-11-21 at 08:05 UTC, that wasn’t published from here, from another publish or a rollback at the host. Publishing will replace it.';
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'live-changed', message: ${JSON.stringify(message)}, siteName: 'test-studio', live: ${JSON.stringify(live)}, warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('replace');
    // A decision to make, said politely: it waits in the dialog for the author.
    await expect.poll(() => announced()).toBe(message);
    expect(await alerted()).toBe('');
    expect(await outcome.innerText()).toContain(message);
    // Focus comes to the safe answer, never to the one that replaces what visitors see.
    await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Keep live site');
    // What it serves can be opened first.
    await outcome.getByRole('button', { name: 'Open live site' }).click();
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['open', live.url]]);
    // Kept as it is: nothing more is asked.
    await outcome.getByRole('button', { name: 'Keep live site' }).click();
    await expect.poll(() => outcome.count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(1);

    // Asked again, and replaced: the publish names the one deployment the author agreed to replace.
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'live-changed', message: ${JSON.stringify(message)}, siteName: 'test-studio', live: ${JSON.stringify(live)}, warnings: [] })`
    );
    await page.getByTestId('publish-outcome').getByRole('button', { name: 'Replace live site' }).click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(3);
    expect(await lastPublish()).toMatchObject({ bindingId: 'hb_0123456789abcdef01234567', mode: 'static', replaceLive: 'dpl_rollback' });
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
  });

  it('checks what is live after an upload whose outcome was unknown, and says what it found (#2656)', async () => {
    await open();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'outcome-unknown', message: 'Publishing stopped during the upload, so the host may or may not have the new version.', warnings: [] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('outcome-unknown');
    // The host could not say: said, and Check what's live stays to try again.
    await page.evaluate(
      `window.__checkLive = { ok: false, code: 'failed', message: 'The host did not say what the site serves now, so nothing was changed. Try again.' }`
    );
    await outcome.getByRole('button', { name: 'Check what’s live' }).click();
    await expect.poll(() => page.getByTestId('publish-outcome').innerText()).toContain('did not say what the site serves now');
    // Something else is live: said, with the way to open it.
    await page.evaluate(
      `window.__checkLive = { ok: true, status: 'other', message: 'test-studio now serves a version that Netlify didn’t name as this publish.', live: { deployId: 'dpl_ci', deployedAt: null, url: 'https://test-studio.netlify.app/' }, binding: window.__binding }`
    );
    await page.getByTestId('publish-outcome').getByRole('button', { name: 'Check what’s live' }).click();
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('checked-other');
    await page.getByTestId('publish-outcome').getByRole('button', { name: 'Open live site' }).click();
    expect(await page.evaluate('window.__calls.at(-1)')).toEqual(['open', 'https://test-studio.netlify.app/']);
    // Checked again after a publish whose outcome was unknown, it went live after all.
    await page.evaluate(`window.__settlePublish = null`);
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'outcome-unknown', message: 'Publishing stopped during the upload, so the host may or may not have the new version.', warnings: [] })`
    );
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('outcome-unknown');
    await page.evaluate(
      `window.__checkLive = { ok: true, status: 'recorded', message: 'The publish went live on Netlify (Studio) after all. It is recorded as the last publish, so there is no need to publish again.', live: { deployId: 'dpl_2', deployedAt: null, url: ${JSON.stringify(RECEIPT.url)} }, binding: { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} } }`
    );
    await outcome.getByRole('button', { name: 'Check what’s live' }).click();
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('checked-recorded');
    expect((await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'checkLive')).toEqual([
      ['checkLive', 'hb_0123456789abcdef01234567'],
      ['checkLive', 'hb_0123456789abcdef01234567'],
      ['checkLive', 'hb_0123456789abcdef01234567']
    ]);
    expect(await page.getByTestId('publish-outcome').innerText()).toContain('no need to publish again');
  });

  it('says a publish that failed its check at the host went there, never that it is live, with its receipt and why', async () => {
    await open({ setup: STEPS });
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const message =
      'The new version is live at the host, but it does not answer as it should: /about/ answered HTTP 500 instead of the page. Check the site at the host, then publish again.';
    await page.evaluate(
      `window.__settlePublish({ ok: false, code: 'smoke-failed', message: ${JSON.stringify(message)}, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, firstPublish: false, warnings: [], notes: [], formTests: [{ page: 'Home (/)', form: 'signup' }, { page: 'Contact (/contact/)', form: 'contact' }] })`
    );
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('smoke-failed');
    // The forms' tests wait for the site to answer, each called by its own kind (#3679).
    expect(await outcome.getByTestId('publish-form-test').innerText()).toBe(
      'Once the live site answers, send a test inquiry from Contact (/contact/) and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
    // Why it failed its check is said at once, as an alert, not announced as a plain success.
    await expect.poll(() => alerted()).toContain('/about/ answered HTTP 500');
    expect(await announced()).toBe('');
    // Visitors didn't get the website as they should (#2815): it went to the host, and is not said to be live.
    expect(await outcome.innerText()).toContain('Published to Netlify (Studio), but a check found a problem.');
    expect(await outcome.innerText()).not.toContain('Your website is live');
    expect(await outcome.getByTestId('publish-receipt-url').innerText()).toBe(RECEIPT.url);
    expect(await outcome.getByTestId('publish-unverified').innerText()).toContain('/about/ answered HTTP 500');
    expect(await page.evaluate('window.__online()'), 'not seen to answer visitors, so not online').toBe(false);
  });

  it('holds Publish back while a link to a draft stops the website, saying why', async () => {
    const start = blank();
    const home = { kind: 'page' as const, id: start.site.homePageId };
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_plan', title: 'Internal bridge plan', route: '/bridge-plan/' },
      { type: 'page.update', pageId: 'pg_plan', draft: true },
      { type: 'node.insert', newNodeId: 'n_plan', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLabel', value: 'Bridge plan' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } }
    ] as EditOperation[]);
    const tasks = { schemaVersion: 1 as const, items: [{ id: 'task_aaaa', title: 'Ask Ana for the hall key', done: false }] };
    const line = () => expect.poll(() => page.locator('#publish-checks-line').innerText());
    await open({ developer: true, state: { ...start, tasks } });
    await line().toContain('Only optional checks remain: 1 open task');
    // A field's text that can't be saved, then a page being added, each said above and counted (#6842).
    const unsaved = page.getByTestId('export-blocked-unsaved');
    await page.evaluate(`window.__store.setState({ checkRefusal: 'What you typed in Number can’t be saved.' })`);
    await expect.poll(() => unsaved.innerText()).toContain('What you typed in Number can’t be saved.');
    await line().toMatch(/^Optional: 1 open task/);
    await page.evaluate('window.__store.setState({ checkRefusal: undefined })');
    await line().toMatch(/^Only optional checks remain: 1 open task/);
    await page.evaluate(`window.__unfinished('page-add', true)`);
    await line().toMatch(/^Optional: 1 open task/);
    await page.evaluate(`window.__unfinished('page-add', false)`);
    await line().toMatch(/^Only optional checks remain: 1 open task/);
    await page.context().close();
    await open({ developer: true, state: { ...state, tasks } });
    // The checks behind it give no all-clear (#6842).
    await line().toContain('Optional: 1 open task');
    await line().not.toContain('Only optional');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    expect((await publishButton().getAttribute('aria-describedby'))?.split(' ')).toContain('export-draft-links-summary');
    expect(await page.locator('#export-draft-links-summary').count()).toBe(1);
    await publishButton().click({ force: true });
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
  });

  const radio = (name: string) => page.getByTestId('publish-mode').getByRole('radio', { name });
  const full = () => {
    const start = blank();
    return { ...start, site: { ...start.site, deployTarget: 'node' as const } };
  };

  it('opens a full site on Publish to web, and publishes it as a full site to a target chosen for one (#2525)', async () => {
    await open({ state: full(), setup: "window.__binding = { ...window.__binding, mode: 'full' };" });
    expect(await tab('Publish to web').getAttribute('aria-selected')).toBe('true');
    expect(await radio('Site with server').getAttribute('aria-checked')).toBe('true');
    expect(await radio('Static site').getAttribute('aria-checked')).toBe('false');
    expect(await page.getByTestId('publish-mode').innerText()).toContain('runs live pages, API endpoints and server hooks on request');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const asked = await lastPublish();
    expect(asked.mode).toBe('full');
    expect(asked.bindingId).toBe('hb_0123456789abcdef01234567');
    // Once its check at the host begins, the host has it: it says so, and can no longer be called off.
    await page.evaluate(`window.__emit('hosting:progress', { id: ${JSON.stringify(asked.id)}, stage: 'smoke' })`);
    await expect.poll(banner).toContain('Checking the live website…');
    expect(await page.locator('.modal-foot').getByRole('button', { name: 'Cancel publish' }).getAttribute('aria-disabled')).toBe('true');
    const receipt = { ...RECEIPT, mode: 'full', smoke: { status: 'passed', checks: [] } };
    await page.evaluate(
      `window.__settlePublish({ ok: true, receipt: ${JSON.stringify(receipt)}, receiptSaved: true, warnings: [], notes: [] })`
    );
    await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
    // Export files still builds it as a Node.js server to run by hand.
    await tab('Export files').click();
    expect(await page.locator('.export-card:not(.secondary)').innerText()).toContain('Node.js server, ready to run');
  });

  it('names Site type as Deployment names it, with no link out of the dialog (#2896, #3517)', async () => {
    await open({ state: full(), setup: "window.__binding = { ...window.__binding, mode: 'full' };" });
    expect(await page.getByTestId('publish-mode').innerText()).toContain('Site type');
    expect(await page.getByTestId('publish-open-deployment').count()).toBe(0);
    expect(await page.getByTestId('publish-mode').locator('button.link-btn, a').count()).toBe(0);
  });

  describe('a static website’s public variables on this computer (#3041)', () => {
    const PUBLIC = "window.__publicEnv = [{ name: 'PUBLIC_MAP_KEY', local: true }, { name: 'PUBLIC_FEED_URL', local: false }];";
    const row = (name: string) => page.getByTestId('publish-env').locator(`[data-name="${name}"]`);

    it('says which .env on this computer gives a value, setting nothing from here, and asks before publishing without one', async () => {
      await open({ setup: PUBLIC });
      await expect.poll(() => row('PUBLIC_FEED_URL').getAttribute('data-place')).toBe('none');
      const section = page.getByTestId('publish-env');
      expect(await section.getAttribute('data-review')).toBe('local');
      expect(await section.getByRole('heading').innerText()).toBe('Public variables');
      expect(await row('PUBLIC_MAP_KEY').textContent()).toContain('Set on this computer');
      expect(await row('PUBLIC_FEED_URL').textContent()).toContain('No value on this computer');
      expect(await section.getByRole('button').count()).toBe(0);
      // Read for the project the dialog shows; the host is never asked for a static website's variables.
      expect(await page.evaluate('window.__publicEnvReads[0]')).toBe('w1');
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBe(0);
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      const question = page.getByRole('dialog', { name: 'PUBLIC_FEED_URL has no value on this computer' });
      await question.waitFor();
      expect(await question.innerText()).toContain('built in from .env on this computer');
      expect(await question.innerText()).toContain('Set it in Site settings › API endpoints, then publish.');
      await question.getByRole('button', { name: 'Review variables' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
      // Set meanwhile: read again as the publish starts, and nothing is asked.
      await page.evaluate('window.__publicEnv[1].local = true');
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect((await lastPublish()).mode).toBe('static');
      expect(await row('PUBLIC_FEED_URL').getAttribute('data-place')).toBe('local');
    });

    it('says why they couldn’t be read, offering no Publish anyway the build would refuse, and says where they are set with Developer mode off', async () => {
      await open({
        setup: `${PUBLIC} window.__publicEnvAnswer = { ok: false, message: '.env is too large to read here.' };`,
        developer: false
      });
      const problem = page.getByTestId('publish-env').getByRole('alert');
      await problem.waitFor();
      expect(await problem.innerText()).toContain('.env is too large to read here.');
      // API endpoints shows only with Developer mode on.
      expect(await page.getByTestId('publish-env').locator('.publish-env-intro').first().innerText()).toContain(
        'Site settings › API endpoints, with Developer mode on'
      );
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // The build reads .env again, and says why it can't if it still can't: nothing is asked first.
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await page.getByRole('dialog', { name: /public variables/ }).count()).toBe(0);
      // Read, with one missing: the question says where to set it.
      await page.context().close();
      await open({ setup: PUBLIC, developer: false });
      await expect.poll(() => row('PUBLIC_FEED_URL').getAttribute('data-place')).toBe('none');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      const question = page.getByRole('dialog', { name: 'PUBLIC_FEED_URL has no value on this computer' });
      await question.waitFor();
      expect(await question.innerText()).toContain('Set it in Site settings › API endpoints, with Developer mode on, then publish.');
    });

    it('opens from Publish changes at the first one with no value, and shows nothing for a site that has none', async () => {
      await open({ setup: PUBLIC, ask: { kind: 'export', focus: 'env' } });
      await expect
        .poll(() => page.evaluate(`document.activeElement?.closest('[data-testid="publish-env-row"]')?.dataset.name`))
        .toBe('PUBLIC_FEED_URL');
      await page.context().close();
      await open();
      await expect.poll(() => page.evaluate('window.__publicEnvReads?.length ?? 0')).toBeGreaterThan(0);
      expect(await page.getByTestId('publish-env').count()).toBe(0);
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    });
  });

  describe('a full site’s variables on its host (#2526)', () => {
    const ENV =
      "window.__binding = { ...window.__binding, mode: 'full' }; window.__env = [{ name: 'HOST_KEY', host: true, local: true }, { name: 'LOCAL_KEY', host: false, local: true }, { name: 'MISSING_A', host: false, local: false }, { name: 'MISSING_B', host: false, local: false }];";
    const row = (name: string) => page.getByTestId('publish-env').locator(`[data-name="${name}"]`);
    const place = (name: string) => row(name).getAttribute('data-place');
    const envCalls = () => page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'setEnv')");

    it('opens from Publish changes at the first variable the host lacks, once they are read (#2650)', async () => {
      await open({ state: full(), setup: ENV, ask: { kind: 'export', focus: 'env' } });
      await expect
        .poll(() => page.evaluate(`document.activeElement?.closest('[data-testid="publish-env-row"]')?.dataset.name`))
        .toBe('LOCAL_KEY');
    });

    it('offers to allow what a Cloudflare sign-in lacks to read a Worker’s variables, and reads them again once allowed (#2637)', async () => {
      const ID = 'hc_0f0123456789abcdef012345';
      const need = { feature: 'workers', permissions: ['Workers Scripts Write'], connectionId: ID };
      const said =
        'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to publish to Cloudflare Workers. Sign in again and allow Workers Scripts Write.';
      await open({
        state: full(),
        setup: `${ENV} window.__connected = ['cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__signIn = ['cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } }; window.__binding = { ...window.__binding, connectionId: '${ID}', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full' }; window.__envAnswer = { ok: false, code: 'permission-required', message: ${JSON.stringify(said)}, permission: ${JSON.stringify(need)} };`
      });
      const env = page.getByTestId('publish-env');
      await expect.poll(() => env.innerText()).toContain(said);
      const reads = () => page.evaluate<number>("window.__calls.filter((c) => c[0] === 'env').length");
      const before = await reads();
      await env.getByRole('button', { name: 'Allow Workers Scripts Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect((await page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'signIn')")).at(-1)).toEqual([
        'signIn',
        'cloudflare',
        { features: ['workers'], connectionId: ID }
      ]);
      await page.evaluate(
        `window.__envAnswer = null; window.__settleSignIn({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true, accounts: [{ id: '${ID}', name: 'Studio', method: 'oauth' }], browserSignIn: true, capabilities: { targets: window.__cfTargets } }, connectionId: '${ID}', accounts: [{ id: 'acc-a', name: 'Studio' }] })`
      );
      await expect.poll(() => place('HOST_KEY')).toBe('host');
      expect(await reads()).toBeGreaterThan(before);
      expect(await env.innerText()).not.toContain(said);
    });

    it('says where each variable is set, sets one typed or sent from .env only when asked, and never shows a value', async () => {
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('MISSING_B')).toBe('none');
      expect(await place('HOST_KEY')).toBe('host');
      expect(await place('LOCAL_KEY')).toBe('local');
      expect(await row('HOST_KEY').textContent()).toContain('Set on Netlify');
      expect(await row('LOCAL_KEY').textContent()).toContain('Not on Netlify yet and in .env');
      expect(await row('MISSING_A').textContent()).toContain('Not set anywhere');
      // Asked only which are set: nothing is sent to the host until the author says so.
      expect(await envCalls()).toEqual([]);
      expect(
        await row('MISSING_A')
          .getByRole('button', { name: /Send from \.env/ })
          .count()
      ).toBe(0);

      await row('MISSING_A').getByRole('button', { name: 'Set value MISSING_A' }).click();
      const field = row('MISSING_A').getByLabel('Value for MISSING_A on Netlify');
      expect(await field.getAttribute('type')).toBe('password');
      await field.fill('typed-secret-1');
      await page.evaluate('window.__setHold = true');
      await row('MISSING_A').getByRole('button', { name: 'Save on Netlify' }).click();
      // Masked and held while it is sent, and Publish waits for the host's answer.
      await expect.poll(() => field.getAttribute('readonly')).toBe('');
      expect(await field.getAttribute('type')).toBe('password');
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      // The dialog stays until the host answers.
      expect(await page.locator('.modal-foot').getByRole('button', { name: 'Close' }).isDisabled()).toBe(true);
      // Refused: said at the field, with the host's name, and what was typed is still there to send again, never shown.
      await page.evaluate(
        "const settle = window.__settleSet; window.__settleSet = undefined; settle({ ok: false, code: 'failed', message: 'The host couldn’t save MISSING_A just now. Try again.' })"
      );
      await expect
        .poll(() => row('MISSING_A').getByTestId('publish-env-failure').innerText())
        .toBe('Netlify couldn’t save MISSING_A just now.');
      expect(await field.getAttribute('aria-invalid')).toBe('true');
      expect(await field.inputValue()).toBe('typed-secret-1');
      expect(await field.getAttribute('type')).toBe('password');
      expect(await place('MISSING_A')).toBe('none');
      await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe(await field.getAttribute('id'));
      // Sent again as it is: once the host has it, the field goes, and the value with it.
      await row('MISSING_A').getByRole('button', { name: 'Save on Netlify' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSet')).toBe('function');
      await page.evaluate(
        "window.__env[2].host = true; window.__setHold = false; window.__settleSet({ ok: true, variable: { name: 'MISSING_A', host: true, local: false } })"
      );
      await expect.poll(() => place('MISSING_A')).toBe('host');
      expect(await field.count()).toBe(0);

      await row('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' }).click();
      await expect.poll(() => place('LOCAL_KEY')).toBe('host');
      expect(await envCalls()).toEqual([
        ['setEnv', { bindingId: 'hb_0123456789abcdef01234567', name: 'MISSING_A', source: 'entered', value: 'typed-secret-1' }],
        ['setEnv', { bindingId: 'hb_0123456789abcdef01234567', name: 'MISSING_A', source: 'entered', value: 'typed-secret-1' }],
        ['setEnv', { bindingId: 'hb_0123456789abcdef01234567', name: 'LOCAL_KEY', source: 'local' }]
      ]);
      expect(await page.getByTestId('publish-env-changed').innerText()).toBe(
        'MISSING_A and LOCAL_KEY were set on Netlify from this dialog, and stay as set.'
      );
      expect(await page.locator('body').innerText()).not.toContain('typed-secret-1');
    });

    it('asks before sending a .env value that looks like one for development, and sends it only when told to (#3203)', async () => {
      const CONFIRM = 'Cf'.repeat(21) + 'x';
      await open({ state: full(), setup: `${ENV} window.__devValue = { LOCAL_KEY: { warning: 'test-key', confirm: '${CONFIRM}' } };` });
      await expect.poll(() => place('LOCAL_KEY')).toBe('local');
      const send = () => row('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' });
      const question = page.getByRole('dialog', { name: 'LOCAL_KEY looks like a test key' });
      const field = row('LOCAL_KEY').getByLabel('Value for LOCAL_KEY on Netlify');

      // Enter a different value: nothing sent, and the row's field opens for one, empty and focused.
      await send().click();
      await question.waitFor();
      const said = await question.innerText();
      expect(said).toContain('may be meant for development, not the live site');
      expect(said).toContain('Payments and other calls the live site makes with a test key aren’t real');
      expect(said).not.toContain(CONFIRM);
      // Publish waits while the author is asked.
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      await question.getByRole('button', { name: 'Enter a different value' }).click();
      await expect.poll(() => question.count()).toBe(0);
      const fieldId = await field.getAttribute('id');
      await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe(fieldId);
      expect(await field.inputValue()).toBe('');
      expect(await place('LOCAL_KEY')).toBe('local');
      expect(await row('LOCAL_KEY').getByTestId('publish-env-failure').count()).toBe(0);
      expect(await page.getByTestId('publish-env-changed').count()).toBe(0);
      await row('LOCAL_KEY').getByRole('button', { name: 'Cancel' }).click();

      // Dismissed: nothing sent, and nothing opened.
      await send().click();
      await question.waitFor();
      await page.keyboard.press('Escape');
      await expect.poll(() => question.count()).toBe(0);
      expect(await field.count()).toBe(0);
      expect(await place('LOCAL_KEY')).toBe('local');
      expect(await page.getByRole('dialog', { name: 'Publish your website' }).count()).toBe(1);

      // Send anyway: sent again with the confirmation main gave, and set.
      await send().click();
      await question.waitFor();
      await question.getByRole('button', { name: 'Send anyway' }).click();
      await expect.poll(() => place('LOCAL_KEY')).toBe('host');
      const local = { bindingId: 'hb_0123456789abcdef01234567', name: 'LOCAL_KEY', source: 'local' };
      expect(await envCalls()).toEqual([
        ['setEnv', local],
        ['setEnv', local],
        ['setEnv', local],
        ['setEnv', { ...local, allow: CONFIRM }]
      ]);
      expect(await page.getByTestId('publish-env-changed').innerText()).toBe(
        'LOCAL_KEY was set on Netlify from this dialog, and stays as set.'
      );
      expect(await page.locator('body').innerText()).not.toContain(CONFIRM);
    });

    it('warns before publishing with a variable the host lacks, read again once the edits are saved, and goes ahead only when asked', async () => {
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('MISSING_A')).toBe('none');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // Set at the host meanwhile: the warning names only what it lacks as the publish starts.
      await page.evaluate('window.__env[1].host = true; window.__env[2].host = true');
      await publishButton().click();
      const question = page.getByRole('dialog', { name: 'MISSING_B isn’t set on Netlify' });
      await question.waitFor();
      expect(await place('MISSING_A')).toBe('host');
      expect(await place('LOCAL_KEY')).toBe('host');
      await question.getByRole('button', { name: 'Review variables' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await page.evaluate('window.__publishes.length')).toBe(0);

      await page.evaluate('window.__env[2].host = false');
      await publishButton().click();
      const both = page.getByRole('dialog', { name: '2 variables aren’t set on Netlify' });
      await both.waitFor();
      expect(await both.innerText()).toContain('MISSING_A, MISSING_B');
      await both.getByRole('button', { name: 'Publish anyway' }).click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect((await lastPublish()).mode).toBe('full');
    });

    it('says which variables it set once a publish fails or is canceled, which stay set', async () => {
      await open({
        state: full(),
        setup: ENV.replace("{ name: 'MISSING_A', host: false, local: false }, { name: 'MISSING_B', host: false, local: false }", '')
      });
      await expect.poll(() => place('LOCAL_KEY')).toBe('local');
      await row('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' }).click();
      await expect.poll(() => place('LOCAL_KEY')).toBe('host');
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        "window.__settlePublish({ ok: false, code: 'build-failed', message: 'The website did not build.', warnings: [] })"
      );
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('build-failed');
      expect(await page.getByTestId('publish-env-kept').innerText()).toBe(
        'The variables set from this dialog aren’t undone: LOCAL_KEY stays as set on Netlify.'
      );
    });

    it('removes a variable the host has only once the author confirms it, saying what live endpoints may do (#3202)', async () => {
      const removeCalls = () => page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'removeEnv')");
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('HOST_KEY')).toBe('host');
      // Offered only where the host has it, in the row's menu.
      for (const name of ['LOCAL_KEY', 'MISSING_A']) expect(await row(name).getByTestId('publish-env-more').count(), name).toBe(0);
      const remove = {
        click: async () => {
          await row('HOST_KEY').getByRole('button', { name: 'Change HOST_KEY on Netlify' }).click();
          await page.getByRole('menuitem', { name: 'Remove HOST_KEY from Netlify' }).click();
        }
      };

      // Asked first: canceling, or pressing Escape, sends nothing.
      await remove.click();
      const question = page.getByRole('dialog', { name: 'Remove HOST_KEY from Netlify?' });
      await question.waitFor();
      const asked = await question.innerText();
      expect(asked).toContain('Live endpoints that read HOST_KEY may stop working until it is set again.');
      expect(asked).toContain('The live site stops getting it from Netlify the next time it is published.');
      expect(asked).toContain('Its value in .env on this computer stays as it is.');
      await question.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => question.count()).toBe(0);
      await remove.click();
      await question.waitFor();
      await page.keyboard.press('Escape');
      await expect.poll(() => question.count()).toBe(0);
      expect(await removeCalls()).toEqual([]);
      expect(await place('HOST_KEY')).toBe('host');

      // Gone at the host while the question is open, as a read since says: confirming it sends nothing.
      await remove.click();
      await question.waitFor();
      await page.evaluate('window.__env[0].host = false; window.dispatchEvent(new Event("focus"))');
      await expect.poll(() => place('HOST_KEY')).toBe('local');
      await question.getByRole('button', { name: 'Remove variable' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await removeCalls()).toEqual([]);
      await page.evaluate('window.__env[0].host = true; window.dispatchEvent(new Event("focus"))');
      await expect.poll(() => place('HOST_KEY')).toBe('host');

      // Confirmed: sent once, and Publish waits for the host's answer.
      await page.evaluate('window.__removeHold = true');
      await remove.click();
      await question.getByRole('button', { name: 'Remove variable' }).click();
      await expect.poll(() => removeCalls()).toEqual([['removeEnv', { bindingId: 'hb_0123456789abcdef01234567', name: 'HOST_KEY' }]]);
      await expect.poll(async () => (await row('HOST_KEY').locator('.publish-env-busy').innerText()).trim()).toBe('Removing…');
      expect(await row('HOST_KEY').getByTestId('publish-env-more').count()).toBe(0);
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      expect(await page.locator('.modal-foot').getByRole('button', { name: 'Close' }).isDisabled()).toBe(true);
      await page.evaluate(
        "window.__env[0].host = false; window.__removeHold = false; window.__settleRemove({ ok: true, variable: { name: 'HOST_KEY', host: false, local: true } })"
      );
      await expect.poll(() => place('HOST_KEY')).toBe('local');
      expect(await row('HOST_KEY').getByTestId('publish-env-more').count()).toBe(0);
      // The row keeps the focus, on what is left of it.
      await expect
        .poll(() =>
          page.evaluate(
            `[document.activeElement?.closest('[data-testid="publish-env-row"]')?.dataset.name, document.activeElement?.textContent]`
          )
        )
        .toEqual(['HOST_KEY', 'Set value']);
      expect(await page.getByTestId('publish-env-changed').innerText()).toBe(
        'HOST_KEY was removed from Netlify from this dialog, and stays removed.'
      );

      // Set again afterwards: said as set, no longer as removed.
      await row('HOST_KEY').getByRole('button', { name: 'Send from .env HOST_KEY' }).click();
      await expect.poll(() => place('HOST_KEY')).toBe('host');
      expect(await page.getByTestId('publish-env-changed').innerText()).toBe(
        'HOST_KEY was set on Netlify from this dialog, and stays as set.'
      );
    });

    it('says a removal the host may or may not have made, and one a failed publish leaves removed (#3202)', async () => {
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('HOST_KEY')).toBe('host');
      const unsure =
        'The host stopped answering while HOST_KEY was removed, so it may or may not still have it. Check it at the host, or remove it again.';
      const menu = async (item: string) => {
        await row('HOST_KEY').getByRole('button', { name: 'Change HOST_KEY on Netlify' }).click();
        await page.getByRole('menuitem', { name: item }).click();
      };
      // Set from the dialog first (a value the host has is replaced only once the author says so): once its removal may
      // or may not have happened, it is no longer said to stay as set.
      await menu('Replace HOST_KEY with the value in .env on this computer');
      await page.getByRole('dialog', { name: 'Replace HOST_KEY on Netlify?' }).getByRole('button', { name: 'Replace value' }).click();
      await expect.poll(() => page.getByTestId('publish-env-changed').count()).toBe(1);
      await page.evaluate('window.__removeHold = true');
      await menu('Remove HOST_KEY from Netlify');
      await page.getByRole('dialog', { name: 'Remove HOST_KEY from Netlify?' }).getByRole('button', { name: 'Remove variable' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleRemove')).toBe('function');
      await page.evaluate(
        `window.__removeHold = false; window.__settleRemove({ ok: false, code: 'outcome-unknown', message: ${JSON.stringify(unsure)} })`
      );
      // Said in the row with the host's name for it.
      await expect
        .poll(() => row('HOST_KEY').getByTestId('publish-env-failure').innerText())
        .toBe(
          'Netlify stopped answering while HOST_KEY was removed, so it may or may not still have it. Check it at Netlify, or remove it again.'
        );
      expect(await place('HOST_KEY')).toBe('host');
      expect(await page.getByTestId('publish-env-changed').count()).toBe(0);

      // Removed after all, then a publish that fails: the removal is not undone, and the dialog says so.
      await menu('Remove HOST_KEY from Netlify');
      await page.getByRole('dialog', { name: 'Remove HOST_KEY from Netlify?' }).getByRole('button', { name: 'Remove variable' }).click();
      await expect.poll(() => place('HOST_KEY')).toBe('local');
      expect(await row('HOST_KEY').getByTestId('publish-env-failure').count()).toBe(0);
      await publishButton().click();
      const missing = page.getByRole('dialog', { name: /aren’t set on Netlify|isn’t set on Netlify/ });
      await missing.waitFor();
      await missing.getByRole('button', { name: 'Publish anyway' }).click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        "window.__settlePublish({ ok: false, code: 'build-failed', message: 'The website did not build.', warnings: [] })"
      );
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('build-failed');
      expect(await page.getByTestId('publish-env-kept').innerText()).toBe(
        'The variables removed from this dialog aren’t undone: HOST_KEY stays removed from Netlify.'
      );
    });

    it('shows the host’s own remedy when a variable can’t be set, and keeps a read asked before a set from undoing it', async () => {
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('LOCAL_KEY')).toBe('local');
      const remedy =
        'Cloudflare could not set LOCAL_KEY: the Worker’s latest version was uploaded but never deployed. Deploy it at Cloudflare, or publish the site again, then set the variable.';
      await page.evaluate(`window.__setHold = true`);
      await row('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' }).click();
      await page.evaluate(
        `window.__setHold = false; window.__settleSet({ ok: false, code: 'failed', message: ${JSON.stringify(remedy)} })`
      );
      await expect.poll(() => row('LOCAL_KEY').getByTestId('publish-env-failure').innerText()).toBe(remedy);
      expect(await place('LOCAL_KEY')).toBe('local');

      // A read on its way when the variable is set brings it as it was: it is dropped.
      await page.evaluate('window.__envHold = true; window.dispatchEvent(new Event("focus"))');
      await expect.poll(() => page.evaluate('(window.__envReads ?? []).length')).toBe(1);
      const stale = await page.evaluateHandle('window.__envReads.shift()');
      await page.evaluate('window.__envHold = false');
      await row('LOCAL_KEY').getByRole('button', { name: 'Send from .env LOCAL_KEY' }).click();
      await expect.poll(() => place('LOCAL_KEY')).toBe('host');
      await page.evaluate('window.__env[1].host = false');
      await stale.evaluate((f: () => void) => f());
      await page.waitForTimeout(100);
      expect(await place('LOCAL_KEY')).toBe('host');
      expect(await row('LOCAL_KEY').getByTestId('publish-env-failure').count()).toBe(0);
    });

    it('shows no variables for a static site, or at a host that can’t read them', async () => {
      await open({ state: full(), setup: `${ENV} window.__connected = ['netlify'];` });
      await page.getByTestId('publish-env').waitFor();
      await radio('Static site').click();
      await expect.poll(() => page.getByTestId('publish-env').count()).toBe(0);
      await page.context().close();
      // A full site's target at a host that can't read them, and a static site's target while Full site is chosen: never asked.
      for (const setup of [
        ENV.replace("mode: 'full' }", "mode: 'full' }; window.__noEnv = true"),
        ENV.replace("mode: 'full' }", "mode: 'static' }")
      ]) {
        await open({ state: full(), setup });
        await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
        await page.waitForTimeout(200);
        expect(await page.getByTestId('publish-env').count()).toBe(0);
        expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBe(0);
        await page.context().close();
      }
      await open({ state: full(), setup: ENV });
    });

    it('chooses a Netlify site for the full site, holding the way it goes out until the target is chosen', async () => {
      await open({ state: full(), setup: ENV.replace("mode: 'full' }", "mode: 'static' }") });
      // The static site's target is kept, and named, never shown as the full site's (#2530).
      await expect
        .poll(() => page.getByTestId('publish-other-target').innerText())
        .toContain('Choose a site below to publish it with a server.');
      const netlify = page.getByTestId('publish-netlify');
      // The static site's site is not in use for the full site: it is chosen again, here the same one.
      const sites = netlify.getByTestId('netlify-sites');
      await expect.poll(() => sites.locator('li strong').allTextContents()).toContain('test-studio');
      expect(await sites.locator('li.is-bound').count()).toBe(0);
      await chooseSite(netlify, netlify.getByTestId('netlify-sites'), 'test-studio');
      await expect.poll(() => page.evaluate("window.__calls.filter((c) => c[0] === 'bind').length")).toBe(1);
      expect(await page.evaluate("window.__calls.find((c) => c[0] === 'bind')[1]")).toMatchObject({
        provider: 'netlify',
        siteId: 'site-1',
        mode: 'full'
      });
      // While it is chosen, the way it goes out can't change under it.
      await expect.poll(() => radio('Static site').isDisabled()).toBe(true);
      await radio('Static site').click({ force: true });
      expect(await page.evaluate('window.__applied.length')).toBe(0);
      await page.evaluate('window.__settleBind()');
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Ready. Nothing is live until you publish.');
      await expect.poll(() => radio('Static site').isDisabled()).toBe(false);
      await expect.poll(() => place('MISSING_A')).toBe('none');
    });

    it('asks nothing when a publish is called off while its variables are read', async () => {
      await open({ state: full(), setup: ENV });
      await expect.poll(() => place('MISSING_A')).toBe('none');
      await page.evaluate('window.__envHold = true');
      await publishButton().click();
      await expect.poll(() => page.evaluate('(window.__envReads ?? []).length')).toBe(1);
      await page.locator('.modal-foot').getByRole('button', { name: 'Cancel publish' }).click();
      await page.evaluate('window.__envHold = false; window.__envReads.shift()()');
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('cancelled');
      expect(await page.getByRole('dialog', { name: /isn’t set on Netlify|aren’t set on Netlify/ }).count()).toBe(0);
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
    });
  });

  describe('a full site’s variables on a web server’s Node.js app (#3342)', () => {
    const APP_BINDING = {
      // The ID a save of the app's server keeps (the harness's hostingSetWebServer).
      id: 'hb_5a5a5a5a5a5a5a5a5a5a5a5a',
      provider: 'web-server',
      accountId: 'sftp://books@ftp.example.com:22',
      kind: 'app',
      siteId: 'apps/books',
      siteName: 'books.co.za',
      mode: 'full',
      receipt: null,
      replaces: null,
      server: {
        protocol: 'sftp',
        host: 'ftp.example.com',
        port: 22,
        username: 'books',
        folder: 'apps/books',
        publicUrl: 'https://books.co.za',
        auth: 'password',
        trustedFingerprint: 'SHA256:' + 'k'.repeat(43)
      },
      app: { root: 'apps/books', startupFile: 'app.cjs', minNode: '22.12.0' }
    };
    // Bound with no account, as a web server's target is: signed in to with the password kept for it.
    const APP = `window.__binding = null; window.__bind(${JSON.stringify(APP_BINDING)}); window.__webServerTargets = { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: true, domains: false } };`;
    const section = () => page.getByTestId('publish-env');
    const row = (name: string) => section().locator(`[data-name="${name}"]`);

    it('names each variable and says to add it under the app in cPanel’s Setup Node.js App where SiteOrigin Studio can’t set it, and publishes without asking', async () => {
      await open({
        state: full(),
        setup: `${APP} window.__envAnswer = { ok: true, setup: 'cpanel', names: ['API_KEY', 'PUBLIC_MAP_KEY'] };`
      });
      await expect.poll(() => section().getAttribute('data-setup')).toBe('cpanel');
      expect(await section().locator('h4').innerText()).toBe('Variables on your web server');
      expect(await section().getByTestId('publish-env-setup').innerText()).toBe(
        'The site’s code reads these. SiteOrigin Studio can’t set them on this server: add each one under the app in cPanel’s Setup Node.js App, then restart the app there.'
      );
      expect(await section().getByTestId('publish-env-setup').locator('strong').innerText()).toBe('Setup Node.js App');
      expect(
        await page.evaluate(
          `[...document.querySelectorAll('[data-testid="publish-env"] [data-testid="publish-env-row"]')].map((r) => r.dataset.name)`
        )
      ).toEqual(['API_KEY', 'PUBLIC_MAP_KEY']);
      expect(await row('PUBLIC_MAP_KEY').innerText()).toContain('Public');
      // Nothing to set or remove here, and nothing said to be missing that couldn't be checked.
      expect(await section().getByRole('button').count()).toBe(0);
      expect(await section().locator('[data-missing], [data-place]').count()).toBe(0);
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await page.getByRole('dialog', { name: /on your web server|couldn’t say/ }).count()).toBe(0);
    });

    it('leaves the section off the card where the site’s code reads no variables, whether the app’s are read or set in cPanel (#3515)', async () => {
      await open({ state: full(), setup: `${APP} window.__env = [];` });
      await expect.poll(() => page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      expect(await section().count()).toBe(0);
      await page.context().close();
      await open({ state: full(), setup: `${APP} window.__envAnswer = { ok: true, setup: 'cpanel', names: [] };` });
      await expect.poll(() => page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      expect(await section().count()).toBe(0);
      expect(await page.getByText('The site’s code reads no variables.').count()).toBe(0);
      await page.context().close();
      // The same on any host: a Netlify site whose code reads none.
      await open({ state: full(), setup: "window.__binding = { ...window.__binding, mode: 'full' }; window.__env = [];" });
      await expect.poll(() => page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      expect(await section().count()).toBe(0);
    });

    it('says to publish first where the app isn’t set up for the site yet, and offers each one to set once it is', async () => {
      await open({ state: full(), setup: `${APP} window.__envAnswer = { ok: true, setup: 'publish-first', names: ['API_KEY'] };` });
      await expect.poll(() => section().getAttribute('data-setup')).toBe('publish-first');
      expect(await section().getByTestId('publish-env-setup').innerText()).toBe(
        'The site’s code reads these. SiteOrigin Studio sets them on the app once it has published the site to it: publish the site, then set them here.'
      );
      expect(await section().getByRole('button').count()).toBe(0);
      // Published since: read again, its rows take the place of the words.
      await page.evaluate(
        "window.__envAnswer = undefined; window.__env = [{ name: 'API_KEY', host: false, local: false }]; window.dispatchEvent(new Event('focus'))"
      );
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('none');
      expect(await section().getAttribute('data-setup')).toBeNull();
      expect(await section().getByTestId('publish-env-setup').count()).toBe(0);
      expect(await row('API_KEY').getByRole('button', { name: 'Set value API_KEY' }).count()).toBe(1);
    });

    it('reads them again when the app’s server is saved with another way of connecting, under the same target', async () => {
      await open({ state: full(), setup: `${APP} window.__env = [{ name: 'API_KEY', host: true, local: false }];` });
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('host');
      // Over FTPS, the app's variables can't be asked about: what was read over SFTP is another connection's.
      await page.evaluate("window.__envAnswer = { ok: true, setup: 'cpanel', names: ['API_KEY'] }");
      const panel = page.getByTestId('web-server-host');
      await page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes' }).click();
      await panel.locator('button', { hasText: /^Change$/ }).click();
      await panel.getByRole('radio', { name: 'FTPS' }).click();
      await panel.locator('input[type="password"]').fill('s3cret-password');
      await panel.getByLabel('App folder', { exact: true }).fill('apps/books');
      await panel.getByRole('button', { name: 'Save changes' }).click();
      await expect.poll(() => page.evaluate('window.__binding.server.protocol')).toBe('ftps');
      expect(await page.evaluate('window.__binding.id')).toBe(APP_BINDING.id);
      await expect.poll(() => section().getAttribute('data-setup')).toBe('cpanel');
      expect(await row('API_KEY').getAttribute('data-place')).toBeNull();
    });

    it('sets and removes one on the app, saying the app is restarted, and what to do when it couldn’t be', async () => {
      await open({
        state: full(),
        setup: `${APP} window.__env = [{ name: 'API_KEY', host: true, local: false }, { name: 'MAIL_KEY', host: false, local: false }];`
      });
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('host');
      // Only what to know before setting one is said; the rest waits under How variables work (#3515).
      expect(await section().locator('.publish-env-intro').first().innerText()).toBe(
        'The site’s code reads these: one isn’t on your web server yet. Values stay hidden once entered.'
      );
      const how = section().getByTestId('publish-env-how');
      expect(await how.getAttribute('open')).toBe(null);
      await how.locator('summary').click();
      expect(await how.locator('summary').innerText()).toBe('How variables work');
      expect(await how.innerText()).toContain('restarts the app after each change so the live site uses it');
      expect(await how.innerText()).toContain('A value in .env on this computer goes to your web server only when you send it.');
      expect(await how.innerText()).toContain('A public one’s value is sent to every visitor’s browser.');
      expect(await row('API_KEY').textContent()).toContain('Set on your web server');
      await row('API_KEY').getByRole('button', { name: 'Change API_KEY on your web server' }).click();
      await page.getByRole('menuitem', { name: 'Remove API_KEY from your web server' }).click();
      const question = page.getByRole('dialog', { name: 'Remove API_KEY from your web server?' });
      await question.waitFor();
      expect(await question.innerText()).toContain('SiteOrigin Studio restarts the app without it straight away.');
      await question.getByRole('button', { name: 'Remove variable' }).click();
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('none');

      // Set, but the app couldn't be restarted: said in its row, as what to do.
      await page.evaluate('window.__setHold = true');
      await row('MAIL_KEY').getByRole('button', { name: 'Set value MAIL_KEY' }).click();
      await row('MAIL_KEY').getByLabel('Value for MAIL_KEY on your web server').fill('mail-secret');
      await row('MAIL_KEY').getByRole('button', { name: 'Save on your web server' }).click();
      const notice =
        'MAIL_KEY is set on the server, but SiteOrigin Studio couldn’t confirm the app restarted, so the live site may not use it yet. Restart the app in cPanel’s Setup Node.js App.';
      await page.evaluate(
        `window.__env[1].host = true; window.__setHold = false; window.__settleSet({ ok: true, variable: { name: 'MAIL_KEY', host: true, local: false }, notice: ${JSON.stringify(notice)} })`
      );
      await expect.poll(() => row('MAIL_KEY').getAttribute('data-place')).toBe('host');
      // Saved, so a note rather than a failure.
      expect(await row('MAIL_KEY').getByTestId('publish-env-notice').innerText()).toBe(notice);
      expect(await row('MAIL_KEY').getByTestId('publish-env-failure').count()).toBe(0);

      // A later change that restarts the app runs MAIL_KEY too: its word is taken back.
      await row('API_KEY').getByRole('button', { name: 'Set value API_KEY' }).click();
      await row('API_KEY').getByLabel('Value for API_KEY on your web server').fill('api-secret');
      await row('API_KEY').getByRole('button', { name: 'Save on your web server' }).click();
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('host');
      await expect.poll(() => row('MAIL_KEY').getByTestId('publish-env-notice').count()).toBe(0);
    });

    it('says the app’s variables are being checked while it is read again, and stops saying one set here stays set once the app is gone (#4729)', async () => {
      await open({ state: full(), setup: `${APP} window.__env = [{ name: 'API_KEY', host: false, local: false }];` });
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('none');
      await row('API_KEY').getByRole('button', { name: 'Set value API_KEY' }).click();
      await row('API_KEY').getByLabel('Value for API_KEY on your web server').fill('api-secret');
      await row('API_KEY').getByRole('button', { name: 'Save on your web server' }).click();
      await expect
        .poll(() => page.getByTestId('publish-env-changed').innerText())
        .toBe('API_KEY was set on your web server from this dialog, and stays as set.');
      await expect.poll(() => row('API_KEY').getAttribute('data-checking')).toBeNull();
      expect(await row('API_KEY').getByTestId('publish-env-place').innerText()).toBe('Set on your web server');

      // The app deleted in cPanel meanwhile: coming back to the window reads it again, and until the server answers the
      // row says it is being checked rather than what the last read found. A second focus joins the read under way.
      const reads = await page.evaluate<number>("window.__calls.filter((c) => c[0] === 'env').length");
      await page.evaluate('window.__envHold = true; window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("focus"))');
      await expect.poll(() => page.evaluate('(window.__envReads ?? []).length')).toBe(1);
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'env').length")).toBe(reads + 1);
      await expect.poll(() => row('API_KEY').getAttribute('data-checking')).toBe('true');
      expect(await row('API_KEY').getByTestId('publish-env-place').innerText()).toBe('Checking…');
      expect(await section().getByTestId('publish-env-checking').innerText()).toBe('Checking your web server…');
      expect(await section().getByText('it is set').count()).toBe(0);
      // Nor is it said to stay set while that is what is being checked.
      expect(await page.getByTestId('publish-env-changed').count()).toBe(0);

      // It finds no app of the site's there: the names alone, with where to set them, and nothing said to stay set.
      await page.evaluate(
        "window.__envAnswer = { ok: true, setup: 'publish-first', names: ['API_KEY'] }; window.__envHold = false; window.__envReads.shift()()"
      );
      await expect.poll(() => section().getAttribute('data-setup')).toBe('publish-first');
      expect(await page.getByTestId('publish-env-changed').count()).toBe(0);
      expect(await row('API_KEY').getAttribute('data-place')).toBeNull();
    });

    it('stops saying one set or removed here stays so once a read finds the app has it otherwise (#4729)', async () => {
      await open({
        state: full(),
        setup: `${APP} window.__env = [{ name: 'API_KEY', host: true, local: false }, { name: 'MAIL_KEY', host: false, local: false }];`
      });
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('host');
      await row('API_KEY').getByRole('button', { name: 'Change API_KEY on your web server' }).click();
      await page.getByRole('menuitem', { name: 'Remove API_KEY from your web server' }).click();
      await page
        .getByRole('dialog', { name: 'Remove API_KEY from your web server?' })
        .getByRole('button', { name: 'Remove variable' })
        .click();
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('none');
      await row('MAIL_KEY').getByRole('button', { name: 'Set value MAIL_KEY' }).click();
      await row('MAIL_KEY').getByLabel('Value for MAIL_KEY on your web server').fill('mail-secret');
      await row('MAIL_KEY').getByRole('button', { name: 'Save on your web server' }).click();
      await expect
        .poll(() => page.getByTestId('publish-env-changed').innerText())
        .toBe(
          'MAIL_KEY was set on your web server from this dialog, and stays as set. API_KEY was removed from your web server from this dialog, and stays removed.'
        );
      // Changed in cPanel since: MAIL_KEY gone, API_KEY back. A read that says so takes back both claims.
      await expect.poll(() => row('MAIL_KEY').getAttribute('data-checking')).toBeNull();
      await page.evaluate('window.__env[0].host = true; window.__env[1].host = false; window.dispatchEvent(new Event("focus"))');
      await expect.poll(() => row('MAIL_KEY').getAttribute('data-place')).toBe('none');
      expect(await row('API_KEY').getAttribute('data-place')).toBe('host');
      expect(await page.getByTestId('publish-env-changed').count()).toBe(0);
    });

    it('reads the app’s variables again when Publish asks for the dialog while it is open (#4729)', async () => {
      await open({ state: full(), setup: `${APP} window.__env = [{ name: 'API_KEY', host: true, local: false }];` });
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('host');
      await expect.poll(() => row('API_KEY').getAttribute('data-checking')).toBeNull();
      const envReads = () => page.evaluate<number>("window.__calls.filter((c) => c[0] === 'env').length");
      const before = await envReads();
      // A focus read already on its way may have asked before the app went: asking again doesn't join it.
      await page.evaluate('window.__envHold = true; window.dispatchEvent(new Event("focus"))');
      await expect.poll(envReads).toBe(before + 1);
      await page.evaluate("window.__env[0].host = false; window.__openPublishDialog('env')");
      await expect.poll(envReads).toBe(before + 2);
      expect(await page.evaluate('window.__store.getState().modal')).toEqual({ kind: 'export', focus: 'env' });
      // The fresh read answers that the app no longer has it; the focus read, asked before, answers afterwards that it
      // does, and is dropped.
      await page.evaluate('window.__envHold = false; window.__envReads[1]()');
      await expect.poll(() => row('API_KEY').getAttribute('data-place')).toBe('none');
      await expect.poll(() => row('API_KEY').getAttribute('data-checking')).toBeNull();
      await page.evaluate('window.__env[0].host = true; window.__envReads[0]()');
      await page.waitForTimeout(100);
      expect(await row('API_KEY').getAttribute('data-place')).toBe('none');
    });
  });

  it('says above the cards that the website export waits while the way it publishes is saved (#2752)', async () => {
    await open({ developer: true, setup: 'window.__applyHeld = true;' });
    await radio('Site with server').click();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    await tab('Export files').click();
    const lines = page.getByTestId('export-why').locator('span');
    expect(await lines.allInnerTexts()).toEqual(['The website export waits while the way it publishes is saved.']);
    await page.evaluate('window.__applyHeld = false; window.__releaseApply()');
    await expect.poll(() => lines.count()).toBe(0);
  });

  it('switches between Static site and Full site as an edit, and asks for a target of the right kind (#2525)', async () => {
    await open({ developer: true });
    expect(await radio('Static site').getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await radio('Site with server').click();
    // The same edit Site settings › Deployment makes, for the project the dialog was opened on.
    await expect
      .poll(() => page.evaluate('window.__applied'))
      .toEqual([{ operations: [{ type: 'site.update', deployTarget: 'node' }], opening: 'w1', label: 'Publish with a server' }]);
    await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
    // The site chosen for the static site is never the full site's target: it is named as the static site's, kept, and
    // another is asked for, which Netlify's own controls choose for the full site (#2526).
    await expect
      .poll(() => page.getByTestId('publish-other-target').innerText())
      .toContain(
        'Your static site publishes to test-studio on Netlify, kept for when you publish it that way. Choose a site below to publish it with a server.'
      );
    expect(await page.getByTestId('publish-target').count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // A Netlify site chosen from Full site is the full site's target: the static site's is kept as it was.
    await chooseNetlifySite('other-site');
    await expect
      .poll(() => page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'bind')"))
      .toEqual([
        [
          'bind',
          {
            provider: 'netlify',
            accountId: 'acc-1',
            kind: 'site',
            siteId: 'site-2',
            siteName: 'other-site',
            mode: 'full',
            accountName: 'Test team'
          }
        ]
      ]);
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to other-site on Netlify (Studio)');
    // Back to Static site from the dialog: the reverse edit, checked for endpoints first, and the static site's own target.
    await radio('Static site').click();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(2);
    expect(await page.evaluate('window.__applied[1]')).toEqual({
      operations: [{ type: 'site.update', deployTarget: 'static' }],
      opening: 'w1',
      label: 'Publish as a static site'
    });
    await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    // Changed elsewhere (an undo, or Site settings): the choice follows the project.
    await page.evaluate("window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: 'node' } })");
    await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
    await page.evaluate(
      'window.__setProject({ ...window.__getProject(), site: (({ deployTarget, ...site }) => site)(window.__getProject().site) })'
    );
    await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
    // Full site again with the keyboard, as a radio group goes.
    await radio('Static site').focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(3);
    expect(await page.evaluate('window.__applied[2].operations')).toEqual([{ type: 'site.update', deployTarget: 'node' }]);
  });

  it('moves Full site off a host that takes static sites only, saying why, and keeps that host unchosen (#2525, #2736)', async () => {
    await open({ developer: true, setup: 'window.__binding = null;' });
    await chooseDestination(page, 'Cloudflare');
    // Its adapter here declares a Pages project, for a static site, alone; other hosts take a full site, so Full site stays on offer.
    await expect.poll(() => radio('Site with server').getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-full-unavailable').count()).toBe(0);
    await radio('Site with server').click();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    expect(await page.evaluate('window.__applied[0].operations')).toEqual([{ type: 'site.update', deployTarget: 'node' }]);
    await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
    // Cloudflare can't take it, so another host is shown and the move is said; Cloudflare's card can't be chosen while Full site is.
    await expect
      .poll(() => page.getByTestId('publish-host-moved').innerText())
      .toMatch(/^Cloudflare takes a static site only from SiteOrigin Studio for now, so (Netlify|Vercel) is shown instead\.$/);
    const cloudflare = destinationOption(page, 'Cloudflare');
    expect(await cloudflare.getAttribute('aria-disabled')).toBe('true');
    // Its reason is the option's own line, listed under Not for a site with a server (#2866).
    expect(await cloudflare.locator('.option-select-detail').textContent()).toBe(
      'Takes a static site only from SiteOrigin Studio for now.'
    );
    expect(await destinationOption(page, 'Cloudflare').getAttribute('aria-selected')).toBe('false');
  });

  it('makes Static site unavailable while an endpoint needs a server, naming it (#2525)', async () => {
    await open({
      developer: true,
      state: full(),
      setup: "window.__routes = ['/api/hello']; window.__binding = { ...window.__binding, mode: 'full' };"
    });
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBe('true');
    // The reason is not a standing line: it is said when Static site is pressed (#3517).
    expect(await page.getByTestId('publish-static-blocked').count()).toBe(0);
    await radio('Static site').click({ force: true });
    const why = page.getByTestId('publish-static-blocked');
    expect(await why.innerText()).toContain(
      'Static site isn’t available: the API endpoint /api/hello isn’t set to prerender, so it needs a server.'
    );
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    // The full site still publishes.
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
  });

  it('clears the explanation once a live page is prebuilt, even if another route later needs a server', async () => {
    await open({ developer: true, state: full(), setup: "window.__pageModules = ['src/routes/live/+page.server.ts'];" });
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBe('true');
    await radio('Static site').click({ force: true });
    const why = page.getByTestId('publish-static-blocked');
    expect(await why.innerText()).toContain('src/routes/live/+page.server.ts needs a server');
    await page.evaluate('window.__pageModules = []; window.dispatchEvent(new Event("focus"))');
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBeNull();
    await page.evaluate('window.__routes = ["/api/hello"]; window.dispatchEvent(new Event("focus"))');
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBe('true');
    expect(await why.count()).toBe(0);
  });

  it('never lets Static site be chosen before the endpoints are known, nor Full site before the host’s capabilities are (#2525)', async () => {
    await open({
      developer: true,
      state: full(),
      setup: "window.__scanHeld = true; window.__routes = ['/api/hello']; window.__binding = { ...window.__binding, mode: 'full' };"
    });
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBeNull();
    // The opening scan is still on its way: choosing Static site asks again, and waits for the answer.
    await radio('Static site').click();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)))');
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    await page.evaluate('window.__releaseScans()');
    await expect.poll(() => page.getByTestId('publish-static-blocked').count()).toBe(1);
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    expect(await radio('Site with server').getAttribute('aria-checked')).toBe('true');
  });

  it('keeps Full site when the endpoints could not all be read (#2525)', async () => {
    await open({ state: full(), setup: "window.__complete = false; window.__binding = { ...window.__binding, mode: 'full' };" });
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBeNull();
    await radio('Static site').click();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)))');
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    expect(await radio('Site with server').getAttribute('aria-checked')).toBe('true');
    // Read whole, it changes.
    await page.evaluate('window.__complete = true');
    await radio('Static site').click();
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
  });

  it('changes nothing when the dialog closed while Static site was checked (#2525)', async () => {
    await open({ state: full(), setup: "window.__binding = { ...window.__binding, mode: 'full' };" });
    await expect.poll(() => radio('Static site').getAttribute('aria-disabled')).toBeNull();
    await page.evaluate('window.__scanHeld = true');
    await radio('Static site').click();
    await page.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
    await page.evaluate('window.__releaseScans()');
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)))');
    expect(await page.evaluate('window.__applied.length')).toBe(0);
  });

  it('says it is checking a host before offering Full site there (#2525)', async () => {
    const held = HOSTING_BRIDGE.replace(
      "key === 'hostingStatus' ? async () =>",
      "key === 'hostingStatus' ? async () => (await new Promise((r) => (window.__releaseStatus = r)), 0) ||"
    );
    expect(held).not.toBe(HOSTING_BRIDGE);
    await open({ developer: true, bridge: held });
    await expect.poll(() => radio('Site with server').getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByTestId('publish-full-unavailable').innerText()).toBe('Checking whether Cloudflare takes a site with a server…');
    await radio('Site with server').click({ force: true });
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    await page.evaluate('window.__releaseStatus()');
    await expect.poll(() => radio('Site with server').getAttribute('aria-disabled')).toBeNull();
  });

  it('never publishes a static site while an endpoint needs a server, even one found as it starts (#2525)', async () => {
    // Deployment can't follow the pick here (the edit is refused), so the site stays set to Static site (#2798).
    await open({ setup: "window.__routes = ['/api/hello']; window.__refuseApply = true;" });
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    const described = (await publishButton().getAttribute('aria-describedby'))!.split(' ');
    expect(
      await page.evaluate<string[]>(`${JSON.stringify(described)}.map((id) => document.getElementById(id)?.textContent ?? '')`)
    ).toEqual(expect.arrayContaining([expect.stringContaining('/api/hello isn’t set to prerender')]));
    await publishButton().click({ force: true });
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // One that arrives once Publish is asked for (its edits saved) stops it before the host is asked.
    await page.evaluate('window.__routes = []; window.dispatchEvent(new Event("focus"))');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    const release = await page.evaluateHandle('window.__holdEdits()');
    await publishButton().click();
    await page.evaluate("window.__routes = ['/api/late']");
    await release.evaluate((r: () => void) => r());
    await expect.poll(() => page.getByTestId('publish-static-blocked').count()).toBe(1);
    expect(await page.getByTestId('publish-static-blocked').innerText()).toContain('/api/late');
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // Focus goes to why: Static site is unavailable.
    await expect.poll(() => page.evaluate('document.activeElement?.dataset.testid')).toBe('publish-static-blocked');
  });

  it('publishes nothing when the way it goes out changed while its edits were saved (#2525)', async () => {
    await open();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    const release = await page.evaluateHandle('window.__holdEdits()');
    await publishButton().click();
    // An undo in another window, say, sets it to run as a server before the publish is asked for.
    await page.evaluate("window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, deployTarget: 'node' } })");
    await release.evaluate((r: () => void) => r());
    const outcome = page.getByTestId('publish-outcome');
    await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('unsupported-target');
    expect(await outcome.innerText()).toContain('How the website is published changed before publishing started');
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
  });

  it('keeps the way it goes out as it is while the project is read-only (#2525)', async () => {
    await open({ developer: true });
    await page.evaluate("window.__setReadOnly('Another window has this project open.')");
    await expect.poll(() => page.evaluate('document.querySelector(".publish-mode-control").disabled')).toBe(true);
    await radio('Site with server').click({ force: true });
    expect(await page.evaluate('window.__applied.length')).toBe(0);
    expect(await radio('Static site').getAttribute('aria-checked')).toBe('true');
  });

  describe('the way it publishes, picked from what the site contains (#2798)', () => {
    /** A second target, a Netlify site chosen for the site with a server, beside the static site's. */
    const SERVER_TARGET =
      "window.__other = { ...window.__binding, id: 'hb_fedcba9876543210fedcba98', siteId: 'site-2', siteName: 'test-api', mode: 'full' };";
    const picked = () => page.getByTestId('publish-mode-picked');

    it('publishes a site with no server code as a static site, with no choice shown, following it back from a server', async () => {
      await open({ state: full(), developer: false, setup: SERVER_TARGET });
      // No choice outside Developer mode: the way it publishes is said, and why.
      await expect
        .poll(() => picked().innerText())
        .toBe('Your site has no code of its own that runs on each visit, so it publishes as a static site.');
      expect(await page.getByTestId('publish-mode').getByRole('radio').count()).toBe(0);
      expect(await page.getByTestId('publish-mode').innerText()).not.toContain('The same setting as Deployment');
      // Set to run as a server before, Deployment follows the pick, as an edit: back to being picked (no deployTarget).
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([{ operations: [{ type: 'site.update', deployTarget: null }], opening: 'w1', label: 'Publish as a static site' }]);
      await expect.poll(() => page.getByTestId('publish-mode-shown').innerText()).toContain('Static site');
      // The change is said, with where Publish goes now: the static site's own target, never the server's.
      await expect
        .poll(() => page.getByTestId('publish-mode-flipped').innerText())
        .toBe('Until now it was set to publish with a server. Publish now goes to test-studio on Netlify (Studio).');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await lastPublish()).toMatchObject({ mode: 'static', bindingId: 'hb_0123456789abcdef01234567' });
      expect(await page.evaluate('window.__applied.length')).toBe(1);
    });

    it('publishes a live page with a server and explains which file needs one', async () => {
      await open({ developer: false, setup: `${SERVER_TARGET} window.__pageModules = ['src/routes/live/+page.server.ts'];` });
      await expect
        .poll(() => picked().innerText())
        .toBe('Your site has live page code in src/routes/live/+page.server.ts, so it publishes with a server.');
      await expect.poll(() => page.getByTestId('publish-mode-shown').innerText()).toContain('Site with server');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await lastPublish()).toMatchObject({ mode: 'full', bindingId: 'hb_fedcba9876543210fedcba98' });
    });

    it('publishes a site whose endpoints need a server with one, naming them, and counts a server hook of its own', async () => {
      await open({ developer: false, setup: `${SERVER_TARGET} window.__routes = ['/api/contact', '/api/search'];` });
      await expect
        .poll(() => picked().innerText())
        .toBe('Your site has 2 API endpoints, /api/contact and /api/search, so it publishes with a server.');
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([{ operations: [{ type: 'site.update', deployTarget: 'node' }], opening: 'w1', label: 'Publish with a server' }]);
      await expect.poll(() => page.getByTestId('publish-mode-shown').innerText()).toContain('Site with server');
      expect(await page.getByTestId('publish-mode').getByRole('radio').count()).toBe(0);
      await expect
        .poll(() => page.getByTestId('publish-mode-flipped').innerText())
        .toBe('Until now it was set to publish as a static site. Publish now goes to test-api on Netlify (Studio).');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await lastPublish()).toMatchObject({ mode: 'full', bindingId: 'hb_fedcba9876543210fedcba98' });

      // A server hook of the author's own, alone, is server code too; with no target for a site with a server yet, the
      // static site's is kept and named, and one is asked for.
      await page.context().close();
      await open({ developer: false, setup: "window.__hook = 'src/hooks.server.ts';" });
      await expect
        .poll(() => picked().innerText())
        .toBe('Your site has its own server hook, src/hooks.server.ts, so it publishes with a server.');
      await expect
        .poll(() => page.getByTestId('publish-mode-flipped').innerText())
        .toBe('Until now it was set to publish as a static site. Choose where to publish the site with a server below.');
      await expect
        .poll(() => page.getByTestId('publish-other-target').innerText())
        .toContain('Your static site publishes to test-studio on Netlify, kept for when you publish it that way.');
      expect(await page.getByTestId('publish-target').count()).toBe(0);
    });

    it('stops a publish when server code appears as it starts, and publishes nothing to the target shown', async () => {
      await open({ developer: false, setup: SERVER_TARGET });
      // A static site with no server code says nothing of how it publishes outside Developer mode (#2866): Site type is gone.
      await expect.poll(() => page.evaluate('window.__scans ?? 0')).toBeGreaterThan(0);
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      expect(await page.getByTestId('publish-mode').count()).toBe(0);
      expect(await page.evaluate('window.__applied.length')).toBe(0);
      const release = await page.evaluateHandle('window.__holdEdits()');
      await publishButton().click();
      await page.evaluate("window.__hook = 'src/hooks.server.ts'");
      await release.evaluate((r: () => void) => r());
      // The tab follows it, says so, and nothing went to the static site's target.
      await expect
        .poll(() => page.getByTestId('publish-mode-flipped').innerText())
        .toBe('Until now it was set to publish as a static site. Publish now goes to test-api on Netlify (Studio).');
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
      // Followed with no other look at the site: Publish goes to the server's target.
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await lastPublish()).toMatchObject({ mode: 'full', bindingId: 'hb_fedcba9876543210fedcba98' });
    });

    it('follows server code a scan found though it couldn’t look everywhere, and waits for a whole one to pick a static site', async () => {
      await open({ developer: false, setup: "window.__complete = false; window.__hook = 'src/hooks.server.ts';" });
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([{ operations: [{ type: 'site.update', deployTarget: 'node' }], opening: 'w1', label: 'Publish with a server' }]);
      await page.context().close();
      // Nothing found, and not everywhere looked: a site with a server stays as it is set.
      await open({
        state: full(),
        developer: false,
        setup: "window.__complete = false; window.__binding = { ...window.__binding, mode: 'full' };"
      });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      expect(await page.evaluate('window.__applied.length')).toBe(0);
      expect(await page.getByTestId('publish-mode-picked').count()).toBe(0);
    });

    it('holds Publish, saying why, while Deployment can’t follow the pick', async () => {
      // A server hook alone: nothing else holds a static site's Publish, only the pick Deployment doesn't say yet.
      await open({
        developer: false,
        state: { ...blank(), tasks: { schemaVersion: 1, items: [{ id: 'task_aaaa', title: 'Ask Ana for the hall key', done: false }] } },
        setup:
          "window.__hook = 'src/hooks.server.ts'; window.__refuseApply = true; window.__other = { ...window.__binding, id: 'hb_fedcba9876543210fedcba98', siteId: 'site-2', siteName: 'test-api', mode: 'full' };"
      });
      await expect
        .poll(() => page.getByTestId('publish-mode-pending').innerText())
        .toContain('Its Deployment setting in Site settings still says Static site, so it isn’t published until that changes.');
      expect(await page.getByTestId('publish-mode-shown').innerText()).toContain('Site with server');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
      await publishButton().click({ force: true });
      await page.evaluate('new Promise((r) => setTimeout(r, 150))');
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
      await expect.poll(() => page.locator('#publish-checks-line').innerText()).toMatch(/^Optional: 1 open task/);
      // Tried once on its own for that pick, and once more for another the site's server code gives it.
      expect(await page.evaluate('window.__applied.length')).toBe(1);
      await page.evaluate("window.__routes = ['/api/contact']; window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(2);
      await page.evaluate('new Promise((r) => setTimeout(r, 150))');
      expect(await page.evaluate('window.__applied.length')).toBe(2);
      // Once the edit goes through, Publish to web follows it.
      await page.evaluate('window.__refuseApply = false');
      await page.getByTestId('publish-mode-pending').getByRole('button', { name: 'Set Deployment to Site with server' }).click();
      await expect.poll(() => page.getByTestId('publish-mode-pending').count()).toBe(0);
      expect(await page.evaluate('window.__applied[2].operations')).toEqual([{ type: 'site.update', deployTarget: 'node' }]);
    });

    it('shows the choice in Developer mode, with the picked option marked and a developer’s own choice kept', async () => {
      // A server hook alone, on a site a developer set to Static site: it stays static, and Site with server is recommended.
      await open({
        state: { ...blank(), site: { ...blank().site, deployTarget: 'static' } },
        setup: "window.__hook = 'src/hooks.server.ts';"
      });
      const mode = page.getByTestId('publish-mode');
      await expect
        .poll(() => picked().innerText())
        .toBe('Site with server is recommended because your site has its own server hook, src/hooks.server.ts.');
      expect(await radio('Static site').getAttribute('aria-checked')).toBe('true');
      expect(await radio('Site with server').getAttribute('aria-checked')).toBe('false');
      // The recommendation is said in words under the segments, never as a tag on one (#4003): each is named by its label alone.
      expect([await radio('Static site').innerText(), await radio('Site with server').innerText()]).toEqual([
        'Static site',
        'Site with server'
      ]);
      expect(await mode.locator('[role="radiogroup"]').getAttribute('aria-describedby')).toContain(
        await mode.locator('.publish-mode-hint').getAttribute('id')
      );
      // The chosen one is explained under the compact row (#2866), unmarked: the line above recommends the other.
      expect(await page.getByTestId('publish-mode-about').innerText()).toBe(
        'Pages built ahead of time, which any host can serve. Right for business sites, blogs and portfolios.'
      );
      expect(await mode.innerText()).not.toContain('The same setting as Deployment');
      expect(await page.evaluate('window.__applied.length')).toBe(0);
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // Left to be picked (no deployTarget), the same site follows the pick: with a server.
      await page.context().close();
      await open({ setup: "window.__hook = 'src/hooks.server.ts';" });
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([{ operations: [{ type: 'site.update', deployTarget: 'node' }], opening: 'w1', label: 'Publish with a server' }]);
      await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
      // In Developer mode the pick is said as the recommendation whichever is chosen, here the one chosen.
      await expect
        .poll(() => picked().innerText())
        .toBe('Site with server is recommended because your site has its own server hook, src/hooks.server.ts.');
      expect(await page.getByTestId('publish-mode-about').innerText()).toBe(
        'Prebuilds content pages and runs live pages, API endpoints and server hooks on request.'
      );
      // Not tagged on its segment (#4003): the segments hold their labels alone.
      expect([await radio('Static site').innerText(), await radio('Site with server').innerText()]).toEqual([
        'Static site',
        'Site with server'
      ]);
      // A developer may still choose Static site for it: kept as chosen.
      await radio('Static site').click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(2);
      expect(await page.evaluate('window.__applied[1].operations')).toEqual([{ type: 'site.update', deployTarget: 'static' }]);
      await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
      await page.evaluate('new Promise((r) => setTimeout(r, 150))');
      expect(await page.evaluate('window.__applied.length')).toBe(2);
    });
  });

  it('opens on Export files when asked for the files', async () => {
    await open({ ask: { kind: 'export', tab: 'files' } });
    expect(await tab('Export files').getAttribute('aria-selected')).toBe('true');
  });

  it('never publishes to a target chosen for a full site, and says why', async () => {
    await open({ setup: "window.__binding = { ...window.__binding, mode: 'full' };" });
    await expect
      .poll(() => page.getByTestId('publish-other-target').innerText())
      .toContain('Your site with a server publishes to test-studio on Netlify');
    expect(await page.getByTestId('publish-target').count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
  });

  it('shows Before you publish on Publish to web with no host connected, as Export files does (#3778)', async () => {
    await open({ state: createStarterState('business', 'Test Studio', false), setup: 'window.__binding = null;' });
    await page.getByTestId('publish-hosts').waitFor();
    await expect.poll(() => page.getByTestId('publish-checks').count()).toBe(1);
    expect(await page.locator('#publish-checks-title').innerText()).toBe('Before you publish');
  });

  it('lists every host with its connection, and a host not set up yet says so', async () => {
    await open({ setup: 'window.__binding = null;' });
    const hosts = page.getByTestId('publish-hosts');
    // Where to publish is one select (#2866), named by its heading and the destination it shows.
    await expect.poll(() => hosts.getByRole('combobox', { name: /^Where to publish / }).count()).toBe(1);
    // Each destination is an option named by the host alone (#4003), its connection said at its end once there is one:
    // Not connected, which every destination is at first, is no longer said on each.
    const listed = () =>
      page.evaluate(
        `[...document.querySelectorAll('[data-testid="publish-destination-list"] [role="option"]')].map((el) => [document.getElementById(el.getAttribute('aria-labelledby')).textContent, el.querySelector('.option-select-status')?.textContent.trim() ?? ''])`
      );
    await expect.poll(listed).toEqual([
      ['Cloudflare', ''],
      ['Netlify', 'Connected'],
      ['Vercel', ''],
      ['Web server', ''],
      ['Git repository', '']
    ]);
    // The connected host is shown first.
    await expect.poll(() => page.getByTestId('publish-host').getAttribute('data-host')).toBe('netlify');
    await expect.poll(() => page.getByTestId('netlify-account').innerText()).toBe('Connected as Sam Example');
    // Said once (#4003): the select's button shows the host alone, and is described by the head's line saying as whom.
    expect(await destinationSelect(page).locator('.option-select-status').count()).toBe(0);
    expect(await destinationSelect(page).innerText()).toBe('Netlify');
    const described = await destinationSelect(page).getAttribute('aria-describedby');
    expect(described!.split(' ')).toContain(await page.getByTestId('netlify-account').getAttribute('id'));
    // The chosen host's check sits in line with its state (#3275): the same line and the same right edge as every
    // other row's state, with no column of its own held open on the rows that are not chosen.
    await destinationSelect(page).click();
    const edges = await page.evaluate<number[][]>(
      `[...document.querySelectorAll('[data-testid="publish-destination-list"] [role="option"]')].map((el) => { const r = (n) => n && n.getBoundingClientRect(); const s = r(el.querySelector('.option-select-status')); const c = r(el.querySelector('.option-select-check')); return [s ? Math.round(s.right) : -1, s ? Math.round(s.top + s.height / 2) : -1, c ? Math.round(c.right) : -1, c ? Math.round(c.top + c.height / 2) : -1, Math.round(el.getBoundingClientRect().right)]; })`
    );
    const netlify = edges[1];
    expect(netlify[2]).toBeGreaterThan(0);
    expect(Math.abs(netlify[1] - netlify[3])).toBeLessThanOrEqual(2);
    expect(edges.filter((e) => e[2] > 0)).toHaveLength(1);
    // The state runs to the row's right edge (less its padding), where the check column used to stop it short.
    expect(edges[1][4] - netlify[0]).toBeLessThanOrEqual(10);
    await page.keyboard.press('Escape');
    await chooseDestination(page, 'Vercel');
    // A host not set up yet says so: the select claims no connection for it, and its panel tells its reader.
    expect(await destinationOption(page, 'Vercel').getAttribute('aria-selected')).toBe('true');
    expect(await destinationSelect(page).locator('.option-select-status').count()).toBe(0);
    expect(await page.getByTestId('vercel-account').textContent()).toBe('Not connected');
    expect(await page.getByTestId('publish-target').count()).toBe(0);
  });

  it('opens the destinations over the dialog, every one in full, without scrolling the dialog away from its select (#3774)', async () => {
    await open({ setup: 'window.__binding = null; window.__connected = [];' });
    // A short window, where the list hangs below the dialog's fold. In Developer mode the site type is chosen above the
    // host picker, so the select is brought up to the top of the body, just under the tab band that stays in view, as
    // an author scrolling to it would: there the window has room below it for the whole list.
    await page.setViewportSize({ width: 1100, height: 640 });
    await destinationSelect(page).evaluate((el) =>
      (el as unknown as { scrollIntoView(o: { block: string }): void }).scrollIntoView({ block: 'start' })
    );
    const scrolled = () => page.evaluate<number>(`document.querySelector('[role="dialog"] .modal-body').scrollTop`);
    const before = await scrolled();
    await destinationSelect(page).click();
    await expect.poll(() => destinationSelect(page).getAttribute('aria-expanded')).toBe('true');
    // Each option is drawn in full inside the window and inside the list, and nothing the dialog holds covers it.
    const seen = () =>
      page.evaluate<
        { name: string; inside: boolean; top: boolean }[]
      >(`[...document.querySelectorAll('[data-testid="publish-destination-list"] [role="option"]')].filter((el) => el.getClientRects().length).map((el) => {
        const r = el.getBoundingClientRect();
        const list = el.closest('[role="listbox"]').getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 3);
        return { name: document.getElementById(el.getAttribute('aria-labelledby')).textContent, inside: r.top >= 0 && r.bottom <= innerHeight && r.top >= list.top && r.bottom <= list.bottom, top: el.contains(hit) };
      })`);
    await expect
      .poll(seen)
      .toEqual(['Cloudflare', 'Netlify', 'Vercel', 'Web server', 'Git repository'].map((name) => ({ name, inside: true, top: true })));
    // In the body, out of the dialog's scrolling, and still the list its select controls.
    expect(
      await page.evaluate(
        `(() => { const list = document.querySelector('[data-testid="publish-destination-list"]'); return [list.parentElement === document.body, document.querySelector('[data-testid="publish-destination"] [role="combobox"]').getAttribute('aria-controls') === list.id]; })()`
      )
    ).toEqual([true, true]);
    // The dialog stayed where it was: its select is still in view, under the list's edge or over it.
    expect(await scrolled()).toBe(before);
    const button = (await destinationSelect(page).boundingBox())!;
    const body = (await page.locator('[role="dialog"] .modal-body').boundingBox())!;
    expect(button.y).toBeGreaterThanOrEqual(body.y);
    expect(button.y + button.height).toBeLessThanOrEqual(body.y + body.height);
    // Still the select's list: a press on an option chooses it and closes the list.
    await destinationOption(page, 'Git repository', false).click();
    await expect.poll(() => destinationSelect(page).getAttribute('aria-expanded')).toBe('false');
    expect(await destinationOption(page, 'Git repository').getAttribute('aria-selected')).toBe('true');

    // A window too short for the list on either side: it takes the roomier one, inside the window, and scrolls within
    // itself, so End still shows the last destination in full (and the dialog still doesn't move).
    await page.setViewportSize({ width: 1100, height: 300 });
    await destinationSelect(page).scrollIntoViewIfNeeded();
    const held = await scrolled();
    await destinationSelect(page).focus();
    await page.keyboard.press('Home');
    await expect.poll(() => destinationSelect(page).getAttribute('aria-expanded')).toBe('true');
    // The active option's name, whether it is in full view inside the list, whether the list scrolls within itself and
    // sits inside the window, and whether Git is in full view.
    const fit = () =>
      page.evaluate<[string, boolean, boolean, boolean, boolean]>(`(() => {
        const list = document.querySelector('[data-testid="publish-destination-list"]');
        const l = list.getBoundingClientRect();
        const shows = (el) => { const r = el.getBoundingClientRect(); return r.top >= l.top && r.bottom <= l.bottom; };
        const active = document.getElementById(document.querySelector('[data-testid="publish-destination"] [role="combobox"]').getAttribute('aria-activedescendant'));
        const git = [...list.querySelectorAll('[role="option"]')].at(-1);
        return [document.getElementById(active.getAttribute('aria-labelledby')).textContent, shows(active), list.scrollHeight > list.clientHeight, l.top >= 8 && l.bottom <= innerHeight - 8 && l.left >= 8 && l.right <= innerWidth - 8, shows(git)];
      })()`);
    await expect.poll(fit).toEqual(['Cloudflare', true, true, true, false]);
    await page.keyboard.press('End');
    await expect.poll(fit).toEqual(['Git repository', true, true, true, true]);
    await page.keyboard.press('Home');
    await expect.poll(fit).toEqual(['Cloudflare', true, true, true, false]);
    expect(await scrolled()).toBe(held);
    // Open as the window changes, it stays inside it.
    await page.setViewportSize({ width: 1100, height: 260 });
    await expect.poll(async () => (await fit()).slice(2, 4)).toEqual([true, true]);
    // The dialog scrolled until the select is out of sight closes it.
    await page.evaluate(
      `(() => { const body = document.querySelector('[role="dialog"] .modal-body'); body.scrollTop = body.scrollHeight; })()`
    );
    await expect.poll(() => destinationSelect(page).getAttribute('aria-expanded')).toBe('false');
    expect(await page.getByTestId('publish-destination-list').isHidden()).toBe(true);
  });

  it('recommends Cloudflare to someone with no host yet, and says each free plan with links to it and to a free account (#2663)', async () => {
    await open({ setup: 'window.__binding = null; window.__connected = [];' });
    const host = page.getByTestId('publish-host');
    const plan = page.getByTestId('host-plan');
    // The line is there once the connections are read: the host shown by then is the one recommended.
    await plan.waitFor();
    expect(await host.getAttribute('data-host')).toBe('cloudflare');
    expect(await destinationOption(page, 'Cloudflare').getAttribute('aria-selected')).toBe('true');
    const expected = [
      {
        name: 'Cloudflare',
        line: 'Puts your website online for free. Business sites are allowed, with unlimited visitors.',
        plans: 'https://www.cloudflare.com/plans/developer-platform/',
        signUp: 'https://dash.cloudflare.com/sign-up'
      },
      {
        name: 'Netlify',
        line: 'Puts your website online, free up to a monthly allowance. Each publish uses part of it, and if it runs out every site on the account pauses until the next billing month.',
        plans: 'https://www.netlify.com/pricing/',
        signUp: 'https://app.netlify.com/signup'
      },
      {
        name: 'Vercel',
        line: 'Puts your website online. The free plan is for personal, non-commercial sites: business sites need a paid plan.',
        plans: 'https://vercel.com/pricing',
        signUp: 'https://vercel.com/signup'
      }
    ];
    for (const { name, line, plans, signUp } of expected) {
      await chooseDestination(page, name);
      await expect.poll(() => plan.innerText()).toContain(line);
      expect(await plan.count()).toBe(1);
      // The recommendation is said in words, never a tag (#4003): first in Cloudflare's line in the list and in its plan
      // line under the select, so its plan reads as the reason. Each option is named by its host alone.
      const recommended = name === 'Cloudflare';
      expect((await plan.innerText()).startsWith('Recommended for this site. Puts your website online')).toBe(recommended);
      expect(
        (await destinationOption(page, name).locator('.option-select-detail').textContent())!.startsWith('Recommended for this site. ')
      ).toBe(recommended);
      expect(await page.locator(`[id="${await destinationOption(page, name).getAttribute('aria-labelledby')}"]`).textContent()).toBe(name);
      expect(await destinationSelect(page).innerText()).toBe(name);
      await page.evaluate('window.__calls = []');
      await plan.getByRole('button', { name: `See ${name}’s plans` }).click();
      // The free account is offered in the host's own controls, with its connect step, and neither link connects anything.
      await host
        .locator('form')
        .getByRole('button', { name: `Create a free ${name} account` })
        .click();
      expect(await page.evaluate('window.__calls')).toEqual([
        ['open', plans],
        ['open', signUp]
      ]);
      // Nor sends the form it is in, which would ask for the missing token.
      expect(await host.getByRole('alert').count()).toBe(0);
    }
  });

  describe('a first publish’s choice between a free host and the one they have (#5745)', () => {
    const FIRST = 'window.__binding = null; window.__connected = [];';
    const WORKERS = `${FIRST} window.__cfTargets = { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } };`;
    const choice = () => page.getByTestId('publish-host-choice');
    const card = (name: string) => choice().getByRole('radio', { name });
    const FREE = 'Use a free hosting service';
    const OWN = 'Keep your existing web host';
    const checked = async () => [await card(FREE).getAttribute('aria-checked'), await card(OWN).getAttribute('aria-checked')];
    const fit = () => page.getByTestId('publish-host-fit').innerText();
    const withForm = (props: Record<string, unknown>, node = false) => {
      const state = blank();
      const id = installComponent(state, 'contact.form');
      state.components[id] = { ...withBuiltin(state.components[id]), id };
      const form = makeInstance(state.components[id], props);
      const home = Object.values(state.pages)[0];
      home.nodes[form.id] = form;
      home.rootIds.push(form.id);
      return node ? { ...state, site: { ...state.site, deployTarget: 'node' as const } } : state;
    };

    it('sets the two side by side for a static site, one press from the web host’s own controls', async () => {
      await open({ setup: FIRST });
      await choice().waitFor();
      expect(await checked()).toEqual(['true', 'false']);
      expect(await choice().innerText()).toContain('cPanel, SFTP or FTPS.');
      expect(await choice().innerText()).toContain('Vercel’s free plan is for personal, non-commercial sites only.');
      await expect.poll(fit).toBe('Your website is a static site, which Cloudflare serves as it is.');
      await card(OWN).click();
      await page.getByTestId('web-server-host').waitFor();
      expect(await checked()).toEqual(['false', 'true']);
      expect(await destinationSelect(page).innerText()).toBe('Web server');
      expect(await fit()).toBe('Your website is a static site, so any web host can serve it.');
      // The list and the cards are one choice, whichever is used.
      await chooseDestination(page, 'Vercel');
      await expect.poll(checked).toEqual(['true', 'false']);
      // Home on the card already chosen keeps the service picked below.
      await card(FREE).press('Home');
      expect(await destinationSelect(page).innerText()).toBe('Vercel');
      await chooseDestination(page, 'Git repository');
      await expect.poll(checked).toEqual(['false', 'false']);
      expect(await page.getByTestId('publish-host-fit').count()).toBe(0);
      await card(OWN).click();
      expect(await destinationSelect(page).innerText()).toBe('Web server');
    });

    it('says the host’s address is enough to start with, while there is no Public URL to keep (#6835)', async () => {
      const said = (p: Page) => p.getByTestId('publish-host-address');
      await open({ state: blank(''), setup: FIRST });
      await expect
        .poll(() => said(page).innerText())
        .toBe(
          'No web address yet? Your website can start at one Cloudflare gives it, and use a domain you own later. SiteOrigin Studio can fill in the Public URL when you publish.'
        );
      await chooseDestination(page, 'Netlify');
      await expect.poll(() => said(page).innerText()).toContain('start at one Netlify gives it');
      await chooseDestination(page, 'Git repository');
      expect(await said(page).count()).toBe(0);
      // Neither gives an address: the web host's is the author's own, and Git says nothing of where its host serves.
      await card(OWN).click();
      expect(await said(page).count()).toBe(0);
      await chooseDestination(page, 'Git repository');
      expect(await said(page).count()).toBe(0);
      await page.context().close();
      // Content mode changes no settings, so nothing is promised of the Public URL.
      const content = blank('');
      content.manifest.editingMode = 'content';
      await open({ state: content, setup: FIRST });
      await expect.poll(() => said(page).innerText()).toContain('use a domain you own later.');
      expect(await said(page).innerText()).not.toContain('Public URL');
      await page.context().close();
      // A stand-in address counts as none: a publish replaces it.
      await open({ state: blank('https://example.com'), setup: FIRST });
      await expect.poll(() => said(page).count()).toBe(1);
      await page.context().close();
      // An address or a folder of their own, a project that publishes somewhere already (either way, or handed over), and
      // one whose hosts or repository can't be read.
      const handed = blank('');
      handed.handover = {
        schemaVersion: SCHEMA_VERSION,
        note: '',
        published: { provider: 'cloudflare', kind: 'pages', siteName: 'harbour' }
      } as ProjectState['handover'];
      const unread = (key: string) =>
        HOSTING_BRIDGE.replace(
          `key === '${key}' ? async () =>`,
          `key === '${key}' ? async () => window.__fails ? { ok: false, code: 'failed', message: 'Out of reach.' } :`
        );
      const fails = `${FIRST} window.__fails = true;`;
      for (const opts of [
        { setup: FIRST },
        { state: blank('/handbook'), setup: FIRST },
        { state: blank('') },
        { state: blank(''), setup: `window.__other = { ...window.__binding, id: 'other', mode: 'full' }; ${FIRST}` },
        { state: handed, setup: FIRST },
        { state: blank(''), setup: fails, bridge: unread('hostingStatus') },
        { state: blank(''), setup: fails, bridge: unread('gitRemoteStatus') }
      ]) {
        await open(opts);
        await page.getByTestId('publish-host').waitFor({ state: 'attached' });
        // Long enough for every read to answer: the hosts that can't be read have no other sign once they have.
        await page.waitForTimeout(300);
        expect(await said(page).count()).toBe(0);
        await page.context().close();
      }
      await open({ setup: FIRST });
    });

    it('opens again on the destination chosen before anything is published, and forgets it once there is a target (#6835)', async () => {
      await open({ state: blank(''), setup: FIRST });
      await choice().waitFor();
      await chooseDestination(page, 'Netlify');
      await page.evaluate('window.__reopen()');
      await choice().waitFor();
      expect(await destinationSelect(page).innerText()).toBe('Netlify');
      await chooseDestination(page, 'Git repository');
      await page.evaluate('window.__reopen()');
      await choice().waitFor();
      expect(await destinationSelect(page).innerText()).toBe('Git repository');
      // Another project opens on its own, with Publish still open or opened again, and remembers its own choice.
      await page.evaluate("window.__setOpening('w2')");
      await expect.poll(() => destinationSelect(page).innerText()).toBe('Cloudflare');
      await chooseDestination(page, 'Vercel');
      const kept = () => page.evaluate('window.__store.getState().publishChoice');
      await expect.poll(kept).toEqual({ workspaceKey: 'w2', destination: 'vercel' });
      await page.evaluate('window.__reopen()');
      await choice().waitFor();
      expect(await destinationSelect(page).innerText()).toBe('Vercel');
      await page.context().close();
      // A project that turns out to publish somewhere opens there, whatever was chosen before.
      for (const destination of ['vercel', 'git']) {
        await open({ state: blank('') });
        await page.evaluate(
          `window.__store.setState({ publishChoice: { workspaceKey: 'w1', destination: '${destination}' } }); window.__reopen()`
        );
        await expect.poll(kept).toBeNull();
        await expect.poll(() => page.getByTestId('publish-host').getAttribute('data-host')).toBe('netlify');
        if (destination === 'vercel') await page.context().close();
      }
    });

    it('opens on the Git repository the project publishes to, not on a host only looked at (#6835)', async () => {
      const bridge = HOSTING_BRIDGE.replace(
        "key === 'gitRemoteStatus' ? async () => ({ ok: true, remote: null })",
        "key === 'gitRemoteStatus' ? async () => ({ ok: true, remote: { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null } })"
      );
      expect(bridge).not.toBe(HOSTING_BRIDGE);
      await open({ bridge, setup: FIRST });
      await expect.poll(() => destinationSelect(page).innerText()).toBe('Git repository');
      await page.evaluate("window.__store.setState({ publishChoice: { workspaceKey: 'w1', destination: 'netlify' } }); window.__reopen()");
      await expect.poll(() => destinationSelect(page).innerText()).toBe('Git repository');
      await chooseDestination(page, 'Netlify');
      await expect.poll(() => destinationSelect(page).innerText()).toBe('Netlify');
      expect(await page.evaluate('window.__store.getState().publishChoice')).toBeNull();
      await page.evaluate('window.__reopen()');
      await expect.poll(() => destinationSelect(page).innerText()).toBe('Git repository');
    });

    it('settles on where the project publishes whichever is read first, but never under the author’s hand (#6835)', async () => {
      // Each read answers when the test lets it.
      const bridge = HOSTING_BRIDGE.replace(
        "key === 'gitRemoteStatus' ? async () => ({ ok: true, remote: null })",
        "key === 'gitRemoteStatus' ? async () => (window.__holdGit && (await new Promise((r) => (window.__releaseGit = r))), { ok: true, remote: window.__git ?? null })"
      ).replace(
        "key === 'hostingStatus' ? async () =>",
        "key === 'hostingStatus' ? async () => (window.__holdHosts && (await new Promise((r) => (window.__releaseHosts = r))), 0) ||"
      );
      const GIT =
        "window.__git = { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/team/site.git', branch: 'main', acknowledged: null };";
      const HELD = 'window.__holdGit = window.__holdHosts = true;';
      const OTHER = `window.__other = { ...window.__binding, id: 'other', mode: 'full' }; ${FIRST}`;
      const kept = () => page.evaluate('window.__store.getState().publishChoice');
      const remembered = () =>
        page.evaluate(
          "window.__store.setState({ publishChoice: { workspaceKey: 'w1', destination: 'vercel' } }); window.__releaseGit = window.__releaseHosts = null; window.__reopen()"
        );
      const release = async (which: string) => {
        await expect.poll(() => page.evaluate(`!!window.__release${which}`)).toBe(true);
        await page.evaluate(`window.__release${which}()`);
        await page.waitForTimeout(150);
      };
      for (const order of [
        ['Git', 'Hosts'],
        ['Hosts', 'Git']
      ]) {
        await open({ bridge, setup: `${OTHER} ${GIT} ${HELD}` });
        await remembered();
        for (const which of order) await release(which);
        await expect.poll(() => destinationSelect(page).innerText()).toBe('Git repository');
        await page.context().close();
      }
      // The author at the destination's controls as the repository is read: what they are using stays.
      await open({ bridge, setup: `${FIRST} ${GIT} ${HELD}` });
      await remembered();
      await destinationSelect(page).focus();
      await release('Hosts');
      await release('Git');
      expect(await destinationSelect(page).innerText()).toBe('Vercel');
      await page.context().close();
      // Chosen before the target is read: shown as chosen, and not remembered once there is a target.
      await open({ bridge, setup: HELD });
      await chooseDestination(page, 'Vercel');
      await expect.poll(kept).toEqual({ workspaceKey: 'w1', destination: 'vercel' });
      await release('Hosts');
      await expect.poll(kept).toBeNull();
    });

    it('says where a static site’s built-in forms run', async () => {
      const state = withForm({ provider: 'builtin' });
      await open({ state: { ...state, site: { ...state.site, deployTarget: 'static' } }, setup: FIRST });
      await expect.poll(fit).toContain('Cloudflare Pages also runs its built-in forms');
      await card(OWN).click();
      await expect.poll(fit).toContain('Its built-in forms won’t work on your web host as a static site. Cloudflare can run them.');
    });

    it('recommends no host a form of the website can’t send from', async () => {
      await open({ state: withForm({ provider: 'netlify', formName: 'enquiries' }), setup: FIRST });
      await expect.poll(fit).toContain('Its Netlify Forms won’t work on Cloudflare: they only receive messages on Netlify.');
      expect(await page.getByTestId('host-plan').innerText()).not.toContain('Recommended');
      expect(await destinationOption(page, 'Cloudflare').locator('.option-select-detail').textContent()).not.toContain('Recommended');
    });

    it('says what a site with a server needs of each, and leaves out a web host that can’t take one', async () => {
      const full = withForm({ provider: 'builtin' }, true);
      await open({
        state: full,
        setup: `${WORKERS} window.__webServerTargets = { app: { modes: ['full'], env: false, domains: false } };`
      });
      await expect
        .poll(fit)
        .toBe('Your website needs a server, which Cloudflare runs as a Worker. That server also runs its built-in forms.');
      await card(OWN).click();
      await expect.poll(fit).toContain('your web host has to run Node.js apps, such as with cPanel’s Setup Node.js App.');
      await page.context().close();
      await open({ state: full, setup: WORKERS });
      await choice().waitFor();
      expect(await card(OWN).isDisabled()).toBe(true);
      expect(await checked()).toEqual(['true', 'false']);
    });

    it.each([
      ['leads', null, 1],
      ['no longer leads', RECEIPT, 0]
    ])('a published preview %s to a live publish first for a domain, by whether one was made', async (_, receipt, count) => {
      await open({ setup: `window.__binding = { ...window.__binding, receipt: ${JSON.stringify(receipt)} };` });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      const preview = { deployId: 'preview-1', url: 'https://preview-1--test-studio.netlify.app', publishedAt: RECEIPT.publishedAt };
      await page.evaluate(`window.__settlePublish(${JSON.stringify({ ok: true, preview, previewSaved: true, warnings: [], notes: [] })})`);
      await page.getByTestId('publish-preview-done').waitFor();
      const pointer = page.getByTestId('publish-preview-domain');
      expect(await pointer.allInnerTexts()).toEqual(
        count ? ['To use your own domain, publish the website live first. You can then add the domain here.'] : []
      );
    });

    it('says beside the kept preview that the website has changed since, or that it can’t tell, before it is shared or published live (#6977)', async () => {
      const kept = (deployId: string) => ({
        deployId,
        url: `https://${deployId}--test-studio.netlify.app/`,
        digest: 'a'.repeat(64),
        revision: 1,
        createdAt: RECEIPT.publishedAt,
        day: '2026-11-29',
        at: 1
      });
      await open({
        setup: `window.__previews = true; window.__binding = { ...window.__binding, preview: ${JSON.stringify(kept('dpl-1'))} };`
      });
      await page.getByTestId('publish-preview-card').waitFor();
      const said = page.getByTestId('publish-preview-since');
      const tell = (since: { deployId: string; state: string }, bindingId = 'hb_0123456789abcdef01234567') => {
        const preview = { url: 'https://preview.example/', createdAt: '2026-05-05T09:00:00.000Z', ...since };
        const hostTarget = { bindingId, host: 'Netlify', site: 'x', provider: 'netlify', state: 'never', preview };
        const publishStatus = { state: 'never', by: 'host', host: 'Netlify', site: 'x', address: 'x', hostTarget };
        return page.evaluate(
          `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: ${JSON.stringify(publishStatus)} } }))`
        );
      };
      // Nothing is said before it is read, nor of a match, which only publishing it live finds.
      expect(await said.count()).toBe(0);
      await tell({ deployId: 'dpl-1', state: 'changes' });
      await said.waitFor();
      const CHANGED =
        'The website has changed since this preview was built. The preview may be missing your latest edits. Publish a new preview to include them.';
      expect(await said.innerText()).toBe(CHANGED);
      // Heard with the buttons that share it or publish it live, which stay ready: publishing it live checks for itself.
      const promote = page.getByTestId('publish-preview-promote');
      const heard = async (note: Locator) => {
        for (const button of [promote, page.getByTestId('publish-preview-card').getByRole('button', { name: 'Copy address' })]) {
          const ids = (await button.getAttribute('aria-describedby'))!.split(' ');
          expect(ids).toContain(await note.getAttribute('id'));
          expect(await button.getAttribute('aria-disabled')).toBeNull();
        }
      };
      await heard(said);
      await tell({ deployId: 'dpl-1', state: 'same' });
      await expect.poll(() => said.count()).toBe(0);
      await tell({ deployId: 'dpl-1', state: 'unknown' });
      expect(await said.innerText()).toBe('SiteOrigin Studio can’t tell whether the website has changed since this preview was built.');
      await heard(said);
      // What was read of another preview is never said of this one.
      await tell({ deployId: 'dpl-0', state: 'changes' });
      await expect.poll(() => said.count()).toBe(0);
      await tell({ deployId: 'dpl-1', state: 'changes' });
      await said.waitFor();
      await tell({ deployId: 'dpl-1', state: 'changes' }, 'hb_fedcba9876543210fedcba98');
      await expect.poll(() => said.count()).toBe(0);
      // Password protected since: no new preview can be made, so none is asked for.
      const visibility = (to: string) =>
        page.evaluate(
          `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, visibility: '${to}' } } } }))`
        );
      await visibility('password');
      await tell({ deployId: 'dpl-1', state: 'changes' });
      await page.getByTestId('publish-preview-protected').waitFor();
      expect(await said.innerText()).toBe(CHANGED.replace(' Publish a new preview to include them.', ''));
      await visibility('public');
      // Edits saved while a new one was built are said once, by its result, until the website is as it was built from.
      await page.getByTestId('publish-preview-again').click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      const next = kept('dpl-2');
      await page.evaluate(`window.__binding = { ...window.__binding, preview: ${JSON.stringify(next)} }`);
      await tell({ deployId: 'dpl-2', state: 'changes' });
      await page.evaluate(
        `window.__settlePublish(${JSON.stringify({ ok: true, preview: next, previewSaved: true, warnings: [], notes: [], laterEdits: true })})`
      );
      const later = page.getByTestId('publish-later-edits');
      await later.waitFor();
      await expect.poll(() => page.getByTestId('publish-preview-url').innerText()).toContain('dpl-2');
      expect(await said.count()).toBe(0);
      await heard(later);
      // One that can’t be compared any more says so too.
      await tell({ deployId: 'dpl-2', state: 'unknown' });
      await said.waitFor();
      await heard(said);
      await tell({ deployId: 'dpl-2', state: 'same' });
      await expect.poll(() => later.count()).toBe(0);
      expect(await said.count()).toBe(0);
    });

    it('waits for the site type to settle, so a static folder is never set up for a site that needs a server', async () => {
      await open({ setup: `${FIRST} window.__routes = ['/api/search']; window.__refuseApply = true;`, developer: false });
      await page.getByTestId('publish-mode-pending').waitFor();
      expect(await choice().count()).toBe(0);
      expect(await page.getByTestId('host-plan').innerText()).not.toContain('Recommended');
    });

    it('stays out of the way when the Git repository can’t be read, which isn’t having none', async () => {
      const failed = HOSTING_BRIDGE.replace(
        "key === 'gitRemoteStatus' ? async () => (",
        "key === 'gitRemoteStatus' ? async () => (window.__gitAsked = true, window.__gitFails) ? { ok: false, message: 'Out of reach.' } : ("
      );
      expect(failed).not.toBe(HOSTING_BRIDGE);
      await open({ bridge: failed, setup: `${FIRST} window.__gitFails = true;` });
      await expect.poll(() => page.evaluate('window.__gitAsked')).toBe(true);
      await page.getByTestId('host-plan').waitFor();
      await page.waitForTimeout(200);
      expect(await choice().count()).toBe(0);
    });

    it('stays out of the way when where the project publishes can’t be read', async () => {
      const failed = HOSTING_BRIDGE.replace(
        "key === 'hostingStatus' ? async () =>",
        "key === 'hostingStatus' ? async () => window.__statusFails ? { ok: false, code: 'failed', message: 'The hosts are out of reach.' } :"
      );
      expect(failed).not.toBe(HOSTING_BRIDGE);
      await open({ bridge: failed, setup: `${FIRST} window.__statusFails = true;` });
      await expect.poll(() => page.locator('.publish-problem').innerText()).toContain('The hosts are out of reach.');
      expect(await choice().count()).toBe(0);
    });

    it('is left out for a project with a target, or an account already connected', async () => {
      await open();
      await page.getByTestId('publish-target').waitFor();
      expect(await choice().count()).toBe(0);
      await page.context().close();
      await open({ setup: "window.__binding = null; window.__connected = ['cloudflare'];" });
      await page.getByTestId('publish-host').getByRole('button', { name: 'Disconnect' }).waitFor();
      expect(await choice().count()).toBe(0);
    });
  });

  // What choosing a host costs is said under its connect step: once the host is connected, it has been chosen.
  it('offers no free account, and no plan, at a host already connected (#2663)', async () => {
    await open({ setup: "window.__binding = null; window.__connected = ['cloudflare', 'netlify', 'vercel'];" });
    const host = page.getByTestId('publish-host');
    for (const name of ['Cloudflare', 'Netlify', 'Vercel']) {
      await chooseDestination(page, name);
      await host.getByRole('button', { name: 'Disconnect' }).waitFor();
      expect(await page.getByTestId('host-plan').count()).toBe(0);
      expect(await host.getByRole('button', { name: /Create a free/ }).count()).toBe(0);
    }
    // Disconnected, the host's plan and its free account are offered again.
    await host.getByRole('button', { name: 'Disconnect' }).click();
    await answerDisconnect(page, 'Disconnect');
    await expect.poll(() => page.getByTestId('host-plan').innerText()).toContain('See Vercel’s plans');
    expect(await host.getByRole('button', { name: 'Create a free Vercel account' }).count()).toBe(1);
  });

  it('says no plan until the shown host is settled, so focus never keeps the wrong one shown (#2663)', async () => {
    const held = HOSTING_BRIDGE.replace(
      "key === 'hostingStatus' ? async () =>",
      "key === 'hostingStatus' ? async () => (await new Promise((r) => (window.__releaseStatus = r)), 0) ||"
    );
    expect(held).not.toBe(HOSTING_BRIDGE);
    // Its plan is said while it is not connected: the token behind the target was removed.
    await open({ bridge: held, setup: 'window.__connected = [];' });
    await expect.poll(() => page.getByTestId('publish-host').innerText()).toContain('Checking the connection…');
    expect(await page.getByTestId('host-plan').count()).toBe(0);
    // Netlify is where the project publishes.
    await page.evaluate('window.__releaseStatus()');
    await expect.poll(() => page.getByTestId('host-plan').innerText()).toContain('See Netlify’s plans');
    expect(await page.getByTestId('publish-host').getAttribute('data-host')).toBe('netlify');
  });

  it('still says the shown host’s plan when the connections can’t be read (#2663)', async () => {
    const failed = HOSTING_BRIDGE.replace(
      "key === 'hostingStatus' ? async () =>",
      "key === 'hostingStatus' && window.__statusFails ? async () => ({ ok: false, code: 'failed', message: 'The hosts are out of reach.' }) : key === 'hostingStatus' ? async () =>"
    );
    expect(failed).not.toBe(HOSTING_BRIDGE);
    await open({ bridge: failed, setup: 'window.__binding = null; window.__statusFails = true;' });
    await expect.poll(() => page.locator('.publish-problem').innerText()).toContain('The hosts are out of reach.');
    await expect.poll(() => page.getByTestId('host-plan').innerText()).toContain('See Cloudflare’s plans');
    expect(await page.getByTestId('publish-hosts').innerText()).not.toContain('Create a free');
  });

  it('draws every host’s mark from the one table, in its panel and its switcher option alike', async () => {
    // Connected, so each panel has the head that draws its mark.
    await open({ setup: "window.__binding = null; window.__connected = ['cloudflare', 'netlify', 'vercel'];" });
    for (const provider of HOSTING_PROVIDERS) {
      await chooseDestination(page, HOSTING_PROVIDER_LABELS[provider]);
      await expect.poll(() => page.getByTestId('publish-host').getAttribute('data-host')).toBe(provider);
      // The switcher's mark, on its option and on the select showing the option chosen: beside the name, so hidden
      // from assistive technology, and the same size for every host.
      expect(
        await destinationOption(page, HOSTING_PROVIDER_LABELS[provider]).locator(`svg[data-host-mark="${provider}"] path`).getAttribute('d')
      ).toBe(HOST_MARK_PATHS[provider]);
      const icon = destinationSelect(page).locator(`svg[data-host-mark="${provider}"]`);
      expect(await icon.locator('path').getAttribute('d')).toBe(HOST_MARK_PATHS[provider]);
      expect(await icon.getAttribute('aria-hidden')).toBe('true');
      const box = (await icon.boundingBox())!;
      expect([box.width, box.height]).toEqual([16, 16]);
      // The select above the panel draws the mark (#2866): the panel doesn't draw it again.
      expect(await page.getByTestId('publish-host').locator('svg[data-host-mark]').count()).toBe(0);
    }
    // The target card's mark, for the host it publishes to, is drawn from the same path.
    await page.context().close();
    await open();
    const mark = page.getByTestId('publish-target').locator('svg[data-host-mark="netlify"]');
    expect(await mark.count()).toBe(1);
    expect(await mark.locator('path').getAttribute('d')).toBe(HOST_MARK_PATHS.netlify);
  });
  describe('Cloudflare (#2499)', () => {
    const host = () => page.getByTestId('host-panel-cloudflare');
    const calls = () => page.evaluate<unknown[][]>('window.__calls');
    const released = (name: string) => expect.poll(() => page.evaluate(`typeof window.__cf.release.${name}`)).toBe('function');
    const showCloudflare = async () => {
      await chooseDestination(page, 'Cloudflare');
      await host().waitFor();
    };
    const row = (url: string) => host().getByTestId('cloudflare-projects').locator('li', { hasText: url });
    /** A target that can be published to folds the destinations behind its Change, which opens them on its own host. */
    const change = () => page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true }).click();

    it('draws its whole brand mark, beside its name, in the text colour of either appearance', async () => {
      // The destination select draws the chosen host's mark beside its name (#2866): the panel's head, once connected,
      // keeps only the name, for readers of the region alone.
      await open({ setup: "window.__binding = null; window.__connected = ['cloudflare'];" });
      await showCloudflare();
      const mark = destinationSelect(page).locator('svg[data-host-mark="cloudflare"]');
      expect(await mark.count()).toBe(1);
      // Decorative: the name beside it says the host, so the mark is hidden from assistive technology.
      expect(await mark.getAttribute('aria-hidden')).toBe('true');
      expect(await host().getByRole('img').count()).toBe(0);
      expect(await destinationSelect(page).getByRole('img').count()).toBe(0);
      expect(await destinationSelect(page).locator('.option-select-name').innerText()).toMatch(/^Cloudflare(\n|$)/);
      expect(await host().locator('.host-panel-title strong').textContent()).toBe('Cloudflare Pages');
      expect(await mark.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(await mark.locator('path').getAttribute('d')).toBe(HOST_MARK_PATHS.cloudflare);
      // The host switcher's option carries the mark beside the name too, hidden from assistive technology.
      const option = destinationOption(page, 'Cloudflare');
      expect(await option.locator('svg[data-host-mark="cloudflare"]').getAttribute('aria-hidden')).toBe('true');
      // What the path is painted with, the colour of the host's name beside it, and how much of the box it fills.
      const paint = () =>
        page.evaluate<{ fill: string; title: string; width: number; height: number }>(`(() => {
          const select = document.querySelector('[data-testid="publish-destination"] [role="combobox"]');
          const path = select.querySelector('svg[data-host-mark="cloudflare"] path');
          const box = path.getBBox();
          return { fill: getComputedStyle(path).fill, title: getComputedStyle(select.querySelector('.option-select-name')).color, width: box.width, height: box.height };
        })()`);
      await page.evaluate(`document.documentElement.dataset.appearance = 'light'`);
      const light = await paint();
      await page.evaluate(`document.documentElement.dataset.appearance = 'dark'`);
      const dark = await paint();
      expect(light.fill).toBe(light.title);
      expect(dark.fill).toBe(dark.title);
      expect(dark.fill).not.toBe(light.fill);
      for (const p of [light, dark]) expect(p.width * p.height).toBeGreaterThan(20 * 8);
    });

    it('connects a token, emptying the field as it is sent, and links to where a token is made with the permission it needs', async () => {
      await open({ setup: 'window.__binding = null;' });
      await showCloudflare();
      // The permission it needs, folded under the line of what is needed.
      await host().getByText('Which permissions it needs').click();
      expect(await host().innerText()).toContain('Account › Cloudflare Pages › Edit');
      // And the ones custom domains on Cloudflare's DNS need (#2646).
      expect(await host().innerText()).toMatch(
        /To use your own domain with its DNS on Cloudflare, it also needs Zone › Zone › Read and Zone › DNS › Edit\. Otherwise leave these out\./
      );
      // The token page with every permission publishing needs filled in (#2632).
      await host().getByRole('button', { name: 'Create an API token' }).click();
      await expect.poll(calls).toContainEqual(['open', CLOUDFLARE_TOKEN_TEMPLATE_URL]);
      const field = host().getByLabel('API token', { exact: true });
      expect(await field.getAttribute('type')).toBe('password');

      await page.evaluate(`window.__cf.refuse = 'Cloudflare refused the API token. It may be mistyped, rolled or expired.'`);
      await field.fill('cf-token-0123456789abcdef');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect
        .poll(() => host().getByRole('alert').innerText())
        .toBe('Cloudflare refused the API token. It may be mistyped, rolled or expired.');
      expect(await field.inputValue()).toBe('');

      // Accepted: the field is empty while Cloudflare is still being asked, not only once the form goes.
      await page.evaluate(`window.__cf.refuse = undefined; window.__cf.hold.connect = true`);
      await field.fill('cf-token-fedcba9876543210');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await released('connect');
      expect(await field.inputValue()).toBe('');
      await page.evaluate('window.__cf.release.connect()');
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
      expect((await calls()).filter((c) => c[0] === 'connect')).toEqual([
        ['connect', 'cloudflare', 'cf-token-0123456789abcdef'],
        ['connect', 'cloudflare', 'cf-token-fedcba9876543210']
      ]);
      // Its Pages projects are read once connected; a Worker is not offered for a static website.
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
      expect(await host().innerText()).not.toContain('studio-api');
    });

    it('picks an account when the token reaches several, and chooses that account’s project of the same name', async () => {
      await open({ setup: "window.__binding = null; window.__connected = ['cloudflare'];" });
      await showCloudflare();
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
      expect(await host().getByLabel('Account').inputValue()).toBe('acc-a');
      await host().getByLabel('Account').selectOption({ label: 'Agency' });
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site-b.pages.dev');
      // Publish is held while the target changes, so nothing goes to the target as it was.
      await page.evaluate('window.__cf.hold.bind = true');
      await chooseSite(host(), host().getByTestId('cloudflare-projects'), 'studio-site');
      await released('bind');
      expect(await publishButton().count()).toBe(0);
      await page.evaluate('window.__cf.release.bind()');
      await expect
        .poll(async () => (await calls()).filter((c) => c[0] === 'bind'))
        .toEqual([
          [
            'bind',
            {
              provider: 'cloudflare',
              accountId: 'acc-b',
              kind: 'pages',
              siteId: 'studio-site',
              siteName: 'studio-site',
              mode: 'static',
              accountName: 'Agency',
              connectionId: 'hc_0f0123456789abcdef012345'
            }
          ]
        ]);
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to studio-site on Cloudflare (Agency)');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // The destinations fold once it is chosen; opened again, the project in use is marked and offers no Use.
      await change();
      await expect.poll(() => row('studio-site-b.pages.dev').textContent()).toContain('Publishing here');
      expect(await row('studio-site-b.pages.dev').getByRole('button', { name: SITE_ACTION, includeHidden: true }).count()).toBe(0);
      // The other account's project of the same name is not the one chosen.
      await host().getByLabel('Account').selectOption({ label: 'Studio' });
      expect(await row('studio-site.pages.dev').getByRole('button', { name: SITE_ACTION, includeHidden: true }).count()).toBe(1);
      expect(await row('studio-site.pages.dev').textContent()).not.toContain('Publishing here');
    });

    describe('two saved tokens, one reaching both accounts and one only the second (#3080)', () => {
      const A = 'hc_0a0123456789abcdef012345';
      const B = 'hc_0b0123456789abcdef012345';
      // Token A (older) reaches Studio and Agency; token B (newer) only Agency.
      const TWO_TOKENS = `window.__connected = ['cloudflare']; window.__hostAccounts = { cloudflare: [{ id: '${A}', name: 'Studio', method: 'token' }, { id: '${B}', name: 'Agency', method: 'token' }] }; window.__cf.byToken = { '${A}': { ok: true, connectionId: '${A}', accounts: window.__cf.accounts, sites: window.__cf.sites }, '${B}': { ok: true, connectionId: '${B}', accounts: [window.__cf.accounts[1]], sites: window.__cf.sites.filter((s) => s.accountId === 'acc-b') } };`;
      const picker = () => host().getByTestId('cloudflare-account-select');
      const options = () => picker().locator('option').allInnerTexts();
      const tokenUsed = () => host().getByTestId('cloudflare-token-used').innerText();

      it('lists every account they reach once, in one picker, using the token this website publishes with', async () => {
        await open({
          setup: `${TWO_TOKENS} window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: '${A}', provider: 'cloudflare', accountId: 'acc-b', accountName: 'Agency', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null };`
        });
        // The card names the Cloudflare account the site is in, without a possessive.
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishes to studio-site on Cloudflare (Agency)');
        await change();
        await host().waitFor();
        await expect.poll(options).toEqual(['Studio', 'Agency']);
        // One picker: the tokens are not chosen in a second one.
        expect(await host().locator('select').count()).toBe(1);
        expect(await host().getByTestId('host-account-select').count()).toBe(0);
        expect(await host().getByText('Cloudflare account', { exact: true }).count()).toBe(1);
        // Agency, which both reach, is used with the token the website already publishes with, not the newest.
        expect(await picker().inputValue()).toBe('acc-b');
        await expect.poll(tokenUsed).toContain('Uses the token for Studio, which this website publishes with.');
        expect(await tokenUsed()).toContain('Use the token for Agency instead');
        // The head counts Cloudflare's accounts, not the tokens.
        expect(await host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
        expect(await page.evaluate('window.__cf.listedWith')).toEqual(expect.arrayContaining([A, B]));
        await expect.poll(() => row('studio-site-b.pages.dev').textContent()).toContain('Publishing here');
        // Chosen again after another account, Agency is still used with the website's token, not the newest.
        await picker().selectOption('acc-a');
        await expect.poll(tokenUsed).toContain('Uses the token for Studio, which this website publishes with.');
        await picker().selectOption('acc-b');
        await expect.poll(() => row('studio-site-b.pages.dev').textContent()).toContain('Publishing here');
        expect(await tokenUsed()).toContain('Uses the token for Studio, which this website publishes with.');
        // The other token that reaches it can be used instead: Agency stays chosen, read with that token.
        await host().getByRole('button', { name: 'Use the token for Agency instead' }).click();
        await expect.poll(tokenUsed).toContain('Uses the token for Agency.');
        expect(await picker().inputValue()).toBe('acc-b');
        await expect.poll(() => page.evaluate('window.__cf.listedWith.at(-1)')).toBe(B);
      });

      it('uses the newest token for an account both reach, and the one that reaches an account chosen', async () => {
        await open({ setup: `${TWO_TOKENS} window.__binding = null;` });
        await showCloudflare();
        await expect.poll(options).toEqual(['Studio', 'Agency']);
        expect(await picker().inputValue()).toBe('acc-b');
        await expect.poll(tokenUsed).toContain('Uses the token for Agency.');
        await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site-b.pages.dev');
        // Studio is reached only by the older token: choosing it uses that one, and lists its sites.
        await picker().selectOption('acc-a');
        await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
        await expect.poll(tokenUsed).toContain('Uses the token for Studio.');
        expect(await picker().inputValue()).toBe('acc-a');
        expect(await options()).toEqual(['Studio', 'Agency']);
        // Agency again: the newest token that reaches it, as nothing publishes there yet.
        await picker().selectOption('acc-b');
        await expect.poll(tokenUsed).toContain('Uses the token for Agency.');
        await expect.poll(() => page.evaluate('window.__cf.listedWith.at(-1)')).toBe(B);
        await picker().selectOption('acc-a');
        await expect.poll(tokenUsed).toContain('Uses the token for Studio.');
        await chooseSite(host(), host().getByTestId('cloudflare-projects'), 'studio-site');
        await expect
          .poll(async () => (await calls()).filter((c) => c[0] === 'bind'))
          .toEqual([
            [
              'bind',
              {
                provider: 'cloudflare',
                accountId: 'acc-a',
                kind: 'pages',
                siteId: 'studio-site',
                siteName: 'studio-site',
                mode: 'static',
                accountName: 'Studio',
                connectionId: A
              }
            ]
          ]);
      });

      it('says which token is used, and offers the other, when both reach only the same account', async () => {
        await open({ setup: `${TWO_TOKENS} window.__binding = null; window.__cf.byToken['${A}'] = window.__cf.byToken['${B}'];` });
        await showCloudflare();
        await expect.poll(options).toEqual(['Agency']);
        await expect.poll(tokenUsed).toContain('Uses the token for Agency.');
        expect(await host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to Agency');
        await host().getByRole('button', { name: 'Use the token for Studio instead' }).click();
        await expect.poll(tokenUsed).toContain('Uses the token for Studio.');
      });

      it('names every account a token reaches when asking before disconnecting it, as these accounts (#4428)', async () => {
        await open({ setup: `${TWO_TOKENS} window.__binding = null;` });
        await showCloudflare();
        // Studio is reached only by the token that reaches Agency too.
        await picker().selectOption('acc-a');
        await expect.poll(tokenUsed).toContain('Uses the token for Studio.');
        await host().getByRole('button', { name: 'Disconnect' }).click();
        const question = page.getByRole('dialog', { name: 'Disconnect Studio and Agency?' });
        await question.waitFor();
        const said = await question.innerText();
        expect(said).toContain(
          'Projects that publish with these accounts will ask for another account the next time you publish them, unless you connect them again.'
        );
        expect(said).not.toContain('this account');
        await question.getByRole('button', { name: 'Cancel', exact: true }).click();
        await question.waitFor({ state: 'detached' });
        expect((await calls()).filter((c) => c[0] === 'disconnect')).toEqual([]);
      });

      it('asks before disconnecting, naming the recent projects that publish with it, and leaves the other token’s accounts', async () => {
        await open({ setup: `${TWO_TOKENS} window.__binding = null; window.__users = { '${B}': ['Harbour Lane', 'Client site'] };` });
        await showCloudflare();
        await expect.poll(tokenUsed).toContain('Uses the token for Agency.');
        await host().getByRole('button', { name: 'Disconnect' }).click();
        const question = page.getByRole('dialog', { name: 'Disconnect Agency?' });
        await question.waitFor();
        expect(await question.innerText()).toContain(
          'Projects that publish with this account will ask for another account the next time you publish them, unless you connect it again.'
        );
        expect(await question.innerText()).toContain('Recent projects publish with it: Harbour Lane, Client site.');
        expect((await calls()).filter((c) => c[0] === 'users')).toEqual([['users', 'cloudflare', B]]);
        // Cancel forgets nothing, and nor does Escape.
        await question.getByRole('button', { name: 'Cancel', exact: true }).click();
        await question.waitFor({ state: 'detached' });
        await host().getByRole('button', { name: 'Disconnect' }).click();
        await question.waitFor();
        await page.keyboard.press('Escape');
        await question.waitFor({ state: 'detached' });
        expect((await calls()).filter((c) => c[0] === 'disconnect')).toEqual([]);
        expect(await picker().inputValue()).toBe('acc-b');
        // Asked again and confirmed: only that token goes, and Agency is still listed with the other.
        await host().getByRole('button', { name: 'Disconnect' }).click();
        await answerDisconnect(page, 'Disconnect');
        await expect.poll(() => page.evaluate('window.__cf.disconnected')).toEqual([B]);
        await expect.poll(options).toEqual(['Studio', 'Agency']);
        expect(await host().getByTestId('cloudflare-token-used').count()).toBe(0);
        expect(await host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
      });
    });

    it('publishes again once Cloudflare is connected again after a publish found its token refused (#2652)', async () => {
      await open({
        setup:
          "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];"
      });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        "window.__settlePublish({ ok: false, code: 'auth-rejected', message: 'Cloudflare refused the API token. It may be mistyped, rolled or expired: create a new token, then connect again.', warnings: [] })"
      );
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
      expect(await page.getByTestId('publish-target').innerText()).toContain(
        'Publishing waits until Cloudflare accepts the account again.'
      );
      await host().getByRole('button', { name: 'Disconnect' }).click();
      await answerDisconnect(page, 'Disconnect');
      await host().getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    });

    it('finds its site again, with the dialog still open, once the same account is disconnected and connected again (#4428)', async () => {
      const ID = 'hc_0f0123456789abcdef012345';
      await open({
        setup: `window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: '${ID}', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];`
      });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await change();
      await expect.poll(() => row('studio-site.pages.dev').textContent()).toContain('Publishing here');
      await host().getByRole('button', { name: 'Disconnect' }).click();
      await answerDisconnect(page, 'Disconnect');
      await expect
        .poll(() => page.getByTestId('publish-target').innerText())
        .toContain('Connect Cloudflare below to publish to this site.');
      // The same token again: the main process gives it the connection the target names, and the card shows it.
      await host().getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
      await expect.poll(() => page.getByTestId('publish-target').innerText()).not.toContain('Connect Cloudflare below');
      expect(await page.getByTestId('publish-target').innerText()).not.toContain('no longer connected');
      // Its own site, marked as the one it publishes to, with nothing offered to replace it.
      await expect.poll(() => row('studio-site.pages.dev').textContent()).toContain('Publishing here');
      expect(await row('studio-site.pages.dev').getByRole('button', { name: SITE_ACTION, includeHidden: true }).count()).toBe(0);
    });

    it('offers to allow what a browser sign-in lacks when a publish needs it, and keeps Publish available rather than held as refused (#2637)', async () => {
      const ID = 'hc_0f0123456789abcdef012345';
      await open({
        setup: `window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: '${ID}', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__signIn = ['cloudflare'];`
      });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      const said =
        'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to publish to Cloudflare Pages. Sign in again and allow Pages Write.';
      await page.evaluate(
        `window.__settlePublish({ ok: false, code: 'permission-required', message: ${JSON.stringify(said)}, warnings: [], permission: { feature: 'pages', permissions: ['Pages Write'], connectionId: '${ID}' } })`
      );
      const outcome = page.getByTestId('publish-outcome');
      await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('permission-required');
      expect(await outcome.innerText()).toContain(said);
      // Not a refusal of the connection: Publish is not held, and the account row says nothing of one.
      expect(await publishButton().getAttribute('aria-disabled')).toBeNull();
      expect(await host().getByTestId('cloudflare-connection').innerText()).not.toMatch(/refused/);
      await outcome.getByRole('button', { name: 'Allow Pages Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect((await page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'signIn')")).at(-1)).toEqual([
        'signIn',
        'cloudflare',
        { features: ['pages'], connectionId: ID }
      ]);
      await page.evaluate(
        `window.__settleSignIn({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true, accounts: [{ id: '${ID}', name: 'Studio', method: 'oauth' }], browserSignIn: true, capabilities: { targets: { pages: { modes: ['static'], env: false, domains: false } } } }, connectionId: '${ID}', accounts: [{ id: 'acc-a', name: 'Studio' }] })`
      );
      await expect.poll(() => outcome.getByTestId('cloudflare-allowed').innerText()).toBe('Allowed. Publish again.');
    });

    const CF_BOUND =
      "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];";
    const CF_REFUSED = {
      code: 'auth-rejected',
      message: 'Cloudflare refused the API token. It may be mistyped, rolled or expired: create a new token, then connect again.'
    };
    /** A publish of the target as it stands, stopped before building with `answer`. */
    const cfStopped = async (answer: object) => {
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(`window.__settlePublish(${JSON.stringify({ warnings: [], ...answer, ok: false })})`);
    };

    it('adds another account in two steps, making the token before pasting it, with Cancel beside Test and connect (#3082)', async () => {
      await open({
        setup:
          "window.__binding = null; window.__connected = ['cloudflare']; window.__cfAnother = { id: 'hc_0c0123456789abcdef012345', name: 'Client Co', method: 'token' };"
      });
      await showCloudflare();
      await addAccountSteps(host(), 'Cloudflare', 'API token', 'Create an API token in Cloudflare');
      // The token's permissions are read beside making it, where they are chosen.
      expect(await host().locator('.host-steps > li').nth(0).getByText('Which permissions it needs').count()).toBe(1);
      await host()
        .getByRole('button', { name: /Create an API token in Cloudflare/ })
        .click();
      expect((await calls()).filter((c) => c[0] === 'open').at(-1)).toEqual(['open', CLOUDFLARE_TOKEN_TEMPLATE_URL]);
      await cancelAddAccount(host(), 'API token');
      // Connected: another account, beside the first, never in place of it.
      await host().getByLabel('API token', { exact: true }).fill('cf-token-another-0123456789');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => host().getByLabel('API token', { exact: true }).count()).toBe(0);
      expect((await calls()).filter((c) => c[0] === 'connect')).toEqual([['connect', 'cloudflare', 'cf-token-another-0123456789']]);
      // Both are kept, and the card reads its accounts with the token just added.
      await expect.poll(() => page.evaluate('window.__cf.listedWith?.at(-1)')).toBe('hc_0c0123456789abcdef012345');
      expect(await page.evaluate(`window.__hostAccounts.cloudflare.map((a) => a.id)`)).toEqual([
        'hc_0f0123456789abcdef012345',
        'hc_0c0123456789abcdef012345'
      ]);
    });

    it('says a refused token once, in the account row, and replaces it for the same account (#3073)', async () => {
      await open({ setup: CF_BOUND });
      await cfStopped(CF_REFUSED);
      await expect
        .poll(() => host().getByTestId('cloudflare-connection').innerText())
        .toBe('Cloudflare refused the saved token for Studio');
      expect(await host().locator('.host-panel-state.is-connected').count()).toBe(0);
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      expect(await page.getByTestId('publish-outcome').count()).toBe(0);
      expect(await page.getByTestId('publish-target').innerText()).not.toContain('refused');
      expect(await host().innerText()).not.toContain('rolled');
      expect(await host().getByRole('button', { name: 'Check again', exact: true }).count()).toBe(1);
      await host().getByRole('button', { name: 'Replace token' }).click();
      await host().getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      expect((await calls()).filter((c) => c[0] === 'connect').at(-1)).toEqual([
        'connect',
        'cloudflare',
        'cf-token-0123456789abcdef',
        'hc_0f0123456789abcdef012345'
      ]);
      expect(await page.getByTestId('publish-outcome').count()).toBe(0);
      expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|rolled/);
    });

    it('leaves no word of a refused token once Try again finds it works again (#3073)', async () => {
      await open({ setup: CF_BOUND });
      await cfStopped(CF_REFUSED);
      await expect
        .poll(() => host().getByTestId('cloudflare-connection').innerText())
        .toBe('Cloudflare refused the saved token for Studio');
      await page.evaluate(`window.__cf.listAnswer = ${JSON.stringify({ ok: false, ...CF_REFUSED })}`);
      await host().getByRole('button', { name: 'Check again', exact: true }).click();
      // Still refused: said once, through the status line, with the refusal and its fix left as they were.
      await expect
        .poll(() => host().locator('.host-panel-status').innerText())
        .toBe('Checked again: Cloudflare still refuses the saved token.');
      expect(await host().getByTestId('cloudflare-refused').innerText()).toContain(
        'The token may have been deleted or have expired at Cloudflare. Replace it to keep publishing.'
      );
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      await page.evaluate('window.__cf.listAnswer = undefined');
      await host().getByRole('button', { name: 'Check again', exact: true }).click();
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      expect(await page.getByTestId('publish-outcome').count()).toBe(0);
      expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|rolled/);
    });

    it('keeps a refused token held when a list asked before the refusal answers after it (#3073)', async () => {
      // The list read on opening, still on its way as the publish is refused.
      await open({ setup: CF_BOUND + ' window.__cf.hold.list = true;' });
      await expect.poll(() => page.evaluate('(window.__cf.held.list ?? []).length')).toBe(1);
      await page.evaluate('window.__cf.hold.list = false');
      await cfStopped(CF_REFUSED);
      // Its accounts not read yet, so none is named.
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Cloudflare refused the saved token');
      await page.evaluate('window.__cf.release.list()');
      await expect.poll(() => page.evaluate('window.__cf.held.list.length')).toBe(1);
      // Read before Cloudflare refused it, the list says nothing of the token now.
      await new Promise((r) => setTimeout(r, 200));
      // Its accounts read now, the one refused is named; the refusal is still held.
      expect(await host().getByTestId('cloudflare-connection').innerText()).toBe('Cloudflare refused the saved token for Studio');
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      // Try again, asked since: it works again.
      await host().getByRole('button', { name: 'Check again', exact: true }).click();
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    });

    it('drops a project Cloudflare deleted from the list and from Publish, opening the projects to choose another (#3073)', async () => {
      await open({
        setup:
          CF_BOUND +
          " window.__cf.sites = [...window.__cf.sites, { id: 'shop-site', name: 'shop-site', accountId: 'acc-a', kind: 'pages', url: 'https://shop-site.pages.dev' }];"
      });
      await page.evaluate("window.__cf.sites = window.__cf.sites.filter((s) => !(s.accountId === 'acc-a' && s.id === 'studio-site'))");
      await cfStopped({
        code: 'not-found',
        message:
          'Cloudflare no longer has studio-site, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.'
      });
      await expect
        .poll(() => page.getByTestId('publish-target').innerText())
        .toContain('studio-site was deleted on Cloudflare. Choose another site or create one.');
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      expect(await page.getByTestId('publish-outcome').count()).toBe(0);
      await expect.poll(() => host().getByTestId('cloudflare-projects').locator('li strong').allTextContents()).toEqual(['shop-site']);
      expect(await host().getByTestId('cloudflare-projects').locator('li.is-bound').count()).toBe(0);
      expect(await host().getByTestId('cloudflare-projects-fold').getAttribute('open')).not.toBeNull();
      await row('shop-site.pages.dev').getByRole('button', { name: SITE_ACTION }).click();
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to shop-site');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      expect(await page.getByTestId('publish-target').innerText()).not.toContain('deleted');
    });

    it('holds Publish while another project of the account is being chosen', async () => {
      await open({
        setup:
          "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'old-site', siteName: 'old-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];"
      });
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // The destinations are folded behind the target's Change.
      await change();
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
      await page.evaluate('window.__cf.hold.bind = true');
      await chooseSite(host(), host().getByTestId('cloudflare-projects'), 'studio-site');
      await released('bind');
      expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      await publishButton().click({ force: true });
      await page.evaluate('window.__cf.release.bind()');
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to studio-site on Cloudflare (Studio)');
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
    });

    it('opens on the account of the project it publishes to', async () => {
      await open({
        setup:
          "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-b', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];"
      });
      // The destinations are folded behind the target's Change, which opens them on Cloudflare.
      await change();
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site-b.pages.dev');
      expect(await host().getByLabel('Account').inputValue()).toBe('acc-b');
      expect(await row('studio-site-b.pages.dev').textContent()).toContain('Publishing here');
    });

    it('offers the project again once the connection it was chosen with is gone, and chooses it with the connection now listed', async () => {
      await open({
        setup:
          "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_00000000000000000000dead', provider: 'cloudflare', accountId: 'acc-b', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null }; window.__connected = ['cloudflare'];"
      });
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site-b.pages.dev');
      expect(await row('studio-site-b.pages.dev').textContent()).not.toContain('Publishing here');
      expect(await row('studio-site-b.pages.dev').getByRole('button', { name: SITE_ACTION, includeHidden: true }).count()).toBe(1);
    });

    it('makes a Pages project with a valid name and publishes to it, and says when the name is taken', async () => {
      await open({
        setup: "window.__binding = null; window.__connected = ['cloudflare']; window.__cf.accounts = [window.__cf.accounts[0]];"
      });
      await showCloudflare();
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to Studio');
      expect(await host().getByLabel('Account').count()).toBe(0);
      const name = host().getByLabel('Your website’s address');
      await name.fill('Studio Site!');
      expect(await host().getByTestId('cloudflare-slug').innerText()).toContain('studio-site');
      await host().getByRole('button', { name: 'Create site' }).click();
      await expect
        .poll(() => host().getByRole('alert').innerText())
        .toBe(
          'This Cloudflare account already has a Pages project named studio-site. Choose it from the list, or give the new project another name.'
        );
      // A name taken chooses nothing.
      expect((await calls()).filter((c) => c[0] === 'bind')).toEqual([]);

      await name.fill('  Bookshop Café & Co!  ');
      expect(await host().getByTestId('cloudflare-slug').innerText()).toContain('bookshop-cafe-co');
      // Made, then chosen at once: the made line is said until it is.
      await page.evaluate('window.__cf.hold.bind = true');
      await host().getByRole('button', { name: 'Create site' }).click();
      await released('bind');
      expect(await host().getByTestId('cloudflare-made').innerText()).toContain('Made bookshop-cafe-co.');
      expect((await calls()).filter((c) => c[0] === 'create').at(-1)).toEqual([
        'create',
        'cloudflare',
        'acc-a',
        'bookshop-cafe-co',
        'pages'
      ]);
      expect(await name.inputValue()).toBe('');
      await page.evaluate('window.__cf.release.bind()');
      await expect
        .poll(() => page.getByTestId('publish-target').innerText())
        .toContain('Publishes to bookshop-cafe-co on Cloudflare (Studio)');
      expect((await calls()).filter((c) => c[0] === 'bind')).toEqual([
        [
          'bind',
          {
            provider: 'cloudflare',
            accountId: 'acc-a',
            kind: 'pages',
            siteId: 'bookshop-cafe-co',
            siteName: 'bookshop-cafe-co',
            mode: 'static',
            accountName: 'Studio'
          }
        ]
      ]);
      // Listed at once, with no list read again, and the one in use.
      expect((await calls()).filter((c) => c[0] === 'list')).toHaveLength(1);
      await change();
      await expect.poll(() => row('bookshop-cafe-co-x.pages.dev').textContent()).toContain('Publishing here');
      expect(await host().getByTestId('cloudflare-made').count()).toBe(0);
    });

    it('makes nothing of a whole address, offers the name in a Pages one, and says when a domain is connected', async () => {
      await open({
        setup: "window.__binding = null; window.__connected = ['cloudflare']; window.__cf.accounts = [window.__cf.accounts[0]];"
      });
      await showCloudflare();
      const name = host().getByLabel('Your website’s address');
      const hint = host().getByTestId('cloudflare-slug');
      const create = host().getByRole('button', { name: 'Create site' });
      const made = async () => (await calls()).filter((c) => c[0] === 'create');

      await name.fill('www.spokemobilerepairs.co.za');
      expect(await hint.innerText()).toContain('After you publish to it, you can add your domain here.');
      expect(await create.getAttribute('aria-disabled')).toBe('true');

      await name.fill('wheel-call.netlify.app');
      expect(await hint.innerText()).toContain('Enter only a name, not a whole address.');
      expect(await host().getByText('.pages.dev', { exact: true }).count()).toBe(0);

      // One of the account's own: chosen from its list, not made again.
      await name.fill('https://studio-site.pages.dev');
      await expect.poll(() => hint.innerText()).toContain('You already have a site at this address.');
      expect(await hint.getByRole('button').count()).toBe(0);

      await name.fill('https://wheel-call.pages.dev/');
      expect(await hint.innerText()).not.toContain('https-wheel-call');
      expect(await create.getAttribute('aria-disabled')).toBe('true');
      // Enter in the field asks for nothing either, and says why.
      await name.press('Enter');
      await expect.poll(() => host().getByRole('alert').innerText()).toBe('Enter a name here, not a whole address.');
      expect(await made()).toEqual([]);

      await hint.getByRole('button', { name: 'Use wheel-call' }).click();
      expect(await name.inputValue()).toBe('wheel-call');
      expect(await page.evaluate(`document.activeElement?.value`)).toBe('wheel-call');
      expect(await host().getByRole('alert').count()).toBe(0);
      expect(await made()).toEqual([]);
      await create.click();
      await expect.poll(made).toEqual([['create', 'cloudflare', 'acc-a', 'wheel-call', 'pages']]);
    });

    it('takes an accepted token as connected at once, before the dialog reads the connection again', async () => {
      await open({ setup: 'window.__binding = null;' });
      await showCloudflare();
      // The dialog's own read of the connection says not connected yet: the token form must not come back meanwhile.
      await page.evaluate(`window.__connectedLater = true`);
      await page.evaluate(`window.__cf.hold.list = true`);
      await host().getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await released('list');
      expect(await host().getByLabel('API token', { exact: true }).count()).toBe(0);
      expect(await host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
      await page.evaluate('window.__cf.release.list()');
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
    });

    it('reads the projects again with the token connected last, after one connected while another host was shown', async () => {
      await open({
        setup:
          "window.__binding = null; window.__cf.tokens = { 'cf-token-aaaaaaaaaaaaaaaa': ['acc-a'], 'cf-token-bbbbbbbbbbbbbbbb': ['acc-b'] };"
      });
      await showCloudflare();
      await page.evaluate('window.__cf.hold.connect = true');
      await host().getByLabel('API token', { exact: true }).fill('cf-token-aaaaaaaaaaaaaaaa');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await released('connect');
      // Another host shown and Cloudflare again: a new panel, whose token form sends a second token.
      await chooseDestination(page, 'Vercel');
      await showCloudflare();
      await host().getByLabel('API token', { exact: true }).fill('cf-token-bbbbbbbbbbbbbbbb');
      await host().getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => page.evaluate('window.__cf.held.connect?.length')).toBe(2);
      // The first is accepted: the dialog reads the connection, and the panel its projects, with the first token.
      await page.evaluate('window.__cf.held.connect[0]()');
      await expect.poll(async () => (await calls()).filter((c) => c[0] === 'list').length).toBe(1);
      // The second is accepted after: its own accounts are read, in place of the first's.
      await page.evaluate('window.__cf.held.connect[1]()');
      await expect.poll(async () => (await calls()).filter((c) => c[0] === 'list').length).toBe(2);
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Connected to Agency');
      await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-site-b.pages.dev');
      expect(await host().getByTestId('cloudflare-projects').textContent()).not.toContain('studio-site.pages.dev');
    });

    describe('a full site’s Worker (#2530)', () => {
      const WORKERS =
        "window.__cfTargets = { pages: { modes: ['static'], env: false, domains: false }, worker: { modes: ['full'], env: true, domains: false } }; window.__connected = ['cloudflare'];";
      const PAGES_BOUND =
        "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static', receipt: null };";
      const workerRow = (name: string) => host().getByTestId('cloudflare-projects').locator('li', { hasText: name });
      /** The sites already on Cloudflare fold under Use a site already on Cloudflare (#2866): opened once they are listed. */
      /** Closes the destinations opened by Change, keeping the target: Publish is back in Cancel's place on the card (#2866). */
      const keep = () => page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true }).click();
      const openListed = async () => {
        await host().getByTestId('cloudflare-projects-fold').waitFor({ state: 'attached' });
        await openSites(host());
      };

      it('lists, makes and chooses a Worker for a full site, keeping the static site’s Pages project of the same name bound apart', async () => {
        await open({
          state: full(),
          developer: true,
          setup: `${WORKERS} ${PAGES_BOUND} window.__cf.accounts = [window.__cf.accounts[0]];`
        });
        // Cloudflare is shown, as the host of the static site's target, which is named and kept.
        await host().waitFor();
        await expect
          .poll(() => page.getByTestId('publish-other-target').innerText())
          .toContain(
            'Your static site publishes to studio-site on Cloudflare, kept for when you publish it that way. Choose a worker below to publish it with a server.'
          );
        expect(await page.getByTestId('publish-target').count()).toBe(0);
        expect(await host().innerText()).toContain('Cloudflare Workers');
        // Its Workers, not its Pages projects.
        await expect.poll(() => host().getByTestId('cloudflare-projects').textContent()).toContain('studio-api');
        expect(await host().getByTestId('cloudflare-projects').textContent()).not.toContain('studio-site');

        // A Worker named as the Pages project is: its own kind of target, made and listed beside it, and chosen for the
        // full site at once: the way of publishing is held until it is.
        const name = host().getByLabel('Your website’s address');
        await name.fill('Studio Site!');
        expect(await host().getByTestId('cloudflare-slug').innerText()).toContain('https://studio-site.<your-subdomain>.workers.dev');
        await page.evaluate('window.__cf.hold.bind = true');
        await host().getByRole('button', { name: 'Create site' }).click();
        await released('bind');
        expect(await host().getByTestId('cloudflare-made').innerText()).toContain('Made studio-site.');
        expect((await calls()).filter((c) => c[0] === 'create').at(-1)).toEqual(['create', 'cloudflare', 'acc-a', 'studio-site', 'worker']);
        await expect.poll(() => radio('Static site').isDisabled()).toBe(true);
        await page.evaluate('window.__cf.release.bind()');
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishes to studio-site on Cloudflare (Studio)');
        expect((await calls()).filter((c) => c[0] === 'bind')).toEqual([
          [
            'bind',
            {
              provider: 'cloudflare',
              accountId: 'acc-a',
              kind: 'worker',
              siteId: 'studio-site',
              siteName: 'studio-site',
              mode: 'full',
              accountName: 'Studio'
            }
          ]
        ]);
        expect(await page.getByTestId('publish-target').innerText()).toContain('Ready. Nothing is live until you publish.');
        expect(await page.getByTestId('publish-other-target').count()).toBe(0);
        await expect.poll(() => radio('Static site').isDisabled()).toBe(false);
        // The destinations fold once it is chosen; opened again, the Worker is the one in use.
        await change();
        await openListed();
        await expect.poll(() => workerRow('studio-site').innerText()).toContain('Publishing here');
        const worker = await page.evaluate<{ id: string }>('window.__binding');

        // Static site: the Pages project is still its target, listed and chosen, and the Worker is kept for the full site.
        await radio('Static site').click();
        await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishes to studio-site on Cloudflare (Studio)');
        await change();
        await expect.poll(() => host().locator('.host-panel-title strong').innerText()).toBe('Cloudflare Pages');
        await expect.poll(() => row('studio-site.pages.dev').textContent()).toContain('Publishing here');
        await keep();
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
        await publishButton().click();
        await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
        expect(await lastPublish()).toMatchObject({ bindingId: 'hb_0123456789abcdef01234567', mode: 'static' });
        await page.evaluate("window.__settlePublish({ ok: false, code: 'failed', message: 'Not in this test.', warnings: [] })");

        // Full site again: the Worker, as chosen.
        await radio('Site with server').click();
        await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishes to studio-site on Cloudflare (Studio)');
        await change();
        await openListed();
        await expect.poll(() => workerRow('studio-site').innerText()).toContain('Publishing here');
        await keep();
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
        await publishButton().click();
        await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
        expect(await lastPublish()).toMatchObject({ bindingId: worker.id, mode: 'full' });
      });

      it('holds a full site’s publish when the token may not use the bound Worker’s account, and still publishes the static site to Pages', async () => {
        const WORKER_BOUND =
          "window.__other = { id: 'hb_fedcba9876543210fedcba98', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full', receipt: null };";
        const AGENCY_WORKER =
          "window.__cf.sites = [...window.__cf.sites, { id: 'agency-api', name: 'agency-api', accountId: 'acc-b', kind: 'worker', url: null }];";
        await open({
          state: full(),
          developer: true,
          setup: `${WORKERS} ${PAGES_BOUND} ${WORKER_BOUND} ${AGENCY_WORKER} window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['worker'] }, { id: 'acc-b', name: 'Agency' }];`
        });
        await host().waitFor();
        await expect.poll(() => host().getByTestId('cloudflare-permission').innerText()).toContain('Account › Workers Scripts › Edit');
        // Cloudflare already said no: nothing is built for it.
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishing waits until Cloudflare accepts the account again.');
        expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
        await publishButton().click({ force: true });
        expect(await page.evaluate('window.__publishes.length')).toBe(0);
        // The static site's Pages project takes the token.
        await radio('Static site').click();
        await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
        await publishButton().click();
        await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
        expect(await lastPublish()).toMatchObject({ bindingId: 'hb_0123456789abcdef01234567', mode: 'static' });
        await page.evaluate("window.__settlePublish({ ok: false, code: 'failed', message: 'Not in this test.', warnings: [] })");
        // Reading the Pages projects again says nothing of the Worker: the full site stays held, with Cloudflare not shown.
        // The destinations are folded behind the target's Change.
        await change();
        await openSites(host());
        await host().getByRole('button', { name: 'Check again' }).click();
        await expect.poll(async () => (await calls()).filter((c) => c[0] === 'list').length).toBe(2);
        await chooseDestination(page, 'Netlify');
        await radio('Site with server').click();
        await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishing waits until Cloudflare accepts the account again.');
        expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
        // A Worker in an account the token may use is chosen: the full site publishes there.
        await showCloudflare();
        await host().getByLabel('Account').selectOption({ label: 'Agency' });
        await chooseSite(host(), host().getByTestId('cloudflare-projects'), 'agency-api');
        await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to agency-api on Cloudflare (Agency)');
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      });

      it('holds the full site’s publish for a Worker denial read while the static site was shown, once another host is shown', async () => {
        const WORKER_BOUND =
          "window.__other = { id: 'hb_fedcba9876543210fedcba98', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full', receipt: null };";
        await open({
          developer: true,
          setup: `${WORKERS} ${PAGES_BOUND} ${WORKER_BOUND} window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['worker'] }];`
        });
        await expect.poll(() => row('studio-site.pages.dev').textContent()).toContain('Publishing here');
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
        // Cloudflare's card goes before Full site is chosen: what its list said of the Worker still holds. The destinations
        // are folded behind the target's Change.
        await change();
        await chooseDestination(page, 'Netlify');
        await radio('Site with server').click();
        await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
        await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to studio-api on Cloudflare (Studio)');
        expect(await page.getByTestId('publish-target').innerText()).toContain(
          'Publishing waits until Cloudflare accepts the account again.'
        );
        expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
      });

      it('keeps a Worker’s failed check said when the static site’s Pages project is chosen meanwhile', async () => {
        const WORKER_ONLY =
          "window.__binding = { id: 'hb_fedcba9876543210fedcba98', connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full', receipt: null };";
        await open({
          state: full(),
          developer: true,
          setup: `${WORKERS} ${WORKER_ONLY} window.__cf.accounts = [window.__cf.accounts[0]];`
        });
        await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
        await publishButton().click();
        await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
        const receipt = {
          url: 'https://studio-api.studio.workers.dev/',
          revision: 1,
          publishedAt: new Date().toISOString(),
          deployId: 'wrk-1',
          kind: 'worker',
          mode: 'full',
          smoke: { status: 'failed', checks: [{ kind: 'page', result: 'failed', path: '/', answer: 'HTTP 500' }] }
        };
        await page.evaluate(
          `window.__settlePublish({ ok: false, code: 'smoke-failed', message: 'The live site answered HTTP 500 at /.', receipt: ${JSON.stringify(receipt)}, receiptSaved: true, warnings: [], notes: [], firstPublish: true })`
        );
        await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('smoke-failed');
        // The static site's Pages project chosen: the Worker's result is the full site's, said again there.
        await radio('Static site').click();
        await expect.poll(() => radio('Static site').getAttribute('aria-checked')).toBe('true');
        expect(await page.getByTestId('publish-outcome').count()).toBe(0);
        await openSites(host());
        await row('studio-site.pages.dev').getByRole('button', { name: SITE_ACTION, includeHidden: true }).click();
        await expect
          .poll(() => page.getByTestId('publish-target').innerText())
          .toContain('Publishes to studio-site on Cloudflare (Studio)');
        await radio('Site with server').click();
        await expect.poll(() => radio('Site with server').getAttribute('aria-checked')).toBe('true');
        await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('smoke-failed');
        expect(await page.getByTestId('publish-unverified').innerText()).toContain('HTTP 500');
      });

      it('says which permission to add when the token may not use Workers in the account, with a link to the token page', async () => {
        await open({
          state: full(),
          setup: `${WORKERS} window.__binding = null; window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['worker'] }];`
        });
        await showCloudflare();
        const note = host().getByTestId('cloudflare-permission');
        await expect
          .poll(() => note.innerText())
          .toContain(
            'This API token can’t publish Workers in Studio. In Cloudflare, edit it to add the Account › Workers Scripts › Edit permission for this account, then select Check again.'
          );
        expect(await host().getByLabel('Your website’s address').count()).toBe(0);
        await note.getByRole('button', { name: 'Open API Tokens in Cloudflare' }).click();
        await expect.poll(calls).toContainEqual(['open', 'https://dash.cloudflare.com/profile/api-tokens']);
        // Its Pages projects are still there for the static site.
        expect(await page.getByTestId('publish-mode').getByRole('radio', { name: 'Static site' }).isDisabled()).toBe(false);
      });

      it('offers the token page when Cloudflare refuses to make a Worker with the token', async () => {
        await open({
          state: full(),
          setup: `${WORKERS} window.__binding = null; window.__cf.accounts = [window.__cf.accounts[0]]; window.__cf.createAnswer = { ok: false, code: 'auth-rejected', message: 'The Cloudflare API token does not have permission to create Cloudflare Workers. Edit the token in Cloudflare to give it the Account › Workers Scripts › Edit permission for this account, then try again.' };`
        });
        await showCloudflare();
        await host().getByLabel('Your website’s address').fill('shop');
        await host().getByRole('button', { name: 'Create site' }).click();
        await expect.poll(() => host().getByRole('alert').innerText()).toContain('Account › Workers Scripts › Edit');
        // Refused: nothing is chosen.
        expect((await calls()).filter((c) => c[0] === 'bind')).toEqual([]);
        await host().getByRole('button', { name: 'Open API Tokens in Cloudflare' }).click();
        await expect.poll(calls).toContainEqual(['open', 'https://dash.cloudflare.com/profile/api-tokens']);
      });
    });

    it('leads with the project the handover names, chosen without a question, and with Create site when it is not listed (#3070)', async () => {
      const handedOver = (published: HandoverPublication) => ({
        ...createStarterState('business', 'Test Studio', false),
        handover: { schemaVersion: SCHEMA_VERSION, note: '', published }
      });
      await open({
        state: handedOver({
          provider: 'cloudflare',
          kind: 'pages',
          siteName: 'studio-site',
          accountName: 'Agency',
          url: 'https://studio-site-b.pages.dev/'
        }),
        setup: "window.__binding = null; window.__connected = ['cloudflare'];"
      });
      await showCloudflare();
      const list = host().getByTestId('cloudflare-projects');
      await expect.poll(() => list.textContent()).toContain('studio-site-b.pages.dev');
      expect(await host().getByLabel('Account').inputValue()).toBe('acc-b');
      // Its Use this site is the card's one primary action; the name for a new site is left for the author to give.
      expect(await siteButton(list, 'studio-site').innerText()).toBe('Use this site');
      expect(await host().locator('.btn-primary').allInnerTexts()).toEqual(['Use this site']);
      expect(await host().getByRole('textbox', { name: 'Your website’s address' }).inputValue()).toBe('');
      await chooseSite(host(), list, 'studio-site');
      await expect
        .poll(async () => (await calls()).filter((c) => c[0] === 'bind'))
        .toEqual([
          [
            'bind',
            {
              provider: 'cloudflare',
              accountId: 'acc-b',
              kind: 'pages',
              siteId: 'studio-site',
              siteName: 'studio-site',
              mode: 'static',
              accountName: 'Agency',
              connectionId: 'hc_0f0123456789abcdef012345'
            }
          ]
        ]);
      await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to studio-site');
      expect(await page.getByText('Publishing will replace').count()).toBe(0);

      // Not among the projects the token reaches: making one leads, under the website's own name.
      await page.context().close();
      await open({
        state: handedOver({ provider: 'cloudflare', kind: 'pages', siteName: 'gone-site', accountName: 'Agency' }),
        setup: "window.__binding = null; window.__connected = ['cloudflare'];"
      });
      await showCloudflare();
      await expect.poll(() => host().getByTestId('cloudflare-published-missing').count()).toBe(1);
      expect(await host().locator('.btn-primary').allInnerTexts()).toEqual(['Create site']);
      expect(await host().getByRole('textbox', { name: 'Your website’s address' }).inputValue()).toBe('test-studio');
    });

    it('says what Cloudflare said when the projects cannot be read', async () => {
      await open({
        setup:
          "window.__binding = null; window.__connected = ['cloudflare']; window.__cf.listAnswer = { ok: false, code: 'failed', message: 'Cloudflare is limiting requests made with this token. Wait a minute, then try again.' };"
      });
      await showCloudflare();
      await expect
        .poll(() => host().getByRole('alert').innerText())
        .toBe('Cloudflare is limiting requests made with this token. Wait a minute, then try again.');
    });

    it('disconnects, staying on Cloudflare, and a list still on its way afterwards says nothing', async () => {
      await open({ setup: "window.__binding = null; window.__connected = ['cloudflare']; window.__cf.hold.list = true;" });
      await showCloudflare();
      await released('list');
      await host().getByRole('button', { name: 'Disconnect' }).click();
      await answerDisconnect(page, 'Disconnect');
      await expect.poll(() => host().getByTestId('cloudflare-connection').innerText()).toBe('Not connected');
      // Cloudflare stays shown, though no host is connected now.
      expect(await page.getByTestId('publish-host').getAttribute('data-host')).toBe('cloudflare');
      await page.evaluate(`window.__cf.release.list({ ok: false, code: 'failed', message: 'A late answer from the token forgotten.' })`);
      // Settled once the release's answer has gone through React: a later render would have drawn it by now.
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      expect(await host().innerText()).not.toContain('A late answer');
      expect(await host().getByLabel('API token', { exact: true }).count()).toBe(1);
      expect((await calls()).filter((c) => c[0] === 'disconnect')).toEqual([['disconnect', 'cloudflare']]);
    });
  });

  // Netlify's own controls (#2500).
  const netlify = () => page.getByTestId('publish-netlify');
  const calls = (kind: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === '${kind}')`);
  /** A target that can be published to folds the destinations behind its Change, which opens them on its own host. */
  const changeTarget = () =>
    page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true }).click();
  /** The sites Netlify lists, by name, and the one this project publishes to. */
  const netlifySites = () => netlify().getByTestId('netlify-sites');
  // Read whether or not their fold is open (#2866).
  const netlifySiteNames = () => netlifySites().locator('li strong').allTextContents();
  const netlifyInUse = () => netlifySites().locator('li.is-bound strong').allTextContents();
  /** A listed site's own button (#2866); chosen with chooseNetlifySite, which opens the fold it is in. */
  const useSite = (name: string) => siteButton(netlifySites(), name);
  const chooseNetlifySite = (name: string) => chooseSite(netlify(), netlifySites(), name);
  /** The new site's name: the website's address, which leads the card (#2866). */
  const newSite = () => netlify().getByRole('textbox', { name: 'Your website’s address', exact: true });
  /** What the dialog asked of who can see the target (#2815), kept apart from window.__calls. */
  const visitorCalls = () => page.evaluate<unknown[][]>('window.__visitorCalls ?? []');

  it('connects a Netlify token, which it does not keep, chooses a site and disconnects', async () => {
    await open({ setup: 'window.__binding = null; window.__connected = [];' });
    await chooseDestination(page, 'Netlify');
    const field = netlify().getByLabel('Personal access token');
    expect(await field.getAttribute('type')).toBe('password');
    await netlify()
      .getByRole('button', { name: /Create a token in Netlify/ })
      .click();
    expect(await calls('open')).toEqual([['open', 'https://app.netlify.com/user/applications#personal-access-tokens']]);
    await page.evaluate("window.__connectAnswer = { ok: false, code: 'auth-rejected', message: 'Netlify refused the token.' }");
    await field.fill('nfp_refused_token_value');
    await field.press('Enter');
    await expect.poll(() => netlify().getByRole('alert').innerText()).toContain('Netlify refused the token.');
    expect(await field.inputValue()).toBe('');
    await page.evaluate('window.__connectAnswer = undefined');
    await field.fill('  nfp_good_token_value_123  ');
    await field.press('Enter');
    await expect.poll(() => netlify().getByTestId('netlify-account').innerText()).toBe('Connected as Sam Example');
    expect((await calls('connect')).at(-1)).toEqual(['connect', 'nfp_good_token_value_123']);
    expect(await netlify().getByLabel('Personal access token').count()).toBe(0);
    // The focus goes on to the website's address, which leads the sites (#2866), and nothing is chosen until the
    // author says so.
    await expect.poll(netlifySiteNames).toEqual(['test-studio', 'other-site']);
    await expect
      .poll(() =>
        newSite().evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      )
      .toBe(true);
    expect(await netlifyInUse()).toEqual([]);
    expect(await calls('bind')).toEqual([]);
    await chooseNetlifySite('other-site');
    expect((await calls('bind'))[0][1]).toEqual({
      provider: 'netlify',
      accountId: 'acc-1',
      kind: 'site',
      siteId: 'site-2',
      siteName: 'other-site',
      mode: 'static',
      accountName: 'Test team'
    });
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to other-site on Netlify (Studio)');
    // The destinations fold once it is chosen: opened again, Netlify's controls disconnect it.
    await changeTarget();
    await expect.poll(netlifyInUse).toEqual(['other-site']);
    await netlify().getByRole('button', { name: 'Disconnect' }).click();
    await answerDisconnect(page, 'Disconnect');
    await expect.poll(() => netlify().getByTestId('netlify-account').innerText()).toBe('Not connected');
    // The host stays in view, and the focus goes to the token field.
    await expect.poll(() => page.evaluate(`document.activeElement?.type === 'password'`)).toBe(true);
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('asks before choosing a site that serves something this project did not put there, and chooses it once confirmed (#2656)', async () => {
    await open();
    await changeTarget();
    await chooseNetlifySite('other-site');
    const live = { deployId: 'dpl_theirs', deployedAt: '2026-11-20T09:30:00.000Z', url: 'https://other-site.netlify.app/' };
    const message =
      'other-site already has a live site at https://other-site.netlify.app/, last deployed 2026-11-20 at 09:30 UTC, which wasn’t published from this project. Publishing from here will replace it.';
    await page.evaluate(
      `window.__settleBind({ ok: false, code: 'live-elsewhere', message: ${JSON.stringify(message)}, siteName: 'other-site', live: ${JSON.stringify(live)} })`
    );
    const ask = page.getByTestId('publish-replace-target');
    // Said as what choosing it would replace, at its address (#2866).
    await expect.poll(() => ask.innerText()).toContain('Publishing will replace what’s live at https://other-site.netlify.app.');
    expect(await ask.innerText()).toContain('Nothing changes there until you publish.');
    expect(await ask.getAttribute('role')).toBe('alert');
    // Asked once, above the hosts: the host's own controls do not say it again as a problem.
    expect(await netlify().innerText()).not.toContain('already has a live site');
    // Only the sites fold's standing note says what choosing a site replaces.
    expect((await netlify().innerText()).match(/will replace/g)).toEqual(['will replace']);
    expect(await netlify().innerText()).toContain('When you publish, this website will replace the site you choose.');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
    // Kept as it is: nothing more is asked.
    await ask.getByRole('button', { name: 'Keep current site' }).click();
    await expect.poll(() => ask.count()).toBe(0);
    expect(await calls('bind')).toHaveLength(1);

    // Kept, the author is still choosing (#2866): the destinations stay open, with the focus back on Where to publish,
    // and the target card's Cancel folds them again.
    await expect
      .poll(() =>
        destinationSelect(page).evaluate(
          (el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement
        )
      )
      .toBe(true);
    expect(await page.getByTestId('publish-hosts').isHidden()).toBe(false);
    await page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => page.getByTestId('publish-hosts').isHidden()).toBe(true);
    expect(await calls('bind')).toHaveLength(1);
    // Asked again, and confirmed: chosen, replacing the one deployment the author was shown.
    await changeTarget();
    await chooseNetlifySite('other-site');
    await page.evaluate(
      `window.__settleBind({ ok: false, code: 'live-elsewhere', message: ${JSON.stringify(message)}, siteName: 'other-site', live: ${JSON.stringify(live)} })`
    );
    await page.getByTestId('publish-replace-target').getByRole('button', { name: 'Replace on next publish', exact: true }).click();
    await expect.poll(() => calls('bind')).toHaveLength(3);
    expect((await calls('bind'))[2]).toEqual([
      'bind',
      {
        provider: 'netlify',
        accountId: 'acc-1',
        kind: 'site',
        siteId: 'site-2',
        siteName: 'other-site',
        mode: 'static',
        accountName: 'Test team'
      },
      { replaceLive: 'dpl_theirs' }
    ]);
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to other-site on Netlify (Studio)');
    expect(await page.getByTestId('publish-replace-target').count()).toBe(0);
  });

  it('holds Publish while another site is being chosen', async () => {
    await open();
    await changeTarget();
    await chooseNetlifySite('other-site');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    await publishButton().click({ force: true });
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
  });

  it('names a new site from the website, makes an address of what is typed as it is typed, and shows it (#2815)', async () => {
    const state = blank();
    state.site.name = 'Café Harbour';
    await open({ state });
    await changeTarget();
    // Change puts the focus on Where to publish a frame later: typed into only once it has (#2866).
    await expect
      .poll(() =>
        destinationSelect(page).evaluate(
          (el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement
        )
      )
      .toBe(true);
    // Filled from the website's name, made an address.
    await expect.poll(() => newSite().inputValue()).toBe('cafe-harbour');
    // The address is what the field shows with .netlify.app beside it, so the hint does not say it again.
    const hint = () => netlify().locator('.host-panel-create .field-hint').innerText();
    expect(await netlify().getByTestId('netlify-new-address').count()).toBe(0);
    expect(await hint()).toBe(
      'Free address from Netlify. Leave it empty and Netlify chooses one. Creating it publishes nothing yet: you publish to it next, then can add your own domain.'
    );
    await newSite().fill('');
    expect(await netlify().getByTestId('netlify-new-address').count()).toBe(0);
    // Typed letter by letter: a space or a sign is a hyphen as it is typed, so the next word can follow it.
    await newSite().pressSequentially('M&M Villas');
    expect(await newSite().inputValue()).toBe('m-m-villas');
    expect(await netlify().getByTestId('netlify-new-address').count()).toBe(0);
    await newSite().pressSequentially(' ');
    expect(await newSite().inputValue()).toBe('m-m-villas-');
    // Netlify will drop the hyphen it ends in: the address it makes is said, as it differs from what was typed.
    expect(await netlify().getByTestId('netlify-new-address').innerText()).toBe('m-m-villas.netlify.app');
    expect(await hint()).toBe(
      'Free address from Netlify: m-m-villas.netlify.app. Creating it publishes nothing yet: you publish to it next, then can add your own domain.'
    );
    // A long name pasted is made an address before it is cut to the 63 characters an address's label may have.
    await newSite().fill(`${' '.repeat(62)}M&M Villas`);
    expect(await newSite().inputValue()).toBe('m-m-villas');
    await newSite().fill(`M&M Villas ${'and Gardens '.repeat(6)}`);
    expect(await newSite().inputValue()).toHaveLength(63);
    // A sign typed between letters is a hyphen there, and the caret stays after it.
    await newSite().fill('mmvillas');
    await newSite().evaluate((el) => (el as unknown as { setSelectionRange: (a: number, b: number) => void }).setSelectionRange(1, 1));
    await newSite().press('&');
    expect(await newSite().inputValue()).toBe('m-mvillas');
    expect(await newSite().evaluate((el) => (el as unknown as { selectionStart: number | null }).selectionStart)).toBe(2);
    await newSite().pressSequentially('m');
    expect(await newSite().inputValue()).toBe('m-mmvillas');
    // A sign typed where a hyphen already is leaves the name as it was, and the caret where it was.
    await newSite().fill('a-bcd');
    await newSite().evaluate((el) => (el as unknown as { setSelectionRange: (a: number, b: number) => void }).setSelectionRange(2, 2));
    await newSite().press('&');
    expect(await newSite().inputValue()).toBe('a-bcd');
    await newSite().pressSequentially('x');
    expect(await newSite().inputValue()).toBe('a-xbcd');
    await newSite().fill('m-m-villas-');
    await netlify().getByRole('button', { name: 'Create site', exact: true }).click();
    // Made with the address, without the hyphen it was left ending in.
    expect(await calls('create')).toEqual([['create', 'netlify', 'acc-1', 'm-m-villas', undefined, 'hc_0123456789abcdef01234567']]);
    // Nothing typed is left for Netlify to name.
    await page.evaluate("window.__settleCreate({ ok: false, code: 'invalid', message: 'Netlify already has a site named m-m-villas.' })");
    await newSite().fill('');
    await netlify().getByRole('button', { name: 'Create site', exact: true }).click();
    expect((await calls('create')).at(-1)).toEqual(['create', 'netlify', 'acc-1', undefined, undefined, 'hc_0123456789abcdef01234567']);
  });

  it('leads with the Netlify site the handover names, chosen without a question, and with Create site when it is not listed (#3070)', async () => {
    const handedOver = (published: HandoverPublication) => ({
      ...createStarterState('business', 'Test Studio', false),
      handover: { schemaVersion: SCHEMA_VERSION, note: '', published }
    });
    await open({
      state: handedOver({
        provider: 'netlify',
        kind: 'site',
        siteName: 'other-site',
        accountName: 'Test team',
        url: 'https://other-site.netlify.app/'
      }),
      setup: 'window.__binding = null;'
    });
    await chooseDestination(page, 'Netlify');
    // First and marked, its Use this site the card's one primary action; every other site is still one to replace.
    await expect.poll(netlifySiteNames).toEqual(['other-site', 'test-studio']);
    expect(await netlifySites().getByTestId('netlify-was-published').count()).toBe(1);
    expect(await useSite('other-site').innerText()).toBe('Use this site');
    expect(await useSite('test-studio').innerText()).toBe('Replace this site…');
    expect(await netlify().locator('.btn-primary').allInnerTexts()).toEqual(['Use this site']);
    // The name for a new site is left for the author to give: the website's own is the listed site's.
    expect(await newSite().inputValue()).toBe('');
    await chooseNetlifySite('other-site');
    expect((await calls('bind'))[0][1]).toEqual({
      provider: 'netlify',
      accountId: 'acc-1',
      kind: 'site',
      siteId: 'site-2',
      siteName: 'other-site',
      mode: 'static',
      accountName: 'Test team'
    });
    // As main chooses it: over what its author left live there, which the first publish replaces.
    await page.evaluate(
      "window.__bind({ id: 'hb_fedcba9876543210fedcba98', ...window.__calls.filter((c) => c[0] === 'bind')[0][1], receipt: null, replaces: 'dpl_before' }); window.__settleBind({ ok: true, binding: window.__binding })"
    );
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to other-site');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Ready. Publishing replaces what’s live there now.');
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('Nothing is live');
    expect(await page.getByText('Publishing will replace').count()).toBe(0);

    // Not among the sites the token reaches: making one leads, under the website's own name, as for any website.
    await page.context().close();
    await open({
      state: handedOver({ provider: 'netlify', kind: 'site', siteName: 'gone-site', accountName: 'Test team' }),
      setup: 'window.__binding = null;'
    });
    await chooseDestination(page, 'Netlify');
    await expect.poll(netlifySiteNames).toEqual(['test-studio', 'other-site']);
    expect(await netlifySites().getByTestId('netlify-was-published').count()).toBe(0);
    expect(await netlify().locator('.btn-primary').allInnerTexts()).toEqual(['Create site']);
    expect(await newSite().inputValue()).toBe('test-studio');
  });

  it('says beside Publish that only the Netlify team can see the site, where to make it public, and checks again (#2815)', async () => {
    await open({ setup: "window.__visitorAccess = 'team';" });
    const warning = page.getByTestId('publish-visitor-access');
    await expect.poll(() => warning.count()).toBe(1);
    expect(await warning.innerText()).toContain('Only members of your Netlify team can see test-studio.');
    expect(await warning.innerText()).toContain('Visitors get Netlify’s sign-in page');
    expect((await visitorCalls())[0]).toEqual(['visitorAccess', 'static', 'hb_0123456789abcdef01234567']);
    // Made public at Netlify, where the link leads: never from here.
    await warning.getByRole('button', { name: /Open its visibility settings at Netlify/ }).click();
    expect((await calls('open')).at(-1)).toEqual([
      'open',
      'https://app.netlify.com/projects/test-studio/configuration/general#project-visibility'
    ]);
    // Still private when checked again: still said.
    await warning.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => visitorCalls()).toHaveLength(2);
    expect(await warning.count()).toBe(1);
    await page.evaluate("window.__visitorAccess = 'public'");
    await warning.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => warning.count()).toBe(0);
    expect(await visitorCalls()).toHaveLength(3);
  });

  it('says nothing of who can see a site that is public, or not known', async () => {
    await open({ setup: "window.__visitorAccess = 'public';" });
    await expect.poll(() => visitorCalls()).toHaveLength(1);
    expect(await page.getByTestId('publish-visitor-access').count()).toBe(0);
  });

  it('makes a site once however often it is asked, and chooses it once it is made', async () => {
    await open();
    await changeTarget();
    await newSite().fill('new-shop');
    const create = netlify().getByRole('button', { name: /Creat/ });
    await create.click();
    await create.click({ force: true });
    expect(await calls('create')).toEqual([['create', 'netlify', 'acc-1', 'new-shop', undefined, 'hc_0123456789abcdef01234567']]);
    await page.evaluate("window.__settleCreate({ ok: false, code: 'invalid', message: 'Netlify already has a site named new-shop.' })");
    await expect.poll(() => netlify().getByRole('alert').innerText()).toContain('already has a site named new-shop');
    expect(await newSite().inputValue()).toBe('new-shop');
    // A site Netlify refused to make is never chosen.
    expect(await calls('bind')).toEqual([]);
    await create.click();
    await page.evaluate(
      "window.__settleCreate({ ok: true, site: { id: 'site-3', name: 'new-shop', accountId: 'acc-1', kind: 'site', url: 'https://new-shop.netlify.app/' } })"
    );
    // Create and use: the site made is listed, and chosen once, as the project's target.
    await expect.poll(netlifySiteNames).toContain('new-shop');
    await expect
      .poll(() => calls('bind'))
      .toEqual([
        [
          'bind',
          {
            provider: 'netlify',
            accountId: 'acc-1',
            kind: 'site',
            siteId: 'site-3',
            siteName: 'new-shop',
            mode: 'static',
            accountName: 'Test team'
          }
        ]
      ]);
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to new-shop on Netlify (Studio)');
    expect(await calls('create')).toHaveLength(2);
  });

  it('adds another Netlify account in two steps, making the token before pasting it, with Cancel beside Test and connect (#3082)', async () => {
    await open();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await changeTarget();
    await addAccountSteps(netlify(), 'Netlify', 'Personal access token', 'Create a token in Netlify');
    await netlify()
      .getByRole('button', { name: /Create a token in Netlify/ })
      .click();
    expect((await calls('open')).at(-1)).toEqual(['open', NETLIFY_TOKEN_URL]);
    await cancelAddAccount(netlify(), 'Personal access token');
    // Connected: another account, beside the first, never in place of it.
    await netlify().getByLabel('Personal access token', { exact: true }).fill('nfp_another_token_1234');
    await netlify().getByRole('button', { name: 'Test and connect', exact: true }).click();
    await expect.poll(() => calls('connect')).toEqual([['connect', 'nfp_another_token_1234']]);
    await expect.poll(() => netlify().getByLabel('Personal access token', { exact: true }).count()).toBe(0);
  });

  it('keeps publishing with the account the site publishes with when another Netlify account’s token is refused (#2653)', async () => {
    await open({
      setup:
        "window.__hostAccounts = { netlify: [{ id: 'hc_0123456789abcdef01234567', name: 'Studio', method: 'token' }, { id: 'hc_0b0123456789abcdef012345', name: 'Client Co', method: 'token' }] }; window.__listAnswers = { hc_0b0123456789abcdef012345: { ok: false, code: 'auth-rejected', message: 'Netlify refused the token: it may have been revoked.' } };"
    });
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await changeTarget();
    const picker = netlify().getByLabel('Connected account');
    await expect.poll(() => picker.inputValue()).toBe('hc_0123456789abcdef01234567');
    await picker.selectOption('hc_0b0123456789abcdef012345');
    await expect
      .poll(() => netlify().getByRole('alert').innerText())
      .toBe('The token may have been deleted or have expired at Netlify. Replace it to keep publishing.');
    // The project's site publishes with Studio's token, which nothing refused.
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('refused');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
    // While another destination is being chosen, the card has Cancel in Publish's place (#2866): back from it, Publish
    // is still free, and the target folds again, as a target that can be published to does.
    await page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => page.getByTestId('publish-hosts').isHidden()).toBe(true);
    expect(await publishButton().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('refused');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Publishes to test-studio on Netlify (Studio)');
  });

  it('keeps the refusal of the account the site publishes with while another Netlify account is retried (#2653)', async () => {
    await open({
      setup:
        "window.__hostAccounts = { netlify: [{ id: 'hc_0123456789abcdef01234567', name: 'Studio', method: 'token' }, { id: 'hc_0b0123456789abcdef012345', name: 'Client Co', method: 'token' }] }; window.__listAnswers = { hc_0123456789abcdef01234567: { ok: false, code: 'auth-rejected', message: 'Netlify refused the token: it may have been revoked.' }, hc_0b0123456789abcdef012345: { ok: false, code: 'failed', message: 'Netlify could not be reached.' } };"
    });
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    await netlify().getByLabel('Connected account').selectOption('hc_0b0123456789abcdef012345');
    await expect.poll(() => netlify().getByRole('alert').innerText()).toContain('could not be reached');
    // Client Co's token was never refused, so it offers no Replace token, and trying it again clears nothing of Studio's.
    expect(await netlify().getByRole('button', { name: 'Replace token' }).count()).toBe(0);
    await netlify().getByRole('button', { name: 'Check again', exact: true }).click();
    await page.waitForTimeout(200);
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Publishing waits until Netlify accepts the account again.');
  });

  it('keeps the account picker while a refused Netlify token is replaced, with no other account added meanwhile (#3082)', async () => {
    await open({
      setup:
        "window.__hostAccounts = { netlify: [{ id: 'hc_0123456789abcdef01234567', name: 'Studio', method: 'token' }, { id: 'hc_0b0123456789abcdef012345', name: 'Client Co', method: 'token' }] }; window.__listAnswers = { hc_0123456789abcdef01234567: { ok: false, code: 'auth-rejected', message: 'Netlify refused the token: it may have been revoked.' } };"
    });
    await netlify().getByRole('button', { name: 'Replace token' }).click();
    await netlify().getByLabel('Personal access token', { exact: true }).waitFor();
    expect(await netlify().getByLabel('Connected account').count()).toBe(1);
    expect(await netlify().getByTestId('host-account-add').count()).toBe(0);
    // Another account chosen instead: the replacement was that account's, and closes.
    await netlify().getByLabel('Connected account').selectOption('hc_0b0123456789abcdef012345');
    await expect.poll(() => netlify().getByLabel('Personal access token', { exact: true }).count()).toBe(0);
  });

  it('holds Publish once Netlify refuses the saved token, on whichever host is shown, until it is replaced', async () => {
    await open({
      setup: "window.__listAnswer = { ok: false, code: 'auth-rejected', message: 'Netlify refused the token: it may have been revoked.' };"
    });
    await expect
      .poll(() => netlify().getByRole('alert').innerText())
      .toBe('The token may have been deleted or have expired at Netlify. Replace it to keep publishing.');
    await chooseDestination(page, 'Vercel');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByTestId('publish-target').innerText()).toContain('Publishing waits until Netlify accepts the account again.');
    await chooseDestination(page, 'Netlify');
    await netlify().getByRole('button', { name: 'Replace token' }).click();
    await page.evaluate('window.__listAnswer = undefined');
    // Two steps, as for another account (#3082): the token is made, then pasted.
    expect(
      await netlify()
        .locator('.host-steps > li')
        .nth(0)
        .getByRole('button', { name: /Create a token in Netlify/ })
        .count()
    ).toBe(1);
    expect(await netlify().locator('.host-steps > li').nth(1).getByLabel('Personal access token', { exact: true }).count()).toBe(1);
    expect(await netlify().locator('.host-steps > li').count()).toBe(2);
    await netlify().getByLabel('Personal access token', { exact: true }).fill('nfp_new_token_value_1234');
    await netlify().getByRole('button', { name: 'Test and connect', exact: true }).click();
    // In the refused connection's place, not beside it.
    await expect.poll(() => calls('connect')).toEqual([['connect', 'nfp_new_token_value_1234', 'hc_0123456789abcdef01234567']]);
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await expect.poll(() => netlifySites().count()).toBe(1);
  });

  it('shows the Netlify mark in the text’s colour in light and dark', async () => {
    await open();
    // The host card no longer draws a head of its own (#2866): the mark is drawn beside the name where it publishes,
    // on the target card, and beside Netlify in Where to publish, which opens behind the target's Change.
    await changeTarget();
    const places = [
      {
        mark: '[data-testid="publish-target"] .publish-target-head svg[data-host-mark="netlify"]',
        text: '[data-testid="publish-target"] .publish-target-text > strong',
        name: 'Publishes to test-studio on Netlify (Studio)',
        size: 15
      },
      {
        mark: '[data-testid="publish-destination"] .option-select-button svg[data-host-mark="netlify"]',
        text: '[data-testid="publish-destination"] .option-select-button .option-select-name',
        name: 'Netlify',
        size: 12
      }
    ];
    for (const at of places) {
      const mark = page.locator(at.mark);
      expect(await mark.count()).toBe(1);
      expect(await mark.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(await mark.getAttribute('aria-hidden')).toBe('true');
      expect(await mark.locator('path').getAttribute('d')).toBe(HOST_MARK_PATHS.netlify);
      expect(await page.locator(at.text).innerText()).toBe(at.name);
      const colours: string[] = [];
      for (const appearance of ['light', 'dark']) {
        await page.evaluate(`document.documentElement.dataset.appearance = '${appearance}'`);
        const [fill, text] = await page.evaluate<string[]>(
          `[getComputedStyle(document.querySelector(${JSON.stringify(at.mark)})).fill, getComputedStyle(document.querySelector(${JSON.stringify(at.text)})).color]`
        );
        // Drawn at the size it is given there: 20px on the card, 16px in the select.
        expect((await mark.locator('path').boundingBox())!.width).toBeGreaterThan(at.size);
        expect(fill).toBe(text);
        colours.push(fill);
      }
      expect(colours[0]).not.toBe(colours[1]);
    }
  });

  it('keeps the host shown while a site is made, and keeps every site when it is made', async () => {
    await open();
    await changeTarget();
    await newSite().fill('new-shop');
    await netlify().getByRole('button', { name: 'Create site' }).click();
    await expect.poll(() => destinationChoosable(page, 'Vercel')).toBe(false);
    // Netlify's list does not have the new site yet.
    await page.evaluate(
      "window.__settleCreate({ ok: true, site: { id: 'site-3', name: 'new-shop', accountId: 'acc-1', kind: 'site', url: null } })"
    );
    await expect.poll(netlifySiteNames).toEqual(['new-shop', 'test-studio', 'other-site']);
    expect(await netlifyInUse()).toEqual(['test-studio']);
    // Held, too, while the site made is being chosen.
    await expect.poll(() => calls('bind')).toHaveLength(1);
    expect(await destinationChoosable(page, 'Vercel')).toBe(false);
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to new-shop on Netlify (Studio)');
    // Free again once it is chosen: the destinations, opened again behind Change, take another host.
    await changeTarget();
    await expect.poll(() => destinationChoosable(page, 'Vercel')).toBe(true);
    await expect.poll(netlifyInUse).toEqual(['new-shop']);
    expect(await netlifySiteNames()).toEqual(['new-shop', 'test-studio', 'other-site']);
  });

  it('asks for a new token once a publish is refused', async () => {
    await open();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      "window.__settlePublish({ ok: false, code: 'auth-rejected', message: 'Netlify refused the token.', warnings: [] })"
    );
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    expect(await netlify().getByRole('button', { name: 'Replace token' }).count()).toBe(1);
    // Netlify listing its sites again says nothing of a deploy it refused.
    await chooseDestination(page, 'Vercel');
    await chooseDestination(page, 'Netlify');
    // Read again: still refused, with the fix in place of the sites.
    await expect.poll(() => netlify().getByTestId('netlify-refused').count()).toBe(1);
    await expect.poll(() => netlify().locator('.host-panel-status').innerText()).toBe('');
    expect(await netlify().getByRole('button', { name: 'Replace token' }).count()).toBe(1);
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    await netlify().getByRole('button', { name: 'Check again', exact: true }).click();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
  });

  /** A publish of the target as it stands, stopped before building with `answer`. */
  const publishStopped = async (answer: object) => {
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await publishButton().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(`window.__settlePublish(${JSON.stringify({ warnings: [], ...answer, ok: false })})`);
  };
  const REVOKED = { code: 'auth-rejected', message: 'Netlify refused the token: it may have been revoked or expired.' };

  it('says a refused token once, in the account row, never as connected (#3073)', async () => {
    await open();
    await publishStopped(REVOKED);
    await expect.poll(() => netlify().getByTestId('netlify-account').innerText()).toBe('Netlify refused the saved token for Studio');
    expect(await netlify().locator('.host-panel-state.is-connected').count()).toBe(0);
    expect(await netlify().getByRole('button', { name: 'Replace token' }).count()).toBe(1);
    expect(await netlify().getByRole('button', { name: 'Check again', exact: true }).count()).toBe(1);
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    // Not again in a banner above it, nor on the target card: the account row is where it is fixed.
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('refused');
    expect(await netlify().innerText()).not.toContain('revoked');
    // The focus a result would have taken goes to what fixes it.
    expect(await page.evaluate('document.activeElement?.textContent')).toBe('Replace token');
  });

  it('leaves no word of a refused token once Try again finds it works again (#3073)', async () => {
    await open();
    await publishStopped(REVOKED);
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBe('true');
    // Still refused when tried again: nothing changes.
    await page.evaluate(`window.__listAnswer = ${JSON.stringify({ ok: false, ...REVOKED })}`);
    await netlify().getByRole('button', { name: 'Check again', exact: true }).click();
    await expect
      .poll(() => netlify().locator('.host-panel-status').innerText())
      .toBe('Checked again: Netlify still refuses the saved token.');
    expect(await netlify().getByRole('alert').innerText()).toBe(
      'The token may have been deleted or have expired at Netlify. Replace it to keep publishing.'
    );
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    expect(await netlify().getByTestId('netlify-account').innerText()).toBe('Netlify refused the saved token for Studio');
    await page.evaluate('window.__listAnswer = undefined');
    await netlify().getByRole('button', { name: 'Check again', exact: true }).click();
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    expect(await page.getByTestId('publish-alert').innerText()).toBe('');
    expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|revoked/);
  });

  it('drops a site Netlify deleted from the list and from Publish, opening the sites to choose another (#3073)', async () => {
    await open();
    // Gone at Netlify: its list no longer has it.
    await page.evaluate("window.__sites = window.__sites.filter((s) => s.id !== 'site-1')");
    await publishStopped({
      code: 'not-found',
      message:
        'Netlify no longer has test-studio, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.'
    });
    await expect
      .poll(() => page.getByTestId('publish-target').innerText())
      .toContain('test-studio was deleted on Netlify. Choose another site or create one.');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    // Said once, on the card: not as the stop's own message above it.
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    await expect.poll(netlifySiteNames).toEqual(['other-site']);
    expect(await netlifyInUse()).toEqual([]);
    expect(await netlify().getByTestId('netlify-sites-fold').getAttribute('open')).not.toBeNull();
    // The focus the stop took goes on to the sites to choose from: the new site's address leads them (#2866).
    await expect
      .poll(() =>
        newSite().evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      )
      .toBe(true);
    // Closed and opened again, it is still held, and said the same way.
    await page.evaluate('window.__reopen()');
    await expect
      .poll(() => page.getByTestId('publish-target').innerText())
      .toContain('test-studio was deleted on Netlify. Choose another site or create one.');
    expect(await publishButton().getAttribute('aria-disabled')).toBe('true');
    await expect.poll(netlifySiteNames).toEqual(['other-site']);
    await siteButton(netlifySites(), 'other-site').click();
    await page.evaluate('window.__settleBind()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to other-site');
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('deleted');
  });

  it('keeps Publish for a site Netlify still lists after it could not be reached, saying only the stop (#3073)', async () => {
    await open();
    await publishStopped({
      code: 'not-found',
      message:
        'Netlify no longer has test-studio, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.'
    });
    // Read again, the list still has it: not said to be deleted, and Publish is back.
    await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
    await expect.poll(netlifyInUse).toEqual(['test-studio']);
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('deleted');
    expect(await page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('not-found');
  });

  describe('browser sign-in on the host cards (#2636)', () => {
    const card = (testId: string) => page.getByTestId(testId);
    const showHost = async (name: string) => chooseDestination(page, name);
    const signInButton = (testId: string) => card(testId).getByRole('button', { name: /^Sign in with / });
    // Each sign-in is a new connection, as the credential store makes it: listed by the fake status as the host's one account.
    const signedIn = (provider: string, accounts: unknown, user?: string) => `(() => {
      const id = 'hc_5' + String((window.__signIns = (window.__signIns ?? 0) + 1)).padStart(23, '0');
      const account = { id, name: 'Studio', method: 'oauth' };
      window.__connected = [...window.__connected.filter((p) => p !== '${provider}'), '${provider}'];
      window.__hostAccounts = { ...window.__hostAccounts, ${provider}: [account] };
      window.__settleSignIn({ ok: true, connection: { provider: '${provider}', available: true, connected: true, accounts: [account], browserSignIn: true, capabilities: { targets: {} } }, connectionId: id, accounts: ${JSON.stringify(accounts)}${user ? `, user: '${user}'` : ''} });
    })()`;
    const settled = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    // The host choice is held while a card's change is under way.
    const hostsPinned = () => destinationSelect(page).isDisabled();
    const waitingForBrowser = () => expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
    // The token form waits while a sign-in waits for the browser: its field read-only and Test and connect unavailable.
    const tokenHeld = async (testId: string) => {
      const form = card(testId).locator('.host-panel-form');
      const field = await form.locator('input[type="password"]').getAttribute('readonly');
      const submit = await form.getByRole('button', { name: 'Test and connect' }).getAttribute('aria-disabled');
      return field !== null && submit === 'true';
    };
    // The card's main action is drawn as the primary button.
    const isPrimary = async (button: ReturnType<typeof card>) =>
      ((await button.getAttribute('class')) ?? '').split(/\s+/).includes('btn-primary');
    // The token's main action (#2866): making the token while its field is empty, then Test and connect once one is pasted.
    const tokenLeads = async (testId: string, field: string, make: string) => {
      const c = card(testId);
      const test = c.getByRole('button', { name: 'Test and connect', exact: true });
      if (!(await isPrimary(c.getByRole('button', { name: make })))) return false;
      if (await isPrimary(test)) return false;
      await c.getByLabel(field, { exact: true }).fill('token-0123456789abcdef');
      const leads = await isPrimary(test);
      await c.getByLabel(field, { exact: true }).fill('');
      return leads;
    };
    // Publish is held: not offered, or offered and unavailable.
    const publishHeld = async () =>
      (await publishButton().count()) === 0 || (await publishButton().getAttribute('aria-disabled')) === 'true';

    it('offers only the token on every card while each host’s sign-in is off', async () => {
      await open({ setup: 'window.__binding = null; window.__connected = []; window.__signIn = [];' });
      await showHost('Cloudflare');
      await card('host-panel-cloudflare').getByLabel('API token', { exact: true }).waitFor();
      expect(await signInButton('host-panel-cloudflare').count()).toBe(0);
      // The token stays the card's main way in, as before: its steps lead (making it, then Test and connect once pasted).
      expect(await tokenLeads('host-panel-cloudflare', 'API token', 'Create an API token in Cloudflare')).toBe(true);
      await showHost('Netlify');
      await card('publish-netlify').getByLabel('Personal access token', { exact: true }).waitFor();
      expect(await signInButton('publish-netlify').count()).toBe(0);
      expect(await tokenLeads('publish-netlify', 'Personal access token', 'Create a token in Netlify')).toBe(true);
      await showHost('Vercel');
      await card('vercel-host').getByLabel('Access token', { exact: true }).waitFor();
      expect(await signInButton('vercel-host').count()).toBe(0);
      expect(await tokenLeads('vercel-host', 'Access token', 'Create an access token in Vercel')).toBe(true);
    });

    it('signs in to Vercel through the browser with the token a step away, says how it connected, and signs out saying when Vercel could not revoke it (#3886)', async () => {
      const warning =
        'Signed out of Vercel here, but Vercel could not confirm the sign-in was revoked. Revoke the app’s access in your Vercel account settings.';
      await open({
        setup: `window.__binding = null; window.__connected = []; window.__signIn = ['vercel']; window.__signOutWarning = ${JSON.stringify(warning)};`
      });
      await showHost('Vercel');
      const vc = card('vercel-host');
      const button = vc.getByRole('button', { name: 'Sign in with Vercel' });
      expect(await isPrimary(button)).toBe(true);
      // The token is a step away, and folds away again while the browser is awaited.
      expect(await vc.getByLabel('Access token', { exact: true }).count()).toBe(0);
      await vc.getByRole('button', { name: 'Paste a token instead' }).click();
      await vc.getByLabel('Access token', { exact: true }).waitFor();
      await button.click();
      await expect
        .poll(() => vc.getByTestId('vercel-sign-in').innerText())
        .toContain('Waiting for you to sign in to Vercel in your browser');
      expect(await vc.getByTestId('vercel-sign-in').innerText()).not.toContain('Deny');
      expect(await vc.getByLabel('Access token', { exact: true }).count()).toBe(0);
      await expect.poll(hostsPinned).toBe(true);
      // The browser could not be used: said, and the token is the way in now.
      const busy = 'Other programs are using every port the Vercel sign-in can come back to. Connect with an API token instead.';
      await page.evaluate(
        `window.__settleSignIn({ ok: false, code: 'unavailable', message: ${JSON.stringify(busy)}, fallbackUrl: ${JSON.stringify(VERCEL_TOKENS_URL)} })`
      );
      await expect.poll(() => vc.getByTestId('vercel-sign-in-problem').innerText()).toBe(busy);
      await vc.getByLabel('Access token', { exact: true }).waitFor();
      expect(await isPrimary(button)).toBe(false);
      expect(await tokenLeads('vercel-host', 'Access token', 'Create an access token in Vercel')).toBe(true);

      // Tried again, and signed in: who, and how.
      await button.click();
      await waitingForBrowser();
      await page.evaluate(signedIn('vercel', [{ id: 'team_a', name: 'Studio' }]));
      await expect.poll(() => vc.getByTestId('vercel-account').innerText()).toBe('Connected as Studio');
      await expect.poll(() => vc.getByTestId('vercel-method').innerText()).toBe('signed in through your browser');
      expect(await vc.getByLabel('Access token', { exact: true }).count()).toBe(0);
      expect(await calls('signIn')).toEqual([
        ['signIn', 'vercel'],
        ['signIn', 'vercel']
      ]);

      // Signed out: Vercel could not confirm it revoked the sign-in, which is said, naming the account.
      await vc.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      await expect.poll(() => vc.getByTestId('vercel-account').innerText()).toBe('Not connected');
      await expect.poll(() => vc.getByTestId('vercel-sign-out-warning').innerText()).toBe(`Studio: ${warning}`);
      expect((await calls('disconnect')).at(-1)).toEqual(['disconnect', 'vercel']);
      await button.waitFor();
      // Connected again, what was said of the sign-out goes.
      await button.click();
      await waitingForBrowser();
      await page.evaluate(signedIn('vercel', [{ id: 'team_a', name: 'Studio' }]));
      await expect.poll(() => vc.getByTestId('vercel-method').innerText()).toBe('signed in through your browser');
      await settled();
      expect(await vc.getByTestId('vercel-sign-out-warning').count()).toBe(0);
    });

    it('offers a refused Vercel sign-in no token in its place: it is signed out of, then signed in again (#3886)', async () => {
      const refused = 'Vercel no longer accepts the app’s sign-in. Sign in to Vercel again.';
      await open({
        setup: `window.__binding = null; window.__connected = ['vercel']; window.__methods = { vercel: 'oauth' }; window.__signIn = ['vercel']; window.__listAnswer = { ok: false, code: 'auth-rejected', message: ${JSON.stringify(refused)} };`
      });
      await showHost('Vercel');
      const vc = card('vercel-host');
      const block = vc.getByTestId('vercel-refused');
      await block.waitFor();
      expect(await vc.getByTestId('vercel-account').innerText()).toBe('Vercel refused the saved sign-in for Studio');
      expect(await block.innerText()).toContain('Vercel no longer accepts this sign-in. Sign out, then sign in again, to keep publishing.');
      expect(await block.getByRole('button', { name: 'Replace token' }).count()).toBe(0);
      expect(await block.getByRole('button', { name: /Check again/ }).count()).toBe(1);
      expect(await vc.getByRole('button', { name: 'Sign out' }).count()).toBe(1);
      // A token's refusal still offers a token in its place.
      await page.evaluate("window.__methods = { vercel: 'token' }; window.__reopen()");
      await showHost('Vercel');
      await expect.poll(() => vc.getByTestId('vercel-refused').getByRole('button', { name: 'Replace token' }).count()).toBe(1);
    });

    it('reads the connections again when Check again finds a refused Vercel sign-in gone, and offers the sign-in (#3886)', async () => {
      const refused = 'Vercel no longer accepts the app’s sign-in. Sign in to Vercel again.';
      await open({
        setup: `window.__binding = null; window.__connected = ['vercel']; window.__methods = { vercel: 'oauth' }; window.__signIn = ['vercel']; window.__listAnswer = { ok: false, code: 'auth-rejected', message: ${JSON.stringify(refused)} };`
      });
      await showHost('Vercel');
      const vc = card('vercel-host');
      await vc.getByTestId('vercel-refused').waitFor();
      // Vercel refused to renew it, so the credential store removed it: the next read finds it gone.
      await page.evaluate(
        "window.__connected = []; window.__listAnswer = { ok: false, code: 'not-connected', message: 'Connect to the host first.' }"
      );
      await vc.getByRole('button', { name: /Check again/ }).click();
      await expect.poll(() => vc.getByTestId('vercel-account').innerText()).toBe('Not connected');
      await vc.getByRole('button', { name: 'Sign in with Vercel' }).waitFor();
      expect(await vc.getByTestId('vercel-refused').count()).toBe(0);
      // The Check again that had the focus is gone with the account: the focus goes to the way back in.
      await expect.poll(() => page.evaluate('document.activeElement?.textContent?.trim()')).toBe('Sign in with Vercel');
    });

    it('says what a Netlify sign-in gives away before the browser is opened, as the button’s description', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare', 'netlify'];" });
      await showHost('Netlify');
      const nf = card('publish-netlify');
      const notice = nf.getByTestId('netlify-sign-in-notice');
      await notice.waitFor();
      expect(await notice.innerText()).toBe('Reaches your whole account.');
      const noticeId = await notice.getAttribute('id');
      expect(noticeId).toBeTruthy();
      // Described by where it opens, then what it reaches.
      expect(await signInButton('publish-netlify').getAttribute('aria-describedby')).toBe(`${noticeId}-hint ${noticeId}`);
      // Cloudflare's sign-in asks only for what publishing needs, so its card says no such thing.
      await showHost('Cloudflare');
      await signInButton('host-panel-cloudflare').waitFor();
      expect(await card('host-panel-cloudflare').getByTestId('cloudflare-sign-in-notice').count()).toBe(0);
    });

    it('signs in to Cloudflare through the browser, waiting with Cancel, and says how it connected; Netlify’s stays off', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      const button = cf.getByRole('button', { name: 'Sign in with Cloudflare' });
      // The sign-in is the card's main way in, with the token a step away (#2866): its steps open only once asked for.
      expect(await isPrimary(button)).toBe(true);
      expect(await cf.getByLabel('API token', { exact: true }).count()).toBe(0);
      await cf.getByRole('button', { name: 'Paste a token instead' }).click();
      await cf.getByLabel('API token', { exact: true }).waitFor();
      // Focus goes to the step to take first: making the token.
      await expect
        .poll(() =>
          page.evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
        )
        .toBe('Create an API token in Cloudflare');
      // Asked for, the token leads and the sign-in is kept beside it.
      expect(await isPrimary(button)).toBe(false);
      expect(await tokenLeads('host-panel-cloudflare', 'API token', 'Create an API token in Cloudflare')).toBe(true);

      // Waiting for the browser: said, with Cancel, and Cloudflare stays shown until it ends.
      await button.click();
      await expect
        .poll(() => cf.getByTestId('cloudflare-sign-in').innerText())
        .toContain('Waiting for you to sign in to Cloudflare in your browser');
      await expect.poll(hostsPinned).toBe(true);
      expect(await cf.getByTestId('cloudflare-sign-in').innerText()).not.toContain('Deny');
      // The token steps fold away meanwhile (Paste a token instead calls the sign-in off first), so the two never race.
      expect(await cf.locator('.host-panel-form').count()).toBe(0);
      expect(await cf.getByRole('button', { name: 'Paste a token instead' }).count()).toBe(1);
      await cf.getByRole('button', { name: 'Cancel' }).click();
      // Called off: nothing is said of it, and the card offers to sign in again.
      await button.waitFor();
      expect(await cf.getByRole('alert').count()).toBe(0);
      expect((await calls('signInCancel')).length).toBe(1);
      await expect.poll(hostsPinned).toBe(false);

      // Signed in: the account, and that it was signed in through the browser rather than with a token.
      await button.click();
      await waitingForBrowser();
      // The account the sign-in reaches is said from its own answer, before the projects are read.
      await page.evaluate('window.__cf.hold.list = true');
      await page.evaluate(signedIn('cloudflare', [{ id: 'acc-a', name: 'Studio' }]));
      await expect.poll(() => cf.getByTestId('cloudflare-connection').innerText()).toBe('Connected to Studio');
      await expect.poll(() => page.evaluate('typeof window.__cf.release.list')).toBe('function');
      await page.evaluate('window.__cf.hold.list = false; window.__cf.held.list.forEach((r) => r())');
      await expect.poll(() => cf.getByTestId('cloudflare-connection').innerText()).toBe('Connected to 2 accounts');
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('signed in through your browser');
      await expect.poll(() => cf.getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
      expect(await cf.getByRole('button', { name: 'Sign out' }).count()).toBe(1);
      expect(await calls('signIn')).toEqual([
        ['signIn', 'cloudflare', { features: ['pages'] }],
        ['signIn', 'cloudflare', { features: ['pages'] }]
      ]);

      // Netlify's sign-in is switched off on its own: its card offers the token alone.
      await showHost('Netlify');
      await card('publish-netlify').getByLabel('Personal access token', { exact: true }).waitFor();
      expect(await signInButton('publish-netlify').count()).toBe(0);
    });

    it('asks a Cloudflare sign-in for what the way shown publishes with, and allows more on the same connection where it may not (#2637)', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      await signInButton('host-panel-cloudflare').click();
      await waitingForBrowser();
      expect(await calls('signIn')).toEqual([['signIn', 'cloudflare', { features: ['pages'] }]]);
      // Allowed only what every sign-in asks for: the account is read, and the listing says what it lacks for each kind.
      const id = `hc_5${'1'.padStart(23, '0')}`;
      const lacks = (...features: string[]) =>
        JSON.stringify(
          features.map((f) => ({ feature: f, permissions: [f === 'pages' ? 'Pages Write' : 'Workers Scripts Write'], connectionId: id }))
        );
      await page.evaluate(
        `window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['pages', 'worker'] }]; window.__cf.sites = []; window.__cf.listAnswer = { ok: true, connectionId: '${id}', accounts: window.__cf.accounts, sites: [], permissions: ${lacks('pages', 'workers')} }`
      );
      await page.evaluate(signedIn('cloudflare', [{ id: 'acc-a', name: 'Studio', denied: ['pages', 'worker'] }]));
      expect(await page.evaluate<string>('window.__hostAccounts.cloudflare[0].id')).toBe(id);
      const note = cf.getByTestId('cloudflare-permission');
      await expect
        .poll(() => note.innerText())
        .toContain('This sign-in can’t publish sites in Studio yet. Allow Pages Write to publish them.');
      // Never the token's advice: a sign-in has no token to edit.
      expect(await note.innerText()).not.toMatch(/token/i);
      const allow = note.getByRole('button', { name: 'Allow Pages Write' });
      await allow.click();
      await waitingForBrowser();
      expect((await calls('signIn')).at(-1)).toEqual(['signIn', 'cloudflare', { features: ['pages'], connectionId: id }]);
      // The sign-in's own waiting and Cancel.
      await expect.poll(() => note.innerText()).toContain('Waiting for you to sign in to Cloudflare in your browser');
      await note.getByRole('button', { name: 'Cancel' }).click();
      await allow.waitFor();
      expect((await calls('signInCancel')).length).toBe(1);
      // Turned off again at Cloudflare: what it said, and no token offered in its place.
      await allow.click();
      await waitingForBrowser();
      await page.evaluate(
        `window.__settleSignIn({ ok: false, code: 'permission-required', message: 'Cloudflare didn’t allow Pages Write, so the sign-in you had was kept. Sign in again and allow it.', permission: { feature: 'pages', permissions: ['Pages Write'], connectionId: '${id}' } })`
      );
      await expect.poll(() => note.innerText()).toContain('so the sign-in you had was kept');
      expect(await cf.getByLabel('API token', { exact: true }).count()).toBe(0);
      expect(await cf.getByTestId('cloudflare-connection').innerText()).toBe('Connected to Studio');
      // Allowed: the same connection, read again, publishes sites there.
      await allow.click();
      await waitingForBrowser();
      await page.evaluate(`(() => {
        window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['worker'] }];
        window.__cf.sites = [{ id: 'studio-site', name: 'studio-site', accountId: 'acc-a', kind: 'pages', url: 'https://studio-site.pages.dev' }];
        window.__cf.listAnswer = { ok: true, connectionId: '${id}', accounts: window.__cf.accounts, sites: window.__cf.sites, permissions: ${lacks('workers')} };
        const account = window.__hostAccounts.cloudflare[0];
        window.__settleSignIn({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true, accounts: [account], browserSignIn: true, capabilities: { targets: window.__cfTargets } }, connectionId: account.id, accounts: window.__cf.accounts });
      })()`);
      await expect.poll(() => note.count()).toBe(0);
      await expect.poll(() => cf.getByTestId('cloudflare-projects').textContent()).toContain('studio-site.pages.dev');
      expect(await page.evaluate('window.__hostAccounts.cloudflare.length')).toBe(1);

      // Making a site a sign-in turns out not to allow: what to allow, beside what Cloudflare said.
      await page.evaluate(
        `window.__cf.createAnswer = { ok: false, code: 'permission-required', message: 'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to publish to Cloudflare Pages. Sign in again and allow Pages Write.', permission: { feature: 'pages', permissions: ['Pages Write'], connectionId: '${id}' } }`
      );
      await cf.getByLabel('Your website’s address').fill('shop');
      await cf.getByRole('button', { name: 'Create site' }).click();
      await expect.poll(() => cf.getByTestId('cloudflare-problem').innerText()).toContain('Sign in again and allow Pages Write.');
      expect(await cf.getByRole('link', { name: 'Open API Tokens in Cloudflare' }).count()).toBe(0);
      await cf.getByRole('button', { name: 'Allow Pages Write' }).click();
      await waitingForBrowser();
      expect((await calls('signIn')).at(-1)).toEqual(['signIn', 'cloudflare', { features: ['pages'], connectionId: id }]);
      await page.evaluate('window.__settleSignIn({ ok: false, code: "cancelled", message: "The sign-in was called off." })');
      await cf.getByRole('button', { name: 'Allow Pages Write' }).waitFor();

      // Allowed, and refused all the same by the account: its role, which signing in again would not change.
      await page.evaluate(
        `window.__cf.createAnswer = null; window.__cf.accounts = [{ id: 'acc-a', name: 'Studio', denied: ['pages', 'worker'] }]; window.__cf.listAnswer = { ok: true, connectionId: '${id}', accounts: window.__cf.accounts, sites: [], permissions: ${lacks('workers')} }`
      );
      await page.evaluate(
        `(() => { const d = document.querySelector('[data-testid="cloudflare-projects"]'); (d.closest('details') ?? d.querySelector('details')).open = true; })()`
      );
      await cf.getByRole('button', { name: 'Check again' }).first().click();
      await expect
        .poll(() => note.innerText())
        .toContain(
          'Cloudflare doesn’t let this sign-in publish sites in Studio: your role in the account may not allow it. Sign in with an account that can, or ask the account’s owner.'
        );
      expect(await note.getByRole('button', { name: /^Allow / }).count()).toBe(0);
    });

    it('signs out of Cloudflare, saying when Cloudflare could not be told to revoke the sign-in', async () => {
      const warning =
        'Signed out of Cloudflare here, but Cloudflare could not confirm the sign-in was revoked. Revoke the app’s access in your Cloudflare account settings.';
      await open({
        setup: `window.__binding = null; window.__connected = ['cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__signIn = ['cloudflare']; window.__signOutWarning = ${JSON.stringify(warning)};`
      });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('signed in through your browser');
      await cf.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      await expect.poll(() => cf.getByTestId('cloudflare-connection').innerText()).toBe('Not connected');
      // Named with every account the sign-in reached: another may be shown next.
      await expect.poll(() => cf.getByTestId('cloudflare-sign-out-warning').innerText()).toBe(`Studio and Agency: ${warning}`);
      // Said once the dialog has read the connection again, too.
      await settled();
      expect(await cf.getByRole('alert').innerText()).toBe(`Studio and Agency: ${warning}`);
      expect((await calls('disconnect')).at(-1)).toEqual(['disconnect', 'cloudflare']);
      expect(await cf.getByTestId('cloudflare-method').count()).toBe(0);
      await signInButton('host-panel-cloudflare').waitFor();
      // Still said after showing another host, and the dialog closed and opened again: until Cloudflare is next connected.
      await showHost('Netlify');
      await card('publish-netlify').waitFor();
      await showHost('Cloudflare');
      await expect.poll(() => cf.getByTestId('cloudflare-sign-out-warning').innerText()).toBe(`Studio and Agency: ${warning}`);
      await page.evaluate('window.__reopen()');
      await showHost('Cloudflare');
      await expect.poll(() => cf.getByTestId('cloudflare-sign-out-warning').innerText()).toBe(`Studio and Agency: ${warning}`);
      // The sign-in leads (#2866): the token is a step away.
      await cf.getByRole('button', { name: 'Paste a token instead' }).click();
      await cf.getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await cf.getByRole('button', { name: 'Connect' }).click();
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('using a token');
      expect(await cf.getByTestId('cloudflare-sign-out-warning').count()).toBe(0);
    });

    it('says Cloudflare may still list the app after signing out, and opens Connected Applications (#4427)', async () => {
      const warning = 'Signed out of Cloudflare. Cloudflare may still list SiteOrigin Studio.';
      const url = 'https://dash.cloudflare.com/profile/access-management/authorization';
      await open({
        setup: `window.__binding = null; window.__connected = ['cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__signIn = ['cloudflare']; window.__signOutWarning = ${JSON.stringify(warning)}; window.__revokeUrl = ${JSON.stringify(url)};`
      });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      const link = cf.getByRole('button', { name: 'Open Connected Applications in Cloudflare' });
      await cf.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      await expect.poll(() => cf.getByTestId('cloudflare-sign-out-warning').innerText()).toBe(`Studio and Agency: ${warning}`);
      await settled();
      expect(await calls('open')).toEqual([]);
      await link.click();
      await expect.poll(() => calls('open')).toEqual([['open', url]]);
      // Kept with the warning, through the dialog closed and opened again, until Cloudflare is next connected.
      await page.evaluate('window.__reopen()');
      await showHost('Cloudflare');
      await link.waitFor();
      await cf.getByRole('button', { name: 'Paste a token instead' }).click();
      // A token Cloudflare refuses connects nothing, so the way to remove the app stays.
      await page.evaluate("window.__cf.refuse = 'Cloudflare refused the token.'");
      await cf.getByLabel('API token', { exact: true }).fill('cf-refused-0123456789abcdef');
      await cf.getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => cf.innerText()).toContain('Cloudflare refused the token.');
      expect(await link.count()).toBe(1);
      expect(await cf.getByTestId('cloudflare-sign-out-warning').count()).toBe(1);
      await page.evaluate('window.__cf.refuse = null');
      await cf.getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await cf.getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('using a token');
      expect(await link.count()).toBe(0);
      expect(await cf.getByTestId('cloudflare-sign-out-warning').count()).toBe(0);
    });

    it('says a token connection is one, with Disconnect, and its disconnect says nothing more', async () => {
      await open({ setup: "window.__binding = null; window.__connected = ['cloudflare']; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('using a token');
      expect(await cf.getByRole('button', { name: 'Disconnect' }).count()).toBe(1);
      expect(await signInButton('host-panel-cloudflare').count()).toBe(0);
      await cf.getByRole('button', { name: 'Disconnect' }).click();
      await answerDisconnect(page, 'Disconnect');
      await signInButton('host-panel-cloudflare').waitFor();
      await settled();
      expect(await cf.getByRole('alert').count()).toBe(0);
    });

    it('says why the browser could not be used, and offers the token first instead', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      const busy = 'Other programs are using every port the Cloudflare sign-in can come back to. Connect with an API token instead.';
      await page.evaluate(
        `window.__settleSignIn({ ok: false, code: 'unavailable', message: ${JSON.stringify(busy)}, fallbackUrl: ${JSON.stringify(CLOUDFLARE_TOKEN_TEMPLATE_URL)} })`
      );
      await expect.poll(() => cf.getByTestId('cloudflare-sign-in-problem').innerText()).toBe(busy);
      // The token is the way in now: its steps are the main action, and the focus waits on the first to take.
      await expect
        .poll(() =>
          page.evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
        )
        .toBe('Create an API token in Cloudflare');
      expect(await isPrimary(cf.getByRole('button', { name: 'Sign in with Cloudflare' }))).toBe(false);
      expect(await tokenLeads('host-panel-cloudflare', 'API token', 'Create an API token in Cloudflare')).toBe(true);
      await cf.getByRole('button', { name: 'Create an API token' }).click();
      await expect.poll(() => calls('open')).toEqual([['open', CLOUDFLARE_TOKEN_TEMPLATE_URL]]);
      await cf.getByLabel('API token', { exact: true }).fill('cf-token-0123456789abcdef');
      await cf.getByRole('button', { name: 'Connect' }).click();
      await expect.poll(() => cf.getByTestId('cloudflare-method').innerText()).toBe('using a token');
    });

    it('says any other failure with the token offered, and offers to call off another sign-in holding the browser', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      const button = cf.getByRole('button', { name: 'Sign in with Cloudflare' });
      const problem = () => cf.getByTestId('cloudflare-sign-in-problem').innerText();

      // Another sign-in already waits for the browser: said, with a way to call it off, and the token not pushed first.
      await button.click();
      await waitingForBrowser();
      await page.evaluate(
        "window.__settleSignIn({ ok: false, code: 'busy', message: 'A sign-in is already waiting for the browser. Finish or cancel it first.' })"
      );
      await expect.poll(problem).toBe('A sign-in is already waiting for the browser. Finish or cancel it first.');
      expect(await cf.getByLabel('API token', { exact: true }).count()).toBe(0);
      expect(await isPrimary(button)).toBe(true);
      await cf.getByRole('button', { name: 'Cancel the other sign-in' }).click();
      await expect.poll(() => calls('signInCancel')).toEqual([['signInCancel']]);
      expect(await cf.getByTestId('cloudflare-sign-in-problem').count()).toBe(0);

      // Cloudflare refused the sign-in in the browser: said, and the token is the way in now.
      await button.click();
      await waitingForBrowser();
      await page.evaluate(
        "window.__settleSignIn({ ok: false, code: 'auth-rejected', message: 'Cloudflare did not sign you in: access was denied.' })"
      );
      await expect.poll(problem).toBe('Cloudflare did not sign you in: access was denied.');
      expect(await isPrimary(button)).toBe(false);
      expect(await tokenLeads('host-panel-cloudflare', 'API token', 'Create an API token in Cloudflare')).toBe(true);
      await expect.poll(hostsPinned).toBe(false);

      // The main process could not be asked at all.
      await button.click();
      await waitingForBrowser();
      await page.evaluate("window.__settleSignIn('reject')");
      await expect.poll(problem).toBe('The sign-in to Cloudflare could not be started. Paste a token instead.');
      // Nothing waits now: the token, folded away for the wait, is the way in again and free to use.
      await cf.getByLabel('API token', { exact: true }).waitFor();
      expect(await tokenHeld('host-panel-cloudflare')).toBe(false);
      await expect.poll(hostsPinned).toBe(false);
    });

    it('holds Publish while a sign-in for another account waits for the browser, and offers no sign-in to replace a token', async () => {
      await open({ setup: "window.__signIn = ['netlify'];" });
      const nf = card('publish-netlify');
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      // The site it publishes to is chosen, so the destinations are folded behind Change.
      await page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true }).click();
      await showHost('Netlify');
      await nf.getByTestId('host-account-add').click();
      // Before the token is asked for, Cancel is beside the sign-in; then beside Test and connect alone (#3082).
      const signInCancel = () => nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Cancel', exact: true });
      expect(await signInCancel().count()).toBe(1);
      // The other account's token is a step away (#2866): asked for, so the sign-in is seen to hold it.
      await nf.getByRole('button', { name: 'Paste a token instead' }).click();
      expect(await signInCancel().count()).toBe(0);
      expect(await nf.getByRole('button', { name: 'Cancel', exact: true }).count()).toBe(1);
      await nf.getByLabel('Personal access token', { exact: true }).waitFor();
      await expect
        .poll(() =>
          page.evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
        )
        .toBe('Create a token in Netlify');
      await nf.getByRole('button', { name: 'Sign in with Netlify' }).click();
      await waitingForBrowser();
      await expect.poll(hostsPinned).toBe(true);
      // While the browser is awaited the token steps, and their Cancel, fold away, so nothing pasted races the sign-in:
      // the wait has its own Cancel and Paste a token instead, and the account is still the one being added.
      expect(await nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);
      expect(await nf.locator('.host-panel-row').getByRole('button', { name: 'Cancel', exact: true }).count()).toBe(0);
      expect(await nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Paste a token instead' }).count()).toBe(1);
      expect(await nf.locator('.host-accounts-heading').innerText()).toBe('Add another Netlify account');
      expect(await nf.innerText()).not.toMatch(/the other account|stays connected/i);
      expect(await nf.getByTestId('host-account-signin').count()).toBe(1);
      // While another destination is being chosen, the target card's Cancel stands in Publish's place (#2866): Publish waits.
      const changeCancel = () => page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true });
      await expect.poll(publishHeld).toBe(true);
      await nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => calls('signInCancel')).toEqual([['signInCancel']]);
      await expect.poll(hostsPinned).toBe(false);
      // The add form's own Cancel, beside the sign-in, works again once the browser is no longer awaited.
      await nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect.poll(() => nf.locator('.host-accounts-heading').count()).toBe(0);
      expect(await nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);
      // Opened again, the sign-in leads, with Cancel beside it until the token is asked for (#3082).
      await nf.getByTestId('host-account-add').click();
      const signInRow = nf.getByTestId('netlify-sign-in');
      expect(await signInRow.getByRole('button', { name: 'Cancel', exact: true }).count()).toBe(1);
      await signInRow.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect.poll(() => nf.locator('.host-accounts-heading').count()).toBe(0);
      await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('host-account-add');
      // Nothing under way now: the destinations fold away, and Publish is offered and available again.
      await changeCancel().click();
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();

      // A refused token is replaced by another token for that account: a sign-in would be another connection.
      await page.evaluate('window.__settleSignIn = undefined');
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        "window.__settlePublish({ ok: false, code: 'auth-rejected', message: 'Netlify refused the token.', warnings: [] })"
      );
      await nf.getByRole('button', { name: 'Replace token' }).click();
      await nf.getByLabel('Personal access token', { exact: true }).waitFor();
      expect(await signInButton('publish-netlify').count()).toBe(0);
      // Two steps (#3082): making the token leads until one is pasted, then Test and connect does.
      expect(await nf.getByRole('button', { name: /Create a token in Netlify/ }).getAttribute('class')).toContain('btn-primary');
      await nf.getByLabel('Personal access token', { exact: true }).fill('nfp_replacing_token_1234');
      expect(await nf.getByRole('button', { name: 'Test and connect', exact: true }).getAttribute('class')).toContain('btn-primary');
      // Its Cancel calls the replacement off, with nothing typed kept, back to the refusal and Replace token.
      await nf.locator('.host-panel-row').getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect.poll(() => nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);
      expect(await nf.getByRole('button', { name: 'Replace token' }).count()).toBe(1);
    });

    it('calls off a sign-in still waiting when the dialog closes', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['cloudflare'];" });
      await showHost('Cloudflare');
      await card('host-panel-cloudflare').getByRole('button', { name: 'Sign in with Cloudflare' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      // The fake answers Cancel at once; hold that, so the old card's answer arrives only once the new one is drawn.
      await page.evaluate('const settle = window.__settleSignIn; window.__settleSignIn = undefined; window.__late = settle;');
      await page.evaluate('window.__reopen()');
      await expect.poll(() => calls('signInCancel')).toEqual([['signInCancel']]);
      await showHost('Cloudflare');
      const cf = card('host-panel-cloudflare');
      await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).waitFor();
      await page.evaluate("window.__late({ ok: false, code: 'failed', message: 'A late answer for the card that went.' })");
      await settled();
      expect(await cf.innerText()).not.toContain('A late answer');
      expect(await cf.getByRole('button', { name: 'Sign in with Cloudflare' }).count()).toBe(1);
    });

    it('signs in to Netlify through the browser, says a failure with the token beside it, and signs out', async () => {
      await open({ setup: "window.__binding = null; window.__connected = []; window.__signIn = ['netlify'];" });
      await showHost('Netlify');
      const nf = card('publish-netlify');
      const button = nf.getByRole('button', { name: 'Sign in with Netlify' });
      expect(await isPrimary(button)).toBe(true);
      // The token is a step away (#2866); asked for, it folds away again while the browser is awaited.
      expect(await nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);
      await nf.getByRole('button', { name: 'Paste a token instead' }).click();
      await nf.getByLabel('Personal access token', { exact: true }).waitFor();
      await expect
        .poll(() =>
          page.evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
        )
        .toBe('Create a token in Netlify');
      // The sign-in service out of reach: said, and the token is offered instead.
      await button.click();
      await expect
        .poll(() => nf.getByTestId('netlify-sign-in').innerText())
        .toContain('Waiting for you to sign in to Netlify in your browser');
      // Netlify never comes back from Deny (#4429): the waiting line says so, to a screen reader too, and names the way out.
      const denied = 'Choosing Deny at Netlify doesn’t come back here. Cancel takes you straight back to Sign in with Netlify.';
      expect(await nf.locator('.host-sign-in-waiting').innerText()).toContain(denied);
      expect(await nf.getByTestId('netlify-sign-in').getByRole('status').textContent()).toContain(denied);
      expect(await nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);
      await expect.poll(hostsPinned).toBe(true);
      const unreachable = 'Netlify’s sign-in could not be reached. Connect with a personal access token instead.';
      await page.evaluate(`window.__settleSignIn({ ok: false, code: 'unavailable', message: ${JSON.stringify(unreachable)} })`);
      await expect.poll(() => nf.getByTestId('netlify-sign-in-problem').innerText()).toBe(unreachable);
      await nf.getByLabel('Personal access token', { exact: true }).waitFor();
      await expect
        .poll(() =>
          page.evaluate(`document.activeElement?.classList.contains('host-step-go') && document.activeElement.textContent.trim()`)
        )
        .toBe('Create a token in Netlify');
      expect(await isPrimary(button)).toBe(false);
      expect(await tokenLeads('publish-netlify', 'Personal access token', 'Create a token in Netlify')).toBe(true);

      // Tried again, and signed in: who, and how.
      await button.click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect(await nf.getByTestId('netlify-sign-in-problem').count()).toBe(0);
      await page.evaluate(signedIn('netlify', [{ id: 'acc-1', name: 'Test team' }], 'Sam Example'));
      await expect.poll(() => nf.getByTestId('netlify-account').innerText()).toBe('Connected as Sam Example');
      await expect.poll(() => nf.getByTestId('netlify-method').innerText()).toBe('signed in through your browser');
      expect(await nf.getByLabel('Personal access token', { exact: true }).count()).toBe(0);

      // Signed out, with no warning to say: nothing claims Netlify revoked it (#3396).
      await nf.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      await expect.poll(() => nf.getByTestId('netlify-account').innerText()).toBe('Not connected');
      await expect.poll(() => nf.locator('.host-panel-status').innerText()).toBe('Signed out of Studio on this computer.');
      expect(await nf.getByRole('alert').count()).toBe(0);
      expect(await calls('disconnect')).toEqual([['disconnect', 'netlify']]);
      // The token's field is folded away, so the keyboard lands on the sign-in.
      await expect.poll(() => page.evaluate(`document.activeElement?.textContent`)).toBe('Sign in with Netlify');
      // Signed in again: what was said of the sign-out goes.
      await button.click();
      await waitingForBrowser();
      await page.evaluate(signedIn('netlify', [{ id: 'acc-1', name: 'Test team' }], 'Sam Example'));
      await expect.poll(() => nf.getByTestId('netlify-method').innerText()).toBe('signed in through your browser');
      await settled();
      expect(await nf.locator('.host-panel-status').innerText()).not.toContain('Signed out');
      // Cloudflare's sign-in is switched off on its own: its card offers the token alone.
      await nf.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      await expect.poll(() => nf.getByTestId('netlify-account').innerText()).toBe('Not connected');
      await showHost('Cloudflare');
      await card('host-panel-cloudflare').getByLabel('API token', { exact: true }).waitFor();
      expect(await signInButton('host-panel-cloudflare').count()).toBe(0);
    });

    it('says a Netlify sign-in is still live after signing out, and opens where it is ended (#3396)', async () => {
      const warning = 'Signed out of Netlify here, but the access is still live at Netlify.';
      const url = 'https://app.netlify.com/user/applications';
      await open({
        setup: `window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-1', siteName: 'test-studio', mode: 'static', receipt: null }; window.__connected = ['netlify']; window.__methods = { netlify: 'oauth' }; window.__signIn = ['netlify']; window.__signOutWarning = ${JSON.stringify(warning)}; window.__revokeUrl = ${JSON.stringify(url)}; window.__holdDisconnect = new Promise((resolve) => (window.__releaseDisconnect = resolve));`
      });
      const nf = card('publish-netlify');
      const link = nf.getByRole('button', { name: 'Open authorized applications in Netlify' });
      const change = page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true });
      await change.click();
      await nf.getByRole('button', { name: 'Sign out' }).click();
      await answerDisconnect(page, 'Sign out');
      // The dialog closed and opened again before the answer: the card drawn since still says it as it arrives.
      await page.evaluate('window.__reopen()');
      await nf.waitFor();
      expect(await link.count()).toBe(0);
      await page.evaluate('window.__releaseDisconnect()');
      await expect.poll(() => nf.getByRole('alert').innerText()).toBe(`Studio: ${warning}`);
      expect(await calls('open')).toEqual([]);
      await link.click();
      await expect.poll(() => calls('open')).toEqual([['open', url]]);
      // Still there for another go, until Netlify is next connected.
      await settled();
      expect(await link.count()).toBe(1);
      // A pasted token Netlify refuses connects nothing, so the way to end the old access stays.
      await nf.getByRole('button', { name: 'Paste a token instead' }).click();
      await page.evaluate("window.__connectAnswer = { ok: false, code: 'auth-rejected', message: 'Netlify refused the token.' }");
      await nf.getByLabel('Personal access token', { exact: true }).fill('nfp-refused-0123456789');
      await nf.getByRole('button', { name: 'Test and connect' }).click();
      await expect.poll(() => nf.innerText()).toContain('Netlify refused the token.');
      expect(await link.count()).toBe(1);
      await nf.getByRole('button', { name: 'Sign in with Netlify' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      await page.evaluate(signedIn('netlify', [{ id: 'acc-1', name: 'Test team' }], 'Sam Example'));
      await expect.poll(() => nf.getByTestId('netlify-method').innerText()).toBe('signed in through your browser');
      expect(await link.count()).toBe(0);
      expect(await nf.getByRole('alert').count()).toBe(0);
    });

    it('offers no Replace token for a sign-in Netlify refused', async () => {
      await open({
        setup:
          "window.__signIn = ['netlify']; window.__methods = { netlify: 'oauth' }; window.__listAnswer = { ok: false, code: 'auth-rejected', message: 'Netlify refused the sign-in: it may have been revoked.' };"
      });
      const nf = card('publish-netlify');
      await expect
        .poll(() => nf.getByRole('alert').innerText())
        .toBe('Netlify no longer accepts this sign-in. Sign in again to keep publishing.');
      expect(await nf.getByRole('button', { name: 'Replace token' }).count()).toBe(0);
      expect(await nf.getByRole('button', { name: 'Sign out' }).count()).toBe(1);
      expect(await nf.getByRole('button', { name: 'Check again', exact: true }).count()).toBe(1);
      // Signed in again from here, with what the sign-in gives away said first.
      expect(await nf.getByTestId('netlify-sign-in-notice').innerText()).toBe('Reaches your whole account.');
      await nf.getByRole('button', { name: 'Sign in again' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      // The way out of a Deny is named by the button it goes back to (#4429).
      expect(await nf.locator('.host-sign-in-waiting-note').innerText()).toContain('Cancel takes you straight back to Sign in again.');
      await nf.getByTestId('netlify-sign-in').getByRole('button', { name: 'Cancel' }).click();
      await nf.getByRole('button', { name: 'Sign in again' }).waitFor();
      expect(await nf.locator('.host-sign-in-waiting-note').count()).toBe(0);
    });

    it('still says a token’s disconnect changed nothing at Netlify', async () => {
      await open({ setup: "window.__binding = null; window.__connected = ['netlify']; window.__signIn = ['netlify'];" });
      await showHost('Netlify');
      const nf = card('publish-netlify');
      await expect.poll(() => nf.getByTestId('netlify-method').innerText()).toBe('using a token');
      await nf.getByRole('button', { name: 'Disconnect' }).click();
      await answerDisconnect(page, 'Disconnect');
      await expect
        .poll(() => nf.locator('.host-panel-status').innerText())
        .toBe('Disconnected Studio. The token saved on this computer was forgotten; nothing at Netlify was changed.');
    });
  });

  describe('Publish changes (#2650)', () => {
    /** The toolbar's state of the bound host, as the main process says it (#2649), naming the binding the bridge has. */
    const BOUND = `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: { state: 'changes', by: 'host', host: 'Netlify', site: 'test-studio.netlify.app', address: 'https://test-studio.netlify.app/', hostTarget: { bindingId: 'hb_0123456789abcdef01234567', host: 'Netlify', site: 'test-studio.netlify.app', provider: 'netlify', state: 'changes' } } } }))`;
    const focused = () =>
      page.evaluate(`(() => { const a = document.activeElement; return a?.closest('[data-testid]')?.dataset.testid ?? a?.tagName; })()`);

    it('opens at the sample details to review, open, with focus on the first choice', async () => {
      await open({ state: createStarterState('business', 'Test Studio', false), ask: { kind: 'export', focus: 'samples' } });
      await expect
        .poll(() => page.evaluate(`!!document.activeElement?.closest('[data-testid="export-sample-contacts"] .export-samples-list')`))
        .toBe(true);
      expect(await page.locator('.export-samples-list').isHidden()).toBe(false);
    });

    it('opens at the links to drafts that stop the website', async () => {
      const start = createStarterState('blank', 'Test Studio', false);
      const home = { kind: 'page' as const, id: start.site.homePageId };
      const { state } = applyOperations(start, [
        { type: 'page.create', pageId: 'pg_plan', title: 'Plan', route: '/plan/' },
        { type: 'page.update', pageId: 'pg_plan', draft: true },
        { type: 'node.insert', newNodeId: 'n_plan', owner: home, parentId: null, componentId: 'cta.banner' },
        { type: 'instance.setProp', owner: home, nodeId: 'n_plan', prop: 'primaryLink', value: { type: 'page', target: 'pg_plan' } }
      ] as EditOperation[]);
      await open({ state, ask: { kind: 'export', focus: 'draft-links' } });
      await expect.poll(focused).toBe('export-draft-links');
    });

    it('opens at the site it publishes to once it is read, when that site can’t be published to now', async () => {
      // Its host disconnected since the toolbar said so.
      await open({ ask: { kind: 'export', focus: 'target' }, setup: 'window.__connected = [];' });
      await expect.poll(focused).toBe('publish-target');
      expect(await page.evaluate('document.activeElement?.textContent')).toBe('Publish');
    });

    it('shows a publish from the toolbar under way, locked as its own, and what it came to', async () => {
      await open();
      await page.evaluate(BOUND);
      // Started from the toolbar before the dialog opened over it (⌘E): never from over the dialog.
      await page.evaluate(
        "window.__store.setState({ modal: null }); window.__publishChanges(); window.__store.setState({ modal: { kind: 'export' } })"
      );
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      const asked = await lastPublish();
      expect(asked.bindingId).toBe('hb_0123456789abcdef01234567');
      await page.evaluate(`window.__emit('hosting:progress', { id: ${JSON.stringify(asked.id)}, stage: 'upload', done: 1, total: 3 })`);
      await expect.poll(banner).toContain('Uploading files…');
      expect(await tab('Export files').getAttribute('aria-disabled')).toBe('true');
      // The dialog's own Publish starts no second one: the card shows how far this one is in its place.
      expect(await publishButton().count()).toBe(0);
      expect(await page.getByTestId('publish-target-progress').innerText()).toContain('1 of 3 files sent');
      await page.evaluate(
        `window.__settlePublish({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [], details: 'HTTP 500 from the host' })`
      );
      const outcome = page.getByTestId('publish-outcome');
      await expect.poll(() => outcome.getAttribute('data-outcome')).toBe('failed');
      expect(await outcome.innerText()).toContain('Netlify refused the upload.');
      expect(await page.evaluate('window.__publishes.length')).toBe(1);
    });

    it('publishes from the dialog of a project opened while another’s Publish changes was still being checked', async () => {
      await open();
      await page.evaluate(BOUND);
      await page.evaluate(
        "window.__scanHeld = true; window.__store.setState({ modal: null }); window.__publishChanges(); window.__store.setState({ modal: { kind: 'export' } })"
      );
      await expect.poll(() => page.evaluate('(window.__scansHeld ?? []).length')).toBeGreaterThan(0);
      // Another project opens in this window: the dialog is for it now, and the first one's check holds nothing.
      await page.evaluate("window.__setOpening('w2'); window.__releaseScans()");
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await page.evaluate('window.__store.getState().hostingRun?.opening')).toBe('w2');
    });

    it('opens at the Public URL Publish changes stopped at: its note when it isn’t the live address, else Publish (#2641)', async () => {
      await open({ state: blank('https://old.test-studio.org'), ask: { kind: 'export', tab: 'files', focus: 'public-url' } });
      await expect.poll(() => tab('Publish to web').getAttribute('aria-selected')).toBe('true');
      await expect.poll(focused).toBe('publish-url-mismatch');
      expect(await page.evaluate('document.activeElement?.textContent')).toBe('Use test-studio.netlify.app');

      // None set: Publish, which sets it to the site's address and says so.
      await page.context().close();
      await open({ state: blank('') });
      await page.evaluate(BOUND);
      await page.evaluate('window.__store.setState({ modal: null }); window.__publishChanges()');
      await expect.poll(() => page.evaluate('window.__store.getState().modal?.focus')).toBe('public-url');
      expect(await page.evaluate('window.__publishes.length')).toBe(0);
      expect(await page.evaluate('window.__applied')).toEqual([]);
      await expect.poll(focused).toBe('publish-target');
      expect(await page.evaluate('document.activeElement?.textContent')).toBe('Publish');
      await publishButton().click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      expect(await lastPublish()).toMatchObject({ publicUrl: LIVE });
    });

    it('goes to Publish to web for a variable the host lacks, opened on Export files', async () => {
      await open({ ask: { kind: 'export', tab: 'files' } });
      expect(await tab('Export files').getAttribute('aria-selected')).toBe('true');
      await page.evaluate("window.__store.setState({ modal: { kind: 'export', tab: 'files', focus: 'target' } })");
      await expect.poll(() => tab('Publish to web').getAttribute('aria-selected')).toBe('true');
      await expect.poll(() => page.evaluate(`document.activeElement?.closest('[data-testid]')?.dataset.testid`)).toBe('publish-target');
    });

    it('opens its failure from Open details, focused, with its details', async () => {
      await open();
      await page.evaluate(BOUND);
      // Started from the toolbar before the dialog opened over it (⌘E): never from over the dialog.
      await page.evaluate(
        "window.__store.setState({ modal: null }); window.__publishChanges(); window.__store.setState({ modal: { kind: 'export' } })"
      );
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        `window.__settlePublish({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [], details: 'HTTP 500 from the host' })`
      );
      await expect.poll(() => page.evaluate('window.__store.getState().hostingRun?.outcome?.kind')).toBe('failed');
      // As the popover's Open details does: the outcome kept for the dialog, opened at it.
      await page.evaluate(
        "window.__keepOutcome('w1', window.__store.getState().hostingRun.outcome); window.__store.setState({ hostingRun: null }); window.__reopenAt('outcome')"
      );
      await expect.poll(focused).toBe('publish-outcome');
      expect(await page.getByTestId('publish-outcome').innerText()).toContain('Netlify refused the upload.');
      expect(await page.getByTestId('export-build-details-text').textContent()).toContain('HTTP 500 from the host');
    });
  });

  describe('Your own domain (#2645)', () => {
    // Once the website is live (#2866): before its first publish there is nothing to point a domain at.
    const DOMAINS = `window.__domainsOn = true; window.__binding = { ...window.__binding, receipt: ${JSON.stringify(RECEIPT)} };`;
    const section = () => page.getByTestId('publish-domains');
    /** The section folds under Use your own domain (Your own domain once one is added, #2866): opened, as an author would. */
    const openDomains = async () => {
      const fold = section().locator('details.publish-domains-fold');
      await fold.waitFor({ state: 'attached' });
      // Pressed again should it close: a domain that needs the author can open it by itself meanwhile.
      await expect
        .poll(async () => {
          if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
          return fold.getAttribute('open');
        })
        .not.toBeNull();
    };
    const domain = (name: string) => section().locator(`[data-testid="publish-domain"][data-domain="${name}"]`);
    const status = (name: string) => domain(name).getByTestId('publish-domain-status').innerText();
    /** Opens a domain's menu of actions. */
    const actions = async (name: string) => {
      await domain(name).getByTestId('publish-domain-menu').click();
      const menu = page.getByRole('menu', { name: `Actions for ${name}` });
      await menu.waitFor();
      return menu;
    };
    const action = (menu: ReturnType<Page['locator']>, item: string) => menu.getByRole('menuitem', { name: item });
    const choose = async (name: string, item: string) => action(await actions(name), item).click();
    /** What a waiting or live domain's menu says it means. */
    const explained = async (name: string) => {
      const text = await (await actions(name)).innerText();
      await page.keyboard.press('Escape');
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      return text;
    };
    /** Opens a domain's row over what the author has to do for it. */
    const unfoldRow = async (name: string) => {
      const toggle = domain(name).getByTestId('publish-domain-toggle');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    };
    const line = () => section().getByTestId('publish-domains-line');
    const checkNumber = async () => Number(await line().getAttribute('data-check'));
    const said = () => section().getByTestId('publish-domains-announce').innerText();
    const ADDRESS = 'Use as website address and publish';
    const domainCalls = (kind: string) => page.evaluate<unknown[]>(`window.__calls.filter((c) => c[0] === '${kind}')`);
    const types = async (rows: ReturnType<Page['locator']>) => Promise.all((await rows.all()).map((r) => r.getAttribute('data-type')));
    const addDomain = async (typed: string) => {
      await openDomains();
      // Another domain is asked for with Add another domain once one is added (#2866).
      if (!(await section().getByRole('textbox', { name: 'Your domain' }).count()))
        await section().getByTestId('publish-domain-add-another').click();
      await section().getByRole('textbox', { name: 'Your domain' }).fill(typed);
      await section().getByRole('button', { name: 'Add domain' }).click();
    };

    it('adds the domain typed, shows its records as DNS providers name them with copy buttons, and checks again on its own and on demand', async () => {
      await open({ setup: DOMAINS, clock: true });
      await openDomains();
      await expect.poll(() => domainCalls('domains')).toEqual([['domains', 'hb_0123456789abcdef01234567']]);
      // Nothing to check yet, so the section asks nothing more of the host.
      await page.clock.runFor(120_000);
      expect(await domainCalls('domains')).toHaveLength(1);

      await addDomain(' WWW.Test-Studio.org ');
      expect(await domainCalls('addDomain')).toEqual([
        ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'www.test-studio.org' }]
      ]);
      await expect.poll(() => status('www.test-studio.org')).toBe('Record needed');
      // Added: the field folds behind Add another domain (#2866), and comes back empty.
      expect(await section().getByRole('textbox', { name: 'Your domain' }).count()).toBe(0);
      await section().getByTestId('publish-domain-add-another').click();
      expect(await section().getByRole('textbox', { name: 'Your domain' }).inputValue()).toBe('');
      // Its Add domain and Cancel are as tall as the field beside them (#2867).
      const field = (await section().getByRole('textbox', { name: 'Your domain' }).boundingBox())!.height;
      expect((await section().getByRole('button', { name: 'Add domain' }).boundingBox())!.height).toBe(field);
      expect((await section().getByTestId('publish-domain-form').getByRole('button', { name: 'Cancel' }).boundingBox())!.height).toBe(
        field
      );
      await section().getByTestId('publish-domain-form').getByRole('button', { name: 'Cancel' }).click();
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-text').innerText()).toContain('up to 48 hours');
      expect(await section().getByTestId('publish-domains-auto').innerText()).toMatch(/^Checks automatically, last checked \d/);
      const table = domain('www.test-studio.org').getByTestId('publish-domain-records');
      expect(await table.locator('th').allInnerTexts()).toEqual(['Type', 'Name/Host', 'Value/Points to']);
      const record = table.getByTestId('publish-domain-record');
      expect(await record.getAttribute('data-type')).toBe('CNAME');
      expect(await record.getByTestId('publish-domain-record-name').innerText()).toBe('www.test-studio.org');
      expect(await record.getByTestId('publish-domain-record-value').innerText()).toBe('test-studio.netlify.app');
      await record.getByRole('button', { name: 'Copy the value of the CNAME record' }).click();
      await expect.poll(() => page.evaluate('window.__copied')).toBe('test-studio.netlify.app');
      await record.getByRole('button', { name: 'Copy the name of the CNAME record' }).click();
      await expect.poll(() => page.evaluate('window.__copied')).toBe('www.test-studio.org');

      // The host moves on: seen at the next check, which comes on its own.
      await page.evaluate("Object.assign(window.__domains[0], { status: 'issuing-certificate', records: [] })");
      const before = (await domainCalls('domains')).length;
      await page.clock.runFor(10_000);
      await expect.poll(() => status('www.test-studio.org')).toBe('Securing HTTPS');
      expect((await domainCalls('domains')).length).toBe(before + 1);
      // Heard by name, from a region that was there before it changed.
      expect(await section().getByTestId('publish-domains-announce').innerText()).toBe('www.test-studio.org: Securing HTTPS.');
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-records').count()).toBe(0);
      // Check now asks at once.
      await page.evaluate("window.__domains[0].status = 'live'");
      await choose('www.test-studio.org', 'Check now');
      await expect.poll(() => status('www.test-studio.org')).toBe('Live');
      // With nothing to do it is one line: what its status means is in its menu.
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-toggle').count()).toBe(0);
      expect(await explained('www.test-studio.org')).toContain('Your website is live at https://www.test-studio.org.');
      expect(await section().getByTestId('publish-domains-auto').count()).toBe(0);
      // Live: no more checks on their own.
      const settled = (await domainCalls('domains')).length;
      await page.clock.runFor(300_000);
      expect(await domainCalls('domains')).toHaveLength(settled);
    });

    it('gives an apex its ALIAS record with the A record that does instead, and refuses what isn’t a domain before asking the host', async () => {
      await open({ setup: DOMAINS });
      await openDomains();
      await addDomain('https://test-studio.org/about');
      await expect.poll(() => section().getByRole('alert').first().innerText()).toContain('without https:// or a path');
      expect(await domainCalls('addDomain')).toEqual([]);
      await addDomain('test-studio.org');
      const rows = domain('test-studio.org').getByTestId('publish-domain-record');
      await expect.poll(() => rows.count()).toBe(2);
      expect(await types(rows)).toEqual(['ALIAS', 'A']);
      expect(await rows.getByTestId('publish-domain-record-value').allInnerTexts()).toEqual(['apex-loadbalancer.netlify.com', '75.2.60.5']);
      expect(await rows.getByTestId('publish-domain-record-name').allInnerTexts()).toEqual(['test-studio.org', 'test-studio.org']);
      expect(await domain('test-studio.org').getByTestId('publish-domain-records').innerText()).toContain(
        'Or, if your DNS provider has no ALIAS or ANAME records, add this one instead:'
      );
      expect(await domain('test-studio.org').getByTestId('publish-domain-hint').innerText()).toBe(
        'For test-studio.org itself, some DNS providers want @.'
      );
      // The host's own refusal is said as it is.
      await page.evaluate(
        "window.__addAnswer = () => ({ ok: false, code: 'domain-in-use', message: 'shop.test-studio.org is already attached to another Netlify site.' })"
      );
      await addDomain('shop.test-studio.org');
      await expect
        .poll(() => section().getByTestId('publish-domain-failure').innerText())
        .toContain('already attached to another Netlify site');
    });

    it('offers www with forwarding, or moving the DNS with the email records checked first, for a domain the host serves only on its own DNS, and never moves it', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'test-studio.org', status: 'waiting-dns', records: [], needsManagedDns: true }];`
      });
      await openDomains();
      const choices = domain('test-studio.org').getByTestId('publish-domain-managed');
      await choices.waitFor();
      expect(await status('test-studio.org')).toBe('Choose setup');
      expect(await choices.innerText()).toContain('never changes your nameservers');
      // Two short choices: neither shows its steps until picked.
      expect(await choices.getByTestId('publish-domain-choice-www').count()).toBe(0);
      expect(await choices.getByTestId('publish-domain-choice-move').count()).toBe(0);
      expect(await choices.getByRole('button').count()).toBe(0);
      await choices.getByRole('radio', { name: 'Move DNS to Netlify' }).click();
      expect(await choices.getByTestId('publish-domain-email-warning').innerText()).toContain('MX, SPF, DKIM and DMARC');
      // The email records are checked before the nameservers change.
      const steps = await choices.getByTestId('publish-domain-choice-move').locator('li').allInnerTexts();
      expect(steps.findIndex((t) => t.includes('MX, SPF'))).toBeLessThan(steps.findIndex((t) => t.includes('nameservers')));
      await choices.getByRole('button', { name: 'Open Netlify dashboard' }).click();
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'open')")).toEqual([['open', 'https://app.netlify.com/']]);

      await choices.getByRole('radio', { name: 'Use www instead' }).click();
      expect(await choices.getByTestId('publish-domain-choice-move').count()).toBe(0);
      expect(await choices.getByTestId('publish-domain-choice-www').innerText()).toContain(
        'set up forwarding from test-studio.org to https://www.test-studio.org'
      );
      const add = choices.getByRole('button', { name: 'Add www.test-studio.org' });
      expect(await add.getAttribute('class')).not.toContain('btn-primary');
      await add.click();
      await expect.poll(() => status('www.test-studio.org')).toBe('Record needed');
      expect(await domainCalls('addDomain')).toEqual([
        ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'www.test-studio.org' }]
      ]);
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-record').getAttribute('data-type')).toBe('CNAME');
      // The bare domain stays at the host, said as forwarded to www rather than offered again.
      expect(await status('test-studio.org')).toBe('Not used');
      await unfoldRow('test-studio.org');
      expect(await domain('test-studio.org').getByTestId('publish-domain-text').innerText()).toContain(
        'Forward test-studio.org to https://www.test-studio.org once'
      );
      expect(await domain('test-studio.org').getByTestId('publish-domain-managed').count()).toBe(0);
    });

    const NAMECHEAP = `window.__dnsManager = () => ({ zone: 'test-studio.org', companies: [{ name: 'Namecheap', help: 'https://www.namecheap.com/support/dns' }], nameservers: [] });`;
    const UNKNOWN_DNS = `window.__dnsManager = () => ({ zone: 'test-studio.org', companies: [], nameservers: ['a.example', 'b.example', 'c.example'] });`;
    const text = (name: string) => domain(name).getByTestId('publish-domain-text').innerText();

    it('names the company that runs the domain’s DNS, with a link to its DNS help (#3330)', async () => {
      await open({ setup: `${DOMAINS} ${NAMECHEAP}` });
      await addDomain('test-studio.org');
      await expect
        .poll(() => text('test-studio.org'))
        .toMatch(/^Add this record at Namecheap, where test-studio\.org’s DNS is managed\. If it’s already there/);
      expect(await page.evaluate('window.__dnsAsked[0]')).toEqual(['test-studio.org']);
      const row = domain('test-studio.org');
      expect(await row.getByTestId('publish-domain-records').innerText()).toContain(
        'Or, if Namecheap has no ALIAS or ANAME records, add this one instead:'
      );
      await row.getByRole('button', { name: 'Namecheap DNS help' }).click();
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'open')")).toEqual([
        ['open', 'https://www.namecheap.com/support/dns']
      ]);
    });

    it('gives the nameservers’ domains when their company is unknown, and today’s wording when the lookup fails (#3330)', async () => {
      const records = `[{ type: 'CNAME', name: 'shop.test-studio.org', value: 'x.pages.dev' }, { type: 'TXT', name: '_cf-custom-hostname.shop.test-studio.org', value: 'abc' }]`;
      await open({
        setup: `${DOMAINS} ${UNKNOWN_DNS} window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: ${records}, needsManagedDns: false }];`
      });
      await openDomains();
      await expect
        .poll(() => text('shop.test-studio.org'))
        .toMatch(
          /^Add these records in test-studio\.org’s DNS settings: its DNS is managed by a\.example, b\.example and c\.example\. If they’re/
        );
      expect(await text('shop.test-studio.org')).not.toContain('registered');
      expect(await page.evaluate('window.__dnsAsked[0]')).toEqual(['_cf-custom-hostname.shop.test-studio.org', 'shop.test-studio.org']);
      expect(await domain('shop.test-studio.org').getByTestId('publish-domain-dns-help').isVisible()).toBe(false);
      // The zone the nameservers gave is what the names are entered under.
      const hint = () => domain('shop.test-studio.org').getByTestId('publish-domain-hint').innerText();
      expect(await hint()).toBe('If your DNS provider shows .test-studio.org beside Name/Host, enter only the part before it.');
      // Asked again with the next check; a failed lookup says nothing of a company, nor of a zone it can't be sure of.
      await page.evaluate("window.__dnsManager = () => Promise.reject(new Error('DNS is down.'))");
      await choose('shop.test-studio.org', 'Check now');
      await expect
        .poll(() => text('shop.test-studio.org'))
        .toMatch(
          /^Add these records where shop\.test-studio\.org’s DNS is managed, usually the company you registered it with\. If they’re/
        );
      expect(await hint()).toContain('shows the end of a name beside Name/Host');
    });

    it('says where the www record goes in the www choice, asked again with each check, and keeps the nameserver change at the registrar (#3330)', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'test-studio.org', status: 'waiting-dns', records: [], needsManagedDns: true }];`
      });
      await openDomains();
      const choices = domain('test-studio.org').getByTestId('publish-domain-managed');
      await choices.getByRole('radio', { name: 'Use www instead' }).click();
      const www = () => choices.getByTestId('publish-domain-choice-www').innerText();
      await expect
        .poll(www)
        .toContain('Add that record where test-studio.org’s DNS is managed, usually the company you registered it with.');
      expect(await page.evaluate('window.__dnsAsked[0]')).toEqual(['www.test-studio.org']);
      await page.evaluate(NAMECHEAP);
      await choose('test-studio.org', 'Check now');
      await expect.poll(www).toContain('Add that record at Namecheap, where test-studio.org’s DNS is managed.');
      await choices.getByRole('radio', { name: 'Move DNS to Netlify' }).click();
      expect(await choices.getByTestId('publish-domain-choice-move').innerText()).toContain(
        'At your registrar, change test-studio.org’s nameservers'
      );
    });

    it('asks who runs the DNS only while the instructions show, and keeps focus on the row when a later answer takes the help link away (#3330)', async () => {
      await open({
        setup: `${DOMAINS} ${NAMECHEAP} window.__domains = [{ name: 'test-studio.org', status: 'waiting-dns', records: [{ type: 'ALIAS', name: 'test-studio.org', value: 'apex-loadbalancer.netlify.com', or: [{ type: 'A', name: 'test-studio.org', value: '75.2.60.5' }] }], needsManagedDns: false }];`
      });
      await openDomains();
      const row = domain('test-studio.org');
      const help = row.getByRole('button', { name: 'Namecheap DNS help' });
      await help.focus();
      await page.evaluate('window.__dnsManager = () => null');
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => help.count()).toBe(0);
      expect(await page.evaluate("document.activeElement.getAttribute('data-testid')")).toBe('publish-domain-toggle');
      // Folded away, a check asks nothing of DNS.
      await row.getByTestId('publish-domain-toggle').click();
      expect(await row.getByTestId('publish-domain-toggle').getAttribute('aria-expanded')).toBe('false');
      const asked = await page.evaluate<number>('window.__dnsAsked.length');
      const reads = (await domainCalls('domains')).length;
      await choose('test-studio.org', 'Check now');
      await expect.poll(async () => (await domainCalls('domains')).length).toBeGreaterThan(reads);
      await expect.poll(() => checkNumber()).toBeGreaterThan(1);
      expect(await page.evaluate('window.__dnsAsked.length')).toBe(asked);
    });

    it('shows no earlier company while a row opened again is looked up (#3330)', async () => {
      await open({
        setup: `${DOMAINS} ${NAMECHEAP} window.__domains = [{ name: 'www.test-studio.org', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.test-studio.org', value: 'test-studio.netlify.app' }], needsManagedDns: false }];`
      });
      await openDomains();
      await expect.poll(() => text('www.test-studio.org')).toContain('at Namecheap');
      const toggle = domain('www.test-studio.org').getByTestId('publish-domain-toggle');
      await toggle.click();
      // The next lookup is held: nothing of the last one is said meanwhile.
      await page.evaluate('window.__dnsManager = () => new Promise(() => {})');
      await toggle.click();
      await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('true');
      expect(await text('www.test-studio.org')).toContain('usually the company you registered it with');
    });

    it('never suggests @ for a CNAME at a zone’s own name (#3330)', async () => {
      await open({
        setup: `${DOMAINS} window.__dnsManager = () => ({ zone: 'www.test-studio.org', companies: [], nameservers: ['a.example'] }); window.__domains = [{ name: 'www.test-studio.org', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.test-studio.org', value: 'test-studio.netlify.app' }], needsManagedDns: false }];`
      });
      await openDomains();
      await expect.poll(() => text('www.test-studio.org')).toContain('in www.test-studio.org’s DNS settings');
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-hint').count()).toBe(0);
    });

    it('names the Cloudflare account that keeps the domain’s DNS when the host found it there but could not add the record (#3352)', async () => {
      const at = `{ zone: 'test-studio.org', account: 'Agency Co' }`;
      await open({
        setup: `${DOMAINS} ${NAMECHEAP} window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'shop.test-studio.org', value: 'studio-7qx.pages.dev' }], needsManagedDns: false, cloudflareDns: ${at} }];`
      });
      await openDomains();
      await expect
        .poll(() => text('shop.test-studio.org'))
        .toMatch(
          /^Add this record in the Cloudflare DNS of test-studio\.org \(Agency Co\): SiteOrigin Studio can’t change the DNS there\. If it’s already there/
        );
      expect(await text('shop.test-studio.org')).not.toContain('Namecheap');
      // No other company is asked about, or offered as help, and the names are entered under the Cloudflare zone.
      expect(await page.evaluate('window.__dnsAsked')).toEqual([]);
      expect(await domain('shop.test-studio.org').getByTestId('publish-domain-dns-help').isVisible()).toBe(false);
      expect(await domain('shop.test-studio.org').getByTestId('publish-domain-hint').innerText()).toBe(
        'If your DNS provider shows .test-studio.org beside Name/Host, enter only shop.'
      );
    });

    it('offers a sign-in DNS Write for a domain on Cloudflare DNS, then adding its record, refreshing the domain once allowed (#4006)', async () => {
      const ID = 'hc_0f0123456789abcdef012345';
      const need = { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: ID };
      const record = { type: 'CNAME', name: 'shop.test-studio.org', value: 'studio-7qx.pages.dev' };
      await open({
        setup: `${DOMAINS} window.__connected = ['cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__signIn = ['cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true } }; window.__binding = { ...window.__binding, connectionId: '${ID}', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-site', siteName: 'studio-site', mode: 'static' }; window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: [${JSON.stringify(record)}], needsManagedDns: false, dnsAction: { kind: 'allow', permission: ${JSON.stringify(need)} } }];`
      });
      await openDomains();
      const row = domain('shop.test-studio.org');
      await expect
        .poll(() => text('shop.test-studio.org'))
        .toContain(
          'Or allow DNS Write: if its zone is on this Cloudflare account, SiteOrigin Studio can then add the CNAME record itself.'
        );
      await row.getByRole('button', { name: 'Allow DNS Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect((await page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'signIn')")).at(-1)).toEqual([
        'signIn',
        'cloudflare',
        { features: ['pages-dns'], connectionId: ID }
      ]);
      // Allowed: the domain is asked about again, and the zone it now sees offers adding the record there.
      const readsBefore = await page.evaluate<number>("window.__calls.filter((c) => c[0] === 'domains').length");
      await page.evaluate(
        `window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: [${JSON.stringify(record)}], needsManagedDns: false, cloudflareDns: { zone: 'test-studio.org', account: 'Studio' }, dnsAction: { kind: 'add' } }]`
      );
      await page.evaluate(
        `window.__settleSignIn({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true, accounts: [{ id: '${ID}', name: 'Studio', method: 'oauth' }], browserSignIn: true, capabilities: { targets: { pages: { modes: ['static'], env: false, domains: true } } } }, connectionId: '${ID}', accounts: [{ id: 'acc-a', name: 'Studio' }] })`
      );
      const add = row.getByTestId('publish-domain-add-record');
      await expect.poll(() => add.count()).toBe(1);
      // Read again with what the sign-in allows now.
      expect(await page.evaluate<number>("window.__calls.filter((c) => c[0] === 'domains').length")).toBeGreaterThan(readsBefore);
      expect(await text('shop.test-studio.org')).toMatch(
        /^SiteOrigin Studio can add this record in the Cloudflare DNS of test-studio\.org \(Studio\), or you can add it there yourself\./
      );
      expect(await row.getByRole('button', { name: 'Allow DNS Write' }).count()).toBe(0);
      // Added: the same domain, with no www asked for, and the offer gone with the record in place.
      await page.evaluate(
        `window.__addAnswer = (request) => { window.__domains = [{ name: request.name, status: 'verifying', records: [], needsManagedDns: false }]; return { ok: true, domain: structuredClone(window.__domains[0]), added: 'Added the record in the Cloudflare DNS of test-studio.org (Studio).' }; }`
      );
      await add.click();
      await expect
        .poll(() => page.evaluate<unknown[][]>("window.__calls.filter((c) => c[0] === 'addDomain')"))
        .toEqual([['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org' }]]);
      await expect.poll(() => row.getAttribute('data-status')).toBe('verifying');
      expect(await row.getByTestId('publish-domain-add-record').count()).toBe(0);
    });

    it('says where the host added the domain’s record, as done, beside the domain it added (#3352)', async () => {
      const said = 'Added the record in the Cloudflare DNS of test-studio.org (Agency Co).';
      const ANSWER = `window.__addAnswer = (request) => { const d = window.__makeDomain(request.name); window.__domains = [...window.__domains, d]; return { ok: true, domain: structuredClone(d), added: ${JSON.stringify(said)} }; };`;
      await open({ setup: `${DOMAINS} ${ANSWER}` });
      await addDomain('shop.test-studio.org');
      const note = page.locator('[data-testid="publish-domain-left"][data-domain="shop.test-studio.org"]');
      await expect.poll(() => note.getAttribute('data-tone')).toBe('done');
      expect(await note.innerText()).toContain(said);
    });

    it('offers both ways on when the host refuses a domain until it manages its DNS', async () => {
      await open({
        setup: `${DOMAINS} window.__addAnswer = (r) => r.name === 'test-studio.org' ? { ok: false, code: 'managed-dns-required', message: 'Netlify serves test-studio.org only once its DNS is on Netlify.' } : undefined;`
      });
      await openDomains();
      await addDomain('test-studio.org');
      const choices = section().getByTestId('publish-domain-managed');
      await choices.waitFor();
      expect(await section().getByTestId('publish-domain-failure').getAttribute('data-code')).toBe('managed-dns-required');
      await page.evaluate('window.__addAnswer = null');
      await choices.getByRole('radio', { name: 'Use www instead' }).click();
      await choices.getByRole('button', { name: 'Add www.test-studio.org' }).click();
      await expect.poll(() => status('www.test-studio.org')).toBe('Record needed');
      expect(await section().getByTestId('publish-domain-managed').count()).toBe(0);
    });

    it('offers a live domain as the Public URL, asks first, then publishes with it', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'www.test-studio.org', status: 'live', records: [], needsManagedDns: false }];`
      });
      await openDomains();
      const offer = section().getByTestId('publish-domain-cue');
      await offer.waitFor();
      expect(await offer.innerText()).toContain('www.test-studio.org is live.');
      await offer.getByRole('button', { name: ADDRESS }).click();
      const question = page.getByRole('dialog', { name: 'Make this the Public URL and publish?' });
      await question.waitFor();
      expect(await question.innerText()).toContain('https://www.test-studio.org');
      await question.getByRole('button', { name: 'Not now' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await applied()).toEqual([]);
      expect(await publishes()).toBe(0);

      // The host names another of the site's live addresses first: the one the author confirmed is still the one built with.
      await page.evaluate("window.__live = 'https://shop.test-studio.org/'");
      await choose('www.test-studio.org', ADDRESS);
      await question.getByRole('button', { name: 'Use it and publish' }).click();
      await expect.poll(publishes).toBe(1);
      expect(await applied()).toEqual([
        { operations: [{ type: 'site.update', baseUrl: 'https://www.test-studio.org' }], opening: 'w1', label: 'Set the Public URL' }
      ]);
      expect(await builtWith()).toEqual(['https://www.test-studio.org']);
      expect(await lastPublish()).toMatchObject({ publicUrl: 'https://www.test-studio.org' });
      await expect.poll(() => status('www.test-studio.org')).toBe('Live, website address');
      expect(await offer.count()).toBe(0);
    });

    const NEW = 'https://www.test-studio.org';
    const mismatch = () => page.getByTestId('publish-url-mismatch');
    const addressSet = () => page.getByTestId('publish-url-set');
    const FAILS = "{ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [] }";
    /** A site published at its free address, its domain gone live with the dialog open, then chosen and publishing. */
    const chooseNewlyLive = async (hostSays = `${NEW}/`) => {
      await open({
        state: unset(LIVE),
        setup: `${DOMAINS} window.__domains = [{ name: 'www.test-studio.org', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.test-studio.org', value: 'test-studio.netlify.app' }], needsManagedDns: false }];`
      });
      await openDomains();
      await expect.poll(() => status('www.test-studio.org')).toBe('Record needed');
      await expect.poll(() => page.evaluate('window.__reads')).toBe(1);
      await page.evaluate(`window.__domains[0] = { ...window.__domains[0], status: 'live', records: [] }; window.__live = '${hostSays}';`);
      await section().getByTestId('publish-domains-check').click();
      await expect.poll(() => status('www.test-studio.org')).toBe('Live');
      // Live, the domain is offered where it is listed: nothing asks to swap addresses.
      expect(await mismatch().count()).toBe(0);
      await section().getByTestId('publish-domain-cue').getByRole('button', { name: ADDRESS }).click();
    };
    const useIt = () =>
      page
        .getByRole('dialog', { name: 'Make this the Public URL and publish?' })
        .getByRole('button', { name: 'Use it and publish' })
        .click();

    it.each([
      ['fails', FAILS, 'failed'],
      ['is cancelled', "{ ok: false, code: 'cancelled', message: 'The site at the host is unchanged.', warnings: [] }", 'cancelled']
    ])(
      'keeps a newly live domain chosen as the address when its publish %s, and says it still needs publishing (#6871)',
      async (_, answer, outcome) => {
        await chooseNewlyLive();
        await useIt();
        await expect.poll(publishes).toBe(1);
        await page.evaluate(`window.__settlePublish(${answer})`);
        await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe(outcome);
        await expect.poll(() => addressSet().innerText()).toContain(`Your website’s address is now ${NEW}`);
        expect(await addressSet().innerText()).toContain('once the website’s files are published');
        expect(await mismatch().count()).toBe(0);
        expect(await page.evaluate('window.__reads')).toBe(2);
        expect(await page.evaluate('window.__getProject().site.baseUrl')).toBe(NEW);
        // The last successful publish is still shown, with its address.
        expect(await page.getByTestId('publish-receipt-url').allInnerTexts()).toEqual([LIVE]);

        // Published again from here, with the same address, which then is the one in use.
        await publishWhenReady();
        await expect.poll(publishes).toBe(2);
        expect(await builtWith()).toEqual([NEW, NEW]);
        await page.evaluate(`window.__settlePublish(${live({ receipt: { ...RECEIPT, deployId: 'dep-after-domain', url: `${NEW}/` } })})`);
        await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
        await expect
          .poll(() => page.getByTestId('publish-outcome').innerText())
          .toContain('Search and sharing links now use this address.');
        expect(await addressSet().count()).toBe(1);
      }
    );

    it('offers no earlier address while the host is asked again, and still offers one the host gives then (#6871)', async () => {
      await chooseNewlyLive(LIVE);
      await page.evaluate('window.__readHeld = true');
      await useIt();
      await expect.poll(publishes).toBe(1);
      await page.evaluate(`window.__settlePublish(${FAILS})`);
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('failed');
      expect(await mismatch().count()).toBe(0);
      await expect.poll(() => addressSet().innerText()).toContain(NEW);
      // The host still serves it at the free address: said, with the choice kept until the author changes it.
      await page.evaluate('window.__releaseReads()');
      await expect.poll(() => mismatch().count()).toBe(1);
      expect(await mismatch().innerText()).toContain('are set to point to www.test-studio.org');
      expect(await page.evaluate('window.__getProject().site.baseUrl')).toBe(NEW);
      // A check of its own asks only for the domains: nothing on screen goes from under the author.
      const reads = await page.evaluate<number>('window.__reads');
      const listed = (await domainCalls('domains')).length;
      await page.evaluate(`window.__live = '${NEW}/'; window.dispatchEvent(new Event('focus'))`);
      await expect.poll(async () => (await domainCalls('domains')).length).toBe(listed + 1);
      await page.evaluate('new Promise((r) => setTimeout(r, 100))');
      expect(await page.evaluate('window.__reads')).toBe(reads);
      expect(await mismatch().count()).toBe(1);
      // Check now asks for the address too, from the domain's own menu as well, so the offer goes once the host has moved on.
      await choose('www.test-studio.org', 'Check now');
      await expect.poll(() => mismatch().count()).toBe(0);
      await expect.poll(() => addressSet().innerText()).toContain('once the website’s files are published');
    });

    it('asks for an address that couldn’t be read again with Check now (#6871)', async () => {
      await chooseNewlyLive(LIVE);
      await page.evaluate("window.__liveAnswer = 'reject'");
      await useIt();
      await expect.poll(publishes).toBe(1);
      await expect.poll(() => page.evaluate('window.__reads')).toBe(2);
      await page.evaluate(`window.__settlePublish(${FAILS})`);
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('failed');
      expect(await mismatch().count()).toBe(0);
      await page.evaluate('window.__liveAnswer = null');
      await section().getByTestId('publish-domains-check').click();
      await expect.poll(() => mismatch().count()).toBe(1);
    });

    it('never says an address set after a publish went live is in use before the next one (#6871)', async () => {
      const own = 'https://old.test-studio.org';
      await open({ state: unset(own), setup: DOMAINS });
      await mismatch().waitFor();
      await publishWhenReady();
      await expect.poll(publishes).toBe(1);
      await page.evaluate(`window.__settlePublish(${live({ receipt: { ...RECEIPT, deployId: 'dep-own' } })})`);
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
      await mismatch().getByRole('button', { name: /^Use / }).click();
      await expect.poll(() => addressSet().innerText()).toContain('once the website’s files are published');
      expect(await page.getByTestId('publish-outcome').innerText()).not.toContain('now use');
    });

    it('asks the host nothing while a publish is under way, and reads the domains again once it ends', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'www.test-studio.org', status: 'verifying', records: [], needsManagedDns: false }];`,
        clock: true
      });
      await openDomains();
      await expect.poll(() => status('www.test-studio.org')).toBe('Confirming HTTPS');
      expect(await explained('www.test-studio.org')).toContain(
        'Netlify issued the HTTPS certificate and is confirming www.test-studio.org responds over HTTPS.'
      );
      await expect.poll(() => publishButton().getAttribute('aria-disabled')).toBeNull();
      await publishButton().click();
      await expect.poll(publishes).toBe(1);
      const during = (await domainCalls('domains')).length;
      expect(await section().getByTestId('publish-domains-check').getAttribute('aria-disabled')).toBe('true');
      await section().getByTestId('publish-domains-check').click({ force: true });
      const busyMenu = await actions('www.test-studio.org');
      const busyCheck = action(busyMenu, 'Check now');
      const busyRemove = action(busyMenu, 'Remove…');
      expect(await busyCheck.getAttribute('aria-disabled')).toBe('true');
      expect(await busyRemove.getAttribute('aria-disabled')).toBe('true');
      // Force-clicking disabled actions while publishing sends no IPC and opens no confirmation.
      await busyCheck.click({ force: true });
      await busyRemove.click({ force: true });
      expect(await domainCalls('domains')).toHaveLength(during);
      expect(await page.getByRole('dialog', { name: 'Remove www.test-studio.org?' }).count()).toBe(0);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      await page.clock.runFor(120_000);
      expect(await domainCalls('domains')).toHaveLength(during);
      await page.evaluate(
        "window.__domains[0].status = 'live'; window.__settlePublish({ ok: false, code: 'failed', message: 'The host refused it.', warnings: [] })"
      );
      await expect.poll(() => status('www.test-studio.org')).toBe('Live');
      expect(await domainCalls('domains')).toHaveLength(during + 1);
    });

    it('publishes nothing for a target that changed while the Public URL was being saved, and offers nothing that can’t publish', async () => {
      const LIVE_WWW = `${DOMAINS} window.__domains = [{ name: 'www.test-studio.org', status: 'live', records: [], needsManagedDns: false }];`;
      await open({ setup: `${LIVE_WWW} window.__applyHeld = true;` });
      await openDomains();
      await section().getByTestId('publish-domain-cue').getByRole('button', { name: ADDRESS }).click();
      await page
        .getByRole('dialog', { name: 'Make this the Public URL and publish?' })
        .getByRole('button', { name: 'Use it and publish' })
        .click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
      // Another project shown in the dialog before the save landed.
      await page.evaluate("window.__setOpening('w2')");
      await page.evaluate('window.__applyHeld = false; window.__releaseApply()');
      await page.evaluate('new Promise((r) => setTimeout(r, 150))');
      expect(await publishes()).toBe(0);

      // A static site with an endpoint that needs a server can't be published: the offer waits, and says why.
      await page.context().close();
      await open({ setup: `${LIVE_WWW} window.__routes = ['/api/hello']; window.__refuseApply = true;` });
      await openDomains();
      await domain('www.test-studio.org').waitFor();
      const blocked = action(await actions('www.test-studio.org'), ADDRESS);
      await expect.poll(() => blocked.getAttribute('aria-disabled')).toBe('true');
      expect(await blocked.innerText()).toContain('Clear what stops the website from publishing first');
      expect(await section().getByTestId('publish-domain-cue').count()).toBe(0);
      await blocked.click({ force: true });
      expect(await page.getByRole('dialog', { name: 'Make this the Public URL and publish?' }).count()).toBe(0);
    });

    it('offers only moving the DNS for a Worker, which takes no subdomain on outside DNS either', async () => {
      const state = blank();
      state.site.deployTarget = 'node';
      await open({
        state,
        setup: `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full' }; window.__addAnswer = () => ({ ok: false, code: 'managed-dns-required', message: 'Cloudflare serves test-studio.org on a Worker only once its DNS is on this Cloudflare account.' });`
      });
      await openDomains();
      await addDomain('test-studio.org');
      const choices = section().getByTestId('publish-domain-managed');
      await choices.waitFor();
      expect(await choices.getByTestId('publish-domain-choice-www').count()).toBe(0);
      expect(await choices.getByTestId('publish-domain-choice-move').innerText()).toContain('add test-studio.org here again');
      expect(await choices.getByTestId('publish-domain-email-warning').count()).toBe(1);
      await choices.getByRole('button', { name: 'Open Cloudflare dashboard' }).click();
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'open')")).toEqual([
        ['open', 'https://dash.cloudflare.com/?to=/:account/workers-and-pages']
      ]);
    });

    it('keeps the way to move the DNS when the www domain used instead failed', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'test-studio.org', status: 'waiting-dns', records: [], needsManagedDns: true }, { name: 'www.test-studio.org', status: 'failed', reason: 'The CNAME points at another host.', records: [], needsManagedDns: false }];`
      });
      await openDomains();
      await domain('test-studio.org').getByTestId('publish-domain-managed').waitFor();
      expect(await status('test-studio.org')).toBe('Choose setup');
      expect(await status('www.test-studio.org')).toBe('Setup failed');
      expect(await domain('www.test-studio.org').getByTestId('publish-domain-text').innerText()).toContain(
        'The CNAME points at another host.'
      );
    });

    it('links a host the app can’t add domains at to its own domain settings, and asks it nothing', async () => {
      await open({
        setup: `window.__connected = ['netlify', 'vercel']; window.__binding = { ...window.__binding, provider: 'vercel', siteName: 'test-studio', receipt: ${JSON.stringify(RECEIPT)} };`
      });
      await openDomains();
      const link = section().getByTestId('publish-domains-settings');
      await link.waitFor();
      expect(await section().getAttribute('data-supported')).toBe('false');
      expect(await section().innerText()).toContain('picked up as the website’s address');
      await link.click();
      expect(
        await section()
          .getByRole('button', { name: /Open Vercel domain settings/ })
          .count()
      ).toBe(1);
      expect(await page.evaluate("window.__calls.filter((c) => c[0] === 'open')")).toEqual([
        ['open', 'https://vercel.com/dashboard/domains']
      ]);
      expect(await domainCalls('domains')).toEqual([]);
    });

    it('asks after a domain waiting for its TXT record, and only lists the domains of a project open read-only', async () => {
      const TXT = `${DOMAINS} window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: [{ type: 'TXT', name: '_netlify-challenge.shop.test-studio.org', value: 'abc123' }, { type: 'CNAME', name: 'shop.test-studio.org', value: 'test-studio.netlify.app' }], needsManagedDns: false }];`;
      await open({ setup: TXT });
      await openDomains();
      await domain('shop.test-studio.org').waitFor();
      // Asking after it is how the host looks for its TXT record again (Netlify adds it again).
      await expect
        .poll(() => domainCalls('checkDomain'))
        .toEqual([['checkDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org' }]]);
      expect(await types(domain('shop.test-studio.org').getByTestId('publish-domain-record'))).toEqual(['TXT', 'CNAME']);
      // Never told to enter @ for the whole name, which would replace the bare domain's own record.
      expect(await domain('shop.test-studio.org').getByTestId('publish-domain-hint').innerText()).toBe(
        'If your DNS provider shows the end of a name beside Name/Host, enter only the part before it, or @ if nothing is left.'
      );
      // A check the host refuses is said, and stays said once the host no longer lists the domain.
      await page.evaluate(
        "window.__checkAnswer = () => ({ ok: false, code: 'domain-in-use', message: 'shop.test-studio.org was added to another Netlify site.' })"
      );
      await choose('shop.test-studio.org', 'Check now');
      await expect.poll(() => section().getByTestId('publish-domain-note').innerText()).toContain('added to another Netlify site');
      expect(await section().getByTestId('publish-domains-found').innerText()).toContain('Couldn’t check shop.test-studio.org.');
      await page.evaluate('window.__domains = []');
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => domain('shop.test-studio.org').count()).toBe(0);
      expect(await section().getByTestId('publish-domain-note').innerText()).toContain('added to another Netlify site');
      // Back at the host and past its TXT check: what the refused check said goes.
      await page.evaluate(
        "window.__checkAnswer = null; window.__domains = [{ name: 'shop.test-studio.org', status: 'live', records: [], needsManagedDns: false }]; window.dispatchEvent(new Event('focus'))"
      );
      await expect.poll(() => status('shop.test-studio.org')).toBe('Live');
      expect(await section().getByTestId('publish-domain-note').count()).toBe(0);

      await page.context().close();
      await open({ setup: TXT });
      await openDomains();
      await page.evaluate("window.__setReadOnly('Another window has this project open.')");
      await page.evaluate("window.__calls = []; window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => domainCalls('domains')).toHaveLength(1);
      await domain('shop.test-studio.org').waitFor();
      expect(await section().getByTestId('publish-domain-form').count()).toBe(0);
      const readOnlyMenu = await actions('shop.test-studio.org');
      expect(await action(readOnlyMenu, 'Remove…').count()).toBe(0);
      // Read-only Check now refreshes the list without calling hostingCheckDomain, and says the host still lists the TXT record.
      await action(readOnlyMenu, 'Check now').click();
      await expect.poll(() => domainCalls('domains')).toHaveLength(2);
      expect(await domainCalls('checkDomain')).toEqual([]);
      await expect.poll(said).toContain('Netlify still lists the TXT record as needed.');
    });

    it('says once for the section when it last checked, what a check found, and what failed (#2867, #3325)', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'www.test-studio.org', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.test-studio.org', value: 'test-studio.netlify.app' }], needsManagedDns: false }];`,
        clockTime: '2026-12-01T15:10:00Z',
        locale: 'en-US',
        timezoneId: 'UTC'
      });
      await openDomains();
      await domain('www.test-studio.org').waitFor();
      const auto = section().getByTestId('publish-domains-auto');
      await expect.poll(() => auto.innerText()).toBe('Checks automatically, last checked 3:10 PM');
      expect(await auto.locator('time').getAttribute('datetime')).toMatch(/^2026-12-01T15:10:/);
      // One line for the section: no row has a check of its own.
      expect(await section().getByRole('button', { name: 'Check now' }).count()).toBe(1);
      expect(await section().getByTestId('publish-domains-found').count()).toBe(0);

      // One domain checked from its menu: the line says nothing is new, the announcement names the domain.
      const firstSeq = await checkNumber();
      await choose('www.test-studio.org', 'Check now');
      await expect.poll(checkNumber).toBe(firstSeq + 1);
      await expect.poll(() => section().getByTestId('publish-domains-found').innerText()).toBe('Nothing new.');
      await expect.poll(said).toBe('www.test-studio.org: Checked at 3:10 PM: Netlify hasn’t seen the record yet. Nothing new.');

      // Every domain checked at once: announced with no domain's name.
      const checkAll = section().getByTestId('publish-domains-check');
      await checkAll.click();
      await expect.poll(checkNumber).toBe(firstSeq + 2);
      await expect.poll(said).toBe('Checked at 3:10 PM. Nothing new.');

      // A repeat manual check in the same minute clears and reinserts the live region so assistive technology announces it again.
      await page.evaluate(`(() => {
        window.__announceMutations = [];
        const el = document.querySelector('[data-testid="publish-domains-announce"]');
        new MutationObserver(() => window.__announceMutations.push(el.textContent ?? '')).observe(el, { childList: true, characterData: true, subtree: true });
      })()`);
      await checkAll.click();
      await expect.poll(checkNumber).toBe(firstSeq + 3);
      await page.clock.runFor(50);
      await expect.poll(() => page.evaluate<string[]>('window.__announceMutations')).toEqual(['', 'Checked at 3:10 PM. Nothing new.']);

      // Backoff fires at 10s, +20s, and +40s (crossing into 3:11 PM) and updates the displayed clock time, announcing nothing.
      const beforeBackoff = (await domainCalls('domains')).length;
      await page.clock.runFor(10_000);
      await expect.poll(async () => (await domainCalls('domains')).length).toBe(beforeBackoff + 1);
      await page.clock.runFor(15_000);
      expect(await domainCalls('domains')).toHaveLength(beforeBackoff + 1);
      await page.clock.runFor(5_000);
      await expect.poll(async () => (await domainCalls('domains')).length).toBe(beforeBackoff + 2);
      await page.clock.runFor(40_000);
      await expect.poll(async () => (await domainCalls('domains')).length).toBe(beforeBackoff + 3);
      await expect.poll(() => auto.innerText()).toBe('Checks automatically, last checked 3:11 PM');
      expect(await page.evaluate<string[]>('window.__announceMutations')).toHaveLength(2);

      // A host read failure keeps the last known status, and the line says what failed over when it last worked.
      await page.evaluate("window.__domainsAnswer = { ok: false, code: 'failed', message: 'Netlify is unreachable.' }");
      await checkAll.click();
      await expect
        .poll(() => section().getByTestId('publish-domains-problem').innerText())
        .toBe('Netlify is unreachable. Last successful check at 3:11 PM. Trying again automatically.');
      expect(await status('www.test-studio.org')).toBe('Record needed');
      await expect.poll(said).toBe('Couldn’t check Netlify. Netlify is unreachable.');

      // If the host no longer lists the domain being checked, the line says so.
      await page.evaluate('window.__domainsAnswer = null; window.__domains = []');
      await choose('www.test-studio.org', 'Check now');
      await expect
        .poll(() => section().getByTestId('publish-domains-missing-check').innerText())
        .toBe('Netlify no longer lists www.test-studio.org on this site.');
      expect(await domain('www.test-studio.org').count()).toBe(0);

      // A TXT check crossing a minute boundary stamps the completion time after hostingCheckDomain settles.
      await page.context().close();
      await open({
        setup: `${DOMAINS} window.__domains = [{ name: 'shop.test-studio.org', status: 'waiting-dns', records: [{ type: 'TXT', name: '_netlify-challenge.shop.test-studio.org', value: 'abc123' }], needsManagedDns: false }]; window.__holdCheck = true;`,
        clockTime: '2026-12-01T15:10:30Z',
        locale: 'en-US',
        timezoneId: 'UTC'
      });
      await openDomains();
      await expect.poll(() => domainCalls('checkDomain')).toHaveLength(1);
      await page.clock.runFor(35_000);
      await page.evaluate('window.__releaseChecks()');
      await expect.poll(() => section().getByTestId('publish-domains-auto').innerText()).toBe('Checks automatically, last checked 3:11 PM');
    });

    it('opens one row at a time for the author, and says each other domain’s state in one line (#3325)', async () => {
      await open({
        setup: `${DOMAINS} window.__domains = ${JSON.stringify([
          { name: 'tls.test-studio.org', status: 'issuing-certificate', records: [], needsManagedDns: false },
          {
            name: 'one.test-studio.org',
            status: 'waiting-dns',
            records: [{ type: 'CNAME', name: 'one.test-studio.org', value: 'test-studio.netlify.app' }],
            needsManagedDns: false
          },
          { name: 'two.test-studio.org', status: 'failed', reason: 'CNAME mismatch.', records: [], needsManagedDns: false }
        ])};`
      });
      await openDomains();
      await domain('two.test-studio.org').waitFor();
      const expanded = (name: string) => domain(name).getByTestId('publish-domain-toggle').getAttribute('aria-expanded');
      expect(await expanded('one.test-studio.org')).toBe('true');
      expect(await expanded('two.test-studio.org')).toBe('false');
      expect(await domain('two.test-studio.org').getByTestId('publish-domain-text').isVisible()).toBe(false);
      await unfoldRow('two.test-studio.org');
      expect(await domain('two.test-studio.org').getByTestId('publish-domain-text').innerText()).toContain('CNAME mismatch.');
      // On its way with nothing to do: no fold, its status once, and what it means read with the row.
      const waiting = domain('tls.test-studio.org');
      expect(await waiting.getByTestId('publish-domain-toggle').count()).toBe(0);
      expect(await waiting.getByTestId('publish-domain-status').count()).toBe(1);
      expect(await waiting.locator('.sr-only').textContent()).toContain(
        'Netlify is issuing the HTTPS certificate for tls.test-studio.org.'
      );
    });

    it('labels Cloudflare verifying as Checking DNS while Netlify verifying is Confirming HTTPS (#2867)', async () => {
      await open({
        setup: `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' }; window.__domains = [{ name: 'www.test-studio.org', status: 'verifying', records: [], needsManagedDns: false }];`,
        clockTime: '2026-12-01T15:10:00Z',
        locale: 'en-US',
        timezoneId: 'UTC'
      });
      await openDomains();
      await expect.poll(() => status('www.test-studio.org')).toBe('Checking DNS');
      expect(await explained('www.test-studio.org')).toContain('Cloudflare found the records and is checking them.');
      await choose('www.test-studio.org', 'Check now');
      await expect.poll(said).toBe('www.test-studio.org: Checked at 3:10 PM: Cloudflare is still checking DNS. Nothing new.');
    });

    it('removes domains in every state after confirmation, handles refusals and races, and refreshes the live address (#2867)', async () => {
      const state = blank();
      state.site.baseUrl = 'https://live.test-studio.org/blog';
      const ALL_STATES = [
        {
          name: 'wait.test-studio.org',
          status: 'waiting-dns',
          records: [{ type: 'CNAME', name: 'wait.test-studio.org', value: 'test-studio.netlify.app' }],
          needsManagedDns: false
        },
        { name: 'check.test-studio.org', status: 'verifying', records: [], needsManagedDns: false },
        { name: 'tls.test-studio.org', status: 'issuing-certificate', records: [], needsManagedDns: false },
        { name: 'live.test-studio.org', status: 'live', records: [], needsManagedDns: false },
        { name: 'bad.test-studio.org', status: 'failed', reason: 'CNAME mismatch.', records: [], needsManagedDns: false }
      ];
      await open({ state, setup: `${DOMAINS} window.__domains = ${JSON.stringify(ALL_STATES)};` });
      await openDomains();
      for (const d of ALL_STATES) {
        await domain(d.name).waitFor();
        const menu = await actions(d.name);
        expect(await action(menu, 'Remove…').getAttribute('aria-disabled')).toBeNull();
        await page.keyboard.press('Escape');
        await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      }

      // Cancel leaves the domain untouched and sends no IPC.
      await choose('bad.test-studio.org', 'Remove…');
      const cancelDialog = page.getByRole('dialog', { name: 'Remove bad.test-studio.org?' });
      await cancelDialog.waitFor();
      expect(await cancelDialog.innerText()).toContain('Netlify makes one of them primary');
      await cancelDialog.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => cancelDialog.count()).toBe(0);
      expect(await domainCalls('removeDomain')).toEqual([]);

      // Confirm removing a verifying row and a failed row, asserting exact IPC args and disappearance.
      await choose('check.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove check.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('check.test-studio.org').count()).toBe(0);
      await choose('bad.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove bad.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('bad.test-studio.org').count()).toBe(0);
      expect(await domainCalls('removeDomain')).toEqual([
        ['removeDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'check.test-studio.org' }],
        ['removeDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'bad.test-studio.org' }]
      ]);

      // Netlify refusal during Securing HTTPS keeps the row visible with the error, and retry succeeds.
      await page.evaluate(
        "window.__removeAnswer = () => ({ ok: false, code: 'failed', message: 'Netlify is setting up the site’s certificate and cannot change its domains until that is done. Try again in a few minutes.' })"
      );
      await choose('tls.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove tls.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect
        .poll(() => domain('tls.test-studio.org').getByTestId('publish-domain-remove-error').innerText())
        .toContain('setting up the site’s certificate');
      expect(await domain('tls.test-studio.org').count()).toBe(1);
      // A refusal that has just come opens the row it is in.
      expect(await domain('tls.test-studio.org').getByTestId('publish-domain-remove-error').isVisible()).toBe(true);
      await page.evaluate('window.__removeAnswer = null');
      await choose('tls.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove tls.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('tls.test-studio.org').count()).toBe(0);

      // Removing a live domain pauses Publish while in flight, warns about Public URL, refreshes live address, and makes no project edit.
      const readsBefore = await page.evaluate<number>('window.__reads');
      await page.evaluate("window.__holdRemove = true; window.__live = 'https://test-studio.netlify.app/';");
      await choose('live.test-studio.org', 'Remove…');
      const liveDialog = page.getByRole('dialog', { name: 'Remove live.test-studio.org?' });
      await liveDialog.waitFor();
      expect(await liveDialog.innerText()).toContain('This address is set as the website’s Public URL');
      await liveDialog.getByRole('button', { name: 'Remove domain' }).click();
      const pubBtn = page.getByTestId('publish-target').getByRole('button', { name: 'Publish', exact: true });
      await expect.poll(() => pubBtn.getAttribute('aria-disabled')).toBe('true');
      // Even a force-click while Remove is held triggers no publish.
      await pubBtn.click({ force: true });
      expect(await publishes()).toBe(0);
      await page.evaluate('window.__releaseRemoves()');
      await expect.poll(() => domain('live.test-studio.org').count()).toBe(0);
      await expect.poll(() => page.evaluate<number>('window.__reads')).toBeGreaterThan(readsBefore);
      await expect.poll(() => page.getByTestId('publish-url-mismatch').innerText()).toContain('test-studio.netlify.app');
      expect(await applied()).toEqual([]);

      // Remove works while a manual check is in flight, and a stale pre-removal snapshot released while Remove is held cannot restore the row.
      await page.evaluate('window.__holdDomains = true');
      await choose('wait.test-studio.org', 'Check now');
      await expect.poll(() => section().getByTestId('publish-domains-check').innerText()).toBe('Checking…');
      await page.evaluate('window.__holdRemove = true');
      await choose('wait.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove wait.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      // Release ONLY the stale pre-removal check (whose snapshot still contains wait.test-studio.org) while Remove is still held.
      await page.evaluate('window.__holdDomains = false; window.__releaseNextDomains()');
      await page.evaluate('window.__releaseRemoves()');
      await expect.poll(() => domain('wait.test-studio.org').count()).toBe(0);
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await domain('wait.test-studio.org').count()).toBe(0);

      // A disappearing row withdraws an open confirmation dialog and sends zero remove IPC.
      await page.evaluate(
        "window.__domains = [{ name: 'vanish.test-studio.org', status: 'live', records: [], needsManagedDns: false }]; window.dispatchEvent(new Event('focus'))"
      );
      await domain('vanish.test-studio.org').waitFor();
      const removesBeforeVanish = (await domainCalls('removeDomain')).length;
      await choose('vanish.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove vanish.test-studio.org?' }).waitFor();
      await page.evaluate("window.__domains = []; window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => page.getByRole('dialog', { name: 'Remove vanish.test-studio.org?' }).count()).toBe(0);
      expect(await domainCalls('removeDomain')).toHaveLength(removesBeforeVanish);

      // A confirmed removal held across a project switch never touches the new scope's row (for both success and refusal).
      await page.evaluate(
        "window.__domains = [{ name: 'shared.test-studio.org', status: 'live', records: [], needsManagedDns: false }]; window.dispatchEvent(new Event('focus'))"
      );
      await domain('shared.test-studio.org').waitFor();
      await page.evaluate(
        "window.__holdRemove = true; window.__removeAnswer = () => ({ ok: false, code: 'failed', message: 'Old scope refusal.' })"
      );
      await choose('shared.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove shared.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => status('shared.test-studio.org')).toBe('Removing…');
      await page.evaluate("window.__setOpening('w2')");
      // Another project starts the section again, folded unless a domain needs the author: open it to see the row.
      await page.getByTestId('publish-domains').locator('summary').waitFor();
      await page.evaluate(
        "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold && !fold.open) fold.querySelector('summary')?.click(); })()"
      );
      await domain('shared.test-studio.org').waitFor();
      await page.evaluate('window.__releaseRemoves()');
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await domain('shared.test-studio.org').count()).toBe(1);
      expect(await domain('shared.test-studio.org').getByTestId('publish-domain-remove-error').count()).toBe(0);
      // Same isolation when the old scope's held removal resolves ok.
      await page.evaluate('window.__holdRemove = true; window.__removeAnswer = () => ({ ok: true })');
      await choose('shared.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove shared.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => status('shared.test-studio.org')).toBe('Removing…');
      await page.evaluate("window.__setOpening('w3')");
      // Another project starts the section again, folded unless a domain needs the author: open it to see the row.
      await page.getByTestId('publish-domains').locator('summary').waitFor();
      await page.evaluate(
        "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold && !fold.open) fold.querySelector('summary')?.click(); })()"
      );
      await domain('shared.test-studio.org').waitFor();
      await page.evaluate('window.__releaseRemoves()');
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await domain('shared.test-studio.org').count()).toBe(1);
    });

    it('clears a TXT refusal note on remove, restores managed DNS choices when www is removed, and uses host-specific Cloudflare copy (#2867)', async () => {
      const TXT_AND_APEX = [
        { name: 'test-studio.org', status: 'waiting-dns', records: [], needsManagedDns: true },
        {
          name: 'www.test-studio.org',
          status: 'waiting-dns',
          records: [{ type: 'CNAME', name: 'www.test-studio.org', value: 'test-studio.netlify.app' }],
          needsManagedDns: false
        },
        {
          name: 'shop.test-studio.org',
          status: 'waiting-dns',
          records: [{ type: 'TXT', name: '_netlify-challenge.shop.test-studio.org', value: 'abc123' }],
          needsManagedDns: false
        }
      ];
      await open({
        setup: `${DOMAINS} window.__domains = ${JSON.stringify(TXT_AND_APEX)}; window.__checkAnswer = () => ({ ok: false, code: 'domain-in-use', message: 'shop.test-studio.org is on another site.' });`
      });
      await openDomains();
      await expect.poll(() => domain('shop.test-studio.org').getByTestId('publish-domain-note').innerText()).toContain('on another site');
      // Checking another row skips shop's TXT follow-up and keeps shop's prior refusal intact.
      const beforeWwwCheck = await checkNumber();
      const shopChecks = (await domainCalls('checkDomain')).length;
      await choose('www.test-studio.org', 'Check now');
      await expect.poll(checkNumber).toBeGreaterThan(beforeWwwCheck);
      expect(await domainCalls('checkDomain')).toHaveLength(shopChecks);
      expect(await domain('shop.test-studio.org').getByTestId('publish-domain-note').innerText()).toContain('on another site');
      // Removing the TXT row shows conditional warnings and clears its refusal note (no orphan note left behind).
      await choose('shop.test-studio.org', 'Remove…');
      const txtConfirm = page.getByRole('dialog', { name: 'Remove shop.test-studio.org?' });
      await txtConfirm.waitFor();
      expect(await txtConfirm.innerText()).toContain('stops setup for shop.test-studio.org');
      expect(await txtConfirm.innerText()).toContain('Netlify makes one of them primary');
      await txtConfirm.getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('shop.test-studio.org').count()).toBe(0);
      expect(await section().getByTestId('publish-domain-note').count()).toBe(0);

      // Removing www restores the managed DNS choices on the bare domain and combines the announcement.
      expect(await status('test-studio.org')).toBe('Not used');
      await choose('www.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove www.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('www.test-studio.org').count()).toBe(0);
      await expect.poll(() => status('test-studio.org')).toBe('Choose setup');
      expect(await domain('test-studio.org').getByTestId('publish-domain-managed').count()).toBe(1);
      expect(await section().getByTestId('publish-domains-announce').innerText()).toContain('www.test-studio.org removed.');

      // Cloudflare Pages confirmation names the Pages project and DNS records.
      await page.context().close();
      await open({
        setup: `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' }; window.__domains = [{ name: 'www.test-studio.org', status: 'live', records: [], needsManagedDns: false }];`
      });
      await openDomains();
      await choose('www.test-studio.org', 'Remove…');
      const cfConfirm = page.getByRole('dialog', { name: 'Remove www.test-studio.org?' });
      await cfConfirm.waitFor();
      expect(await cfConfirm.innerText()).toContain('studio-pages Pages project');
      expect(await cfConfirm.innerText()).toContain('Manage its DNS records separately');
      await cfConfirm.getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('www.test-studio.org').count()).toBe(0);
      // After removing the only row, focus recovers to the domain input instead of falling to document.body.
      await expect
        .poll(() => page.evaluate<string | null>(`document.activeElement?.getAttribute('placeholder') ?? null`))
        .toBe('www.yourbusiness.com');

      // Cloudflare Worker confirmation names the Worker and removes it on confirm.
      await page.context().close();
      const workerState = blank();
      workerState.site.deployTarget = 'node';
      await open({
        state: workerState,
        setup: `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'worker', siteId: 'studio-api', siteName: 'studio-api', mode: 'full' }; window.__domains = [{ name: 'api.test-studio.org', status: 'live', records: [], needsManagedDns: false }];`
      });
      await openDomains();
      await choose('api.test-studio.org', 'Remove…');
      const workerConfirm = page.getByRole('dialog', { name: 'Remove api.test-studio.org?' });
      await workerConfirm.waitFor();
      expect(await workerConfirm.innerText()).toContain('studio-api Worker');
      await workerConfirm.getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('api.test-studio.org').count()).toBe(0);
      expect(await domainCalls('removeDomain')).toEqual([
        ['removeDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'api.test-studio.org' }]
      ]);
    });

    it('says before removing a Cloudflare Pages domain what happens to its DNS, and keeps saying which record was left (#3326)', async () => {
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' };`;
      const live = (name: string) => ({ name, status: 'live', records: [], needsManagedDns: false });
      await open({
        setup: `${PAGES} window.__domains = ${JSON.stringify([live('www.test-studio.org'), live('shop.test-studio.org')])}; window.__dns = 'made'; window.__holdDns = true;`
      });
      await openDomains();
      const announced = () => section().getByTestId('publish-domains-announce').textContent();
      const question = (name: string) => page.getByRole('dialog', { name: `Remove ${name}?` });

      // The record is looked for first: the question waits for it, and nothing else is asked or added meanwhile.
      await choose('www.test-studio.org', 'Remove…');
      await expect.poll(() => status('www.test-studio.org')).toBe('Checking DNS…');
      await expect.poll(announced).toBe('Checking the DNS of www.test-studio.org.');
      expect(await section().getByTestId('publish-domain-cue').getByRole('button').isDisabled()).toBe(true);
      await choose('shop.test-studio.org', 'Check now');
      const otherMenu = await actions('shop.test-studio.org');
      expect(await action(otherMenu, 'Remove…').getAttribute('aria-disabled')).toBe('true');
      expect(await question('www.test-studio.org').count()).toBe(0);
      // Another row's menu is open as the answer comes: it closes for the question, and focus goes back to the row asked about.
      await page.evaluate('window.__releaseDns()');
      await question('www.test-studio.org').waitFor();
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      expect(await domainCalls('domainDns')).toEqual([
        ['domainDns', { bindingId: 'hb_0123456789abcdef01234567', name: 'www.test-studio.org' }]
      ]);
      const said = await question('www.test-studio.org').innerText();
      expect(said).toContain('The DNS record SiteOrigin Studio added for www.test-studio.org is removed as well.');
      expect(said).not.toContain('Manage its DNS records separately');

      await question('www.test-studio.org').getByRole('button', { name: 'Cancel' }).click();
      await expect
        .poll(() => page.evaluate<string>('document.activeElement?.getAttribute("aria-label") ?? ""'))
        .toBe('Actions for www.test-studio.org');
      expect(await status('www.test-studio.org')).toBe('Live');
      await choose('www.test-studio.org', 'Remove…');
      await question('www.test-studio.org').waitFor();

      // Removed, with its record left: told outside the row, and through the next reading of the list. An open menu hides
      // its alert from a screen reader, so it is said once that menu closes.
      await page.evaluate(
        "window.__removeAnswer = (r) => ((window.__domains = window.__domains.filter((d) => d.name !== r.name)), { ok: true, left: 'The CNAME record for ' + r.name + ' is still in the Cloudflare DNS of test-studio.org.' })"
      );
      await page.evaluate('window.__holdRemove = true');
      await question('www.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => status('www.test-studio.org')).toBe('Removing…');
      await actions('shop.test-studio.org');
      await page.evaluate('window.__releaseRemoves()');
      const note = page.locator('[data-testid="publish-domain-left"][data-domain="www.test-studio.org"]');
      await expect
        .poll(() => note.innerText())
        .toContain('The CNAME record for www.test-studio.org is still in the Cloudflare DNS of test-studio.org.');
      expect(await domain('www.test-studio.org').count()).toBe(0);
      expect(await announced()).not.toContain('is still in the Cloudflare DNS');
      await page.keyboard.press('Escape');
      await expect.poll(announced).toContain('The CNAME record for www.test-studio.org is still in the Cloudflare DNS of test-studio.org.');
      expect(await announced()).toContain('www.test-studio.org removed.');
      const reads = (await domainCalls('domains')).length;
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await expect.poll(async () => (await domainCalls('domains')).length).toBeGreaterThan(reads);
      expect(await note.count()).toBe(1);

      // Dismissed, and the focus goes to the section's heading.
      await note.getByRole('button', { name: 'Dismiss the note about www.test-studio.org' }).click();
      await expect.poll(() => note.count()).toBe(0);
      await expect.poll(() => page.evaluate<string>('document.activeElement?.tagName ?? ""')).toBe('SUMMARY');

      // A record of someone else's, or DNS kept elsewhere: the author's to manage, and nothing more is claimed.
      await page.evaluate("window.__dns = 'made'; window.__dnsOf = { 'shop.test-studio.org': 'kept' }");
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').waitFor();
      const kept = await question('shop.test-studio.org').innerText();
      expect(kept).toContain('Manage its DNS records separately in your DNS settings.');
      expect(kept).not.toContain('is removed as well');
      await question('shop.test-studio.org').getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => question('shop.test-studio.org').count()).toBe(0);
      await page.evaluate('window.__dnsOf = {}');

      // The host did not say whose DNS it is: so does the question.
      await page.evaluate("window.__dns = 'unknown'");
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').waitFor();
      expect(await question('shop.test-studio.org').innerText()).toContain('Its DNS records could not be checked.');
      await question('shop.test-studio.org').getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => question('shop.test-studio.org').count()).toBe(0);

      // Added again after a removal that left its record: the note goes, as the record is in use.
      await page.evaluate("window.__dns = 'made'");
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      const shopNote = page.locator('[data-testid="publish-domain-left"][data-domain="shop.test-studio.org"]');
      await shopNote.waitFor();
      await section().getByRole('textbox', { name: 'Your domain' }).fill('shop.test-studio.org');
      await section().getByRole('button', { name: 'Add domain' }).click();
      await domain('shop.test-studio.org').waitFor();
      await expect.poll(() => shopNote.count()).toBe(0);

      // Left while the project was opened again (another opening of it, as the dialog has it then): told there, above the fold.
      await page.evaluate('window.__holdRemove = true');
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => status('shop.test-studio.org')).toBe('Removing…');
      await page.evaluate("window.__setOpening('w2')");
      await section().locator('summary').waitFor();
      await page.evaluate(
        "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold?.open) fold.querySelector('summary')?.click(); })()"
      );
      await page.evaluate('window.__releaseRemoves()');
      await shopNote.waitFor();
      expect(await shopNote.isVisible()).toBe(true);
      expect(await section().locator('.publish-domains-fold').getAttribute('open')).toBeNull();
      expect(await shopNote.getAttribute('role')).toBe('alert');
      await shopNote.getByRole('button', { name: 'Dismiss the note about shop.test-studio.org' }).click();
      await expect.poll(() => shopNote.count()).toBe(0);
      // Gone for good, not just from this view.
      await page.evaluate("window.__setOpening('w3')");
      await section().locator('summary').waitFor();
      expect(await shopNote.count()).toBe(0);
      await page.evaluate(
        "window.__domains = [{ name: 'shop.test-studio.org', status: 'live', records: [], needsManagedDns: false }]; window.dispatchEvent(new Event('focus'))"
      );
      await page.evaluate(
        "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold && !fold.open) fold.querySelector('summary')?.click(); })()"
      );
      await domain('shop.test-studio.org').waitFor();

      // The domain is made the Public URL while its DNS is looked at: the question warns of it, as saved by then.
      await page.evaluate("window.__dns = 'made'; window.__holdDns = true");
      await choose('shop.test-studio.org', 'Remove…');
      await expect.poll(() => status('shop.test-studio.org')).toBe('Checking DNS…');
      await page.evaluate(
        "window.__setProject({ ...window.__getProject(), site: { ...window.__getProject().site, baseUrl: 'https://shop.test-studio.org' } }); window.__releaseDns()"
      );
      await question('shop.test-studio.org').waitFor();
      expect(await question('shop.test-studio.org').innerText()).toContain('This address is set as the website’s Public URL');
      await question('shop.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      await shopNote.waitFor();

      // Added again, answered only once the project is open again: the note is gone there too.
      await page.evaluate(
        "window.__addAnswer = async (r) => { await new Promise((done) => (window.__releaseAdd = done)); const d = { name: r.name, status: 'live', records: [], needsManagedDns: false }; window.__domains = [d]; return { ok: true, domain: d }; }"
      );
      await section().getByRole('textbox', { name: 'Your domain' }).fill('shop.test-studio.org');
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => page.evaluate('typeof window.__releaseAdd')).toBe('function');
      await page.evaluate("window.__setOpening('w4')");
      await shopNote.waitFor();
      await page.evaluate('window.__releaseAdd()');
      await expect.poll(() => shopNote.count()).toBe(0);

      // A removal that leaves a record while an older add is still unanswered: its note outlives that add's late answer.
      await page.evaluate("window.__releaseAdd = null; window.dispatchEvent(new Event('focus'))");
      const openFold = () =>
        page.evaluate(
          "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold && !fold.open) fold.querySelector('summary')?.click(); })()"
        );
      await openFold();
      await domain('shop.test-studio.org').waitFor();
      await section().getByTestId('publish-domain-add-another').click();
      await section().getByRole('textbox', { name: 'Your domain' }).fill('shop.test-studio.org');
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => page.evaluate('typeof window.__releaseAdd')).toBe('function');
      await page.evaluate("window.__setOpening('w5')");
      await section().locator('summary').waitFor();
      await openFold();
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      await shopNote.waitFor();
      await page.evaluate('window.__releaseAdd()');
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await shopNote.count()).toBe(1);
      await shopNote.getByRole('button', { name: 'Dismiss the note about shop.test-studio.org' }).click();
      await page.evaluate("window.__addAnswer = null; window.dispatchEvent(new Event('focus'))");
      await page.evaluate(
        "(() => { const fold = document.querySelector('.publish-domains-fold'); if (fold && !fold.open) fold.querySelector('summary')?.click(); })()"
      );
      await domain('shop.test-studio.org').waitFor();

      // Another tab of the dialog is shown before the host answered: the question is not asked over it.
      await page.evaluate('window.__holdDns = true');
      const asksBefore = (await domainCalls('removeDomain')).length;
      await choose('shop.test-studio.org', 'Remove…');
      await expect.poll(() => status('shop.test-studio.org')).toBe('Checking DNS…');
      await page.getByRole('tab', { name: 'Export files' }).click();
      await page.evaluate('window.__releaseDns()');
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await question('shop.test-studio.org').count()).toBe(0);
      await page.getByRole('tab', { name: 'Publish to web' }).click();
      await expect.poll(() => status('shop.test-studio.org')).toBe('Live, website address');
      expect(await domainCalls('removeDomain')).toHaveLength(asksBefore);

      // A lookup overtaken by the domain leaving the list never opens the question.
      await page.evaluate('window.__holdDns = true');
      const removesBefore = (await domainCalls('removeDomain')).length;
      await choose('shop.test-studio.org', 'Remove…');
      await expect.poll(() => status('shop.test-studio.org')).toBe('Checking DNS…');
      await page.evaluate("window.__domains = []; window.dispatchEvent(new Event('focus'))");
      await expect.poll(() => domain('shop.test-studio.org').count()).toBe(0);
      await page.evaluate('window.__releaseDns()');
      await page.evaluate('new Promise((r) => setTimeout(r, 80))');
      expect(await question('shop.test-studio.org').count()).toBe(0);
      expect(await domainCalls('removeDomain')).toHaveLength(removesBefore);
      expect(await section().getByRole('button', { name: 'Add domain' }).getAttribute('aria-disabled')).toBe('true');
      await section().getByRole('textbox', { name: 'Your domain' }).fill('new.test-studio.org');
      expect(await section().getByRole('button', { name: 'Add domain' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('offers to replace the records in a Cloudflare Pages domain’s way after a confirmation, and leaves them when cancelled (#3327)', async () => {
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' };`;
      // In the host's place: records in the way of each name until the request carries the confirmation given for them.
      const answer = `window.__addAnswer = (r) => {
        const inWay = { 'shop.test-studio.org': [{ type: 'A', value: '192.0.2.10', proxied: false }, { type: 'AAAA', value: '2001:db8::1', proxied: true }], 'cart.test-studio.org': [{ type: 'CNAME', value: 'old-host.example.net', proxied: false }], 'gone.test-studio.org': [{ type: 'A', value: '203.0.113.5', proxied: false }] }[r.name];
        const confirm = r.name[0].toUpperCase().repeat(43);
        if (r.name === 'gone.test-studio.org' && r.replace === confirm) return { ok: false, code: 'failed', message: 'Cloudflare refused the change.' };
        if (inWay && r.replace !== confirm) return { ok: false, code: 'dns-conflict', message: r.name + ' already has ' + (inWay.length === 1 ? 'a DNS record' : inWay.length + ' DNS records') + ' in the Cloudflare DNS of test-studio.org that send' + (inWay.length === 1 ? 's' : '') + ' visitors somewhere else.', zone: 'test-studio.org', records: inWay, confirm };
        const d = { name: r.name, status: 'verifying', records: [], needsManagedDns: false };
        window.__domains = [...window.__domains, d];
        return { ok: true, domain: d, ...(r.name === 'cart.test-studio.org' ? { note: 'Adding cart.test-studio.org replaced a CNAME record pointing at old-host.example.net, but SiteOrigin Studio could not keep it with this project.' } : {}) };
      };`;
      await open({ setup: `${PAGES} ${answer}` });
      const offer = section().getByTestId('publish-domain-failure');
      const question = page.getByRole('dialog', { name: 'Replace the DNS records of shop.test-studio.org?' });

      await addDomain('shop.test-studio.org');
      await expect.poll(() => offer.getAttribute('data-code')).toBe('dns-conflict');
      expect(await offer.innerText()).toContain(
        'shop.test-studio.org already has 2 DNS records in the Cloudflare DNS of test-studio.org that send visitors somewhere else.'
      );
      // Every record, as it is: never only the first.
      expect(await offer.getByTestId('publish-domain-conflict-records').getByRole('listitem').allInnerTexts()).toEqual([
        'A 192.0.2.10',
        'AAAA 2001:db8::1 (proxied)'
      ]);
      // The field is described by what was refused, not by the list and its button.
      expect(await section().getByRole('textbox', { name: 'Your domain' }).getAttribute('aria-describedby')).toBe(
        await offer.getByRole('alert').getAttribute('id')
      );

      // Asked first, saying what visitors will reach and what goes; Cancel sends nothing and leaves the offer.
      await offer.getByRole('button', { name: 'Replace them' }).click();
      await question.waitFor();
      const asked = await question.innerText();
      expect(asked).toContain('Visitors at shop.test-studio.org will reach this site instead of what the records point to now.');
      expect(asked).toContain(
        'They are deleted from the Cloudflare DNS of test-studio.org: an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied).'
      );
      expect(asked).toContain('Removing shop.test-studio.org from the project later offers to put them back.');
      await question.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await domainCalls('addDomain')).toEqual([
        ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org', www: true }]
      ]);
      expect(await offer.getByRole('button', { name: 'Replace them' }).isVisible()).toBe(true);

      // Typed over while the question is open: the offer it asks about is gone, so agreeing replaces nothing.
      await offer.getByRole('button', { name: 'Replace them' }).click();
      await question.waitFor();
      await page.evaluate(
        `(() => { const input = document.querySelector('[data-testid="publish-domains"] input[inputmode="url"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'other.test-studio.org'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`
      );
      await expect.poll(() => offer.count()).toBe(0);
      await question.getByRole('button', { name: 'Replace records' }).click();
      await expect.poll(() => question.count()).toBe(0);
      expect(await domainCalls('addDomain')).toHaveLength(1);
      await addDomain('shop.test-studio.org');
      await expect.poll(() => offer.getAttribute('data-code')).toBe('dns-conflict');

      // Agreed: added again with the confirmation the offer gave, and the offer goes with the domain added.
      await offer.getByRole('button', { name: 'Replace them' }).click();
      await question.getByRole('button', { name: 'Replace records' }).click();
      // The www the author asked for (#3328) goes with the add that replaces them too.
      await expect
        .poll(() => domainCalls('addDomain'))
        .toEqual([
          ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org', www: true }],
          ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org', www: true }],
          ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org', www: true, replace: 'S'.repeat(43) }]
        ]);
      await domain('shop.test-studio.org').waitFor();
      expect(await offer.count()).toBe(0);

      // One record in the way: offered and asked about as one.
      await addDomain('cart.test-studio.org');
      await expect.poll(() => offer.getAttribute('data-code')).toBe('dns-conflict');
      expect(await offer.getByRole('button', { name: 'Replace it' }).isVisible()).toBe(true);
      await offer.getByRole('button', { name: 'Replace it' }).click();
      const one = page.getByRole('dialog', { name: 'Replace the DNS record of cart.test-studio.org?' });
      await one.waitFor();
      expect(await one.innerText()).toContain('instead of what the record points to now.');
      await one.getByRole('button', { name: 'Replace record' }).click();
      // The records it replaced could not be kept to put back: said, and kept said, as a removal's record left is.
      const note = page.locator('[data-testid="publish-domain-left"][data-domain="cart.test-studio.org"]');
      await expect
        .poll(() => note.innerText())
        .toContain(
          'Adding cart.test-studio.org replaced a CNAME record pointing at old-host.example.net, but SiteOrigin Studio could not keep it with this project.'
        );

      // Removed later, leaving its CNAME: said first, and the note of what it replaced stays, as nothing else holds it.
      await page.evaluate(
        "window.__removeAnswer = (r) => ((window.__domains = window.__domains.filter((d) => d.name !== r.name)), { ok: true, left: 'The CNAME record for ' + r.name + ' is still there.' })"
      );
      await choose('cart.test-studio.org', 'Remove…');
      await page.getByRole('dialog', { name: 'Remove cart.test-studio.org?' }).getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('cart.test-studio.org').count()).toBe(0);
      expect(await note.innerText()).toMatch(
        /The CNAME record for cart\.test-studio\.org is still there\. Adding cart\.test-studio\.org replaced a CNAME record pointing at old-host\.example\.net/
      );
      await page.evaluate('window.__removeAnswer = null');

      // Refused once agreed to: told under the field, which takes the focus as the Replace button has gone.
      await addDomain('gone.test-studio.org');
      await expect.poll(() => offer.getAttribute('data-code')).toBe('dns-conflict');
      await offer.getByRole('button', { name: 'Replace it' }).click();
      await page
        .getByRole('dialog', { name: 'Replace the DNS record of gone.test-studio.org?' })
        .getByRole('button', { name: 'Replace record' })
        .click();
      await expect.poll(() => offer.getAttribute('data-code')).toBe('failed');
      expect(await offer.innerText()).toContain('Cloudflare refused the change.');
      await expect.poll(() => page.evaluate<string>('document.activeElement?.getAttribute("inputmode") ?? ""')).toBe('url');

      // Added again with nothing to replace: what the removal left is over, and the note of what it replaced before is
      // still the only copy, so it stays.
      await page.evaluate(
        "window.__addAnswer = (r) => { const d = { name: r.name, status: 'verifying', records: [], needsManagedDns: false }; window.__domains = [...window.__domains, d]; return { ok: true, domain: d }; }"
      );
      await addDomain('cart.test-studio.org');
      await domain('cart.test-studio.org').waitFor();
      await expect.poll(() => note.innerText()).not.toContain('is still there');
      expect(await note.innerText()).toContain('Adding cart.test-studio.org replaced a CNAME record pointing at old-host.example.net');
    });

    it('offers to put back the records a Cloudflare Pages domain replaced as it is removed, or to remove it only (#3327)', async () => {
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' };`;
      const live = (name: string) => ({ name, status: 'live', records: [], needsManagedDns: false });
      const restore = {
        'shop.test-studio.org': [{ type: 'A', value: '192.0.2.10', proxied: false }],
        'www.test-studio.org': [{ type: 'CNAME', value: 'old-host.example.net', proxied: true }]
      };
      await open({
        setup: `${PAGES} window.__domains = ${JSON.stringify([live('www.test-studio.org'), live('shop.test-studio.org'), live('blog.test-studio.org')])}; window.__dns = 'made'; window.__restoreOf = ${JSON.stringify(restore)};`
      });
      await openDomains();
      const question = (name: string) => page.getByRole('dialog', { name: `Remove ${name}?` });

      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').waitFor();
      const asked = await question('shop.test-studio.org').innerText();
      expect(asked).toContain(
        'Adding shop.test-studio.org replaced an A record pointing at 192.0.2.10. Remove and restore puts it back in Cloudflare’s DNS; Remove only leaves it out.'
      );
      expect(await question('shop.test-studio.org').getByRole('button').allInnerTexts()).toEqual(
        expect.arrayContaining(['Cancel', 'Remove only', 'Remove and restore'])
      );
      // Cancel stays the safe choice, and takes the focus; Escape is Cancel too, never Remove only.
      await expect.poll(() => page.evaluate<string>('document.activeElement?.textContent ?? ""')).toBe('Cancel');
      await question('shop.test-studio.org').getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => question('shop.test-studio.org').count()).toBe(0);
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').waitFor();
      await page.keyboard.press('Escape');
      await expect.poll(() => question('shop.test-studio.org').count()).toBe(0);
      expect(await domainCalls('removeDomain')).toEqual([]);

      // Remove only: the confirmation goes with it, and nothing is put back.
      await choose('shop.test-studio.org', 'Remove…');
      await question('shop.test-studio.org').getByRole('button', { name: 'Remove only' }).click();
      await expect
        .poll(() => domainCalls('removeDomain'))
        .toEqual([['removeDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'shop.test-studio.org', confirm: 'S'.repeat(43) }]]);
      await expect.poll(() => domain('shop.test-studio.org').count()).toBe(0);

      // Remove and restore.
      await choose('www.test-studio.org', 'Remove…');
      expect(await question('www.test-studio.org').innerText()).toContain(
        'Adding www.test-studio.org replaced a CNAME record pointing at old-host.example.net (proxied).'
      );
      await question('www.test-studio.org').getByRole('button', { name: 'Remove and restore' }).click();
      await expect.poll(() => domainCalls('removeDomain')).toHaveLength(2);
      expect((await domainCalls('removeDomain'))[1]).toEqual([
        'removeDomain',
        { bindingId: 'hb_0123456789abcdef01234567', name: 'www.test-studio.org', restore: true, confirm: 'W'.repeat(43) }
      ]);

      // Nothing kept to put back: the question is as it was, with no third choice, and so is what it sends.
      await choose('blog.test-studio.org', 'Remove…');
      await question('blog.test-studio.org').waitFor();
      expect(await question('blog.test-studio.org').getByRole('button', { name: 'Remove only' }).count()).toBe(0);
      expect(await question('blog.test-studio.org').innerText()).not.toContain('Remove and restore');
      await question('blog.test-studio.org').getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domainCalls('removeDomain')).toHaveLength(3);
      expect((await domainCalls('removeDomain'))[2]).toEqual([
        'removeDomain',
        { bindingId: 'hb_0123456789abcdef01234567', name: 'blog.test-studio.org' }
      ]);
    });

    it('offers to send www to a domain added to a Cloudflare Pages project, says what came of it, and what removing it takes (#3328)', async () => {
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' };`;
      // The host's answer about www for each domain added, as window.__www says.
      const ANSWER = `window.__www = {}; window.__addAnswer = (request) => { const d = window.__makeDomain(request.name); window.__domains = [...window.__domains.filter((x) => x.name !== d.name), d]; const www = window.__www[request.name]; return { ok: true, domain: structuredClone(d), ...(www ? { www } : {}) }; };`;
      await open({ setup: `${PAGES} ${ANSWER}` });
      await openDomains();
      const field = () => section().getByRole('textbox', { name: 'Your domain' });
      const offer = () => section().getByTestId('publish-domain-www');
      const note = (name: string) => page.locator(`[data-testid="publish-domain-left"][data-domain="${name}"]`);
      const add = async (typed: string) => {
        if (!(await field().count())) await section().getByTestId('publish-domain-add-another').click();
        await field().fill(typed);
      };

      // Nothing typed, or a name at www already: nothing to offer.
      expect(await offer().count()).toBe(0);
      await add('www.test-studio.org');
      expect(await offer().count()).toBe(0);
      // A name as typed is offered as it will be added; on until unticked.
      await add('  Test-Studio.ORG ');
      const box = offer().getByRole('checkbox', { name: 'Also send www.test-studio.org here' });
      expect(await box.isChecked()).toBe(true);
      await page.evaluate("window.__www['test-studio.org'] = { status: 'made' }");
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => domain('test-studio.org').count()).toBe(1);
      expect(await domainCalls('addDomain')).toEqual([
        ['addDomain', { bindingId: 'hb_0123456789abcdef01234567', name: 'test-studio.org', www: true }]
      ]);
      await expect.poll(() => note('test-studio.org').getAttribute('data-tone')).toBe('done');
      // Said with the row it added, through the section's live region: a status inserted already full may go unheard.
      expect(await note('test-studio.org').getAttribute('role')).toBeNull();
      expect(await note('test-studio.org').innerText()).toContain('Visitors at www.test-studio.org are sent to test-studio.org.');
      await expect
        .poll(() => section().getByTestId('publish-domains-announce').innerText())
        .toMatch(/^test-studio\.org: .*Visitors at www\.test-studio\.org are sent to test-studio\.org\.$/);

      // Skipped: the host's reason is said as a warning, beside the domain, until dismissed.
      const reason =
        'www.studio-two.org is not sent to studio-two.org: the Cloudflare API token does not have the Zone › Single Redirect › Edit permission for studio-two.org.';
      await page.evaluate(`window.__www['studio-two.org'] = { status: 'skipped', reason: ${JSON.stringify(reason)} }`);
      await add('studio-two.org');
      expect(await offer().getByRole('checkbox').isChecked()).toBe(true);
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => note('studio-two.org').count()).toBe(1);
      expect(await note('studio-two.org').getAttribute('role')).toBe('alert');
      expect(await note('studio-two.org').getAttribute('data-tone')).toBe('warn');
      expect(await note('studio-two.org').innerText()).toContain(reason);
      await note('studio-two.org').getByRole('button', { name: 'Dismiss the note about studio-two.org' }).click();
      await expect.poll(() => note('studio-two.org').count()).toBe(0);

      // Unticked: not asked for, and the next add offers it again, on.
      await add('studio-three.org');
      await offer().getByRole('checkbox').uncheck();
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => domain('studio-three.org').count()).toBe(1);
      expect((await domainCalls('addDomain')).at(-1)).toEqual([
        'addDomain',
        { bindingId: 'hb_0123456789abcdef01234567', name: 'studio-three.org' }
      ]);
      await add('studio-four.org');
      expect(await offer().getByRole('checkbox').isChecked()).toBe(true);
      // A draft unticked and cancelled: the next one offers it on again.
      await offer().getByRole('checkbox').uncheck();
      await section().getByRole('button', { name: 'Cancel' }).click();
      await add('studio-four.org');
      expect(await offer().getByRole('checkbox').isChecked()).toBe(true);

      // Removing the bare domain says its redirect goes too; the note about it goes with the domain.
      await page.evaluate(
        "window.__dnsOf = { 'test-studio.org': { record: 'made', www: 'made' }, 'studio-three.org': { record: 'made', www: 'unknown' } }"
      );
      await choose('test-studio.org', 'Remove…');
      const question = page.getByRole('dialog', { name: 'Remove test-studio.org?' });
      await question.waitFor();
      expect(await question.innerText()).toContain(
        'The redirect from www.test-studio.org that SiteOrigin Studio added with it is removed as well, with any DNS record it added for that.'
      );
      await question.getByRole('button', { name: 'Remove domain' }).click();
      await expect.poll(() => domain('test-studio.org').count()).toBe(0);
      await expect.poll(() => note('test-studio.org').count()).toBe(0);
      await choose('studio-three.org', 'Remove…');
      const unsure = page.getByRole('dialog', { name: 'Remove studio-three.org?' });
      await unsure.waitFor();
      expect(await unsure.innerText()).toContain('Whether SiteOrigin Studio sent www.studio-three.org here could not be checked.');
      await unsure.getByRole('button', { name: 'Cancel' }).click();
      // Nothing checked at all: the one note says the redirect may go too.
      await page.evaluate("window.__dnsOf = { 'studio-three.org': { record: 'unknown', www: 'unknown' } }");
      await choose('studio-three.org', 'Remove…');
      await unsure.waitFor();
      expect(await unsure.innerText()).toContain(
        'If SiteOrigin Studio added one in Cloudflare, or a redirect from www.studio-three.org, it tries to remove that too'
      );
      expect(await unsure.innerText()).not.toContain('Whether SiteOrigin Studio sent');
      await unsure.getByRole('button', { name: 'Cancel' }).click();

      // A Netlify site is never offered it.
      await page.context().close();
      await open({ setup: `${DOMAINS} window.__domains = [];` });
      await openDomains();
      await add('test-studio.org');
      expect(await offer().count()).toBe(0);
    });

    it('says the host’s free address is the website’s already, however it is pasted, and sends no request for it (#6869)', async () => {
      const own = 'https://studio-pages.pages.dev/';
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: 'hc_0f0123456789abcdef012345', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static', receipt: { ...window.__binding.receipt, url: '${own}', kind: 'pages' } };`;
      await open({ setup: PAGES });
      await openDomains();
      const field = () => section().getByRole('textbox', { name: 'Your domain' });
      const add = () => section().getByRole('button', { name: 'Add domain' });
      const said = () => section().getByTestId('publish-domain-own');

      for (const typed of [own, 'studio-pages.pages.dev']) {
        await field().fill(typed);
        await expect.poll(() => said().innerText()).toContain('This is already your website’s address. You can share it now.');
        expect(await section().getByTestId('publish-domain-www').count()).toBe(0);
        expect(await add().getAttribute('aria-disabled')).toBe('true');
        expect(await said().getAttribute('role')).toBe('status');
        expect(await field().getAttribute('aria-describedby')).toBe(await said().getAttribute('id'));
        await field().press('Enter');
        expect(await section().getByRole('alert').count()).toBe(0);
        expect(await field().getAttribute('aria-invalid')).toBeNull();
      }
      expect(await domainCalls('addDomain')).toEqual([]);
      expect(await page.getByRole('button', { name: 'Copy address' }).count()).toBeGreaterThan(0);

      // A domain of the author's own is connected as before.
      await field().fill('test-studio.org');
      expect(await said().innerText()).toBe('');
      expect(await section().getByTestId('publish-domain-www').count()).toBe(1);
      await add().click();
      await expect.poll(() => domainCalls('addDomain')).toHaveLength(1);

      // A publish the project couldn't record still shows where it went live: that address is the website's too.
      const moved = { ...RECEIPT, url: 'https://studio-pages-abc.pages.dev/', kind: 'pages', deployId: 'dep-3' };
      await page.getByTestId('publish-target').locator('.publish-go').click();
      await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
      await page.evaluate(
        `window.__settlePublish(${JSON.stringify({ ok: true, receipt: moved, receiptSaved: false, firstPublish: false, warnings: [], notes: [] })})`
      );
      await expect.poll(() => page.getByTestId('publish-outcome').getAttribute('data-outcome')).toBe('live');
      await openDomains();
      await section().getByTestId('publish-domain-add-another').click();
      await field().fill(moved.url);
      await expect.poll(() => said().innerText()).toContain('This is already your website’s address.');
      expect(await domainCalls('addDomain')).toHaveLength(1);
    });

    it('starts www unticked for a Cloudflare browser sign-in, and allows what it lacks beside a refused add, a refused removal and a skipped www, keeping what was typed (#2637)', async () => {
      const ID = 'hc_0f0123456789abcdef012345';
      const PAGES = `${DOMAINS} window.__connected = ['netlify', 'cloudflare']; window.__methods = { cloudflare: 'oauth' }; window.__cfTargets = { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }; window.__binding = { ...window.__binding, connectionId: '${ID}', provider: 'cloudflare', accountId: 'acc-a', kind: 'pages', siteId: 'studio-pages', siteName: 'studio-pages', mode: 'static' };`;
      const need = (feature: string, permissions: string[]) => ({ feature, permissions, connectionId: ID });
      const DNS = need('pages-dns', ['DNS Write']);
      const DNS_SAID =
        'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to add DNS records in Cloudflare. Sign in again and allow DNS Write.';
      const ANSWER = `window.__addAnswer = (request) => { if (window.__refuseAdd) return window.__refuseAdd; const d = window.__makeDomain(request.name); window.__domains = [...window.__domains.filter((x) => x.name !== d.name), d]; return { ok: true, domain: structuredClone(d), ...(window.__wwwAnswer ? { www: window.__wwwAnswer } : {}) }; };`;
      await open({ setup: `${PAGES} ${ANSWER} window.__signIn = ['cloudflare'];` });
      await openDomains();
      const field = () => section().getByRole('textbox', { name: 'Your domain' });
      const offer = () => section().getByTestId('publish-domain-www');
      const note = (name: string) => page.locator(`[data-testid="publish-domain-left"][data-domain="${name}"]`);
      const settleUpgrade = `(() => {
        const account = { id: '${ID}', name: 'Studio', method: 'oauth' };
        window.__settleSignIn({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true, accounts: [account], browserSignIn: true, capabilities: { targets: window.__cfTargets } }, connectionId: '${ID}', accounts: [{ id: 'acc-a', name: 'Studio' }] });
      })()`;

      // Off at first for a browser sign-in, which allows the redirect only once the author asks for it.
      if (!(await field().count())) await section().getByTestId('publish-domain-add-another').click();
      await field().fill('test-studio.org');
      const box = offer().getByRole('checkbox', { name: 'Also send www.test-studio.org here' });
      expect(await box.isChecked()).toBe(false);
      await box.check();

      // A refused add: what to allow is offered beside it, and the domain and the box stay as they were.
      await page.evaluate(
        `window.__refuseAdd = { ok: false, code: 'permission-required', message: ${JSON.stringify(DNS_SAID)}, permission: ${JSON.stringify(DNS)} }`
      );
      await section().getByRole('button', { name: 'Add domain' }).click();
      const failure = section().getByTestId('publish-domain-failure');
      await expect.poll(() => failure.innerText()).toContain(DNS_SAID);
      expect(await failure.getAttribute('data-code')).toBe('permission-required');
      expect(await section().innerText()).not.toMatch(/API token/);
      expect(await field().inputValue()).toBe('test-studio.org');
      expect(await box.isChecked()).toBe(true);
      const allow = section().getByRole('button', { name: 'Allow DNS Write' });
      await allow.click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect((await calls('signIn')).at(-1)).toEqual(['signIn', 'cloudflare', { features: ['pages-dns'], connectionId: ID }]);
      // Waiting, with the sign-in's own Cancel.
      await expect
        .poll(() => section().getByTestId('cloudflare-sign-in').innerText())
        .toContain('Waiting for you to sign in to Cloudflare in your browser');
      await page.evaluate(settleUpgrade);
      await expect.poll(() => section().getByTestId('cloudflare-allowed').innerText()).toBe('Allowed. Add test-studio.org again.');
      expect(await field().inputValue()).toBe('test-studio.org');
      expect(await box.isChecked()).toBe(true);

      // Added, but its www skipped for what the sign-in lacks: allowed from beside the note.
      const WWW = need('www-redirect', ['Dynamic URL Redirects Write']);
      const reason =
        'www.test-studio.org is not sent to test-studio.org: the Cloudflare sign-in doesn’t allow Dynamic URL Redirects Write. Sign in again and allow it, then add test-studio.org again.';
      await page.evaluate(
        `window.__refuseAdd = null; window.__wwwAnswer = { status: 'skipped', reason: ${JSON.stringify(reason)}, permission: ${JSON.stringify(WWW)} }`
      );
      await section().getByRole('button', { name: 'Add domain' }).click();
      await expect.poll(() => note('test-studio.org').count()).toBe(1);
      expect(await note('test-studio.org').innerText()).toContain(reason);
      await note('test-studio.org').getByRole('button', { name: 'Allow Dynamic URL Redirects Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      expect((await calls('signIn')).at(-1)).toEqual(['signIn', 'cloudflare', { features: ['www-redirect'], connectionId: ID }]);
      // Turned off again: said there, and offered again.
      await page.evaluate(
        `window.__settleSignIn({ ok: false, code: 'permission-required', message: 'Cloudflare didn’t allow Dynamic URL Redirects Write, so the sign-in you had was kept. Sign in again and allow it.', permission: ${JSON.stringify(WWW)} })`
      );
      await expect.poll(() => note('test-studio.org').innerText()).toContain('so the sign-in you had was kept');
      expect(await note('test-studio.org').getByRole('button', { name: 'Allow Dynamic URL Redirects Write' }).count()).toBe(1);
      await note('test-studio.org').getByRole('button', { name: 'Allow Dynamic URL Redirects Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      await page.evaluate(settleUpgrade);
      await expect
        .poll(() => note('test-studio.org').innerText())
        .toContain('Allowed. Add test-studio.org again to send www.test-studio.org here.');

      // A refused removal: what to allow beside what it said, in the domain's row.
      await page.evaluate(
        `window.__removeAnswer = () => ({ ok: false, code: 'permission-required', message: ${JSON.stringify(DNS_SAID)}, permission: ${JSON.stringify(DNS)} })`
      );
      await choose('test-studio.org', 'Remove…');
      const question = page.getByRole('dialog', { name: 'Remove test-studio.org?' });
      await question.getByRole('button', { name: 'Remove domain' }).click();
      const row = domain('test-studio.org');
      await expect.poll(() => row.getByTestId('publish-domain-remove-error').innerText()).toContain(DNS_SAID);
      await row.getByRole('button', { name: 'Allow DNS Write' }).click();
      await expect.poll(() => page.evaluate('typeof window.__settleSignIn')).toBe('function');
      await page.evaluate(settleUpgrade);
      await expect.poll(() => row.getByTestId('cloudflare-allowed').innerText()).toBe('Allowed. Remove test-studio.org again.');
    });

    it('matches inline button heights to their adjacent fields across the Publish dialog (#2867)', async () => {
      const boxHeight = async (loc: ReturnType<Page['locator']>) => {
        const box = await loc.boundingBox();
        expect(box).not.toBeNull();
        return box!.height;
      };
      const state = blank();
      state.site.deployTarget = 'node';
      await open({
        state,
        setup: `${DOMAINS} window.__binding = { ...window.__binding, mode: 'full' }; window.__envOn = true; window.__env = [{ name: 'API_SECRET', host: false, local: true }];`
      });
      await openDomains();
      // Add domain matches its input height.
      expect(await boxHeight(section().getByRole('button', { name: 'Add domain' }))).toBe(
        await boxHeight(section().getByRole('textbox', { name: 'Your domain' }))
      );
      expect(await uneven(page)).toEqual([]);

      // PublishEnv secret value Save and Cancel buttons match their password input height and share one row.
      await page.getByTestId('publish-env').getByRole('button', { name: 'Set value API_SECRET' }).click();
      expect(await uneven(page)).toEqual([]);
      const envInputH = await boxHeight(page.getByTestId('publish-env').locator('input[type="password"]'));
      const envSaveBox = (await page.getByTestId('publish-env').getByRole('button', { name: 'Save on Netlify' }).boundingBox())!;
      const envCancelBox = (await page.getByTestId('publish-env').getByRole('button', { name: 'Cancel' }).boundingBox())!;
      expect(envSaveBox.height).toBe(envInputH);
      expect(envCancelBox.height).toBe(envInputH);
      expect(envSaveBox.y).toBe(envCancelBox.y);

      // Host card Create and use and Test and connect match their adjacent input heights.
      await page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true }).click();
      expect(await boxHeight(page.getByRole('button', { name: 'Create site' }))).toBe(
        await boxHeight(page.getByRole('textbox', { name: 'Your website’s address' }))
      );
      await chooseDestination(page, 'Vercel');
      const vercelPanel = page.locator('.publish-host:not([hidden])');
      expect(await boxHeight(vercelPanel.getByRole('button', { name: 'Test and connect' }))).toBe(
        await boxHeight(vercelPanel.getByLabel('Access token', { exact: true }))
      );
      expect(await uneven(page)).toEqual([]);

      // Static Web server card Folder input and Browse… button match heights too.
      await page.context().close();
      await open({ setup: `${DOMAINS} window.__binding = null;` });
      await chooseDestination(page, 'Web server');
      const webServerPanel = page.locator('.publish-host:not([hidden])');
      expect(await boxHeight(webServerPanel.getByRole('button', { name: 'Browse…' }))).toBe(
        await boxHeight(webServerPanel.getByLabel('Folder'))
      );
      expect(await uneven(page)).toEqual([]);
    });
  });
});
