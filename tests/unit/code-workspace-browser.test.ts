/**
 * The code workspace (#1483) in a real browser: it lists the project's code components and its own files, edits a
 * project file and saves it only over what was read, asks before unsaved edits are left, offers the choice when the
 * file changed on disk, previews in a frame that never speaks for the canvas, hands files to the developer's editor
 * and runs the project's checks.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, sourceHash } from '@pipeline/apply';
// Bundled through vite below; imported too, so a change to the endpoint tools selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/WorkspaceEndpoint.tsx?raw';
import '../../src/renderer/src/panels/EndpointTools.tsx?raw';
import '../../src/renderer/src/panels/SourceModal.tsx?raw';
import '../../src/renderer/src/panels/AiCodeFix.tsx?raw';
import '../../src/renderer/src/lib/code.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const moveToTrash = process.platform === 'win32' ? 'Move to Recycle Bin' : 'Move to Trash';
const SITE = 'http://workspace.test';
const PREVIEW = 'http://127.0.0.1:47123';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
/** The app's own stylesheets, in its cascade order, for the tests that measure the layout. */
const CSS = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[
    'styles/tokens.css',
    'styles/reset.css',
    'styles/primitives.css',
    'styles/layout.css',
    'panels/SiteStyles.css',
    'panels/SourceModal.css',
    'panels/PropSchemaEditor.css',
    'panels/CodeWorkspace.css',
    'panels/EndpointsPanel.css'
  ].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
].join('\n');

