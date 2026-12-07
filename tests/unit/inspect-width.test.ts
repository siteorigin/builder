/**
 * The layout inspection runs the real preview bridge in a real browser frame with classic scrollbars,
 * because the bug it guards against (a scrollbar narrowing the measured viewport) only exists in layout.
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

describe('layout inspection width', () => {
  it.skipIf(!browserInstalled)(
    'measures the full 390px on a tall page, whatever the scrollbar',
    async () => {
      // Require a scrollbar that takes layout space, even when the OS uses overlay scrollbars.
      const browser = await chromium.launch({
        headless: true,
        executablePath: chromium.executablePath(),
        ignoreDefaultArgs: ['--hide-scrollbars'],
        args: ['--disable-features=OverlayScrollbar']
      });
      try {
        const page = await browser.newPage();
        const origin = 'http://inspect.test';
        await page.route(`${origin}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
          // The same page with no bridge, which shows the fixture's scrollbar takes its width. The site's own important
          // rule for its scrollbar is one the editor's rule has to outweigh, during an inspection too.
          if (path === '/frame' || path === '/bare')
            return route.fulfill({
              contentType: 'text/html',
              body: `<!doctype html><html><head><style>html{overflow-y:scroll;scrollbar-width:thin !important}body{margin:0}</style></head><body><main data-so-node="n" data-so-ctx="page:p" style="height:4000px"><h1>Tall</h1></main>${path === '/frame' ? '<script type="module" src="/bridge.js"></script>' : ''}</body></html>`
            });
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>host</title>' });
        });
        await page.goto(`${origin}/`);
        // Runs in the browser, so it is passed as text (the Node project has no DOM types).
        const report = await page.evaluate<{
          viewportWidth: number;
          bare: number;
          bareBar: string;
          before: number;
          after: number;
          priority: string;
        }>(`new Promise((done, fail) => {
        const at = (src, name) => {
          const frame = document.createElement('iframe');
          if (name) frame.name = name;
          Object.assign(frame.style, { position: 'fixed', left: '-10000px', width: '390px', height: '900px', border: '0' });
          frame.src = src;
          document.body.appendChild(frame);
          return frame;
        };
        let bare = 0;
        let bareBar = '';
        let frame = null;
        const control = at('/bare', 'so-measure-bare');
        control.onload = () => {
          bare = control.contentDocument.documentElement.clientWidth;
          bareBar = control.contentWindow.getComputedStyle(control.contentDocument.documentElement).scrollbarWidth;
          frame = at('/frame', 'so-measure-test');
        };
        let before = 0;
        window.addEventListener('message', (e) => {
          // Measured as the bridge says the page is ready, before the editor asks for any inspection.
          if (!frame || e.source !== frame.contentWindow) return;
          if (e.data?.type === 'ready') {
            before = frame.contentDocument.documentElement.clientWidth;
            frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-measure-test', type: 'inspect', payload: { requestId: 'r' } }, '*');
          }
          if (e.data?.type === 'inspectResult' && e.data.payload?.requestId === 'r') {
            const root = frame.contentDocument.documentElement;
            done({ ...e.data.payload.report, bare, bareBar, before, after: root.clientWidth, priority: root.style.getPropertyPriority('scrollbar-width') });
          }
        });
        setTimeout(() => fail(new Error('No inspection result.')), 8000);
      })`);
        // The fixture really does lose width to a scrollbar, but the bridge lays its page out at the full width from
        // the start (#4138), and the inspection measures it so.
        expect(report.bareBar).toBe('thin');
        expect(report.bare).toBeGreaterThan(0);
        expect(report.bare).toBeLessThan(390);
        expect(report.before).toBe(390);
        expect(report.viewportWidth).toBe(390);
        // The editor's rule keeps its weight through the inspection.
        expect(report.after).toBe(390);
        expect(report.priority).toBe('important');
      } finally {
        await browser.close();
      }
    },
    20000
  );
});
