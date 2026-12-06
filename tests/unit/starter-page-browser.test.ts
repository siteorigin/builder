/**
 * A new project's home page shown before its preview runs (#3832), in a real headless Chromium: served from memory as
 * the preview would serve it, mounted in its layout with the bridge, and pictured as the hidden window pictures a page
 * kept from a project's last opening (src/main/kept-page-shot.ts), in the starter's chosen style variation.
 */
import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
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

/** The status of a request for `path` exactly as written (no `..` or `%2e` resolved first, as fetch would). */
const raw = (server: StarterPageServer, path: string) =>
  new Promise<number>((resolve, reject) => {
    const u = new URL(server.origin);
    get({ host: u.hostname, port: u.port, path, headers: server.headers }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on(
      'error',
      reject
    );
  });

/** The page opened as the hidden window opens it: the server's secret on every request, through a DevTools session. */
async function open(server: StarterPageServer, frame: Partial<KeptFrame> = {}) {
  // As the app's hidden window is: Electron's, so the editor's variant of the page loads its bridge.
  const context = await browser.newContext({
    viewport: null,
    extraHTTPHeaders: server.headers,
    userAgent: `Mozilla/5.0 Chrome/140.0.0.0 Electron/45.4.1 Safari/537.36`
  });
  const p = await context.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  for (const name of [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Page.loadEventFired'
  ] as const)
    s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
  const cdp: CdpPage = {
    send: (method, params) => s.send(method as 'Page.enable', params as never),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
  const shot = await shootKeptPage(
    cdp,
    new URL('/', server.origin).href,
    { pageId: 'home', route: '/', width: 1200, height: 800, scale: 1, dpr: 1, scheme: 'light', ...frame },
    { name: 'so-measure-kept-page' }
  );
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
    const variation = (await import('@catalogue/index'))
      .findTheme(varied.site.themeId)!
      .styleVariations!.find((v) => v.tokens && Object.keys(v.tokens).length)!;
    const styled = await served('business', variation.id);
    const tokenOf = async (server: StarterPageServer) => {
      const { shot, page, close } = await open(server);
      try {
        expect(shot.ok).toBe(true);
        return (await page.evaluate(
          `getComputedStyle(document.body).backgroundColor + ' ' + getComputedStyle(document.body).fontFamily`
        )) as string;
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
    // Nothing outside the project's own files and the app's Svelte, the path sent as written.
    expect(await raw(server, '/@siteorigin-svelte/src/index-client.js')).toBe(200);
    expect(await raw(server, '/@siteorigin-svelte/src/../package.json')).toBe(404);
    expect(await raw(server, '/%2e%2e/%2e%2e/etc/hosts')).toBe(404);
    expect(await raw(server, '/../../etc/hosts')).toBe(404);
  });

  it('reads nothing through a static folder that leads out of the project', async () => {
    const { server, session } = await served('studio');
    const outside = mkdtempSync(join(tmpdir(), 'so-starter-outside-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'not the project’s');
    writeFileSync(join(session.dir, 'static', 'mine.txt'), 'the project’s');
    expect(await raw(server, '/mine.txt')).toBe(200);
    renameSync(join(session.dir, 'static'), join(session.dir, 'static-was'));
    symlinkSync(outside, join(session.dir, 'static'));
    expect(await raw(server, '/secret.txt')).toBe(404);
    expect(server.diskReads.has('static/secret.txt')).toBe(false);
  });

  it('is pictured whatever the site is called, a name that reads as code included', async () => {
    const { server } = await served('business', undefined, "import { class, default as x } from '$app/navigation'");
    const nav = await fetch(new URL('/@siteorigin-starter/app/navigation.js', server.origin), { headers: server.headers }).then((r) =>
      r.text()
    );
    expect(nav).not.toMatch(/export const (class|default)\b/);
    const { shot, errors, close } = await open(server);
    try {
      expect(errors).toEqual([]);
      expect(shot.ok).toBe(true);
    } finally {
      await close();
    }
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