const ENTRY = [
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  "import { registerPacks } from '@catalogue/index';",
  `import { CodeWorkspace } from ${renderer('panels/CodeWorkspace')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "window.__useEditor = () => flushSync(() => useStore.setState(s => ({ settings: { ...s.settings, ai: { enabled: true, provider: 'openai', routing: 'fixed', editorModel: 'local-2b' } }, providers: [{id:'openai',configured: false}] })));",
  // The Properties tab reads the theme's tokens, and the Reference tab lists them with its stylesheet's variables.
  "registerPacks([{ id: 'test', tokens: [{ id: 'text.h2', label: 'H2', group: 'text', value: {} }, { id: 'space.section', label: 'Section', group: 'space', value: '4rem' }], baseCss: ':root { --so-test-rule: 1px; }' }]);",
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'code-workspace' }, pageId: window.__pageId, runtime: { state: 'ready', url: window.__preview }, settings: { developerMode: window.__dev !== false, ai: window.__ai ? { provider: 'openai' } : {}, externalEditor: { kind: 'system' } }, providers: window.__ai ? [{ id: 'openai', configured: true }] : [], snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h(CodeWorkspace, window.__start ? { start: window.__start, at: window.__at ?? undefined, spots: window.__spots ?? undefined } : {}), h(ConfirmHost, {}))));",
  // A change to the project from elsewhere (an undo, the AI): the component removed.
  // The project taken over by another window: read-only from now on.
  'window.__modalKind = () => useStore.getState().modal?.kind ?? null;',
  'window.__readOnly = (reason) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason } } })));',
  'window.__remove = (id) => flushSync(() => useStore.setState((s) => { const components = { ...s.snapshot.state.components }; delete components[id]; return { snapshot: { ...s.snapshot, revision: 2, state: { ...s.snapshot.state, components } } }; }));'
].join('\n');

/**
 * The preload bridge: the project's files as `window.__files` holds them (an outside edit changes that), each call
 * recorded in `window.__calls`, events sent with `window.__emit`, and every other call answering nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__listeners = {};
  window.__emit = (channel, payload) => (window.__listeners[channel] || []).forEach((cb) => cb(payload));
  let saves = 0;
  const answers = {
    // Held while window.__holdList says so, until window.__releaseList.
    codeFiles: async () => (window.__holdList && (await new Promise((done) => { window.__holdList = false; window.__releaseList = done; })), { ok: true, files: Object.keys(window.__files).sort().map((path) => ({ path, size: window.__files[path].text.length })), truncated: false, readOnly: null }),
    readCodeFile: async (opening, path) => {
      window.__calls.push(['read', path, opening]);
      const f = window.__files[path];
      return f ? { ok: true, path, text: f.text, hash: f.hash, readOnly: f.readOnly ?? null } : { ok: false, reason: 'gone', message: path + ' is no longer in the project.' };
    },
    saveCodeFile: async (opening, path, text, hash) => {
      window.__calls.push(['save', path, text, hash]);
      const f = window.__files[path];
      if (f.hash !== hash) return { ok: false, reason: 'changed', message: path + ' changed on disk since it was opened, so it was not saved.' };
      f.text = text;
      f.hash = 'saved-' + ++saves;
      return { ok: true, hash: f.hash };
    },
    createCodeFile: async (opening, path) => {
      window.__calls.push(['create', path]);
      if (window.__files[path]) return { ok: false, reason: 'exists', message: path + ' is already in the project. Choose another name.' };
      window.__files[path] = { text: path.endsWith('.test.ts') ? "import { it } from 'vitest';\\n" : '', hash: 'new-' + path };
      return { ok: true, path };
    },
    renameCodeFile: async (opening, from, to, hash) => {
      window.__calls.push(['rename', from, to, hash]);
      if (window.__files[to]) return { ok: false, reason: 'exists', target: true, message: to + ' is already in the project. Choose another name.' };
      if (window.__files[from].hash !== hash) return { ok: false, reason: 'changed', message: from + ' changed on disk since it was opened, so it was not saved.' };
      window.__files[to] = window.__files[from];
      delete window.__files[from];
      return { ok: true, path: to };
    },
    deleteCodeFile: async (opening, path, hash) => {
      window.__calls.push(['delete', path, hash]);
      delete window.__files[path];
      return { ok: true };
    },
    readSource: async () => window.__source,
    // The packages package.json declares (#4629).
    packages: async () => ({ packages: (window.__packages || []).map((name) => ({ name, wanted: '1.0.0', section: 'dependencies', installed: '1.0.0', tool: false })), locked: null, registryAllowed: false, ownRegistry: false }),
    // TypeScript's code intelligence (#4628): each question recorded, held while window.__holdIntel says so (released
    // by window.__releaseIntel), answered by window.__intel, or with nothing to say.
    codeIntel: async (opening, query) => {
      window.__calls.push(['intel', query.kind, query.file, opening, ...(query.entry ? [query.entry] : [])]);
      if (window.__holdIntel && window.__holdIntel(query)) await new Promise((done) => window.__held.push(done));
      if (window.__intel) return window.__intel(query);
      const none = { completions: { completions: null }, completionDetails: { details: null }, hover: { hover: null }, signature: { signature: null }, diagnostics: { diagnostics: [] } };
      return { ok: true, answer: { kind: query.kind, ...none[query.kind] } };
    },
    validateSource: async (code) => {
      window.__calls.push(['validate']);
      const diagnostics = window.__diagnose ? window.__diagnose(code) : [];
      const errors = diagnostics.filter((d) => d.severity === 'error').map((d) => 'Line ' + d.line + ': ' + d.message);
      return { ok: !errors.length, errors, diagnostics, props: window.__taken ? window.__taken(code) : null };
    },
    apply: async (batch) => (window.__calls.push(['apply', batch]), { ok: true, revision: 2 }),
    reviewPackageChange: async (change, opening) => (window.__calls.push(['change', change, opening]), window.__changePackage ?? { ok: true, review: { token: 'review-' + change.add, title: 'Add “' + change.add + '”', diff: [] } }),
    applyPackageChange: async (opening, token) => ({ ok: true, message: 'Added “' + token.slice(7) + '” 4.0.0.' }),
    prepareComponentPreview: async (spec) => (window.__calls.push(['prepare', spec.definitionId, ...(spec.props ? [spec.props] : [])]), spec.props && window.__refuseProps ? { ok: false, message: 'Assumed minutes: 50 is more than 10.' } : { ok: true, key: 'k-' + spec.definitionId, path: '/__preview/' + spec.definitionId, definitionId: spec.definitionId }),
    releaseComponentPreview: async (key) => void window.__calls.push(['release', key]),
    openInEditor: async (opening, target) => (window.__calls.push(['editor', target, opening]), { ok: true }),
    checks: async () => [],
    runCheck: async (opening, task) => (window.__calls.push(['run', task]), { ok: true, run: { runId: 'r1', task, opening, status: 'running', lines: [], problems: [], startedAt: 1 } }),
    previewLog: async () => [],
    sendEndpointRequest: async (request, opening, id) => {
      window.__calls.push(['send', request, opening]);
      window.__sentIds = [...(window.__sentIds || []), id];
      if (window.__holdSend) await new Promise((done) => { window.__holdSend = false; window.__releaseSend = done; });
      return { ok: true, status: 201, statusText: 'Created', ms: 3, headers: [['content-type', 'application/json']], body: '{"hello":"world"}', truncated: false };
    },
    stopEndpointRequest: async (id) => void window.__calls.push(['stop', id]),
    endpointEnvironment: async () => ({ ok: true, environment: { variables: window.__vars, declarations: 'managed' } }),
    changeEndpointVariable: async (change, opening) => {
      window.__calls.push(['env', change, opening]);
      const was = window.__vars.find((v) => v.name === change.name);
      const next = { name: change.name, declared: change.declare ?? was?.declared ?? false, local: change.value === undefined ? (was?.local ?? false) : change.value !== null };
      window.__vars = [...window.__vars.filter((v) => v.name !== change.name), next];
      return { ok: true, environment: { variables: window.__vars, declarations: 'managed' } };
    }
  };
  window.__vars = [{ name: 'SEARCH_API_KEY', declared: true, local: false }];
  window.__held = [];
  window.__releaseIntel = () => window.__held.splice(0).forEach((done) => done());
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any('project.' + String(key)) });
  const on = (channel, cb) => ((window.__listeners[channel] = [...(window.__listeners[channel] || []), cb]), () => (window.__listeners[channel] = window.__listeners[channel].filter((c) => c !== cb)));
  // The code-fixing agent: each request recorded, answered with window.__fix.
  const aiAnswers = {
    fixCode: async (code, manifest) => (window.__calls.push(['fix', code, manifest]), window.__fix),
    cancelFix: async () => void window.__calls.push(['cancelFix'])
  };
  const ai = new Proxy({}, { get: (_, key) => aiAnswers[key] ?? any('ai.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? { editorModels: async () => ({models:[],active:'local-2b',sequence:1}) } : key === 'ai' ? ai : key === 'on' ? on : key === 'platform' ? ${JSON.stringify(process.platform)} : key === 'then' ? undefined : any(String(key))) });
`;

/** A page of the preview's server: it says it is ready as the editor's bridge does, then throws. */
const PREVIEW_PAGE = `<!doctype html><meta charset="utf-8"><body><p>Preview</p><script>
  const say = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'doc.1', revision: 1, type, payload }, '*');
  say('ready', { path: location.pathname });
  setTimeout(() => say('runtimeError', { message: 'boom: helper threw', file: '/src/lib/util.js' }), 50);
</script>`;

async function bundle(): Promise<string> {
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
        name: 'code-workspace',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the code workspace did not bundle');
  return chunk.code;
}

const save = (page: Page) => page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');

describe.skipIf(!browserInstalled)('the code workspace (#1483)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const source = '<p>Hello</p>\n';
  const { state } = applyOperations(createStarterState('blank', 'Test Studio', false), [
    { type: 'component.createCode', name: 'Greeting', source }
  ]);
  const def = Object.values(state.components).find((d) => d.name === 'Greeting')!;
  const home = Object.values(state.pages)[0];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const calls = async () => (await page.evaluate('window.__calls')) as unknown[][];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (
    setup: {
      dev?: boolean;
      start?: unknown;
      /** Where in the file it starts: a package's use in Packages (#4633). */
      at?: { line: number; column?: number };
      /** Every place in the file to step through (#4630). */
      spots?: { line: number; column?: number }[];
      files?: Record<string, { text: string; hash: string }>;
      styles?: boolean;
      viewport?: { width: number; height: number };
      project?: unknown;
      source?: string;
      taken?: string;
      /** An AI provider set up, so code with errors can be fixed with the AI. */
      ai?: boolean;
      /** The first listing of the project's files held until window.__releaseList. */
      holdList?: boolean;
      /** The packages package.json declares. */
      packages?: string[];
    } = {}
  ) => {
    const code = setup.source ?? source;
    page = await (
      await browser.newContext({ viewport: setup.viewport ?? { width: 1400, height: 900 }, reducedMotion: 'reduce' })
    ).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const files = setup.files ?? {
      'src/lib/util.js': { text: 'export const a = 1;\n', hash: 'h-util' },
      'src/lib/Card.svelte': { text: '<p>card</p>\n', hash: 'h-card' },
      'src/routes/api/hello/+server.js': { text: 'export function GET() {}\n', hash: 'h-server' }
    };
    const globals = `window.__dev = ${json(setup.dev ?? true)}; window.__start = ${json(setup.start ?? null)}; window.__at = ${json(setup.at ?? null)}; window.__spots = ${json(setup.spots ?? null)}; window.__project = ${json(setup.project ?? state)}; window.__pageId = ${json(home.id)}; window.__preview = ${json(PREVIEW)}; window.__files = ${json(files)}; window.__source = ${json({ source: code, hash: sourceHash(code), path: def.sourcePath, editable: true })}; window.__ai = ${json(!!setup.ai)}; window.__holdList = ${json(!!setup.holdList)}; window.__packages = ${json(setup.packages ?? [])};${setup.taken ? ` window.__taken = ${setup.taken};` : ''}`;
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}${globals}</script><script src="/app.js"></script>`
      });
    });
    await page.route(`${PREVIEW}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PREVIEW_PAGE }));
    await page.goto(`${SITE}/`);
    if (setup.styles) await page.addStyleTag({ content: CSS });
    if (setup.dev === false) await page.locator('.cm-content').waitFor();
    else await page.getByRole('navigation', { name: 'Project code' }).waitFor();
  };
  const openFile = async (name: string) => {
    await page.locator('.cw-file', { hasText: name }).click();
    await page.locator('.code-title-name', { hasText: name }).waitFor();
    await page.locator('.cm-content').waitFor();
  };

  it('lists the components and the project’s own files, and saves a file over what was read', async () => {
    await open();
    const list = page.getByRole('navigation', { name: 'Project code' });
    expect(await list.getByRole('group', { name: 'Code components' }).textContent()).toContain('Greeting');
    expect(await list.getByRole('group', { name: 'src/lib/' }).textContent()).toContain('util.js');
    expect(await list.getByRole('group', { name: 'src/routes/api/hello/' }).textContent()).toContain('+server.js');
    await openFile('util.js');
    // Checked by TypeScript as it is typed (#4628), not as a component would be.
    await page.locator('.code-status', { hasText: 'No problems' }).waitFor({ timeout: 15000 });
    expect((await calls()).filter((c) => c[0] === 'intel')).toContainEqual(['intel', 'diagnostics', 'src/lib/util.js', 'w1']);
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.type('export const b = 2;');
    await page.locator('.code-chip.unsaved').waitFor();
    // Checked again with the edit, before it is saved.
    await page.waitForFunction(
      `window.__calls.filter((c) => c[0] === 'intel' && c[1] === 'diagnostics' && c[2] === 'src/lib/util.js').length >= 2`,
      undefined,
      { timeout: 15000 }
    );
    await save(page);
    await page.getByText('Saved to the file.', { exact: true }).waitFor();
    expect((await calls()).filter((c) => c[0] === 'save')).toEqual([
      ['save', 'src/lib/util.js', 'export const a = 1;\nexport const b = 2;', 'h-util']
    ]);
    expect((await calls()).some((c) => c[0] === 'validate')).toBe(false);
  });

  /** The project with `names` as its code components, made in that order. */
  const withComponents = (...names: string[]) =>
    applyOperations(
      createStarterState('blank', 'Test Studio', false),
      names.map((name) => ({ type: 'component.createCode' as const, name, source }))
    ).state;

  it('opens the first component in its list when opened with none named (#5242)', async () => {
    // Made out of the list's order, which is by name.
    await open({ project: withComponents('Zebra', 'Greeting') });
    await page.locator('.code-title-name', { hasText: 'Greeting' }).waitFor();
    expect(await page.locator('.cw-file[aria-current="true"]').innerText()).toBe('Greeting');
    expect(await page.getByText('Nothing is open yet.').count()).toBe(0);
  });

  it('opens the first of the project’s own files in the list’s order when it has no components (#5242)', async () => {
    // Listed Card.svelte first, shown src/ itself first.
    await open({
      project: createStarterState('blank', 'Test Studio', false),
      files: {
        'src/lib/Card.svelte': { text: '<p>card</p>\n', hash: 'h-card' },
        'src/z.ts': { text: 'export const z = 1;\n', hash: 'h-z' }
      }
    });
    await page.locator('.code-title-name', { hasText: 'z.ts' }).waitFor();
    expect(await page.locator('.cw-file[aria-current="true"]').innerText()).toBe('z.ts');
    expect((await calls()).filter((c) => c[0] === 'read')).toEqual([['read', 'src/z.ts', 'w1']]);
  });

  it('keeps a file chosen before the list was read, and opens nothing in place of one moved to the Trash (#5242)', async () => {
    await open({ holdList: true, project: withComponents('Alpha', 'Greeting') });
    // The components are listed from the project at once, the files once they are read: one chosen before that stays.
    await page.locator('.cw-file', { hasText: 'Greeting' }).click();
    await page.locator('.code-title-name', { hasText: 'Greeting' }).waitFor();
    await page.evaluate('window.__releaseList()');
    await page.locator('.cw-file', { hasText: 'util.js' }).waitFor();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await page.locator('.cw-file[aria-current="true"]').innerText()).toBe('Greeting');
    expect(await page.locator('.code-title-name').innerText()).toContain('Greeting');
    await openFile('util.js');
    // Moved to the Trash, nothing takes its place, however often the list is read again.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page
      .getByRole('alertdialog')
      .or(page.getByRole('dialog', { name: 'Delete this file?' }))
      .getByRole('button', { name: moveToTrash })
      .click();
    await page.getByText('Nothing is open yet.').waitFor();
    await page.evaluate(`window.__files['src/lib/later.js'] = { text: '', hash: 'h-later' }`);
    await page.getByRole('button', { name: 'Refresh the file list' }).click();
    await page.locator('.cw-file', { hasText: 'later.js' }).waitFor();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await page.getByText('Nothing is open yet.').count()).toBe(1);
  });

  it('opens nothing on its own when the project has no code yet, nor once some arrives, and previews the page (#5242)', async () => {
    await open({ files: {}, project: createStarterState('blank', 'Test Studio', false) });
    await page.getByText('No code of the project’s own yet.', { exact: false }).waitFor();
    expect(await page.getByText('Nothing is open yet.').count()).toBe(1);
    // With nothing open, the preview is of the page, in a frame that never speaks for the canvas.
    const frame = page.locator('.cw-preview iframe');
    await frame.waitFor();
    expect(await frame.getAttribute('name')).toMatch(/^so-measure-/);
    expect(await frame.getAttribute('src')).toBe(PREVIEW + home.route);
    // The first listing settled what opens first: a file made since is listed, not opened.
    await page.evaluate(`window.__files['src/lib/later.js'] = { text: '', hash: 'h-later' }`);
    await page.getByRole('button', { name: 'Refresh the file list' }).click();
    await page.locator('.cw-file', { hasText: 'later.js' }).waitFor();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await page.getByText('Nothing is open yet.').count()).toBe(1);
    expect((await calls()).some((c) => c[0] === 'read')).toBe(false);
  });

  /**
   * TypeScript as the language service would answer about the text asked (#4628): `total` and its documentation, a member
   * that needs brackets, `add(a, b)`, a type error on `bad`, a deprecation warning on the `old` of `oldThing`, a suggestion (never a
   * problem), and an error on `lateLine` until `Done` is typed after it. `window.__intelDown` makes the checks unavailable.
   */
  const INTEL = `window.__intel = (q) => {
    const text = q.text;
    const ok = (answer) => ({ ok: true, answer: { kind: q.kind, ...answer } });
    const before = text.slice(0, q.offset);
    if (q.kind === 'diagnostics') {
      if (window.__intelDown) return { ok: false, reason: 'unavailable', message: 'Code intelligence could not answer in time.' };
      const d = [{ span: { start: 0, length: 6 }, message: 'Could be shorter.', severity: 'suggestion', code: 80001 }];
      const bad = text.indexOf('bad: number');
      if (bad >= 0) d.push({ span: { start: bad, length: 3 }, message: "Type 'string' is not assignable to type 'number'.", severity: 'error', code: 2322 });
      const old = text.indexOf('oldThing');
      if (old >= 0) d.push({ span: { start: old, length: 3 }, message: "'oldThing' is deprecated.", severity: 'warning', code: 6385 });
      const late = text.indexOf('lateLine');
      if (late >= 0 && !text.includes('lateLineDone')) d.push({ span: { start: late, length: 8 }, message: 'Too late.', severity: 'error', code: 1 });
      return ok({ diagnostics: d });
    }
    if (q.kind === 'completions') {
      if (before.endsWith('obj.')) return ok({ completions: { entries: [{ name: 'a-b', kind: 'property', sortText: '11', insertText: '["a-b"]', replacement: { start: q.offset - 1, length: 1 } }] } });
      return ok({ completions: { entries: [{ name: 'total', kind: 'const', sortText: '11' }, { name: 'toString', kind: 'method', sortText: '15', kindModifiers: 'deprecated', source: 'lib' }] } });
    }
    if (q.kind === 'completionDetails') return ok({ details: q.entry.name === 'total' ? { display: 'const total: 1', documentation: 'The total so far.' } : null });
    if (q.kind === 'hover') {
      const at = text.indexOf('total');
      return ok({ hover: q.offset >= at && q.offset < at + 5 ? { display: 'const total: 1', documentation: 'The total so far.', span: { start: at, length: 5 }, kind: 'const' } : null });
    }
    const open = before.lastIndexOf('add(');
    if (open < 0 || before.slice(open).includes(')')) return ok({ signature: null });
    const args = before.slice(open + 4);
    return ok({ signature: { selectedItem: 0, argumentIndex: args.split(',').length - 1, span: { start: open + 4, length: args.length }, items: [{ label: 'add(a: number, b: number): ' + (args.includes('2') ? 'three' : 'number'), isVariadic: false, documentation: 'Adds two numbers.', parameters: [{ label: 'a: number', labelSpan: { start: 4, length: 9 } }, { label: 'b: number', labelSpan: { start: 15, length: 9 }, documentation: 'The second number.' }] }] } });
  };`;

  /** Where the second letter of the first `word` in the editor is on screen, and the top of that line of text. */
  const wordBox = async (word: string) =>
    (await page.evaluate(`(() => {
      const walker = document.createTreeWalker(document.querySelector('.cm-content'), NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode()); ) {
        const i = node.data.indexOf(${JSON.stringify(word)});
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(node, i + 1);
        range.setEnd(node, i + 2);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2, top: box.top };
      }
      return null;
    })()`)) as { x: number; y: number; top: number };

  it('completes the site’s variables, the classes and the project’s paths in a component’s code (#4629)', async () => {
    await open({
      files: {
        'src/lib/math.ts': { text: 'export const total = 1;\n', hash: 'h-math' },
        'src/lib/site.css': { text: '.promo { color: red }\n', hash: 'h-site' },
        'src/lib/Card.svelte': { text: '<div class="card"></div>\n<script>\n</script>\n<style>\n.card {}\n</style>\n', hash: 'h-card' }
      },
      packages: ['zod', '@scope/pkg']
    });
    await openFile('Card.svelte');
    const list = page.locator('.cm-tooltip-autocomplete');
    const options = () => list.locator('li[role="option"]');
    const labels = async () => (await list.locator('.cm-completionLabel').allTextContents()) as string[];
    const lines = async () => (await page.locator('.cm-line').allTextContents()).map((l) => l.replace(/\u200b/g, ''));
    // The entry with exactly this name, picked with the pointer once the list has been on screen a moment.
    const accept = async (name: string) => {
      const entry = options().filter({
        has: page.locator('.cm-completionLabel', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`) })
      });
      await entry.first().waitFor();
      await page.waitForTimeout(150);
      await entry.first().click();
      await list.waitFor({ state: 'detached' });
    };
    const lineEnd = async (n: number) => {
      await page.locator('.cm-line').nth(n).click();
      await page.keyboard.press('End');
    };

    // In the style: the theme's tokens inside var(), with the value each comes to and where it is declared.
    await lineEnd(4);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type(' gap: var(--so-sp');
    await options().filter({ hasText: '--so-space-section' }).waitFor({ timeout: 15000 });
    expect(await options().filter({ hasText: '--so-space-section' }).locator('.cm-completionDetail').textContent()).toBe('4rem');
    expect(await list.locator('completion-section').allTextContents()).toContain('Theme token');
    await accept('--so-space-section');
    expect((await lines())[4]).toBe('.card { gap: var(--so-space-section}');

    // In the script: #lib files, TypeScript named as the JavaScript it becomes, and the declared packages.
    await lineEnd(1);
    await page.keyboard.type("\nimport { total } from '");
    await options().first().waitFor({ timeout: 15000 });
    expect(await labels()).toEqual(expect.arrayContaining(['./math.js', '#lib/math.js', 'zod', '@scope/pkg']));
    expect(await labels()).not.toContain('./Card.svelte');
    await page.keyboard.type('#lib/m');
    await accept('#lib/math.js');
    expect((await lines())[2].trim()).toBe("import { total } from '#lib/math.js");
    // Nothing for an address elsewhere.
    await page.keyboard.press('End');
    await page.keyboard.type("\nimport x from 'https://cdn.example.com/");
    await page.waitForTimeout(300);
    expect(await list.count()).toBe(0);

    // In the markup: the component's own classes first, then the site's stylesheets'.
    await lineEnd(0);
    // Svelte closes the tag as `>` is typed; the caret goes back between the quotes.
    await page.keyboard.type('<p class="">');
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+Space');
    await options().first().waitFor({ timeout: 15000 });
    const got = await labels();
    expect(got[0]).toBe('card');
    expect(got).toContain('promo');
    expect(await list.locator('completion-section').allTextContents()).toEqual(['This component', 'Site stylesheets']);
    await page.keyboard.type('pr');
    await accept('promo');
    expect((await lines())[0]).toMatch(/^<div class="card"><\/div><p class="promo">/);
  });

  it('completes, explains and checks the project’s TypeScript as it is typed, never waiting on it (#4628)', async () => {
    await open({
      files: {
        'src/lib/math.ts': { text: 'export const total = 1;\n', hash: 'h-math' },
        'src/lib/Card.svelte': { text: '<p>card</p>\n', hash: 'h-card' }
      }
    });
    await page.evaluate(INTEL);
    const asked = async (kind: string) => (await calls()).filter((c) => c[0] === 'intel' && c[1] === kind);
    const lines = async () => (await page.locator('.cm-line').allTextContents()).map((l) => l.replace(/​/g, ''));
    const leaving = () => page.locator('.code-status-hint.active').count();
    // Enter accepts an entry only once the list has been on screen a moment (CodeMirror's interaction delay).
    const accept = async () => {
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
    };
    const details = async () => (await asked('completionDetails')).map((c) => c[4]);
    // What the editor says to a screen reader, as it says it (CodeMirror clears its live region soon after).
    await page.evaluate(`(() => {
      window.__said = [];
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes)
            // Each announcement is an element of its own; the space CodeMirror clears the region with is not one.
            if (n.nodeType === 1 && n.parentElement?.classList.contains('cm-announced')) window.__said.push(n.textContent);
      }).observe(document.body, { childList: true, subtree: true });
    })()`);
    const said = (test: string) => page.waitForFunction(`window.__said.some((t) => ${test})`, undefined, { timeout: 15000 });
    await openFile('math.ts');
    // Checked by TypeScript: nothing wrong, and a suggestion is not a problem.
    await page.locator('.code-status', { hasText: 'No problems' }).waitFor({ timeout: 15000 });
    expect((await asked('diagnostics'))[0]).toEqual(['intel', 'diagnostics', 'src/lib/math.ts', 'w1']);
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');

    // Completions say what each entry is, and the one picked has its signature and documentation beside the list.
    await page.keyboard.type('tot');
    const list = page.locator('.cm-tooltip-autocomplete');
    await list.waitFor();
    expect(await list.locator('li').first().textContent()).toBe('totalconst');
    expect(await list.textContent()).toContain('method, deprecated');
    await page.locator('.cm-completionInfo', { hasText: 'The total so far.' }).waitFor();
    expect(await page.locator('.cm-completionInfo').textContent()).toContain('const total: 1');
    // Asked for only for the entry picked, by the name and source the list gave it.
    expect((await details()).length).toBeGreaterThan(0);
    expect((await details()).every((e) => JSON.stringify(e) === JSON.stringify({ name: 'total' }))).toBe(true);
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(`window.__calls.some((c) => c[1] === 'completionDetails' && c[4].name === 'toString')`);
    expect((await details()).at(-1)).toEqual({ name: 'toString', source: 'lib' });
    await page.keyboard.press('ArrowUp');
    // Escape closes the list, and is spent on that, not on the way out of the editor: Tab still indents after it.
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    expect(await leaving()).toBe(0);
    await page.keyboard.press('Tab');
    expect((await lines()).at(-1)).toMatch(/^\s+tot$/);
    expect(await page.evaluate(`!!document.activeElement?.closest('.cm-editor')`)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect((await lines()).at(-1)).toBe('tot');
    // A list being asked for again (shown dimmed meanwhile) is closed by Escape just the same.
    await page.keyboard.type('a');
    await list.waitFor();
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'completions'`);
    await page.keyboard.type('.');
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.locator('.cm-tooltip-autocomplete-disabled').waitFor();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    expect(await leaving()).toBe(0);
    await page.evaluate('window.__holdIntel = null; window.__releaseIntel()');
    await page.keyboard.press('Backspace');
    // Asked for from the keyboard, then picked with Enter.
    await page.keyboard.press('Control+Space');
    await list.waitFor();
    await accept();
    await list.waitFor({ state: 'detached' });
    expect((await lines()).at(-1)).toBe('total');
    // A member TypeScript writes differently: the `.` it replaces goes too.
    await page.keyboard.press('Enter');
    await page.keyboard.type('obj.');
    await list.locator('li', { hasText: 'a-b' }).waitFor();
    await accept();
    await list.waitFor({ state: 'detached' });
    expect((await lines()).at(-1)).toBe('obj["a-b"]');

    // Signature help from `(`, the parameter being written picked out, moving on with `,`.
    await page.keyboard.press('Enter');
    await page.keyboard.type('add(');
    const sig = page.locator('.cm-intel-signature');
    await sig.locator('.cm-intel-param', { hasText: 'a: number' }).waitFor();
    expect(await sig.textContent()).toContain('Adds two numbers.');
    await said(`t === 'add(a: number, b: number): number. Parameter 1 of 2: a: number.'`);
    await page.keyboard.type('1,');
    await sig.locator('.cm-intel-param', { hasText: 'b: number' }).waitFor();
    expect(await sig.textContent()).toContain('The second number.');
    await said(`t === 'Parameter 2 of 2: b: number.'`);
    // Escape puts it away, spent on that; the next comma brings it back, and closing the call puts it away again.
    await page.keyboard.press('Escape');
    await sig.waitFor({ state: 'detached' });
    expect(await leaving()).toBe(0);
    await page.keyboard.press('Backspace');
    await page.keyboard.type(',');
    await sig.locator('.cm-intel-param', { hasText: 'b: number' }).waitFor();
    // The same call, its line changing as it is written (a generic one's types filled in): nothing more is said.
    await page.evaluate('window.__said = []');
    await page.keyboard.type(' 2');
    await sig.filter({ hasText: 'three' }).waitFor();
    expect(await page.evaluate('window.__said')).toEqual([]);
    await page.keyboard.type(')');
    await sig.waitFor({ state: 'detached' });
    expect((await lines()).at(-1)).toBe('add(1, 2)');
    // Asked for from the keyboard inside a call.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+Shift+Space');
    await sig.locator('.cm-intel-param', { hasText: 'b: number' }).waitFor();
    // Asked for again while it shows: said again in full.
    await page.evaluate('window.__said = []');
    await page.keyboard.press('Control+Shift+Space');
    await said(`t === 'add(a: number, b: number): number. Parameter 2 of 2: b: number.'`);
    await page.keyboard.press('Escape');
    await sig.waitFor({ state: 'detached' });
    await page.keyboard.press('End');
    // The caret moved off to another call before the first answer came: no help opens there.
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'signature'`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('add(');
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(300);
    await page.evaluate('window.__holdIntel = null; window.__releaseIntel()');
    await page.waitForTimeout(400);
    expect(await sig.count()).toBe(0);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    expect((await lines()).at(-1)).toBe('add(1, 2)');
    // Into another call while help shows: that call is read out in full, as the first was.
    const full = `t === 'add(a: number, b: number): number. Parameter 1 of 2: a: number.'`;
    await page.keyboard.press('Enter');
    await page.keyboard.type('add(');
    await said(full);
    await page.evaluate('window.__said = []');
    await page.keyboard.type('add(');
    await said(full);
    await page.keyboard.press('Escape');
    await sig.waitFor({ state: 'detached' });
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    expect((await lines()).at(-1)).toBe('add(1, 2)');

    // Hover: the type and documentation of `total`, above it.
    const at = await wordBox('total');
    await page.mouse.move(at.x, at.y);
    const tip = page.locator('.cm-intel-hover');
    await tip.waitFor();
    expect(await tip.textContent()).toBe('const total: 1The total so far.');
    // Placed (CodeMirror holds a tooltip off screen until it has measured it), and above the word.
    await page.waitForFunction(
      `(() => { const r = document.querySelector('.cm-intel-hover').getBoundingClientRect(); return r.top >= 0 && r.bottom <= ${at.top + 1}; })()`
    );
    // Escape puts it away, spent on that, and it stays away while the pointer rests there.
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'detached' });
    await page.waitForTimeout(800);
    expect(await tip.count()).toBe(0);
    expect(await leaving()).toBe(0);
    // An edit puts it away too.
    await page.mouse.move(at.x + 1, at.y);
    await tip.waitFor();
    await page.keyboard.type(';');
    await tip.waitFor({ state: 'detached' });
    // A hover still on its way opens neither after an edit (CodeMirror asks again for it then) nor once the pointer has
    // left the editor.
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'hover'`);
    await page.mouse.move(at.x, at.y);
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.keyboard.type(' ');
    await page.waitForTimeout(300);
    await page.evaluate('window.__releaseIntel()');
    await page.waitForTimeout(500);
    expect(await tip.count()).toBe(0);
    await page.keyboard.press('Backspace');
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.mouse.move(2, 2);
    await page.evaluate('window.__holdIntel = null; window.__releaseIntel()');
    await page.waitForTimeout(500);
    expect(await tip.count()).toBe(0);
    // The same from the keyboard: F1 shows and says the type at the caret, and Escape puts it away.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Home' : 'Control+Home');
    for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('F1');
    await tip.waitFor();
    expect(await tip.textContent()).toBe('const total: 1The total so far.');
    await said(`t === 'const total: 1. The total so far.'`);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'detached' });
    expect(await leaving()).toBe(0);
    // An answer still on its way when Escape is pressed opens nothing.
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'hover'`);
    await page.keyboard.press('F1');
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.keyboard.press('Escape');
    await page.evaluate('window.__holdIntel = null; window.__releaseIntel()');
    await page.waitForTimeout(400);
    expect(await tip.count()).toBe(0);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');

    // A type error and a warning, each marked over exactly what it is about, counted, and walked with F8 and Shift+F8.
    await page.keyboard.press('Enter');
    await page.keyboard.type("const bad: number = 'x';");
    await page.keyboard.press('Enter');
    await page.keyboard.type('oldThing;');
    const counted = page.locator('.code-status-count', { hasText: '1 error, 1 warning' });
    await counted.waitFor({ timeout: 15000 });
    expect(await page.locator('.cm-lintRange-error').allTextContents()).toEqual(['bad']);
    expect(await page.locator('.cm-lintRange-warning').allTextContents()).toEqual(['old']);
    const badLine = (await lines()).findIndex((l) => l.startsWith('const bad')) + 1;
    const pos = page.locator('.code-status-pos');
    await page.keyboard.press('F8');
    await pos.filter({ hasText: `Ln ${badLine}, Col 7` }).waitFor();
    await page.keyboard.press('F8');
    await pos.filter({ hasText: `Ln ${badLine + 1}, Col 1` }).waitFor();
    await page.keyboard.press('Shift+F8');
    await pos.filter({ hasText: `Ln ${badLine}, Col 7` }).waitFor();

    // A check that answers late, after more typing, changes nothing: the newer check's answer stands.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'diagnostics' && q.text.includes('lateLine')`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('lateLine');
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.evaluate('window.__holdIntel = null');
    // Typing goes on while the check is held.
    await page.keyboard.type('Done');
    expect((await lines()).at(-1)).toBe('lateLineDone');
    await counted.waitFor({ timeout: 15000 });
    await page.evaluate('window.__releaseIntel()');
    await page.waitForTimeout(400);
    expect(await page.locator('.code-status-count').textContent()).toBe('1 error, 1 warning');
    expect(await page.locator('.cm-lintRange-error').allTextContents()).toEqual(['bad']);

    // Completions held up (a worker starting) never hold up typing.
    await page.evaluate(`window.__holdIntel = (q) => q.kind === 'completions'`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('tot');
    await page.waitForFunction('window.__held.length > 0', undefined, { timeout: 15000 });
    await page.keyboard.type('alSum');
    expect((await lines()).at(-1)).toBe('totalSum');
    await page.evaluate('window.__holdIntel = null; window.__releaseIntel()');

    // Unavailable: the strip says so, with no marks left from before; the next edit asks again.
    await page.evaluate('window.__intelDown = true');
    await page.keyboard.type(';');
    await page.locator('.code-status', { hasText: 'Type checks unavailable' }).waitFor({ timeout: 15000 });
    expect(await page.locator('.cm-lintRange-error').count()).toBe(0);
    expect(await page.locator('.cm-lintRange-warning').count()).toBe(0);
    await page.evaluate('window.__intelDown = false');
    await page.keyboard.press('Backspace');
    await counted.waitFor({ timeout: 15000 });

    // The project's Svelte files ask TypeScript nothing. (The text put back as it was saved, so nothing asks first.)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('export const total = 1;\n');
    await page.locator('.code-chip.unsaved').waitFor({ state: 'detached' });
    await openFile('Card.svelte');
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.type('add(');
    await page.keyboard.press('Control+Space');
    await page.keyboard.press('F1');
    await page.waitForTimeout(1000);
    expect((await calls()).filter((c) => c[0] === 'intel' && c[2] === 'src/lib/Card.svelte')).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('asks TypeScript nothing about a file that cannot be edited (#4628)', async () => {
    await open({ files: { 'src/lib/math.ts': { text: 'export const total = 1;\n', hash: 'h-math' } } });
    await page.evaluate(INTEL);
    await openFile('math.ts');
    await page.locator('.code-status', { hasText: 'No problems' }).waitFor({ timeout: 15000 });
    // While it can be edited, the pointer over `total` shows its type.
    const at = await wordBox('total');
    await page.mouse.move(at.x, at.y);
    await page.locator('.cm-intel-hover').waitFor();
    await page.mouse.move(2, 2);
    await page.locator('.cm-intel-hover').waitFor({ state: 'detached' });
    await page.evaluate(`window.__readOnly('Another window has this project open.')`);
    await page.locator('.code-status', { hasText: 'Read only' }).waitFor();
    const before = (await calls()).filter((c) => c[0] === 'intel').length;
    // Locked, the same word, a completion and the type at the caret ask nothing.
    await page.mouse.move(at.x, at.y);
    await page.locator('.cm-content').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('Control+Space');
    await page.keyboard.press('F1');
    await page.waitForTimeout(1000);
    expect((await calls()).filter((c) => c[0] === 'intel').length).toBe(before);
    expect(await page.locator('.cm-intel-hover').count()).toBe(0);
  });

  it('makes a new file from the list, renames it and moves it to the Trash, without leaving the app (#1873)', async () => {
    await open({ files: {} });
    const list = page.getByRole('navigation', { name: 'Project code' });
    await list.getByRole('button', { name: 'New file' }).first().click();
    const form = page.locator('.cw-path-form');
    const path = form.getByLabel('New file');
    expect(await path.inputValue()).toBe('src/lib/');
    // The starters a project needs most, the server hook among them while it has none.
    expect(await form.getByRole('group', { name: 'Suggestions' }).textContent()).toContain('src/hooks.server.ts');
    // A path the workspace can never make is said at once, and nothing is asked of the project.
    await path.fill('src/lib/siteorigin/mine.ts');
    await path.press('Enter');
    await form.getByRole('alert').filter({ hasText: 'SiteOrigin Studio makes the files in src/lib/siteorigin/' }).waitFor();
    expect((await calls()).some((c) => c[0] === 'create')).toBe(false);
    await form.getByRole('button', { name: 'src/lib/helpers.test.ts' }).click();
    await path.press('Enter');
    // Made, listed and open.
    await page.locator('.code-title-name', { hasText: 'helpers.test.ts' }).waitFor();
    await list.getByRole('group', { name: 'src/lib/' }).getByText('helpers.test.ts').waitFor();
    expect(await form.count()).toBe(0);
    expect(await page.locator('.cm-content').textContent()).toContain("from 'vitest'");
    // A name already taken is said in the form, which stays to fix it.
    await list.getByRole('button', { name: 'New file' }).first().click();
    await path.fill('src/lib/helpers.test.ts');
    await path.press('Enter');
    await form.getByRole('alert').filter({ hasText: 'is already in the project' }).waitFor();
    await path.press('Escape');
    expect(await form.count()).toBe(0);
    expect(await page.locator('.modal').count()).toBe(1);
    // Rename, Delete and a new file wait for unsaved edits to be saved or reverted.
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    expect(await page.getByRole('button', { name: 'Rename', exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Delete', exact: true }).isDisabled()).toBe(true);
    await list.getByRole('button', { name: 'New file' }).first().click();
    await path.fill('src/hooks.server.ts');
    await path.press('Enter');
    await form.getByRole('alert').filter({ hasText: 'Save or revert your changes to the open file first.' }).waitFor();
    expect((await calls()).filter((c) => c[0] === 'create')).toHaveLength(2);
    await form.getByRole('button', { name: 'Cancel' }).click();
    await save(page);
    await page.getByText('Saved to the file.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const to = page.getByLabel('Rename to');
    expect(await to.inputValue()).toBe('src/lib/helpers.test.ts');
    // A name already taken is said in the form, which stays to fix it.
    await page.evaluate(`window.__files['src/lib/taken.ts'] = { text: '', hash: 'h-taken' }`);
    await to.fill('src/lib/taken.ts');
    await to.press('Enter');
    await page.locator('.cw-path-form').getByRole('alert').filter({ hasText: 'src/lib/taken.ts is already in the project' }).waitFor();
    await to.fill('src/lib/format/date.test.ts');
    await to.press('Enter');
    await page.locator('.code-title-name', { hasText: 'date.test.ts' }).waitFor();
    await list.getByRole('group', { name: 'src/lib/format/' }).getByText('date.test.ts').waitFor();
    expect((await calls()).filter((c) => c[0] === 'rename')).toEqual([
      ['rename', 'src/lib/helpers.test.ts', 'src/lib/taken.ts', 'saved-1'],
      ['rename', 'src/lib/helpers.test.ts', 'src/lib/format/date.test.ts', 'saved-1']
    ]);
    // Deleted only once confirmed, with the hash it was read with.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Delete this file?' }));
    await ask.getByRole('button', { name: 'Keep the file' }).click();
    expect((await calls()).some((c) => c[0] === 'delete')).toBe(false);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await ask.getByRole('button', { name: moveToTrash }).click();
    await page.getByText('Nothing is open yet.').waitFor();
    expect((await calls()).filter((c) => c[0] === 'delete')).toEqual([['delete', 'src/lib/format/date.test.ts', 'saved-1']]);
    await list.getByRole('group', { name: 'src/lib/format/' }).waitFor({ state: 'detached' });
    await list.getByRole('group', { name: 'src/lib/' }).getByText('taken.ts').waitFor();
  });

  it('reads the note on a project with no code of its own as one paragraph, not columns', async () => {
    await open({ files: {}, styles: true });
    const note = page.locator('.cw-files-note', { hasText: 'No code of the project' });
    await note.waitFor();
    const lib = (await note.locator('code').nth(0).boundingBox())!;
    const routes = (await note.locator('code').nth(1).boundingBox())!;
    // Flowed as text, the second folder comes lines after the first; laid out as flex items, side by side on one row.
    expect(routes.y).toBeGreaterThan(lib.y + 4);
  });

  it('asks before leaving unsaved edits, and keeps them when asked to', async () => {
    await open();
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    await page.locator('.cw-file', { hasText: '+server.js' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Discard your changes?' }));
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    expect(await page.locator('.code-title-name').textContent()).toBe('util.js');
    expect(await page.locator('.cm-content').textContent()).toContain('// mine');
    await page.locator('.cw-file', { hasText: '+server.js' }).click();
    await ask.getByRole('button', { name: 'Discard changes' }).click();
    await page.locator('.code-title-name', { hasText: '+server.js' }).waitFor();
  });

  it('still asks before leaving edits made before the project became read-only, and offers no change to the file then (#1873)', async () => {
    await open();
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    await page.evaluate(`window.__readOnly('Another window has this project open.')`);
    await page.locator('.code-foot-note', { hasText: 'Another window has this project open.' }).waitFor();
    expect(await page.getByRole('button', { name: 'Rename', exact: true }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Delete', exact: true }).count()).toBe(0);
    await page.locator('.cw-file', { hasText: '+server.js' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Discard your changes?' }));
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    expect(await page.locator('.code-title-name').textContent()).toBe('util.js');
    expect(await page.locator('.cm-content').textContent()).toContain('// mine');
    // Saved meanwhile by the other window, and kept over by the edits: still asked about before they go.
    await page.evaluate(`window.__files['src/lib/util.js'] = { text: 'export const theirs = true;\\n', hash: 'h-theirs' }`);
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await page
      .getByRole('alert')
      .filter({ hasText: 'This file changed on disk since you started editing it.' })
      .getByRole('button', { name: 'Keep my edits' })
      .click();
    await page.locator('.cw-file', { hasText: '+server.js' }).click();
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    expect(await page.locator('.cm-content').textContent()).toContain('// mine');
  });

  it('offers the newer version when the file changed on disk, with Undo back to the edits', async () => {
    await open();
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    // Saved by another editor meanwhile.
    await page.evaluate(`window.__files['src/lib/util.js'] = { text: 'export const theirs = true;\\n', hash: 'h-theirs' }`);
    await save(page);
    const notice = page.getByRole('alert').filter({ hasText: 'This file changed on disk since you started editing it.' });
    await notice.waitFor();
    expect(await page.locator('button.code-save').isDisabled()).toBe(true);
    await notice.getByRole('button', { name: 'Use the newer version' }).click();
    await page.waitForFunction(`document.querySelector('.cm-content').textContent.includes('theirs')`);
    // Nothing was written over the newer version.
    expect((await calls()).filter((c) => c[0] === 'save')).toHaveLength(1);
    expect(await page.evaluate(`window.__files['src/lib/util.js'].text`)).toBe('export const theirs = true;\n');
  });

  it('keeps edits over a newer version on disk when asked: Revert then shows that version, and Save replaces only it', async () => {
    await open();
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    await page.evaluate(`window.__files['src/lib/util.js'] = { text: 'export const theirs = true;\\n', hash: 'h-theirs' }`);
    await save(page);
    const notice = page.getByRole('alert').filter({ hasText: 'This file changed on disk since you started editing it.' });
    await notice.getByRole('button', { name: 'Keep my edits' }).click();
    // The choice made, focus is back in the code.
    await page.waitForFunction(`document.activeElement?.classList.contains('cm-content')`);
    await save(page);
    await page.getByText('Saved to the file.', { exact: true }).waitFor();
    // Saved over the newer version it was shown, never over the one first read.
    expect((await calls()).filter((c) => c[0] === 'save').map((c) => c[3])).toEqual(['h-util', 'h-theirs']);
    // Another round: kept again, then reverted, shows what is on disk, with nothing left to save.
    await page.locator('.cm-content').click();
    await page.keyboard.type('// again ');
    await page.evaluate(`window.__files['src/lib/util.js'] = { text: 'export const third = 3;\\n', hash: 'h-third' }`);
    await save(page);
    await notice.getByRole('button', { name: 'Keep my edits' }).click();
    await page.getByRole('button', { name: 'Revert' }).click();
    await page.getByRole('button', { name: 'Revert changes' }).click();
    await page.waitForFunction(`document.querySelector('.cm-content').textContent.includes('third')`);
    expect(await page.locator('button.code-save').isDisabled()).toBe(true);
  });

  it('brings the edits back with Undo after taking the newer version', async () => {
    await open();
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.type('// mine ');
    await page.evaluate(`window.__files['src/lib/util.js'] = { text: 'export const theirs = true;\\n', hash: 'h-theirs' }`);
    await save(page);
    await page.getByRole('button', { name: 'Use the newer version' }).click();
    await page.waitForFunction(`document.querySelector('.cm-content').textContent.includes('theirs')`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(`document.querySelector('.cm-content').textContent.includes('// mine')`);
    await page.locator('.code-chip.unsaved').waitFor();
  });

  it('keeps the dialog, its preview and its checks as files are opened', async () => {
    await open();
    await page.getByRole('button', { name: 'Checks' }).click();
    await page.getByRole('tab', { name: 'Tests' }).click();
    await page.locator('.cw-file', { hasText: 'Greeting' }).click();
    await page.locator('.code-title-name', { hasText: 'Greeting' }).waitFor();
    await openFile('util.js');
    await page.evaluate(`document.querySelector('.cw-preview iframe').dataset.kept = 'yes'`);
    await openFile('+server.js');
    expect(await page.getByRole('tab', { name: 'Tests' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('.cw-preview iframe').getAttribute('data-kept')).toBe('yes');
  });

  it('tests the endpoint open, and sets the variables it reads, beside its code (#3056)', async () => {
    const files = {
      'src/lib/util.js': { text: 'export const a = 1;\n', hash: 'h-util' },
      'src/routes/api/hello/+server.js': { text: 'export function GET() {}\n', hash: 'h-server' },
      'src/routes/api/(forms)/book/+server.ts': { text: 'export async function POST() {}\n', hash: 'h-book' }
    };
    await open({ files, styles: true });
    // A file that is not an endpoint keeps the page preview alone.
    await openFile('util.js');
    expect(await page.getByRole('tablist', { name: 'Endpoint tools' }).count()).toBe(0);
    await page.evaluate(`document.querySelector('.cw-preview iframe').dataset.kept = 'yes'`);
    await openFile('+server.js');
    const tools = page.getByRole('tablist', { name: 'Endpoint tools' });
    expect(await tools.getByRole('tab', { name: 'Request' }).getAttribute('aria-selected')).toBe('true');
    const pane = page.locator('.cw-preview');
    const address = pane.getByRole('textbox', { name: 'Address and query' });
    expect(await address.inputValue()).toBe('/api/hello');
    expect(await pane.getByRole('combobox', { name: 'Method' }).inputValue()).toBe('GET');
    // The page preview is a tab of its own now, its frame kept, not loaded again.
    expect(await pane.locator('iframe').isVisible()).toBe(false);
    expect(await pane.locator('iframe').getAttribute('data-kept')).toBe('yes');
    await address.fill('/api/hello?name=Ada');
    await pane.getByRole('button', { name: 'Send' }).click();
    await pane.locator('.ep-code', { hasText: '201 Created' }).waitFor();
    // JSON laid out to read.
    expect(await pane.getByLabel('Response body').textContent()).toBe('{\n  "hello": "world"\n}');
    expect((await calls()).filter((c) => c[0] === 'send')).toEqual([
      ['send', { method: 'GET', path: '/api/hello?name=Ada', headers: [['content-type', 'application/json']] }, 'w1']
    ]);

    // Another endpoint (in a group, left out of its address): the tester moves to it and the method it answers; nothing
    // was under way, so nothing is called off.
    await openFile('+server.ts');
    await expect.poll(() => address.inputValue()).toBe('/api/book');
    await expect.poll(() => pane.getByRole('combobox', { name: 'Method' }).inputValue()).toBe('POST');
    expect((await calls()).some((c) => c[0] === 'stop')).toBe(false);
    // Back again: what was typed for it is still there.
    await openFile('+server.js');
    await expect.poll(() => address.inputValue()).toBe('/api/hello?name=Ada');
    // Its handlers follow the code as saved: GET made POST, the method follows.
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.type('export function POST() {}');
    await save(page);
    await page.getByText('Saved to the file.', { exact: true }).waitFor();
    await expect.poll(() => pane.getByRole('combobox', { name: 'Method' }).inputValue()).toBe('POST');
    // Changed on disk by another editor while edited here: the tester follows the code on disk, which the preview runs.
    await page.locator('.cm-content').click();
    await page.keyboard.type(' // mine');
    await page.evaluate(
      `window.__files['src/routes/api/hello/+server.js'] = { text: 'export function PUT() {}\\n', hash: 'h-theirs' }; window.dispatchEvent(new Event('focus'))`
    );
    await page.getByRole('alert').filter({ hasText: 'This file changed on disk since you started editing it.' }).waitFor();
    await expect.poll(() => pane.getByRole('combobox', { name: 'Method' }).inputValue()).toBe('PUT');
    await page.getByRole('button', { name: 'Use the newer version' }).click();
    await page.locator('.code-chip.unsaved').waitFor({ state: 'detached' });
    // A save loads the page preview again (its frame new), as for any file: marked again to see the tabs keep it.
    await pane.locator('iframe').waitFor({ state: 'attached' });
    await page.evaluate(`document.querySelector('.cw-preview iframe').dataset.kept = 'yes'`);

    // The variables: names and whether each has a value here, a value typed but never shown.
    await tools.getByRole('tab', { name: 'Variables' }).click();
    const vars = pane.getByRole('list', { name: 'Private environment variables' });
    const state = () => vars.locator('.ep-var', { hasText: 'SEARCH_API_KEY' }).locator('.ep-var-state').textContent();
    expect(await state()).toBe('Not set on this computer');
    await vars.getByRole('button', { name: 'Set value' }).click();
    // Its whole label: Clear's, "Clear value of SEARCH_API_KEY", holds it too.
    const value = pane.getByLabel('Value of SEARCH_API_KEY', { exact: true });
    expect(await value.getAttribute('type')).toBe('password');
    await value.fill('sk-secret');
    await pane.getByRole('button', { name: 'Save value' }).click();
    await expect.poll(state).toBe('Set on this computer');
    // The value is gone from the screen once saved: the form closes, and opens again empty.
    expect(await value.count()).toBe(0);
    expect(await page.evaluate(`[...document.querySelectorAll('.cw-preview input')].some((i) => i.value === 'sk-secret')`)).toBe(false);
    await vars.getByRole('button', { name: 'Change value' }).click();
    expect(await value.inputValue()).toBe('');
    await vars.getByRole('button', { name: 'Cancel' }).click();
    await vars.getByRole('button', { name: 'Clear value' }).click();
    await expect.poll(state).toBe('Not set on this computer');
    // Every other copy of the variables (Site settings, behind the workspace) is told to read them again.
    await page.evaluate(`window.__envChanged = 0; window.addEventListener('siteorigin:endpoint-env-changed', () => window.__envChanged++)`);
    await pane.getByLabel('Variable name').fill('MAIL_TOKEN');
    await pane.getByRole('button', { name: 'Add variable' }).click();
    await vars.getByText('MAIL_TOKEN').waitFor();
    expect(await page.evaluate('window.__envChanged')).toBe(1);
    expect((await calls()).filter((c) => c[0] === 'env')).toEqual([
      ['env', { name: 'SEARCH_API_KEY', value: 'sk-secret' }, 'w1'],
      ['env', { name: 'SEARCH_API_KEY', value: null }, 'w1'],
      ['env', { name: 'MAIL_TOKEN', declare: true }, 'w1']
    ]);
    // Publish to web is named, not a way out of the workspace and its unsaved work.
    expect(await pane.getByTestId('ep-env-publish').count()).toBe(0);
    // The tools fit the pane: nothing reaches past its sides.
    const box = (await pane.boundingBox())!;
    for (const el of await pane.locator('.cw-side-panel:not([hidden]) .ep-var, .cw-side-tabs').all()) {
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }

    // The page tab shows the same frame.
    await tools.getByRole('tab', { name: 'Page' }).click();
    await pane.locator('iframe').waitFor({ state: 'visible' });
    expect(await pane.locator('iframe').getAttribute('data-kept')).toBe('yes');
    // A variable declared meanwhile elsewhere (the assistant) is there on coming back to the variables.
    await page.evaluate(`window.__vars = [...window.__vars, { name: 'DECLARED_ELSEWHERE', declared: true, local: false }]`);
    await tools.getByRole('tab', { name: 'Variables' }).click();
    await vars.getByText('DECLARED_ELSEWHERE').waitFor();
    // Read only (another window took the project over): the variables can no longer be changed.
    await page.evaluate(`window.__readOnly('Another window has this project open.')`);
    await expect.poll(() => pane.getByRole('button', { name: 'Add variable' }).count()).toBe(0);
    expect(await vars.getByRole('button', { name: 'Set value' }).count()).toBe(0);
  });

  it('calls off only its own request still under way when the endpoint or the workspace goes (#3056)', async () => {
    await open();
    await openFile('+server.js');
    const pane = page.locator('.cw-preview');
    await page.evaluate('window.__holdSend = true');
    await pane.getByRole('button', { name: 'Send' }).click();
    await pane.getByRole('button', { name: 'Stop' }).waitFor();
    // Another file opened: the endpoint's tools go, and its request with them.
    await openFile('util.js');
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'stop').length).toBe(1);
    // By the id it was sent with, so a request another tester sent is never the one stopped.
    const [sentId] = (await page.evaluate('window.__sentIds')) as string[];
    expect(sentId).toBeTruthy();
    expect((await calls()).find((c) => c[0] === 'stop')).toEqual(['stop', sentId]);
    await page.evaluate('window.__releaseSend()');
    await openFile('+server.js');
    await pane.getByRole('button', { name: 'Send' }).waitFor();
    expect(await pane.locator('.ep-answer').count()).toBe(0);
    await openFile('util.js');
    await page.waitForTimeout(200);
    expect((await calls()).filter((c) => c[0] === 'stop').length).toBe(1);
  });

  it('calls off its request still under way when another endpoint is opened, and drops its answer (#3056)', async () => {
    await open({
      files: {
        'src/routes/api/hello/+server.js': { text: 'export function GET() {}\n', hash: 'h-hello' },
        'src/routes/api/book/+server.ts': { text: 'export function POST() {}\n', hash: 'h-book' }
      }
    });
    await openFile('+server.js');
    const pane = page.locator('.cw-preview');
    await page.evaluate('window.__holdSend = true');
    await pane.getByRole('button', { name: 'Send' }).click();
    await pane.getByRole('button', { name: 'Stop' }).waitFor();
    await openFile('+server.ts');
    await expect.poll(() => pane.getByRole('textbox', { name: 'Address and query' }).inputValue()).toBe('/api/book');
    const [sentId] = (await page.evaluate('window.__sentIds')) as string[];
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'stop')).toEqual([['stop', sentId]]);
    // The answer to the request left behind never shows for this one.
    await page.evaluate('window.__releaseSend()');
    await page.waitForTimeout(200);
    expect(await pane.locator('.ep-answer').count()).toBe(0);
    await pane.getByRole('button', { name: 'Send' }).waitFor();
    // Stop drops a late answer too, and says it was stopped.
    await page.evaluate('window.__holdSend = true');
    await pane.getByRole('button', { name: 'Send' }).click();
    await pane.getByRole('button', { name: 'Stop' }).click();
    await page.evaluate('window.__releaseSend()');
    await pane.getByText('The request was stopped.').waitFor();
    await page.waitForTimeout(200);
    expect(await pane.locator('.ep-answer').count()).toBe(0);
    const ids = (await page.evaluate('window.__sentIds')) as string[];
    expect(new Set(ids).size).toBe(2);
  });

  it('keeps a removed component’s code on screen to copy, and asks before it goes', async () => {
    await open();
    await page.locator('.cw-file', { hasText: 'Greeting' }).click();
    await page.locator('.cm-content').waitFor();
    await page.locator('.cm-content').click();
    await page.keyboard.type('<b>draft</b>');
    await page.evaluate(`window.__remove(${json(def.id)})`);
    await page.locator('.code-title-name', { hasText: 'Component removed' }).waitFor();
    expect(await page.locator('.cm-content').textContent()).toContain('<b>draft</b>');
    // Nothing is left to save it to: the save key checks and writes nothing.
    const checked = (await calls()).filter((c) => c[0] === 'validate').length;
    await page.locator('.cm-content').click();
    await save(page);
    await page.waitForTimeout(800);
    expect((await calls()).filter((c) => c[0] === 'validate').length).toBe(checked);
    await page.locator('.cw-file', { hasText: 'util.js' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Discard the changes you were making?' }));
    await ask.getByRole('button', { name: 'Keep it open' }).click();
    expect(await page.locator('.code-title-name').textContent()).toBe('Component removed');
  });

  it('is only the component’s editor without Developer mode', async () => {
    await open({ dev: false, start: { kind: 'component', definitionId: def.id } });
    expect(await page.locator('.code-title-name').textContent()).toBe('Greeting');
    expect(await page.getByRole('navigation', { name: 'Project code' }).count()).toBe(0);
    expect(await page.getByRole('toolbar', { name: 'Code workspace' }).count()).toBe(0);
    expect(await page.locator('.cw-preview').count()).toBe(0);
    expect((await calls()).some((c) => c[0] === 'prepare')).toBe(false);
    // The conventions reference is Developer mode's (#4121).
    expect(await page.getByRole('tab', { name: 'Svelte source' }).count()).toBe(1);
    expect(await page.getByRole('tab', { name: 'Reference' }).count()).toBe(0);
  });

  it('has no Reference tab for a component that is not code', async () => {
    const project = structuredClone(state);
    project.components[def.id] = { ...project.components[def.id], kind: 'managed' };
    await open({ project, start: { kind: 'component', definitionId: def.id } });
    await page.getByRole('tab', { name: /^Svelte source/ }).waitFor();
    expect(await page.getByRole('tab', { name: 'Reference' }).count()).toBe(0);
  });

  it('explains a code component’s conventions and lists the site’s variables in its Reference tab', async () => {
    await open();
    await page.locator('.cw-file', { hasText: 'Greeting' }).click();
    await page.locator('.cm-content').waitFor();
    await page.getByRole('tab', { name: 'Reference' }).click();
    const ref = page.getByRole('tabpanel', { name: 'Reference' });
    await ref.getByRole('heading', { name: 'Slots' }).waitFor();
    for (const name of ['Properties and their defaults', 'Styleable parts', 'The root class', 'Site style variables'])
      expect(await ref.getByRole('heading', { name }).count()).toBe(1);
    expect(await ref.getByRole('list', { name: 'Text styles' }).getByText('--so-text-h2-family', { exact: true }).count()).toBe(1);
    expect(await ref.getByRole('list', { name: 'Spacing' }).getByText('--so-space-section', { exact: true }).count()).toBe(1);
    expect(await ref.getByRole('list', { name: 'Theme stylesheet' }).getByText('--so-test-rule', { exact: true }).count()).toBe(1);
    // Back to the code, still open where it was.
    await page.getByRole('tab', { name: /^Svelte source/ }).click();
    await page.locator('.cm-content').waitFor();
  });

  it('previews in a frame that never speaks for the canvas, a page or a component on its own', async () => {
    await open({ start: { kind: 'file', path: 'src/lib/util.js' } });
    const frame = page.locator('.cw-preview iframe');
    await frame.waitFor();
    expect(await frame.getAttribute('name')).toMatch(/^so-measure-/);
    expect(await frame.getAttribute('src')).toBe(PREVIEW + home.route);
    await page.locator('.cw-file', { hasText: 'Greeting' }).click();
    await page.waitForFunction(
      `document.querySelector('.cw-preview iframe')?.getAttribute('src') === ${json(`${PREVIEW}/__preview/${def.id}`)}`
    );
    expect(await calls()).toContainEqual(['prepare', def.id]);
    // Leaving the component lets go of its preview's files.
    await page.locator('.cw-file', { hasText: 'util.js' }).click();
    await page.waitForFunction(`window.__calls.some((c) => c[0] === 'release' && c[1] === ${json(`k-${def.id}`)})`);
    // What the page threw is listed with the checks.
    await page.getByRole('button', { name: 'Checks' }).click();
    await page.getByRole('tab', { name: /Preview log/ }).click();
    await page.getByText('The page threw: boom: helper threw').waitFor();
  });

  it('hands the open file and the project’s folder to the developer’s editor', async () => {
    await open();
    await openFile('util.js');
    await page.getByRole('button', { name: 'Open in editor' }).click();
    await page.getByRole('button', { name: 'Open project folder' }).click();
    await page.waitForFunction(`window.__calls.filter((c) => c[0] === 'editor').length === 2`);
    expect((await calls()).filter((c) => c[0] === 'editor')).toEqual([
      ['editor', { kind: 'file', path: 'src/lib/util.js' }, 'w1'],
      ['editor', { kind: 'project' }, 'w1']
    ]);
    expect((await calls()).filter((c) => c[0] === 'read').every((c) => c[2] === 'w1')).toBe(true);
  });

  it('runs the Svelte check and opens the file a problem is in', async () => {
    await open();
    await page.getByRole('button', { name: 'Checks' }).click();
    await page.getByRole('button', { name: 'Check Svelte files' }).click();
    await page.waitForFunction(`window.__calls.some((c) => c[0] === 'run' && c[1] === 'svelte')`);
    await page.evaluate(
      `window.__emit('project-check:update', { runId: 'r1', task: 'svelte', opening: 'w1', status: 'failed', lines: [], problems: [{ file: 'src/lib/Card.svelte', line: 1, message: 'Unexpected token' }, { file: 'src/routes/+page.svelte', line: 4, message: 'Generated' }], summary: '2 of 9 Svelte files did not compile.', startedAt: 1, endedAt: 2 })`
    );
    await page.locator('.cw-check-summary').getByText('2 of 9 Svelte files did not compile.').waitFor();
    // A generated file is named, not opened: it is the app's.
    expect(await page.locator('span.cw-problem', { hasText: 'src/routes/+page.svelte' }).count()).toBe(1);
    await page.getByRole('button', { name: /src\/lib\/Card\.svelte:1/ }).click();
    await page.locator('.code-title-name', { hasText: 'Card.svelte' }).waitFor();
  });
  const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;

  it('keeps the tab bars inside the editor’s and the checks’ panes (#1897)', async () => {
    await open({ styles: true, viewport: { width: 1440, height: 900 }, start: { kind: 'component', definitionId: def.id } });
    await page.locator('.cm-content').waitFor();
    await page.getByRole('button', { name: 'Checks' }).click();
    await page.locator('.cw-checks .tabs').waitFor();
    for (const [tabs, pane] of [
      ['.cw-editor .tabs', '.cw-editor'],
      ['.cw-checks .tabs', '.cw-checks']
    ]) {
      const t = await box(tabs);
      const p = await box(pane);
      expect(t.x).toBeGreaterThanOrEqual(p.x - 0.5);
      expect(t.x + t.width).toBeLessThanOrEqual(p.x + p.width + 0.5);
    }
    // Nor past the files and the preview beside the editor.
    const tabs = await box('.cw-editor .tabs');
    const files = await box('.cw-files');
    const preview = await box('.cw-preview');
    expect(tabs.x).toBeGreaterThanOrEqual(files.x + files.width);
    expect(tabs.x + tabs.width).toBeLessThanOrEqual(preview.x);
  });

  it('gives the status strip’s keyboard hints up before a finding’s message (#4117)', async () => {
    await open({ styles: true, viewport: { width: 1440, height: 900 }, start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(
      `window.__diagnose = (code) => code.includes('</p></p>') ? [{ severity: 'error', line: 2, column: 0, message: '\`</section>\` attempted to close an element that was not open.' }] : []`
    );
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.type('</p></p>');
    const message = page.locator('.code-status-message');
    await message.waitFor({ timeout: 15000 });
    const fits = await page.evaluate(
      `(() => { const el = document.querySelector('.code-status-message'); return el.scrollWidth <= el.clientWidth + 1; })()`
    );
    expect(fits, 'the whole message shows').toBe(true);
    // Still focused in the editor, so the hints would be drawn if they had room.
    expect(await page.locator('.code-frame.focused').count()).toBe(1);
    expect(await page.locator('.code-status-keys.save').isVisible()).toBe(false);
    // Escape arms the way out: that instruction is shown over the message, which is its own, short-lived state.
    await page.keyboard.press('Escape');
    await page.locator('.code-status-hint.active').waitFor();
    // The way out is still told to a screen reader.
    expect(await page.locator('.sr-only', { hasText: 'Escape, then Tab' }).count()).toBeGreaterThan(0);
  });

  /** Typed at the end of the component's code: an `{#if}` not closed yet, which the check calls an error. */
  const OPEN_IF = '{#if x}<b>x</b>';
  const FIXED = `${source}${OPEN_IF}{/if}`;
  const diagnoseOpenIf = `window.__diagnose = (code) => code.includes('{#if x}') && !code.includes('{/if}') ? [{ severity: 'error', line: 2, column: 0, message: 'Block was left open' }] : []; window.__fix = ${JSON.stringify({ ok: true, source: FIXED, explanation: 'Closed the if block.' })};`;
  const typeOpenIf = async () => {
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.insertText(OPEN_IF);
    await page.locator('.code-status-message').waitFor({ timeout: 15000 });
  };
  const sent = async (kind: 'fix' | 'apply' | 'validate' | 'change') => (await calls()).filter((c) => c[0] === kind);

  it('offers a local code repair with Studio One and no provider key', async () => {
    await open({ start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(diagnoseOpenIf);
    await typeOpenIf();
    await page.evaluate('window.__useEditor()');
    const fix = page.getByRole('button', { name: 'Fix with AI' });
    await expect.poll(() => fix.isEnabled({ timeout: 800 }).catch(() => false)).toBe(true);
    expect(await sent('fix')).toEqual([]);
    // A failed local restart must not hand code to the previously selected provider.
    await page.evaluate(`window.__listeners['app:editorModels'].forEach(cb => cb({models:[],active:null,sequence:2}))`);
    await expect.poll(() => fix.isDisabled()).toBe(true);
    await page.evaluate(`window.__listeners['app:editorModels'].forEach(cb => cb({models:[],active:'local-2b',sequence:3}))`);
    await expect.poll(() => fix.isEnabled()).toBe(true);
    await fix.hover();
    await page
      .getByText('Uses Studio One on this computer. You see its fix before anything is saved.', { exact: true })
      .first()
      .waitFor({ timeout: 5000 });
    await fix.click();
    await page.locator('.code-ai-fix').waitFor();
    expect(await sent('fix')).toEqual([['fix', `${source}${OPEN_IF}`, { definitionId: def.id, properties: {} }]]);
    expect(await sent('apply')).toEqual([]);
  });

  it('never sends code with errors to the AI on save, and offers the AI’s fix to look at before it is saved (#4118)', async () => {
    await open({ ai: true, start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(diagnoseOpenIf);
    await typeOpenIf();
    const saveButton = page.locator('.code-save');
    await expect.poll(() => saveButton.textContent()).toBe('Review errors');
    expect(await page.locator('body').textContent()).not.toMatch(/Fix and save|fixes and saves|repairs the errors/);
    // Cmd+S shows the errors: nothing goes to the AI and nothing is saved.
    await save(page);
    await page.locator('.code-problems', { hasText: 'Block was left open' }).waitFor();
    await page.waitForTimeout(300);
    expect(await sent('fix')).toEqual([]);
    expect(await sent('apply')).toEqual([]);
    // Fixing with the AI is its own action, marked as the AI's.
    const fix = page.getByRole('button', { name: 'Fix with AI' });
    await fix.click();
    const offer = page.locator('.code-ai-fix');
    await offer.waitFor();
    expect(await offer.textContent()).toContain('The AI suggests a fix. Closed the if block.');
    expect(await sent('fix')).toEqual([['fix', `${source}${OPEN_IF}`, { definitionId: def.id, properties: {} }]]);
    // What it changed shows before anything is saved.
    expect(await offer.locator('.code-ai-diff li.removed code').allTextContents()).toEqual([OPEN_IF]);
    expect(await offer.locator('.code-ai-diff li.added code').allTextContents()).toEqual([`${OPEN_IF}{/if}`]);
    expect(await sent('apply')).toEqual([]);
    // Keeping the author's code leaves it as it was.
    await offer.getByRole('button', { name: 'Keep my code' }).click();
    await offer.waitFor({ state: 'detached' });
    expect(await page.locator('.cm-content').textContent()).toBe(`${source}${OPEN_IF}`.replace(/\n/g, ''));
    // Taking the fix puts it in the editor, still unsaved: only the author's own save writes it.
    await fix.click();
    const useFix = offer.getByRole('button', { name: 'Use the AI’s fix' });
    await useFix.waitFor();
    // A save pressed as the fix disappears must reach the code editor, even before another timer has run.
    await page.evaluate(`(() => {
      const el = document.querySelector('.code-ai-fix');
      const observer = new MutationObserver(() => {
        if (el.isConnected) return;
        observer.disconnect();
        window.__focusedAfterFix = document.activeElement?.matches('.cm-content');
      });
      observer.observe(el.parentElement, { childList: true });
    })()`);
    await useFix.click();
    await offer.waitFor({ state: 'detached' });
    expect(await page.evaluate('window.__focusedAfterFix')).toBe(true);
    expect(await page.locator('.cm-content').textContent()).toContain(`${OPEN_IF}{/if}`);
    expect(await sent('apply')).toEqual([]);
    await expect.poll(() => saveButton.textContent()).toBe('Save');
    await save(page);
    await expect.poll(async () => JSON.stringify(await sent('apply'))).toContain('{/if}');
    expect(await sent('fix')).toHaveLength(2);
  });

  it('shows the errors on save with no AI provider, and offers no AI fix (#4118)', async () => {
    await open({ start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(diagnoseOpenIf);
    await typeOpenIf();
    await expect.poll(() => page.locator('.code-save').textContent()).toBe('Review errors');
    await save(page);
    const problems = page.locator('.code-problems', { hasText: 'Block was left open' });
    await problems.waitFor();
    expect(await problems.textContent()).toContain('Connect an AI provider');
    expect(await page.getByRole('button', { name: 'Fix with AI' }).count()).toBe(0);
    expect(await sent('fix')).toEqual([]);
    expect(await sent('apply')).toEqual([]);
  });

  it('opens a file at the spot a package is used, line and column (#4633)', async () => {
    await open({
      start: { kind: 'file', path: 'src/lib/util.js' },
      at: { line: 2, column: 20 },
      files: { 'src/lib/util.js': { text: "export const a = 1;\nimport { z } from 'zod';\n", hash: 'h-util' } }
    });
    await page.locator('.code-title-name', { hasText: 'util.js' }).waitFor();
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("cm-content")')).toBe(true);
    await page.keyboard.type('@');
    await expect.poll(() => page.locator('.cm-content').textContent()).toContain("import { z } from '@zod';");
  });

  it('opens a code component at the spot a package is used (#4633)', async () => {
    const code = "<script>\n\timport { z } from 'zod';\n</script>\n<p>{String(z)}</p>\n";
    await open({ start: { kind: 'component', definitionId: def.id }, at: { line: 2, column: 21 }, source: code });
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("cm-content")')).toBe(true);
    await page.keyboard.type('@');
    await expect.poll(() => page.locator('.cm-content').textContent()).toContain("import { z } from '@zod';");
  });

  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const code = () => page.evaluate(`[...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\\n')`);
  const inCode = () => page.evaluate('document.activeElement?.classList.contains("cm-content")');
  const bar = () => page.locator('.code-find');
  const count = () => page.locator('.code-find-count').textContent();
  const caretLine = async () => (await page.locator('.code-status-pos').textContent())!;
  const spotsCount = () => page.locator('.cw-spots-count').textContent();
  const openText = async (text: string) => {
    await open({ files: { 'src/lib/util.js': { text, hash: 'h-util' } } });
    await openFile('util.js');
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+Home`);
  };

  it('finds in the code with a count, steps, and narrows by case, whole word and pattern (#4630)', async () => {
    await openText('let item = 1;\nlet Item = 2;\nitems(item);\n');
    await page.keyboard.press(`${mod}+f`);
    const field = bar().getByRole('textbox', { name: 'Find' });
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Find');
    await field.fill('item');
    await expect.poll(count).toBe('1 of 4');
    await page.keyboard.press('Enter');
    await expect.poll(count).toBe('2 of 4');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(count).toBe('1 of 4');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(count).toBe('4 of 4');
    await bar().getByRole('button', { name: 'Next match' }).click();
    await expect.poll(count).toBe('1 of 4');
    await bar().getByRole('button', { name: 'Match case' }).click();
    await expect.poll(count).toContain('of 3');
    await bar().getByRole('button', { name: 'Match whole word' }).click();
    await expect.poll(count).toContain('of 2');
    await bar().getByRole('button', { name: 'Use regular expression' }).click();
    await field.fill('(');
    await expect.poll(count).toBe('Invalid pattern');
    await field.fill('nothing');
    await expect.poll(count).toBe('No results');
    // A pattern of no width is moved on from, line by line, rather than found again.
    await bar().getByRole('button', { name: 'Match whole word' }).click();
    await field.fill('^');
    const first = await caretLine();
    await field.press('Enter');
    const second = await caretLine();
    await field.press('Enter');
    expect(new Set([first, second, await caretLine()]).size).toBe(3);
  });

  it('counts whole words by the language where the caret is, and takes a match made by removing one (#4630)', async () => {
    await open({ start: { kind: 'component', definitionId: def.id }, source: '<script>\n\tlet $foo;\n</script>\naabb\n' });
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+Home`);
    await page.keyboard.press(`${mod}+h`);
    await bar().getByRole('button', { name: 'Match whole word' }).click();
    await bar().getByRole('textbox', { name: 'Find' }).fill('foo');
    await page.locator('.cm-line', { hasText: 'aabb' }).click();
    await expect.poll(count).toBe('1 match');
    await page.locator('.cm-line', { hasText: 'let' }).click();
    await expect.poll(count).toBe('No results');
    await bar().getByRole('button', { name: 'Match whole word' }).click();
    await bar().getByRole('textbox', { name: 'Find' }).fill('ab');
    const replacement = bar().getByRole('textbox', { name: 'Replace with' });
    await replacement.press('Enter');
    await replacement.press('Enter');
    await expect.poll(code).not.toContain('aabb');
    expect(await code()).not.toContain('ab');
  });

  it('closes Find with Escape, from the bar or the code, without arming the way out or closing the dialog (#4630)', async () => {
    await openText('alpha beta\n');
    await page.keyboard.press(`${mod}+f`);
    await bar().getByRole('textbox', { name: 'Find' }).fill('beta');
    await page.keyboard.press('Escape');
    await bar().waitFor({ state: 'detached' });
    await expect.poll(inCode).toBe(true);
    // From the code, with a match still selected.
    await page.keyboard.press(`${mod}+f`);
    await bar().waitFor();
    await page.locator('.cm-content').click();
    await page.keyboard.press('Escape');
    await bar().waitFor({ state: 'detached' });
    expect(await page.locator('.code-status-hint.active').count()).toBe(0);
    await page.keyboard.press(`${mod}+Home`);
    await page.keyboard.press('Tab');
    await expect.poll(code).toBe('\talpha beta\n');
    // Neither Escape asked the dialog to close.
    expect(await page.evaluate('window.__modalKind()')).toBe('code-workspace');
  });

  it('replaces one match or all of them, as edits Undo takes back (#4630)', async () => {
    await openText('one two one two one\n');
    await page.keyboard.press(`${mod}+h`);
    await bar().getByRole('textbox', { name: 'Find' }).fill('one');
    const replacement = bar().getByRole('textbox', { name: 'Replace with' });
    await replacement.fill('$1\\n');
    // As typed: neither a group nor a line break outside a regular expression.
    await replacement.press('Enter');
    await expect.poll(code).toBe('$1\\n two one two one\n');
    await replacement.fill('1');
    await bar().getByRole('button', { name: 'Replace', exact: true }).last().click();
    await expect.poll(code).toBe('$1\\n two 1 two one\n');
    await bar().getByRole('button', { name: 'Replace all' }).click();
    await expect.poll(code).toBe('$1\\n two 1 two 1\n');
    // With the last match gone, focus stays on the button rather than falling out of the editor.
    expect(await page.evaluate('document.activeElement?.textContent')).toBe('Replace all');
    await page.locator('.code-chip.unsaved').waitFor();
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(code).toBe('$1\\n two 1 two one\n');
  });

  it('replaces with a regular expression’s groups, once at each match, however narrow (#4630)', async () => {
    await openText('foo xfoo\nbar\n');
    await page.keyboard.press(`${mod}+h`);
    await bar().getByRole('button', { name: 'Use regular expression' }).click();
    const field = bar().getByRole('textbox', { name: 'Find' });
    const replacement = bar().getByRole('textbox', { name: 'Replace with' });
    // A group that matched nothing puts in nothing, and the lookbehind still sees what comes before.
    await field.fill('(x)?(?<=[x ]|^)foo');
    await replacement.fill('$1$$$&');
    await replacement.press('Enter');
    await replacement.press('Enter');
    await expect.poll(code).toBe('$foo x$xfoo\nbar\n');
    // A match of no width is replaced once on each line, not over and over on the first.
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+Home`);
    await field.fill('^');
    await replacement.fill('> ');
    await replacement.press('Enter');
    await replacement.press('Enter');
    await expect.poll(code).toBe('> $foo x$xfoo\n> bar\n');
  });

  it('replaces only a match Find counts, and a lone match of no width only once (#4630)', async () => {
    await openText('foofoo');
    await page.keyboard.press(`${mod}+h`);
    await bar().getByRole('button', { name: 'Use regular expression' }).click();
    const field = bar().getByRole('textbox', { name: 'Find' });
    const replacement = bar().getByRole('textbox', { name: 'Replace with' });
    // The space put in takes the second one out of the pattern, so another press leaves it.
    await field.fill('(?<!\\s)foo');
    await replacement.fill(' ');
    await replacement.press('Enter');
    await expect.poll(count).toBe('No results');
    await replacement.press('Enter');
    await expect.poll(code).toBe(' foo');
    for (const [pattern, put, after] of [
      ['$', ';', ' foo;'],
      ['^', ';', '; foo;'],
      ['$', '\\n', '; foo;\n'],
      ['foo', 'foobar', '; foobar;\n']
    ]) {
      await field.fill(pattern);
      await replacement.fill(put);
      // Typing the pattern selected the match: one press replaces it, and the next only finds it again.
      await replacement.press('Enter');
      await expect.poll(code).toBe(after);
      await replacement.press('Enter');
      await expect.poll(code).toBe(after);
    }
  });

  it('finds but never replaces in code that cannot be edited (#4630)', async () => {
    await openText('alpha alpha\n');
    await page.evaluate("window.__readOnly('Open in another window.')");
    await page.locator('.code-frame.readonly .cm-content').click();
    await page.keyboard.press(`${mod}+h`);
    expect(await bar().count()).toBe(0);
    await page.keyboard.press(`${mod}+f`);
    await bar().getByRole('textbox', { name: 'Find' }).fill('alpha');
    await expect.poll(count).toBe('1 of 2');
    expect(await bar().getByRole('button', { name: 'Replace' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await bar().waitFor({ state: 'detached' });
    await expect.poll(inCode).toBe(true);
    await page.keyboard.type('x');
    expect(await code()).toBe('alpha alpha\n');
    expect(await page.evaluate('window.__modalKind()')).toBe('code-workspace');
  });

  const USES = {
    start: { kind: 'file', path: 'src/lib/util.js' },
    at: { line: 40, column: 1 },
    spots: [
      { line: 2, column: 1 },
      { line: 40, column: 1 },
      { line: 80, column: 1 }
    ],
    files: {
      'src/lib/util.js': { text: Array.from({ length: 100 }, (_, i) => `// line ${i + 1}`).join('\n'), hash: 'h-util' },
      'src/lib/other.js': { text: 'export const b = 2;\n', hash: 'h-other' }
    },
    styles: true
  };

  it('steps round the places a file was opened at, flashing each, and follows them through edits (#4630)', async () => {
    await open(USES);
    await expect.poll(spotsCount).toBe('2 of 3');
    await expect.poll(caretLine).toBe('Ln 40, Col 1');
    await expect.poll(() => page.locator('.cm-line.cm-flash').textContent()).toBe('// line 40');
    // The band shows over the current line's own.
    const banded = () => page.evaluate('getComputedStyle(document.querySelector(".cm-line.cm-flash")).boxShadow');
    expect(await banded()).toContain('inset');
    await page.locator('.cm-line.cm-flash').waitFor({ state: 'detached' });
    // A line added above moves the places after it down.
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+Home`);
    await page.keyboard.press('Enter');
    const next = page.getByRole('button', { name: 'Next place' });
    await next.focus();
    await page.keyboard.press('Enter');
    await expect.poll(spotsCount).toBe('3 of 3');
    await expect.poll(caretLine).toBe('Ln 81, Col 1');
    // Centred, not left against an edge.
    await expect
      .poll(async () => {
        const frame = (await page.locator('.cm-scroller').boundingBox())!;
        const line = (await page.locator('.cm-activeLine').boundingBox())!;
        return Math.abs(line.y + line.height / 2 - (frame.y + frame.height / 2)) / frame.height;
      })
      .toBeLessThan(0.25);
    // Focus stays on the button for the next press, which wraps round.
    await page.keyboard.press('Enter');
    await expect.poll(spotsCount).toBe('1 of 3');
    await expect.poll(caretLine).toBe('Ln 3, Col 1');
    await page.getByRole('button', { name: 'Previous place' }).click();
    await expect.poll(spotsCount).toBe('3 of 3');
    // At 200% on a small window, Close stays on screen beside the stepper.
    await page.setViewportSize({ width: 640, height: 400 });
    await expect
      .poll(async () => {
        const close = (await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().boundingBox())!;
        return close.x + close.width;
      })
      .toBeLessThanOrEqual(640);
  });

  it('puts the stepper away when another file is chosen, or another version takes the file’s place (#4630)', async () => {
    await open(USES);
    await expect.poll(spotsCount).toBe('2 of 3');
    await openFile('other.js');
    await page.locator('.cw-spots').waitFor({ state: 'detached' });
    await openFile('util.js');
    expect(await page.locator('.cw-spots').count()).toBe(0);
    await open(USES);
    await expect.poll(spotsCount).toBe('2 of 3');
    await page.evaluate(
      "window.__files['src/lib/util.js'] = { text: '// new\\n', hash: 'h-new' }; window.dispatchEvent(new Event('focus'))"
    );
    await page.locator('.cw-spots').waitFor({ state: 'detached' });
  });

  it('keeps the places through a broken line, a revert and a read-only rebuild, and drops them on its Undo (#4630)', async () => {
    await open(USES);
    await expect.poll(caretLine).toBe('Ln 40, Col 1');
    const next = page.getByRole('button', { name: 'Next place' });
    // A line broken right at the place takes it along.
    await page.keyboard.press('Enter');
    await next.click();
    await expect.poll(caretLine).toBe('Ln 81, Col 1');
    await page.getByRole('button', { name: 'Previous place' }).click();
    await expect.poll(caretLine).toBe('Ln 41, Col 1');
    await expect.poll(() => page.locator('.cm-line.cm-flash').textContent()).toBe('// line 40');
    // Reverted, the text is the one the places were read in.
    await page.getByRole('button', { name: 'Revert' }).click();
    await page.getByRole('button', { name: 'Revert changes' }).click();
    await next.click();
    await expect.poll(caretLine).toBe('Ln 80, Col 1');
    // Undo of the revert rewrites the whole text again: the places are not known in it.
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+z`);
    await page.locator('.cw-spots').waitFor({ state: 'detached' });
    await open(USES);
    await expect.poll(caretLine).toBe('Ln 40, Col 1');
    await page.keyboard.press('Enter');
    await page.evaluate("window.__readOnly('Open in another window.')");
    await page.locator('.code-frame.readonly').waitFor();
    await page.getByRole('button', { name: 'Next place' }).click();
    await expect.poll(caretLine).toBe('Ln 81, Col 1');
    // Read again as other text that cannot be edited, in one go: the places are not known there.
    await open(USES);
    await expect.poll(caretLine).toBe('Ln 40, Col 1');
    await page.evaluate(
      "window.__files['src/lib/util.js'] = { text: '// new', hash: 'h-new', readOnly: 'Locked.' }; window.dispatchEvent(new Event('focus'))"
    );
    await page.locator('.cw-spots').waitFor({ state: 'detached' });
  });

  it('adds a package the code imports and the project lacks from the problem, keeping the code open (#4633)', async () => {
    await open({ start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(
      `window.__diagnose = (code) => code.includes('chart.js') && !window.__added ? [{ severity: 'error', line: 1, column: 0, message: '"chart.js/auto" is part of "chart.js", which is not a package this project has. Add it under Packages in Project health, then import it.' }] : []`
    );
    await page.locator('.cm-content').click();
    await page.keyboard.type("<script>import Chart from 'chart.js/auto';</script>");
    await expect.poll(() => page.locator('.code-save').textContent()).toBe('Review errors');
    await save(page);
    const add = page.locator('.code-problems').getByRole('button', { name: 'Add “chart.js”' });
    await add.waitFor();
    await page.evaluate('window.__added = true');
    const checks = (await sent('validate')).length;
    await add.click();
    await page.locator('.code-problems-adding', { hasText: 'Added “chart.js” 4.0.0.' }).waitFor();
    // The problem it settles goes, and nothing offers to add it again.
    await expect.poll(() => page.getByRole('button', { name: 'Add “chart.js”' }).count()).toBe(0);
    expect(await sent('change')).toEqual([['change', { add: 'chart.js' }, 'w1']]);
    // The code is checked again with the package added, and is still there, unsaved.
    await expect.poll(async () => (await sent('validate')).length).toBeGreaterThan(checks);
    await expect.poll(() => page.locator('.code-save').textContent()).not.toBe('Review errors');
    expect(await page.locator('.cm-content').textContent()).toContain("import Chart from 'chart.js/auto';");
    expect(await sent('apply')).toEqual([]);
  });

  it('adds a missing package from the problem’s mark as the code is typed, and says when it can’t (#4633)', async () => {
    await open({ start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(
      `window.__changePackage = { ok: false, message: 'Turn on Developer mode in Settings to change the project’s packages.' }; window.__diagnose = (code) => code.includes('zod') ? [{ severity: 'error', line: 1, column: 0, message: '"zod" is not a package this project has. Add it under Packages in Project health, then import it.' }] : []`
    );
    await page.locator('.cm-content').click();
    await page.keyboard.type("<script>import { z } from 'zod';</script>");
    const mark = page.locator('.cm-lintRange-error').first();
    await mark.waitFor();
    await mark.hover();
    await page.locator('.cm-tooltip-lint').getByRole('button', { name: 'Add “zod”' }).click();
    expect(await sent('change')).toEqual([['change', { add: 'zod' }, 'w1']]);
    // Refused, it says why, though no save has listed the problem.
    await page.locator('.code-problems-adding.failed', { hasText: 'Turn on Developer mode in Settings' }).waitFor();
  });

  it('offers no package to add when the project can’t be changed (#4633)', async () => {
    await open({ start: { kind: 'component', definitionId: def.id } });
    await page.evaluate(
      `window.__diagnose = (code) => code.includes('zod') ? [{ severity: 'error', line: 1, column: 0, message: '"zod" is not a package this project has. Add it under Packages in Project health, then import it.' }] : []`
    );
    await page.evaluate(`window.__readOnly('Another window has this project open.')`);
    await page.locator('.cm-content').click();
    await page.keyboard.type("<script>import { z } from 'zod';</script>");
    await page.locator('.code-status', { hasText: '1 error' }).waitFor();
    expect(await page.getByRole('button', { name: /^Add “/ }).count()).toBe(0);
  });

  const shown = async (pane: 'Files' | 'Preview') => {
    const on = await page.locator(pane === 'Files' ? '.cw-files' : '.cw-preview').isVisible();
    // The toggle says what shows.
    expect(await page.getByRole('button', { name: pane, exact: true }).getAttribute('aria-pressed')).toBe(String(on));
    return on;
  };
  const resize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(`innerWidth === ${width}`);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  };

  it('puts the side panes away as the window narrows while it is open, and brings back only those (#1897)', async () => {
    await open({ styles: true, viewport: { width: 1400, height: 900 }, start: { kind: 'component', definitionId: def.id } });
    await page.locator('.cw-preview').waitFor();
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, true]);
    // The preview goes first: 1000 wide leaves the editor its room beside the files alone.
    await resize(1000, 800);
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, false]);
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(360);
    // The narrower files fitPanes counts are the ones drawn.
    expect((await box('.cw-files')).width).toBe(190);
    // Asked for, it takes the files' room; and the files take it back the same way.
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    expect([await shown('Files'), await shown('Preview')]).toEqual([false, true]);
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(360);
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, false]);
    // Wide again, both come back; one turned off stays off.
    await resize(1400, 900);
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, true]);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await resize(1000, 800);
    await resize(1400, 900);
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, false]);
  });

  it('gives an endpoint reading room on a 1200 by 780 window, its request on one line beside it (#5242)', async () => {
    const long = `export async function GET({ url }) {\n  return new Response(JSON.stringify({ quote: url.searchParams.get('quote') ?? 'a quote that runs on well past the editor’s edge' }));\n}\n`;
    await open({
      styles: true,
      viewport: { width: 1200, height: 780 },
      files: { 'src/routes/api/quote/+server.ts': { text: long, hash: 'h-quote' } },
      start: { kind: 'file', path: 'src/routes/api/quote/+server.ts' }
    });
    await page.locator('.cm-content').waitFor();
    // The preview is put away for the editor's room, one click away in the header.
    expect(await shown('Files')).toBe(true);
    expect(await page.locator('.cw-preview').count()).toBe(0);
    const toggle = page.getByRole('button', { name: 'Preview and endpoint tools', exact: true });
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(640);
    // The endpoint wraps, as it does in the Endpoints panel: nothing runs off the editor's edge.
    expect(await page.locator('.cm-content').getAttribute('class')).toContain('cm-lineWrapping');
    expect(
      await page.evaluate(
        `(() => { const s = document.querySelector('.cw-editor .cm-scroller'); return s.scrollWidth - s.clientWidth; })()`
      )
    ).toBeLessThanOrEqual(1);
    await toggle.click();
    const pane = page.locator('.cw-preview');
    const middle = async (el: ReturnType<typeof pane.getByRole>) => {
      const b = (await el.boundingBox())!;
      return b.y + b.height / 2;
    };
    const method = await middle(pane.getByRole('combobox', { name: 'Method' }));
    expect(Math.abs((await middle(pane.getByRole('textbox', { name: 'Address and query' }))) - method)).toBeLessThan(2);
    expect(Math.abs((await middle(pane.getByRole('button', { name: 'Send' }))) - method)).toBeLessThan(2);
  });

  it('shows a pane asked for where it does not fit, narrowed so the editor keeps its floor (#1897)', async () => {
    await open({ styles: true, viewport: { width: 1400, height: 900 }, start: { kind: 'component', definitionId: def.id } });
    await page.locator('.cw-preview').waitFor();
    // 1100 wide at 200%: a 550px viewport, too narrow for either pane beside the editor.
    await resize(550, 800);
    expect([await shown('Files'), await shown('Preview')]).toEqual([false, false]);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    expect([await shown('Files'), await shown('Preview')]).toEqual([false, true]);
    // The editor keeps 300px where the row has room for it beside the pane's own 160px, and what is left where not.
    const floor = async () => Math.min(300, (await box('.cw-main')).width - 172) - 0.5;
    const editor = await box('.cw-editor');
    const preview = await box('.cw-preview');
    expect(editor.width).toBeGreaterThanOrEqual(await floor());
    expect(preview.width).toBeGreaterThanOrEqual(159.5);
    expect(preview.x).toBeGreaterThanOrEqual(editor.x + editor.width);
    expect(preview.x + preview.width).toBeLessThanOrEqual((await box('.cw-main')).x + (await box('.cw-main')).width + 0.5);
    // The files still open from a list asked for here.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    expect([await shown('Files'), await shown('Preview')]).toEqual([true, false]);
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(await floor());
    await page.locator('.cw-file', { hasText: 'util.js' }).click();
    await page.locator('.cw-file[aria-current="true"]', { hasText: 'util.js' }).waitFor();
    // Narrower still (880 wide at 200%), the pane keeps a usable 160px and the editor what is left.
    await resize(440, 800);
    expect((await box('.cw-files')).width).toBeGreaterThanOrEqual(159.5);
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(await floor());
    const row = await box('.cw-main');
    const files = await box('.cw-files');
    const narrow = await box('.cw-editor');
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
    expect(files.x + files.width).toBeLessThanOrEqual(narrow.x);
    await page.waitForFunction(`document.querySelector('.cm-content')?.textContent.includes('export const a')`);
  });

  it('keeps the editor usable at 200% on a 1280x800 window, with the checks below it (#1897)', async () => {
    await open({ styles: true, viewport: { width: 1400, height: 900 }, start: { kind: 'component', definitionId: def.id } });
    await page.locator('.cw-preview').waitFor();
    // 1280x800 at 200%: a 640x400 viewport.
    await resize(640, 400);
    expect([await shown('Files'), await shown('Preview')]).toEqual([false, false]);
    expect((await box('.cw-editor')).width).toBeGreaterThanOrEqual(360);
    await page.getByRole('button', { name: 'Checks' }).click();
    await page.locator('.cw-checks .tabs').waitFor();
    const main = await box('.cw-main');
    const checks = await box('.cw-checks');
    // The checks share the height: the editor keeps most of it.
    expect(main.height).toBeGreaterThan(checks.height);
    // The editor's tabs stay above the checks' own.
    const tabs = await box('.cw-editor .tabs');
    expect(tabs.y + tabs.height).toBeLessThanOrEqual(checks.y);
    // Nor do the tab bars reach out of their panes here.
    const editor = await box('.cw-editor');
    expect(tabs.x).toBeGreaterThanOrEqual(editor.x - 0.5);
    expect(tabs.x + tabs.width).toBeLessThanOrEqual(editor.x + editor.width + 0.5);
    // The checks' output keeps a few readable lines, scrolled to in its panel.
    await page.getByRole('button', { name: 'Check Svelte files' }).click();
    await page.waitForFunction(`window.__calls.some((c) => c[0] === 'run' && c[1] === 'svelte')`);
    await page.evaluate(
      `window.__emit('project-check:update', { runId: 'r1', task: 'svelte', opening: 'w1', status: 'failed', lines: [], problems: [{ file: 'src/lib/Card.svelte', line: 1, message: 'Unexpected token' }], summary: '1 of 9 Svelte files did not compile.', startedAt: 1, endedAt: 2 })`
    );
    await page.locator('.cw-check-problems').waitFor();
    // The list is sized to its problems: a few readable lines (64px), or all of a shorter list, never squeezed.
    const fit = (await page.evaluate(
      `(() => { const l = document.querySelector('.cw-check-problems'); return { height: l.getBoundingClientRect().height, all: l.scrollHeight }; })()`
    )) as { height: number; all: number };
    expect(fit.height).toBeGreaterThanOrEqual(Math.min(64, fit.all));
    // Reached by scrolling the panel, inside the checks.
    await page.evaluate(`(() => { const p = document.querySelector('.cw-checks-panel:not([hidden])'); p.scrollTop = p.scrollHeight; })()`);
    const list = await box('.cw-check-problems');
    const panel = await box('.cw-checks-panel:not([hidden])');
    expect(list.y + list.height).toBeLessThanOrEqual(panel.y + panel.height + 0.5);
  });

  it('previews the defaults edited in Properties before they are saved, and writes them into the code on request (#3152)', async () => {
    const code = `<script>\n\tlet { assumedMinutes = 5 } = $props();\n</script>\n<p>{assumedMinutes} minutes</p>\n`;
    const project = structuredClone(state);
    Object.assign(project.components[def.id], {
      source: code,
      properties: { assumedMinutes: { type: 'number', label: 'Assumed minutes', default: 5 } }
    });
    // The check reads the default the code writes, and where it stands, as the app's does.
    const taken = `(code) => { const m = /assumedMinutes = (\\d+)/.exec(code); return { props: [{ name: 'assumedMinutes', default: { value: Number(m[1]), at: [m.index + 17, m.index + m[0].length] } }], handed: false, axes: [] }; }`;
    await open({ project, source: code, taken, start: { kind: 'component', definitionId: def.id } });
    const prepared = async () => (await calls()).filter((c) => c[0] === 'prepare');
    await page.waitForFunction(`window.__calls.some((c) => c[0] === 'prepare')`);
    expect(await prepared()).toEqual([['prepare', def.id]]);
    await page.getByRole('tab', { name: /^Properties/ }).click();
    await page.locator('.schema-row-toggle').first().click();
    const field = page.getByLabel('Assumed minutes, assumedMinutes default');
    await field.fill('8');
    await field.press('Enter');
    // The preview shows the edited default before it is saved, and says so; nothing is saved.
    await page.waitForFunction(`window.__calls.some((c) => c[0] === 'prepare' && c[2]?.assumedMinutes === 8)`);
    expect((await prepared()).at(-1)).toEqual(['prepare', def.id, { assumedMinutes: 8 }]);
    await page.locator('.cw-preview-stale[data-defaults]', { hasText: 'Draft defaults' }).waitFor();
    // The code still writes 5: its row offers both ways to settle it, each named by the value it keeps.
    const note = page.locator('.code-props-sync');
    await note.getByRole('heading', { name: '1 difference between the code and Properties' }).waitFor();
    const row = note.locator('tbody tr', { hasText: 'Assumed minutes' });
    expect(await row.textContent()).toContain('5');
    await row.getByRole('button', { name: /^Use in Properties, / }).waitFor();
    await row.getByRole('button', { name: 'Use in the code, the property’s default 8 for Assumed minutes' }).click();
    // The code now writes the property's default, the tab stays on Properties, and the review says they match.
    await page.waitForFunction(`document.querySelector('.cm-content')?.textContent?.includes('assumedMinutes = 8')`);
    await page.getByRole('tab', { name: /^Properties/, selected: true }).waitFor();
    await note.getByRole('heading', { name: 'The code and Properties match' }).waitFor();
    expect((await calls()).some((c) => c[0] === 'apply')).toBe(false);
    // Putting the default back shows the saved one again, at once.
    await field.fill('5');
    await field.press('Enter');
    await page.locator('.cw-preview-stale[data-defaults]').waitFor({ state: 'detached' });
    expect((await prepared()).at(-1)).toEqual(['prepare', def.id]);
  });

  it('shows the saved defaults, and says so, when the preview refuses the edited ones (#3152)', async () => {
    const project = structuredClone(state);
    Object.assign(project.components[def.id], {
      properties: { assumedMinutes: { type: 'number', label: 'Assumed minutes', default: 5, max: 10 } }
    });
    await open({ project, start: { kind: 'component', definitionId: def.id } });
    await page.evaluate('window.__refuseProps = true');
    await page.getByRole('tab', { name: /^Properties/ }).click();
    await page.locator('.schema-row-toggle').first().click();
    const field = page.getByLabel('Assumed minutes, assumedMinutes default');
    await field.fill('8');
    await field.press('Enter');
    await page.locator('.cw-preview-what', { hasText: 'with its saved defaults' }).waitFor();
    const prepared = (await calls()).filter((c) => c[0] === 'prepare');
    expect(prepared.slice(-2)).toEqual([
      ['prepare', def.id, { assumedMinutes: 8 }],
      ['prepare', def.id]
    ]);
    // The preview is shown, not an error in its place. (What the stub page throws once loaded is said over the frame,
    // in the overlay, which is not one.)
    await page.waitForFunction(
      `document.querySelector('.cw-preview iframe')?.getAttribute('src') === ${json(`${PREVIEW}/__preview/${def.id}`)}`
    );
    expect(await page.locator('.cw-preview [role="alert"]:not(.over)').count()).toBe(0);
  });

  it('keeps property labels, code names and component names whole in the Properties tab (#3154)', async () => {
    // A component with ordinary property labels and code names, and a longer PascalCase name.
    const project = structuredClone(state);
    Object.assign(project.components[def.id], {
      name: 'ReleaseTimeCalculator',
      properties: {
        assumedMinutes: { type: 'number', label: 'Assumed minutes', default: 30 },
        releaseTitle: { type: 'string', label: 'Release title', default: '' },
        backgroundImage: { type: 'image', label: 'Background image' },
        showCountdown: { type: 'boolean', label: 'Show countdown', default: true },
        // A list's item fields sit in a narrower table of their own inside its open row.
        slides: {
          type: 'list',
          label: 'Slides',
          itemLabel: 'Slide',
          fields: { overlayOpacityLimit: { type: 'number', label: 'Overlay opacity limit', default: 1 } },
          default: []
        }
      }
    });
    const whole = async () =>
      (await page.evaluate(
        `[...document.querySelectorAll('.schema-row .schema-label, .schema-row .schema-name')].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.value).concat([...document.querySelectorAll('.schema-row-title')].filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent))`
      )) as string[];
    // 1440, 1280 and 1024 wide, and 1100 wide at 200% with the files asked for beside the editor.
    for (const [viewport, files] of [
      [{ width: 1440, height: 900 }, false],
      [{ width: 1280, height: 800 }, false],
      [{ width: 1024, height: 768 }, false],
      [{ width: 550, height: 800 }, true]
    ] as const) {
      await open({
        styles: true,
        viewport: files ? { width: 1400, height: 900 } : viewport,
        project,
        start: { kind: 'component', definitionId: def.id }
      });
      if (files) {
        await resize(viewport.width, viewport.height);
        await page.getByRole('button', { name: 'Files', exact: true }).click();
        await page.locator('.cw-files').waitFor();
      }
      await page.getByRole('tab', { name: /^Properties/ }).click();
      // The list opens, and its item field inside it, so the fields that edit their labels and code names show.
      await page.locator('.schema-row-toggle[aria-label^="Slides, List:"]').click();
      await page.locator('.schema-field .schema-row-toggle').click();
      await page.locator('.schema-field .schema-name').waitFor();
      // Every label and code name shows whole, the item fields' among them, none cut mid-word.
      expect(await whole(), `at ${viewport.width}px`).toEqual([]);
      // The type and settings summary keeps a readable share of each closed line.
      expect((await box('.schema-row-kind')).width, `at ${viewport.width}px`).toBeGreaterThanOrEqual(120);
      // The component's name in the list stays on one line, cut short with an ellipsis where it has to be.
      const name = page.locator('.cw-file.component .cw-file-name', { hasText: 'ReleaseTime' });
      if (await name.isVisible()) {
        expect(
          await page.evaluate(`getComputedStyle(document.querySelector('.cw-file.component .cw-file-name')).whiteSpace`),
          `at ${viewport.width}px`
        ).toBe('nowrap');
        expect((await name.boundingBox())!.height, `at ${viewport.width}px`).toBeLessThan(24);
      }
      expect(errors).toEqual([]);
      await page.context().close();
    }
    await open({ styles: true, viewport: { width: 1440, height: 900 }, project, start: { kind: 'component', definitionId: def.id } });
  });
});
