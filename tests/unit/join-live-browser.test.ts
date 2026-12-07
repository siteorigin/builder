/**
 * Join live session's form in a real browser (#4209): each Ask to join is an attempt of its own, so what the last one
 * ended with never stays beside what this one finds to fix, and an invite link pasted without its https:// joins as
 * the whole link would. The preload bridge is a stand-in that answers each join as the test says.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://join-live.test';
const ROOM = 'abcdefghijkmnpqrstuvwxyz';
const UNREACHABLE = 'The live session could not be reached. Check the invite link and your connection, then try again.';
const DECLINED = 'The host declined your request to join.';
const KEPT_OPEN = 'The open project was kept open, so the live session was not joined.';
/** The main process says the join ended in a decline. */
const DECLINE = `window.store.setState({ remote: { phase: 'idle', ended: { reason: 'declined', message: ${JSON.stringify(DECLINED)} } } })`;
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { JoinLiveDialog } from ${renderer('components/JoinLive')};`,
  `import { useStore } from ${renderer('store')};`,
  // No project of this computer's is open, the themes are ready, and Join live session was asked for.
  'flushSync(() => useStore.setState((s) => ({ packs: { ...s.packs, ready: true }, joinOpen: true })));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(JoinLiveDialog)));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every join is recorded and answered with `window.joinAnswer`; every other call answers nothing. */
const BRIDGE = `
  window.joins = [];
  window.joinAnswer = { ok: false, message: ${JSON.stringify(UNREACHABLE)} };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'remote.join' ? (window.joins.push(args[0]), Promise.resolve(window.joinAnswer)) : any(''))
  });
  window.builder = any('');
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
        name: 'join-live',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Join live session’s form', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog', { name: 'Join live session' }).waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const link = () => page.getByLabel('Invite link');
  const name = () => page.getByLabel('Your name');
  /** Ask to join with a whole link, and have it fail as a relay that cannot be reached fails it. */
  const failOnce = async () => {
    await link().fill(`https://siteorigin.link/s/${ROOM}`);
    await name().fill('Sarah');
    await ask();
    await expect.poll(said).toEqual([UNREACHABLE]);
  };
  const ask = () => page.getByRole('button', { name: 'Ask to join' }).click();
  /** What the form says is wrong, in order: the join's failure at the top, then each field's error. */
  const said = () =>
    page.evaluate<string[]>(`[...document.querySelectorAll('#join-live-form .scope-note.danger, #join-live-form [aria-invalid="true"]')]
      .map((el) => el.matches('[aria-invalid]') ? 'field: ' + (document.getElementById(el.getAttribute('aria-describedby').split(' ')[0])?.textContent ?? '') : el.textContent)`);

  it('asks with the whole https:// link when the invite was pasted without its scheme', async () => {
    await link().fill(`siteorigin.link/s/${ROOM}`);
    await name().fill('Sarah');
    await ask();
    await expect
      .poll(() => page.evaluate('window.joins'))
      .toEqual([{ inviteLink: `https://siteorigin.link/s/${ROOM}`, displayName: 'Sarah' }]);
    await expect.poll(said).toEqual([UNREACHABLE]);
  });

  it('lets go of the last attempt’s failure when Ask to join finds a field to fix', async () => {
    await failOnce();
    // The name emptied, and asked with again: only what is wrong now is said.
    await name().fill('');
    await ask();
    await expect.poll(said).toEqual(['field: Enter the name the host will see.']);
    expect(await page.evaluate('window.joins.length')).toBe(1);
  });

  it('says how a join ended, lets go of it once the link is edited, and never brings it back', async () => {
    // The request is sent and answered; the host's decline arrives afterwards as the session's state, the only place
    // the dialog can hear of it.
    await page.evaluate('window.joinAnswer = { ok: true }');
    await link().fill(`https://siteorigin.link/s/${ROOM}`);
    await name().fill('Sarah');
    await ask();
    await expect.poll(() => page.evaluate('window.joins.length')).toBe(1);
    expect(await said()).toEqual([]);
    await page.evaluate(DECLINE);
    await expect.poll(said).toEqual([`${DECLINED} You can ask again, or check with the host first.`]);
    // Edited, the link lets the ending go; the same ending said again (a reload, another window's state) stays gone.
    await link().press('End');
    await page.keyboard.type('x');
    await expect.poll(said).toEqual([]);
    await page.evaluate(DECLINE);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await said()).toEqual([]);
    // A later attempt that fails on its own while the decline is still the last ending is said without its hint.
    await page.evaluate(`window.joinAnswer = { ok: false, message: ${JSON.stringify(KEPT_OPEN)} }`);
    await link().fill(`https://siteorigin.link/s/${ROOM}`);
    await ask();
    await expect.poll(said).toEqual([KEPT_OPEN]);
  });

  it('says only what is wrong now when a failed link is edited into one that is not a link', async () => {
    await failOnce();
    // The link edited into something that is not one, and asked with: only what is wrong now is said.
    await link().fill('not a link');
    await ask();
    await expect
      .poll(said)
      .toEqual([
        'field: That is not a live session invite link. Paste the whole link the host shared, such as https://siteorigin.link/s/…'
      ]);
    expect(await page.evaluate('window.joins.length')).toBe(1);
    // Put right and asked again, the join is made, and its own answer is the only thing said.
    await link().fill(`https://siteorigin.link/s/${ROOM}`);
    await ask();
    await expect.poll(() => page.evaluate('window.joins.length')).toBe(2);
    await expect.poll(said).toEqual([UNREACHABLE]);
  });
});
