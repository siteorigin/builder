/**
 * Dialogs whose code loads the first time they show (lib/deferred.tsx): the skeleton stands in at once, the dialog takes
 * its place without a second entrance, Escape and focus behave as for any dialog and focus goes back to what opened the
 * skeleton, a later showing renders the dialog at once, and a failed load offers to try again. The skeleton cannot be
 * dismissed while it loads, and a dialog opened over it (a confirmation) stays on top until it closes. The real Modal,
 * skeleton and stylesheets run in a real browser; each load is a promise the test settles.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://deferred-dialog.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = `
import ${renderer('styles/index.css')};
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal } from ${renderer('components/ui')};
import { deferred } from ${renderer('lib/deferred')};
import { DialogSkeleton } from ${renderer('panels/DialogSkeleton')};

// Each load waits for the test: window.settle(name, ok) settles the oldest load asked for under that name.
const waiting = { dialog: [], flaky: [] };
window.loads = { dialog: 0, flaky: 0 };
window.settle = (name, ok) => waiting[name].shift()(ok);
const loader = (name, Real) => () => {
  window.loads[name]++;
  return new Promise((done, fail) => waiting[name].push((ok) => (ok ? done(Real) : fail(new Error('no chunk')))));
};
function Real({ onClose }) {
  return h(Modal, { title: 'The real dialog', onClose }, h('input', { 'aria-label': 'Real field', 'data-autofocus': '' }));
}
const skeleton = ({ onClose }, load) => h(DialogSkeleton, { title: 'Loading dialog', onClose, load });
const Dialog = deferred(loader('dialog', Real), skeleton, { dialog: true });
const Flaky = deferred(loader('flaky', Real), skeleton, { dialog: true });

function App() {
  const [shown, setShown] = useState(null);
  // A confirmation over whatever is open, as a request to quit with work pending asks (window.confirmOver()).
  const [confirming, setConfirming] = useState(false);
  window.confirmOver = () => setConfirming(true);
  const close = () => setShown(null);
  return h('div', null,
    h('button', { onClick: () => setShown('dialog') }, 'Open dialog'),
    h('button', { onClick: () => setShown('flaky') }, 'Open flaky'),
    shown === 'dialog' && h(Dialog, { onClose: close }),
    shown === 'flaky' && h(Flaky, { onClose: close }),
    confirming && h(Modal, { title: 'Confirm', onClose: () => setConfirming(false) }, h('button', { 'data-autofocus': '' }, 'Leave')));
}
createRoot(document.getElementById('root')).render(h(App));
`;

const bridge = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'deferred-dialog',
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
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The test page did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('a dialog loaded on first use', { timeout: 120_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(): Promise<{ page: Page; errors: string[] }> {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundled.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${bridge}</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: 'Open dialog' }).waitFor();
    return { page, errors };
  }

  /** The open dialog's backdrop: whether it was marked as taking a skeleton's place, and the animations it runs. */
  const backdrop = (page: Page) =>
    page.evaluate(`(() => {
      const b = document.querySelector('.overlay-backdrop');
      return b && { settled: b.classList.contains('settled'), animations: [getComputedStyle(b).animationName, getComputedStyle(b.querySelector('.modal')).animationName] };
    })()`);
  /** What has focus: its accessible name or its text. */
  const focused = (page: Page, attr?: string) =>
    page.evaluate(attr ? `document.activeElement?.getAttribute(${JSON.stringify(attr)})` : 'document.activeElement?.textContent');
  /** Settle the oldest load asked for under `name`. */
  const settle = (page: Page, name: string, ok: boolean) => page.evaluate(`window.settle(${JSON.stringify(name)}, ${ok})`);
  const loads = (page: Page, name: string) => page.evaluate(`window.loads[${JSON.stringify(name)}]`);

  it('shows the skeleton, then the dialog in its place, and gives focus back to what opened it', async () => {
    const { page, errors } = await open();
    const trigger = page.getByRole('button', { name: 'Open dialog' });
    await trigger.click();
    // The skeleton, at once, with its entrance; the dialog's code is being asked for.
    await page.getByRole('dialog', { name: 'Loading dialog' }).waitFor();
    expect(await backdrop(page)).toEqual({ settled: false, animations: ['fade-in', 'pop-in'] });
    expect(await loads(page, 'dialog')).toBe(1);
    expect(await page.evaluate("!!document.activeElement?.closest('.modal')")).toBe(true);
    // While it loads, it stays: Escape, its close button and the backdrop do nothing.
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    expect(await page.getByRole('button', { name: 'Close' }).isDisabled()).toBe(true);
    expect(await page.getByRole('dialog', { name: 'Loading dialog' }).count()).toBe(1);

    await settle(page, 'dialog', true);
    await page.getByRole('dialog', { name: 'The real dialog' }).waitFor();
    // One dialog on screen, taking the skeleton's place without an entrance of its own, its field focused.
    expect(await page.locator('.overlay-backdrop').count()).toBe(1);
    expect(await backdrop(page)).toEqual({ settled: true, animations: ['none', 'none'] });
    await expect.poll(() => focused(page, 'aria-label')).toBe('Real field');

    // Escape closes it, and the focus is back on the button that opened the skeleton, not lost with it.
    await page.keyboard.press('Escape');
    await page.locator('.overlay-backdrop').waitFor({ state: 'detached' });
    await expect.poll(() => focused(page)).toBe('Open dialog');

    // Shown again: the dialog itself at once, with its own entrance, and its code is not asked for again.
    await trigger.click();
    await page.getByRole('dialog', { name: 'The real dialog' }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Loading dialog' }).count()).toBe(0);
    expect(await backdrop(page)).toEqual({ settled: false, animations: ['fade-in', 'pop-in'] });
    expect(await loads(page, 'dialog')).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(() => focused(page)).toBe('Open dialog');
    expect(errors).toEqual([]);
  });

  it("keeps a dialog opened over the skeleton on top, and takes the skeleton's place once it closes", async () => {
    const { page, errors } = await open();
    await page.getByRole('button', { name: 'Open dialog' }).click();
    await page.getByRole('dialog', { name: 'Loading dialog' }).waitFor();
    await page.evaluate('window.confirmOver()');
    await expect.poll(() => focused(page)).toBe('Leave');

    // Loaded with the confirmation open: the skeleton stays under it, and the confirmation stays live.
    await settle(page, 'dialog', true);
    await page.waitForTimeout(200);
    expect(await page.getByRole('dialog', { name: 'The real dialog' }).count()).toBe(0);
    expect(await page.getByRole('dialog', { name: 'Loading dialog' }).count()).toBe(1);
    expect(await page.locator('[inert]').getByRole('button', { name: 'Leave' }).count()).toBe(0);
    expect(await focused(page)).toBe('Leave');

    // The confirmation closed: the dialog takes the skeleton's place, and focus goes back to what opened it in the end.
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'The real dialog' }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Loading dialog' }).count()).toBe(0);
    expect(await backdrop(page)).toEqual({ settled: true, animations: ['none', 'none'] });
    await page.keyboard.press('Escape');
    await expect.poll(() => focused(page)).toBe('Open dialog');
    expect(errors).toEqual([]);
  });

  it('says a load failed and loads it again when asked', async () => {
    const { page, errors } = await open();
    await page.getByRole('button', { name: 'Open flaky' }).click();
    await page.getByRole('dialog', { name: 'Loading dialog' }).waitFor();
    await settle(page, 'flaky', false);
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    // Failed, it can be closed again.
    expect(await page.getByRole('button', { name: 'Close' }).isEnabled()).toBe(true);
    await retry.click();
    await page.getByRole('status').waitFor();
    expect(await loads(page, 'flaky')).toBe(2);
    await settle(page, 'flaky', true);
    await page.getByRole('dialog', { name: 'The real dialog' }).waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => focused(page)).toBe('Open flaky');
    expect(errors).toEqual([]);
  });
});
