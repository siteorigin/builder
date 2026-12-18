/**
 * A collaborator's request that the host's AI setup stopped keeps its words (#1805). The host gives the request back,
 * and the AI panel in the remote shell puts what was sent back in the box, about what it was about, to send again once
 * the host has fixed its AI: whether the turn's ending arrives after the host took the request or before its answer
 * did. A request that ended any other way leaves the box empty. What a turn points to opens where it is (#2029): each
 * change on a page or the shared header or footer, each field an answer located, and a question's pictures, chosen by
 * their IDs. The real panel runs in a real browser, its store and bridge driven from the test.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { LIVE_AI_SETUP_PROBLEM } from '@shared/live/ai';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://remote-chat.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RemoteChat } from ${renderer('panels/RemoteChat')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { remoteAiOffered } from ${renderer('lib/remote-session')};`,
  'window.__store = useStore;',
  // The panel is there while the guest's role has the AI column, as the editor has it: a viewer's has none.
  "const Dock = () => (useStore((s) => remoteAiOffered(s.remote.phase === 'admitted' ? s.remote.role : null)) ? h(RemoteChat) : null);",
  'const state = window.__project;',
  "const remote = { phase: 'admitted', joinId: 'j1', relayUrl: 'https://relay.test', roomId: 'r1', displayName: 'Guest', hostConnected: true, reconnecting: false, guestId: 'g1', role: 'collaborator', projectName: 'Acme', guestExpiresAt: null, sessionExpiresAt: null, relayClockOffsetMs: 0, hostRuntime: 'ready', previewRevision: 1, previewUrl: null, previewProblem: null, tooLarge: false, participants: [] };",
  "const remoteAi = { joinId: 'j1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null };",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, remote, remoteAi, viewport: 1280, snapshot: { state, revision: 1, workspaceKey: 'remote:j1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Dock)));"
].join('\n');

/** The preload bridge: every call answers nothing, but a request to the host's AI waits until the test answers it. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const base = any('');
  window.__sent = [];
  window.__answers = [];
  window.__stops = [];
  const remote = new Proxy(any('remote'), {
    get: (target, key) =>
      key === 'aiSend' ? (joinId, text, context) => new Promise((answer) => window.__sent.push({ joinId, text, context, answer }))
      : key === 'aiAnswer' ? (joinId, runId, questionId, answer) => (window.__answers.push({ joinId, runId, questionId, answer }), Promise.resolve(true))
      : key === 'aiStop' ? (...args) => new Promise((answer) => window.__stops.push({ args, answer }))
      : target[key]
  });
  window.builder = new Proxy(base, { get: (target, key) => (key === 'remote' ? remote : target[key]) });
`;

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
        name: 'remote-chat',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a collaborator’s request the host’s AI setup stopped (#1805)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page | null = null;
  let errors: string[] = [];
  const project = JSON.stringify(createStarterState('business', 'Acme', false)).replace(/</g, '\\u003c');
  const box = () => page!.getByLabel('Your request to the host’s AI');
  /** What the scope chip says the request is about: its first words, the page or the element. */
  const about = () => page!.locator('.scope-chip > .ellipsis').first().textContent();
  const home = () => page!.evaluate<string>(`window.__project.pages[window.__project.site.homePageId].title`);
  /** Choose what the request is about from the scope chip's menu, as the guest would. */
  const choose = async (name: RegExp) => {
    await page!.locator('button.scope-chip').click();
    await page!.getByRole('menuitemradio', { name }).click();
  };
  const failed = (runId: string, summary: string, setupFailure: boolean) => ({
    runId,
    request: 'Make the heading bigger',
    reply: '',
    status: 'failed',
    activities: [],
    question: null,
    result: { status: 'failed', summary, changes: [], ...(setupFailure ? { setupFailure: true } : {}) }
  });
  /** The host's turn as the guest's main process would hand it on: ended, so nothing is running. */
  const ended = (turn: unknown) =>
    page!.evaluate(
      `(() => { const s = window.__store; s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [${JSON.stringify(turn)}], activeRunId: null } }); })()`
    );
  /** The guest's request as its main process holds it once the host took it: running. */
  const running = (runId: string) =>
    page!.evaluate(
      `(() => { const s = window.__store; s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [{ runId: ${JSON.stringify(runId)}, request: 'Make the heading bigger', reply: '', status: 'preparing', activities: [], question: null, result: null }], activeRunId: ${JSON.stringify(runId)} } }); })()`
    );
  /** The host's answer to the request last sent: taken, as this run. */
  const answerSend = (runId: string) => page!.evaluate(`window.__sent.at(-1).answer({ ok: true, runId: ${JSON.stringify(runId)} })`);
  /** Select the home page's first element, as clicking it on the canvas would. */
  const select = () =>
    page!.evaluate(
      `(() => { const p = window.__project; const home = p.site.homePageId; window.__store.setState({ selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: Object.keys(p.pages[home].nodes)[0] } }); })()`
    );
  const sendDraft = async (text: string) => {
    await box().fill(text);
    await choose(/This page/);
    await box().press('Enter');
    await page!.waitForFunction(`window.__sent.length > 0`);
  };

  beforeAll(async () => {
    script = await bundle();
    browser = await chromium.launch({ headless: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  const open = async () => {
    errors = [];
    const context = await browser.newContext({ viewport: { width: 420, height: 800 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
    await box().waitFor();
  };

  it('puts the words back once the host has taken the request and its setup stopped it', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await answerSend('run-1');
    await running('run-1');
    await expect.poll(() => box().inputValue()).toBe('');
    // An element is selected meanwhile: a fresh request would be about it.
    await select();
    const title = await home();
    await expect.poll(about).not.toBe(title);
    await ended(failed('run-1', LIVE_AI_SETUP_PROBLEM, true));
    await expect.poll(() => box().inputValue()).toBe('Make the heading bigger');
    // About what it was about when it was sent, not the element selected since.
    expect(await about()).toBe(title);
    expect(await box().isDisabled()).toBe(false);
  });

  it('keeps the words when the setup stopped the request before the host’s answer came', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await ended(failed('run-1', LIVE_AI_SETUP_PROBLEM, true));
    await answerSend('run-1');
    // Given a moment to take the answer in, it never empties the box.
    await page!.waitForTimeout(100);
    expect(await box().inputValue()).toBe('Make the heading bigger');
  });

  it('never takes or replaces words written while the request was on its way', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await box().fill('Also make it red');
    await answerSend('run-1');
    await running('run-1');
    expect(await box().inputValue()).toBe('Also make it red');
    await ended(failed('run-1', LIVE_AI_SETUP_PROBLEM, true));
    await page!.waitForTimeout(100);
    expect(await box().inputValue()).toBe('Also make it red');
  });

  it('keeps the same words when what they are about was changed while the request was on its way', async () => {
    await open();
    await select();
    await sendDraft('Make the heading bigger');
    // While it is on its way, the guest makes the words about the selected element instead.
    await choose(/^Only /);
    await answerSend('run-1');
    await running('run-1');
    await page!.waitForTimeout(100);
    expect(await box().inputValue()).toBe('Make the heading bigger');
    expect(await about()).not.toBe(await home());
  });

  it('empties the box for a request that ended another way before the host’s answer came', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await ended(failed('run-1', 'The host’s AI provider couldn’t finish this request.', false));
    await answerSend('run-1');
    await expect.poll(() => box().inputValue()).toBe('');
  });

  it('leaves the box empty when the request ended any other way', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await answerSend('run-1');
    await running('run-1');
    await ended(failed('run-1', 'The host’s AI provider couldn’t finish this request.', false));
    // Given a moment to put anything back, it puts nothing back.
    await page!.waitForTimeout(100);
    expect(await box().inputValue()).toBe('');
  });

  /** The host gives the guest another role, the same join throughout. */
  const role = (to: string) =>
    page!.evaluate(
      `(() => { const s = window.__store; s.setState({ remote: { ...s.getState().remote, role: ${JSON.stringify(to)} } }); })()`
    );

  const modeButton = () => page!.getByRole('button', { name: /What your next request does/ });
  /** The host turns the guest's AI access off or on. */
  const access = (allowed: boolean) =>
    page!.evaluate(
      `(() => { const s = window.__store; s.setState({ remoteAi: { ...s.getState().remoteAi, access: { allowed: ${allowed}, turnsLeft: 3 } } }); })()`
    );

  it('keeps an unsent request, and what it is about, through a Viewer round trip (#1841)', async () => {
    await open();
    await box().fill('Make the heading bigger');
    await choose(/This page/);
    await modeButton().click();
    await page!.getByRole('menuitemradio', { name: /^Ask/ }).click();
    const title = await home();
    // Made a viewer, the guest loses the AI view and its access at once.
    await role('viewer');
    await access(false);
    await expect.poll(() => page!.locator('textarea').count()).toBe(0);
    // Something else is selected meanwhile: the words stay about what they were written about.
    await select();
    // A collaborator again, with AI still off: the panel says so.
    await role('collaborator');
    await expect.poll(() => page!.locator('textarea').count()).toBe(0);
    await access(true);
    // Still a question, so the box is labelled as one.
    const question = page!.getByLabel('Your question for the host’s AI');
    await expect.poll(() => question.inputValue()).toBe('Make the heading bigger');
    expect(await about()).toBe(title);
    expect(await modeButton().getAttribute('aria-label')).toMatch(/Ask/);
    expect(await page!.evaluate(`window.__sent.length`)).toBe(0);
  });

  it('never clears words written after a Viewer round trip when the host takes the earlier request late (#1841)', async () => {
    await open();
    await sendDraft('Make the heading bigger');
    await role('viewer');
    await expect.poll(() => box().count()).toBe(0);
    await role('collaborator');
    await box().fill('Also make it red');
    await answerSend('run-1');
    await running('run-1');
    await page!.waitForTimeout(100);
    expect(await box().inputValue()).toBe('Also make it red');
  });

  it('never hands one join’s unsent request to another', async () => {
    await open();
    await box().fill('Make the heading bigger');
    await role('viewer');
    await expect.poll(() => box().count()).toBe(0);
    await page!.evaluate(
      `(() => { const s = window.__store; s.setState({ remote: { ...s.getState().remote, joinId: 'j2', role: 'collaborator' }, remoteAi: { ...s.getState().remoteAi, joinId: 'j2' }, snapshot: { ...s.getState().snapshot, workspaceKey: 'remote:j2' } }); })()`
    );
    await box().waitFor();
    expect(await box().inputValue()).toBe('');
  });

  /** The home page's first element, and the shared header's. */
  const nodes = () =>
    page!.evaluate<{ home: string; node: string; header: string }>(
      `(() => { const p = window.__project; const home = p.site.homePageId; return { home, node: Object.keys(p.pages[home].nodes).find((id) => p.pages[home].nodes[id].kind === 'instance'), header: Object.keys(p.site.shell.header.nodes).find((id) => p.site.shell.header.nodes[id].kind === 'instance') }; })()`
    );
  const picked = () =>
    page!.evaluate<{ pageId: string | null; selection: { owner: { kind: string; id: string }; nodeId: string } | null; rightTab: string }>(
      `(() => { const s = window.__store.getState(); return { pageId: s.pageId, selection: s.selection && { owner: s.selection.owner, nodeId: s.selection.nodeId }, rightTab: s.rightTab }; })()`
    );

  it('opens each change on a page or the shared header where it is, and leaves the host’s others as words (#2029)', async () => {
    await open();
    const { home, node, header } = await nodes();
    // Elsewhere first, so going to the change is seen.
    await page!.evaluate(`window.__store.setState({ selection: null })`);
    await ended({
      runId: 'run-1',
      request: 'Make the heading bigger',
      reply: 'Done.',
      status: 'completed',
      activities: [],
      question: null,
      result: {
        status: 'completed',
        summary: '',
        changes: [
          { label: 'Changed the hero on Home', pageId: home, nodeId: node },
          { label: 'Changed the logo on the shared header', nodeId: header, shell: 'header' },
          { label: 'Changed the entry layout' },
          { label: 'Changed a page since removed', pageId: 'p_gone' }
        ]
      }
    });
    const list = page!.getByRole('list', { name: 'What changed' });
    await list.waitFor();
    expect(await list.getByRole('button').allTextContents()).toEqual(['Changed the hero on Home', 'Changed the logo on the shared header']);
    expect(await list.locator('li > span').allTextContents()).toEqual(['Changed the entry layout', 'Changed a page since removed']);
    await list.getByRole('button', { name: 'Changed the logo on the shared header' }).click();
    await expect.poll(picked).toMatchObject({ selection: { owner: { kind: 'shell', id: 'header' }, nodeId: header } });
    await list.getByRole('button', { name: 'Changed the hero on Home' }).click();
    await expect.poll(picked).toMatchObject({ pageId: home, selection: { owner: { kind: 'page', id: home }, nodeId: node } });
    // A request that failed put its changes back: there is nothing to go to.
    await ended({
      runId: 'run-2',
      request: 'x',
      reply: '',
      status: 'failed',
      activities: [],
      question: null,
      result: { status: 'failed', summary: 'It failed.', changes: [{ label: 'Changed the hero on Home', pageId: home, nodeId: node }] }
    });
    await expect.poll(() => page!.getByRole('list', { name: 'What changed' }).getByRole('button').count()).toBe(0);
  });

  it('offers Open in Inspector for each field an answer located that the guest reaches (#2029)', async () => {
    await open();
    const { home, node } = await nodes();
    await page!.evaluate(`window.__store.setState({ selection: null, aiOpen: true, rightTab: 'styles' })`);
    await ended({
      runId: 'run-1',
      request: 'Where do I change the heading?',
      ask: true,
      reply: 'Change it in the hero’s Heading field.',
      status: 'no-changes',
      activities: [],
      question: null,
      result: {
        status: 'no-changes',
        // The summary only repeated the reply, so it was not sent twice: the buttons show all the same.
        summary: '',
        changes: [],
        locations: [
          {
            destination: { kind: 'prop', owner: { kind: 'page', id: home }, nodeId: node, prop: 'heading' },
            path: ['Home', 'Split hero', 'Heading']
          },
          { destination: { kind: 'site', field: 'name' }, path: ['Site details', 'Name'] },
          // Neither of these is one the guest could open: a setting the editor has not got, and a page since removed.
          { destination: { kind: 'site', field: 'nonsense' }, path: ['Site details', 'Nonsense'] },
          { destination: { kind: 'pageSeo', pageId: 'p_gone', field: 'title' }, path: ['Gone', 'Title'] }
        ]
      }
    });
    const list = page!.getByRole('list', { name: 'Where to change it' });
    await list.waitFor();
    expect(await list.locator('.location-path').allTextContents()).toEqual(['Home → Split hero → Heading', 'Site details → Name']);
    expect(await list.getByRole('button').allTextContents()).toEqual([
      expect.stringContaining('Open in Inspector'),
      expect.stringContaining('Open in Site settings')
    ]);
    await list.getByRole('button', { name: /Open in Inspector/ }).click();
    await expect
      .poll(picked)
      .toEqual({ pageId: home, selection: { owner: { kind: 'page', id: home }, nodeId: node }, rightTab: 'inspect' });
    expect(await page!.evaluate(`window.__store.getState().inspectorFocus?.prop`)).toBe('heading');
  });

  it('shows a question’s pictures and answers with the one chosen, by its ID (#2029)', async () => {
    await open();
    // Two library images of the same name, as the host's snapshot holds them.
    await page!.evaluate(`(() => {
      const s = window.__store;
      const snap = s.getState().snapshot;
      const image = (id) => ({ id, name: 'Hero', file: 'assets/' + id + '.jpg', mime: 'image/jpeg', bytes: 10, width: 800, height: 600, hash: id, kind: 'image' });
      s.setState({ snapshot: { ...snap, state: { ...snap.state, assets: { ...snap.state.assets, assets: { ...snap.state.assets.assets, 'img-1': image('img-1'), 'img-2': image('img-2') } } } } });
      s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [{ runId: 'run-1', request: 'Use a photo', reply: '', status: 'awaiting-input', activities: [], question: { id: 'q1', text: 'Which photo?', choices: [], images: [{ assetId: 'img-1', name: 'Hero' }, { assetId: 'img-2', name: 'Hero' }] }, result: null }], activeRunId: 'run-1' } });
    })()`);
    const choices = page!.getByRole('list', { name: 'Pictures to choose from' });
    await choices.waitFor();
    // A guest has no image button of its own, so it is never told of one: the card adds no line about answering.
    expect(await page!.locator('#remote-question-hint').count()).toBe(0);
    // Told apart by their IDs, since they share a name.
    expect(await choices.locator('.image-chip-id').allTextContents()).toEqual(['img-1', 'img-2']);
    await choices
      .getByRole('listitem')
      .nth(1)
      .getByRole('button', { name: /^Choose/ })
      .click();
    await expect
      .poll(() => page!.evaluate(`window.__answers`))
      .toEqual([{ joinId: 'j1', runId: 'run-1', questionId: 'q1', answer: { assetId: 'img-2' } }]);
  });

  it('shows a guest each choice’s line under its label, and answers with the label (#2537)', async () => {
    await open();
    await page!.evaluate(`(() => {
      const s = window.__store;
      s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [{ runId: 'run-1', request: 'Plan it', reply: '', status: 'awaiting-input', activities: [], question: { id: 'q1', text: 'How?', choices: ['A Collection', 'Pages'], choiceDescriptions: ['One shared template.', null] }, result: null }], activeRunId: 'run-1' } });
    })()`);
    const described = page!.getByRole('button', { name: 'A Collection', exact: true });
    await described.waitFor();
    expect(await described.locator('.choice-description').innerText()).toBe('One shared template.');
    expect(await page!.getByRole('button', { name: 'Pages', exact: true }).getAttribute('aria-describedby')).toBeNull();
    await described.click();
    await expect
      .poll(() => page!.evaluate(`window.__answers`))
      .toEqual([{ joinId: 'j1', runId: 'run-1', questionId: 'q1', answer: 'A Collection' }]);
  });

  it('stops the guest’s edit and keeps its changes, and can still undo them until it ends (#6943)', async () => {
    await open();
    await running('run-1');
    const strip = page!.locator('.run-strip');
    const keep = strip.getByRole('button', { name: 'Stop and keep' });
    const undo = strip.getByRole('button', { name: 'Stop and undo' });
    const stops = () => page!.evaluate('window.__stops.map((s) => s.args)');
    await page!.evaluate(
      '(() => { const s = window.__store; s.setState({ remoteAi: { ...s.getState().remoteAi, workingSince: Date.now() - 90000 } }); })()'
    );
    expect(await strip.locator('.run-elapsed').innerText()).toBe('Working for 1 minute');
    await keep.click();
    expect(await stops()).toEqual([['j1', 'run-1', 'keep']]);
    // Said aloud, and shown at once, before the host says so: the one left is Stop and undo.
    await page!.getByText('Stopping. Its changes so far are being checked, then kept.', { exact: true }).waitFor({ state: 'attached' });
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and keeping changes');
    expect(await keep.count()).toBe(0);
    await undo.click();
    expect(await stops()).toEqual([
      ['j1', 'run-1', 'keep'],
      ['j1', 'run-1']
    ]);
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and undoing changes');
    expect(await strip.getByRole('button').count()).toBe(0);
    // The first answer, late, changes nothing; the second not delivered, the guest can press again.
    await page!.evaluate('window.__stops[0].answer(true)');
    expect(await strip.getByRole('button').count()).toBe(0);
    await page!.evaluate('window.__stops[1].answer(false)');
    await undo.waitFor();
    // Stop and keep reached the host all the same: it is not offered again, and the strip goes on saying so.
    expect(await keep.count()).toBe(0);
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and keeping changes');
    const toasts = () => page!.evaluate('window.__store.getState().toasts.map((t) => t.text)');
    expect(await toasts()).toEqual(['Its changes couldn’t be undone. Try again.']);
    // Told by the host that it is keeping them, the strip says it however the panel was opened.
    await page!.evaluate(
      `(() => { const s = window.__store, ai = s.getState().remoteAi; s.setState({ remoteAi: { ...ai, turns: ai.turns.map((t) => ({ ...t, status: 'validating', keeping: true })) } }); })()`
    );
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and keeping changes');
    expect(await strip.getByRole('button').count()).toBe(1);
    expect(await undo.isVisible()).toBe(true);
  });

  it('lets go of the question a guest’s edit waits on once it is stopped to keep its changes (#6943)', async () => {
    await open();
    await page!.evaluate(`(() => {
      const s = window.__store;
      s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [{ runId: 'run-1', request: 'Plan it', reply: '', status: 'awaiting-input', activities: [], question: { id: 'q1', text: 'How?', choices: ['A Collection', 'Pages'] }, result: null }], activeRunId: 'run-1' } });
    })()`);
    const choice = page!.getByRole('button', { name: 'Pages', exact: true });
    await choice.waitFor();
    await page!.locator('.run-strip').getByRole('button', { name: 'Stop and keep' }).click();
    await choice.waitFor({ state: 'detached' });
    expect(await page!.locator('.run-strip .run-phase').innerText()).toBe('Stopping and keeping changes');
  });

  it('says nothing of a Stop and keep that failed once Stop and undo was pressed, and offers both again when both did (#6943)', async () => {
    await open();
    await running('run-1');
    const strip = page!.locator('.run-strip');
    const toasts = () => page!.evaluate('window.__store.getState().toasts.map((t) => t.text)');
    await strip.getByRole('button', { name: 'Stop and keep' }).click();
    await strip.getByRole('button', { name: 'Stop and undo' }).click();
    await page!.evaluate('window.__stops[0].answer(false)');
    expect(await toasts()).toEqual([]);
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and undoing changes');
    await page!.evaluate('window.__stops[1].answer(false)');
    await strip.getByRole('button', { name: 'Stop and keep' }).waitFor();
    expect(await strip.getByRole('button').count()).toBe(2);
    expect(await toasts()).toEqual(['It couldn’t be stopped. Try again.']);
  });

  it('says what each choice allows when a guest’s widening question also offers one page alone (#3179)', async () => {
    await open();
    const ask = (choices: string[]) =>
      page!.evaluate(`(() => {
        const s = window.__store;
        s.setState({ remoteAi: { ...s.getState().remoteAi, turns: [{ runId: 'run-1', request: 'Fix it', reply: '', status: 'awaiting-input', activities: [], question: { id: 'q1', text: 'May I change more?', choices: ${JSON.stringify(choices)}, widen: true }, result: null }], activeRunId: 'run-1' } });
      })()`);
    const note = page!.locator('#remote-question-scope');
    await ask(['Yes, allow changes across the whole site', 'Just Our Story', 'No, only change the selection']);
    await expect
      .poll(() => note.textContent())
      .toBe(' Yes lets this request change the whole site. Just Our Story allows that page alone, for this request only.');
    await ask(['Yes, allow changes across the whole site', 'No, only change Home']);
    await expect.poll(() => note.textContent()).toBe(' Yes lets this request change the whole site.');
  });
});
