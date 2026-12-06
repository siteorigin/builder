/**
 * A new project's home page shown before its preview runs (#3832), in a real headless Chromium: served from memory as
 * the preview would serve it, mounted in its layout with the bridge, and pictured as the hidden window pictures a page
 * kept from a project's last opening (src/main/kept-page-shot.ts), in the starter's chosen style variation.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type CDPSession } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import { ProjectSession } from '../../src/main/project/session';
import { serveStarterPage, starterHomeFile, STARTER_PAGE_HEADER, type StarterPageServer } from '../../src/main/starter-page';
import { shootKeptPage } from '../../src/main/kept-page-shot';
import type { CdpPage } from '../../src/main/review-shot';
import type { KeptFrame } from '../../src/shared/kept-page';

vi.setConfig({ testTimeout: 60_000 });
const browserInstalled = existsSync(chromium.executablePath());
let browser: Browser;
const dirs: string[] = [];
const sessions: ProjectSession[] = [];
const servers: StarterPageServer[] = [];

beforeAll(async () => {
  if (browserInstalled) browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  for (const s of servers) s.close();
  for (const s of sessions) await s.close().catch(() => undefined);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A new project made from `starter`, written to a folder of its own, and its home page served. */
async function served(starter: string, variation?: string, name = 'Harbour Lane') {
  const dir = mkdtempSync(join(tmpdir(), 'so-starter-page-'));
  dirs.push(dir);
  const session = await ProjectSession.starting(dir, createStarterState(starter, name, false, undefined, variation)).writeNew();
  sessions.push(session);
  const files = generateProject(session.state, { instrument: true });
  expect(starterHomeFile(session.state, files)).toBe('src/routes/+page.svelte');
  const server = await serveStarterPage({ dir, files, route: '/' });
  servers.push(server);
  return { server, session };
}

/** The page opened as the hidden window opens it: the server's secret on every request, through a DevTools session. */
async function open(server: StarterPageServer, frame: Partial<KeptFrame> = {}) {
  // As the app's hidden window is: Electron's, so the editor's variant of the page loads its bridge.
  const context = await browser.newContext({ viewport: null, extraHTTPHeaders: server.headers, userAgent: `Mozilla/5.0 Chrome/140.0.0.0 Electron/45.4.1 Safari/537.36` });
  const p = await context.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  for (const name of ['Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFinished', 'Network.loadingFailed', 'Page.loadEventFired'] as const)
    s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
  const cdp: CdpPage = { send: (method, params) => s.send(method as 'Page.enable', params as never), listen: (l) => (listeners.add(l), () => void listeners.delete(l)) };
  const shot = await shootKeptPage(cdp, new URL('/', server.origin).href, { pageId: 'home', route: '/', width: 1200, height: 800, scale: 1, dpr: 1, scheme: 'light', ...frame }, { name: 'so-measure-kept-page' });
  return { shot, page: p, errors, close: () => context.close() };
}

describe.skipIf(!browserInstalled)('a new project’s home page before its preview runs (#3832)', () => {
  it('is pictured whole: mounted in its layout with the bridge in Edit, its stylesheets and fonts loaded, nothing failing', async () => {
    const { server } = await served('business');
    const { shot, page, errors, close } = await open(server);
    try {
      expect(shot.ok ? 'ok' : shot.why).toBe('ok');
      expect(errors).toEqual([]);
      const seen = (await page.evaluate(`({
        editing: document.documentElement.hasAttribute('data-so-editing'),
        scripts: document.documentElement.classList.contains('so-js'),
        header: document.querySelector('header')?.textContent ?? '',
        main: document.querySelector('main#main')?.children.length ?? 0,
        sheets: document.styleSheets.length,
        fonts: document.fonts.status
      })`)) as { editing: boolean; scripts: boolean; header: string; main: number; sheets: number; fonts: string };
      expect(seen.editing).toBe(true);
      expect(seen.scripts).toBe(true);
      expect(seen.header).toContain('Harbour Lane');
      expect(seen.main).toBeGreaterThan(0);
      expect(seen.sheets).toBeGreaterThanOrEqual(5);
      expect(seen.fonts).toBe('loaded');
    } finally {
      await close();
    }
  });

  it('is in the style variation the project was made in', async () => {
    const plain = await served('business');
    const varied = createStarterState('business', 'Harbour Lane', false);
    const variation = (await import('@catalogue/index')).findTheme(varied.site.themeId)!.styleVariations!.find((v) => v.tokens && Object.keys(v.tokens).length)!;
    const styled = await served('business', variation.id);
    const tokenOf = async (server: StarterPageServer) => {
      const { shot, page, close } = await open(server);
      try {
        expect(shot.ok).toBe(true);
        return (await page.evaluate(`getComputedStyle(document.body).backgroundColor + ' ' + getComputedStyle(document.body).fontFamily`)) as string;
      } finally {
        await close();
      }
    };
    expect(await tokenOf(styled.server)).not.toBe(await tokenOf(plain.server));
  });

  it('answers nothing without the secret the hidden window carries', async () => {
    const { server } = await served('studio');
    const plain = await fetch(new URL('/', server.origin));
    expect(plain.status).toBe(403);
    const wrong = await fetch(new URL('/', server.origin), { headers: { [STARTER_PAGE_HEADER]: 'nope' } });
    expect(wrong.status).toBe(403);
    const right = await fetch(new URL('/', server.origin), { headers: server.headers });
    expect(right.status).toBe(200);
    // Nothing outside the project's own files and the app's Svelte.
    const out = await fetch(new URL('/@siteorigin-svelte/src/../package.json', server.origin), { headers: server.headers });
    expect(out.status).toBe(404);
    const up = await fetch(new URL('/%2e%2e/%2e%2e/etc/hosts', server.origin), { headers: server.headers });
    expect(up.status).toBe(404);
  });

  it('is pictured for every starter that has a home page of its own', async () => {
    for (const starter of ['studio', 'journal']) {
      const { server } = await served(starter);
      const { shot, errors, close } = await open(server, { width: 800, height: 600, scale: 2, dpr: 2 });
      try {
        expect([starter, shot.ok ? 'ok' : shot.why, errors]).toEqual([starter, 'ok', []]);
      } finally {
        await close();
      }
    }
  });
});
