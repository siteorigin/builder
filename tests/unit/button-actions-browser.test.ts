/**
 * Buttons that copy text or call the site's own API endpoint (#5392), in a real browser. On the website, a click copies
 * the text, or calls the endpoint once with a GET, and a status message says what happened (copied, couldn't copy,
 * working, done, failed), for screen readers too, while the button keeps its name, one message at a time. In the
 * editor, with the real preview bridge, nothing runs in Edit, nor in a frame the editor only shows the page in; the
 * canvas's Preview runs it, as does a live session guest's viewer.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { bundle, removeRendered, serverHtml } from './generated-site';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://actions.test';
const SESSION = 'so-test';

/** Home with a button that copies a coupon code and one that checks stock at the site's /api/stock. */
function project(): ProjectState {
  let s = createStarterState('business', 'Test Studio', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const ops: EditOperation[] = [
    { type: 'node.insert', owner, primitive: 'button', newNodeId: 'n_copy', text: 'Copy the code', index: 0 } as EditOperation,
    { type: 'node.insert', owner, primitive: 'button', newNodeId: 'n_stock', text: 'Check stock', index: 1 } as EditOperation,
    { type: 'node.setContent', owner, nodeId: 'n_copy', field: 'clickAction', value: { kind: 'copy', text: 'SAVE10\n' } },
    { type: 'node.setContent', owner, nodeId: 'n_stock', field: 'clickAction', value: { kind: 'api', route: '/api/stock' } }
  ];
  s = applyOperations(s, ops).state;
  return s;
}

afterAll(removeRendered);

describe.skipIf(!browserInstalled)('button actions in a browser', () => {
  let browser: Browser;
  let script: string;
  let ssr: string;
  beforeAll(async () => {
    const s = project();
    const clean = generateProject(s);
    const dev = generateProject(s, { instrument: true });
    ssr = await serverHtml(clean, 'button-actions-browser-');
    script = await bundle(clean, dev);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  interface Opened {
    page: Page;
    site: Frame;
    problems: string[];
    /** The requests that reached /api/stock. */
    calls: string[];
    /** How the next call to /api/stock is answered: `moved` sends it on to /sign-in, which answers 200. */
    answer: { status: number; hold?: Promise<void>; moved?: boolean };
  }

  /**
   * The website (`clean`, the page on its own), the editor's variant in a frame of a stand-in editor with the bridge
   * (`dev`), or the editor's variant in a live session guest's viewer frame, which has no bridge (`guest`).
   */
  async function open(variant: 'clean' | 'dev' | 'guest'): Promise<Opened> {
    const page = await browser.newPage();
    const problems: string[] = [];
    const calls: string[] = [];
    const answer: Opened['answer'] = { status: 200 };
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    // The clipboard, as the browser gives it to a page: what is written is kept, or refused when the test says so. And
    // how each call asks to be redirected, which the routes below never see (a route sees only a chain's first request).
    await page.addInitScript(`
      window.copied = [];
      window.redirects = [];
      const fetched = window.fetch;
      window.fetch = (input, init) => (window.redirects.push(init && init.redirect), fetched(input, init));
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => window.refuseClipboard ? Promise.reject(new DOMException('Denied', 'NotAllowedError')) : (window.copied.push(t), Promise.resolve()) } });
    `);
    const site = `<!doctype html><html lang="en" class="so-js"><head></head><body><div id="app">${variant === 'clean' ? ssr : ''}</div></body></html>`;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/api/stock') {
        calls.push(route.request().method());
        await answer.hold;
        if (answer.moved) return route.fulfill({ status: 302, headers: { location: '/sign-in' }, body: '' });
        return route.fulfill({ status: answer.status, contentType: 'application/json', body: '{"inStock":true}' });
      }
      if (url.pathname === '/sign-in') return route.fulfill({ contentType: 'text/html', body: '<p>Sign in</p>' });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.pathname === '/site') return route.fulfill({ contentType: 'text/html', body: site });
      if (url.pathname === '/') {
        const editor = `<!doctype html><title>Editor</title><iframe name="${SESSION}" src="/site" style="width:1000px;height:700px;border:0"></iframe>`;
        return route.fulfill({ contentType: 'text/html', body: variant === 'clean' ? site : editor });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    let frame = page.mainFrame();
    if (variant !== 'clean') {
      await expect.poll(() => page.frame({ name: SESSION })?.url()).toBe(`${ORIGIN}/site`);
      frame = page.frame({ name: SESSION })!;
      await frame.waitForLoadState();
    }
    await frame.addScriptTag({ url: '/app.js', type: 'module' });
    await frame.waitForFunction('typeof window.startSite === "function"');
    // The relay's reload bridge marks a guest's frame before the site starts, and the editor's bridge stays out of it.
    if (variant === 'guest') await frame.evaluate('window.__siteoriginLiveViewer = true');
    await frame.evaluate(`window.startSite(${JSON.stringify(variant === 'clean' ? 'clean' : 'dev')})`);
    if (variant === 'dev') {
      await frame.addScriptTag({ url: '/bridge.js', type: 'module' });
      await frame.waitForFunction('window.__siteoriginBridge === true && document.documentElement.hasAttribute("data-so-editing")');
    }
    return { page, site: frame, problems, calls, answer };
  }

  /** The editor switching the preview between Edit and Preview: `canvas` for the canvas's own frame. */
  async function mode({ page, site }: Opened, to: 'edit' | 'preview', canvas: boolean) {
    await page.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ protocolVersion: 1, sessionId: SESSION, type: 'mode', payload: { mode: to, canvas } })}, '*')`
    );
    await site.waitForFunction(`document.documentElement.hasAttribute('data-so-editing') === ${to === 'edit'}`);
  }

  /** The status message beside each button, in order. */
  const statuses = (site: Frame) =>
    site.evaluate(`[...document.querySelectorAll('[role="status"].so-action-status')].map((s) => s.textContent.trim())`) as Promise<
      string[]
    >;

  it('copies the text as written and says so, and says when the browser refuses', async () => {
    const { page, site, problems } = await open('clean');
    try {
      const copy = site.getByRole('button', { name: 'Copy the code' });
      await copy.click();
      await expect.poll(() => site.evaluate('window.copied')).toEqual(['SAVE10\n']);
      await expect.poll(async () => (await statuses(site))[0]).toBe('Copied to the clipboard.');
      // The button keeps its own name: the message is said beside it.
      expect(await copy.getAttribute('aria-label')).toBeNull();
      expect(await copy.textContent()).toBe('Copy the code');
      await site.evaluate('window.refuseClipboard = true');
      await copy.press('Enter');
      await expect.poll(async () => (await statuses(site))[0]).toBe('Couldn’t copy to the clipboard.');
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('calls the endpoint once with a GET, says it is working, then whether it answered', async () => {
    const opened = await open('clean');
    const { page, site, problems, calls, answer } = opened;
    try {
      const stock = site.getByRole('button', { name: 'Check stock' });
      let release!: () => void;
      answer.hold = new Promise((r) => (release = r));
      await stock.click();
      await expect.poll(async () => (await statuses(site))[1]).toBe('Working…');
      expect(await stock.getAttribute('aria-busy')).toBe('true');
      // A click while it waits calls nothing more.
      await stock.click();
      release();
      await expect.poll(async () => (await statuses(site))[1]).toBe('Done.');
      expect(calls).toEqual(['GET']);
      expect(await stock.getAttribute('aria-busy')).toBeNull();
      answer.hold = undefined;
      answer.status = 500;
      await stock.click();
      await expect.poll(async () => (await statuses(site))[1]).toBe('Something went wrong. Please try again.');
      expect(calls).toEqual(['GET', 'GET']);
      // Sent on elsewhere (a sign-in page, say) is not an answer: every call refuses a redirect, so it fails.
      answer.status = 200;
      answer.moved = true;
      await stock.click();
      await expect.poll(() => calls.length).toBe(3);
      await expect.poll(async () => (await statuses(site))[1]).toBe('Something went wrong. Please try again.');
      expect(await site.evaluate('window.redirects')).toEqual(['error', 'error', 'error']);
      // One message at a time: another button's takes its place.
      await site.getByRole('button', { name: 'Copy the code' }).click();
      await expect.poll(async () => (await statuses(site)).filter(Boolean)).toEqual(['Copied to the clipboard.']);
      expect(problems.filter((p) => !p.includes('500') && !p.includes('redirect'))).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('in the editor runs nothing in Edit or in a frame it only shows the page in, and runs in the canvas’s Preview', async () => {
    const opened = await open('dev');
    const { page, site, calls } = opened;
    try {
      const stock = site.getByRole('button', { name: 'Check stock' });
      const copy = site.getByRole('button', { name: 'Copy the code' });
      // Edit: the click selects.
      await stock.click();
      await copy.click();
      await page.waitForTimeout(200);
      expect(calls).toEqual([]);
      expect(await site.evaluate('window.copied')).toEqual([]);
      // Preview in a frame that is not the canvas (a component's preview, Insert): says where it works, calls nothing.
      await mode(opened, 'preview', false);
      await stock.click();
      await expect.poll(async () => (await statuses(site))[1]).toBe('This button works in Preview.');
      await copy.click();
      await expect.poll(async () => (await statuses(site))[0]).toBe('This button works in Preview.');
      expect(calls).toEqual([]);
      expect(await site.evaluate('window.copied')).toEqual([]);
      // The canvas's Preview runs them as a visitor's click does.
      await mode(opened, 'preview', true);
      await stock.click();
      await expect.poll(async () => (await statuses(site))[1]).toBe('Done.');
      expect(calls).toEqual(['GET']);
      await copy.click();
      await expect.poll(() => site.evaluate('window.copied')).toEqual(['SAVE10\n']);
      // Back to Edit, nothing runs again.
      await mode(opened, 'edit', true);
      await stock.click();
      await page.waitForTimeout(200);
      expect(calls).toEqual(['GET']);
    } finally {
      await page.close();
    }
  });

  it('runs for a live session guest, whose viewer has no editor bridge, as for a visitor', async () => {
    const { page, site, calls } = await open('guest');
    try {
      await site.getByRole('button', { name: 'Check stock' }).click();
      await expect.poll(async () => (await statuses(site))[1]).toBe('Done.');
      expect(calls).toEqual(['GET']);
      await site.getByRole('button', { name: 'Copy the code' }).click();
      await expect.poll(() => site.evaluate('window.copied')).toEqual(['SAVE10\n']);
      await expect.poll(async () => (await statuses(site))[0]).toBe('Copied to the clipboard.');
      // Refused, it says so as it would to a visitor, not as the editor's own frame does.
      await site.evaluate('window.refuseClipboard = true');
      await site.getByRole('button', { name: 'Copy the code' }).click();
      await expect.poll(async () => (await statuses(site))[0]).toBe('Couldn’t copy to the clipboard.');
    } finally {
      await page.close();
    }
  });
});
