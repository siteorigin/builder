/**
 * The preview check of a changed code component's motion (#3512) in a real headless Chromium, through a DevTools
 * session as the app's hidden window runs it (src/main/motion-check.ts), with the real preview bridge and the editor's
 * own variant of the motion helpers on the page. Each page is loaded with motion welcome and with reduced motion: a
 * component written with the helpers shows everything in both; a hand-rolled observer that ignores reduced motion
 * hides what is below the screen from those who ask for it; a reveal that never plays hides its content once the
 * motion has settled; content hidden in both while the rest shows (a preview on hover) is hidden by design.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type CDPSession } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { motionCss, motionJs } from '@generator/motion';
import { StaticPreviews } from '../../src/main/static-preview';
import type { CdpPage } from '../../src/main/review-shot';
import { checkMotionOnPage, compareMotion, type MotionItem } from '../../src/main/motion-check';
import type { MotionTarget } from '../../src/shared/motion-check';

const browserInstalled = existsSync(chromium.executablePath());
const bridge = readFileSync(resolve('src/runtime/bridge.client.js'), 'utf8');
const TARGET: MotionTarget = { ctx: 'page:p', node: 'n_hero' };

let root = '';
let server = '';
let browser: Browser;
const previews = new StaticPreviews();

/** A page of the preview: the bridge, the helpers' rules and module, and a code placement holding `inner`. */
const page = (inner: string, opts: { css?: string; script?: string } = {}) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;font:20px/1.4 sans-serif}${motionCss()}${opts.css ?? ''}</style></head><body>
<main id="main"><div style="display: contents" data-so-ctx="page:p" data-so-node="n_hero" data-so-code="true">${inner}</div></main>
<script type="module" src="/bridge.js"></script>
<script type="module">${motionJs(true)}
${opts.script ?? ''}</script></body></html>`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-motion-check-'));
  const put = (rel: string, body: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put('bridge.js', bridge);
  // A hero on screen, then a card and a short list far below it, brought in with the helpers as `use:` calls them.
  put(
    'helpers/index.html',
    page('<section><h1 id="h">Quiet rooms by the sea</h1><p id="intro">Six cabins, one long shore.</p></section><div style="height:1600px"></div><div id="card">A card below the screen</div><ul id="list"><li>One</li><li>Two</li><li>Three</li></ul><div style="height:600px"></div>', {
      script: "revealWords(document.getElementById('h')); reveal(document.getElementById('intro'), { effect: 'fade', delay: 1 }); reveal(document.getElementById('card')); reveal(document.getElementById('list'), { stagger: true });"
    })
  );
  // Its own observer, which ignores reduced motion: what is below the screen shows only once scrolled to.
  put(
    'observer/index.html',
    page('<h1>Our projects</h1><div style="height:1600px"></div><div class="card">Harbour house</div><div class="card">Hill studio</div>', {
      css: '.card{opacity:0;transform:translateY(12px);transition:opacity .3s,transform .3s}.card.in{opacity:1;transform:none}',
      script: "const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) e.target.classList.add('in'); }); for (const c of document.querySelectorAll('.card')) io.observe(c);"
    })
  );
  // A reveal that never plays: its title shows only for a visitor who asks for reduced motion.
  put('never/index.html', page('<h1 class="title">Welcome home</h1><p>Read on.</p>', { css: '.title{opacity:0}@media (prefers-reduced-motion: reduce){.title{opacity:1}}' }));
  // A picture shown only while its row is pointed at: hidden with and without motion, by design.
  put('hover/index.html', page('<ul><li class="row"><a href="#a">Harbour house</a><img class="preview" alt="The harbour house" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40"></li></ul>', { css: '.preview{opacity:0}.row:hover .preview{opacity:1}' }));
  server = await previews.serve(root);
  if (browserInstalled) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  previews.stopAll();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh page and a DevTools session on it, as the app opens a fresh hidden window for each check. */
async function check(route: string, targets: MotionTarget[] = [TARGET]) {
  const context = await browser.newContext({ viewport: null });
  const p = await context.newPage();
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  s.on('Page.loadEventFired', (params: unknown) => listeners.forEach((l) => l('Page.loadEventFired', params as Record<string, unknown>)));
  const cdp: CdpPage = { send: (method, params) => s.send(method as 'Page.enable', params as never), listen: (l) => (listeners.add(l), () => void listeners.delete(l)) };
  try {
    return await checkMotionOnPage(cdp, new URL(route, server).href, { name: 'so-measure-motion', targets, width: 800, height: 600 });
  } finally {
    await context.close();
  }
}

describe.skipIf(!browserInstalled)('the motion check in a headless browser (#3512)', () => {
  it('finds everything a component written with the helpers shows, with motion and with reduced motion', async () => {
    const r = await check('/helpers/');
    expect(r).toMatchObject({ status: 'shown' });
    // The heading, the intro, the card and the three list items.
    expect(r.status === 'shown' && r.count).toBeGreaterThanOrEqual(6);
  });

  it('finds what a hand-rolled observer hides from a visitor who asks for reduced motion', async () => {
    expect(await check('/observer/')).toEqual({ status: 'hidden', moving: [], reduced: ['“Harbour house”', '“Hill studio”'] });
  });

  it('finds content a reveal that never plays leaves hidden once the motion settles', async () => {
    expect(await check('/never/')).toEqual({ status: 'hidden', moving: ['“Welcome home”'], reduced: [] });
  });

  it('leaves alone a picture hidden until pointed at, with and without motion', async () => {
    expect(await check('/hover/')).toMatchObject({ status: 'shown', count: 1 });
  });

  it('says it could not check a page that does not show the component', async () => {
    expect(await check('/helpers/', [{ ctx: 'page:p', node: 'n_other' }])).toEqual({ status: 'unchecked', why: 'The component was not found on the page.' });
  });
});

describe('what the two loads of the page found (#3512)', () => {
  const item = (key: string, shown: boolean, waiting = false): MotionItem => ({ key, label: `“${key}”`, shown, waiting });

  it('names content one load shows and the other hides, or does not render at all', () => {
    expect(compareMotion([item('a', true), item('b', false)], [item('a', true), item('b', true)])).toEqual({ status: 'hidden', moving: ['“b”'], reduced: [] });
    expect(compareMotion([item('a', true), item('b', true)], [item('a', true)])).toEqual({ status: 'hidden', moving: [], reduced: ['“b”'] });
  });

  it('counts content hidden in both as hidden by design, unless nothing shows at all', () => {
    expect(compareMotion([item('a', true), item('b', false)], [item('a', true), item('b', false)])).toEqual({ status: 'shown', count: 1 });
    expect(compareMotion([item('a', false)], [item('a', false)])).toEqual({ status: 'hidden', moving: ['“a”'], reduced: ['“a”'] });
  });

  it('leaves what a helper still holds back to the helper', () => {
    expect(compareMotion([item('a', true), item('b', false, true)], [item('a', true), item('b', true)])).toEqual({ status: 'shown', count: 2 });
    expect(compareMotion([], [])).toMatchObject({ status: 'unchecked' });
  });
});
