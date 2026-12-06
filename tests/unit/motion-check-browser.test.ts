/**
 * The preview check of a changed code component's motion (#3512) in a real headless Chromium, through a DevTools
 * session as the app's hidden window runs it (src/main/motion-check.ts), with the real preview bridge and the editor's
 * own variant of the motion helpers on the page. Each page is loaded with motion welcome and with reduced motion: a
 * component written with the helpers shows everything in both; a hand-rolled observer that ignores reduced motion
 * hides what is below the screen from those who ask for it; a reveal that never plays hides its content once the
 * motion has settled; content hidden in both while the rest shows (a preview on hover) is hidden by design.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, type Browser, type CDPSession } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { motionCss, motionJs } from '@generator/motion';
import { StaticPreviews } from '../../src/main/static-preview';
import type { CdpPage } from '../../src/main/review-shot';
import { checkMotionOnPage, compareMotion, type MotionItem } from '../../src/main/motion-check';
import type { MotionTarget } from '../../src/shared/motion-check';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const TARGET: MotionTarget = { ctx: 'page:p', node: 'n_hero' };

let root = '';
let server = '';
let browser: Browser;
const previews = new StaticPreviews();

/** A page of the preview: the bridge, the helpers' rules and module, and a code placement holding `inner`. */
const page = (inner: string, opts: { css?: string; script?: string; bridge?: boolean } = {}) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;font:20px/1.4 sans-serif}${motionCss()}${opts.css ?? ''}</style></head><body>
<main id="main"><div style="display: contents" data-so-ctx="page:p" data-so-node="n_hero" data-so-code="true">${inner}</div></main>
${opts.bridge === false ? '' : '<script type="module" src="/bridge.js"></script>'}
<script type="module">${motionJs(true)}
${opts.script ?? ''}</script></body></html>`;
/** Two one-pixel pictures, told apart by colour. */
const GIF_A = 'data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAAACwAAAAAAQABAAACAkQBADs=';
const GIF_B = 'data:image/gif;base64,R0lGODlhAQABAIAAAAD/AAAAACwAAAAAAQABAAACAkQBADs=';
/** A card an observer of its own brings in once it is in view, shown at once to a visitor who asks for reduced motion. */
const OBSERVED = {
  css: '.card{opacity:0;transition:opacity .2s}.card.in{opacity:1}@media (prefers-reduced-motion: reduce){.card{opacity:1}}',
  script:
    "const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) e.target.classList.add('in'); }); for (const c of document.querySelectorAll('.card')) io.observe(c);"
};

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
    page(
      '<section><h1 id="h">Quiet rooms by the sea</h1><p id="intro">Six cabins, one long shore.</p></section><div style="height:1600px"></div><div id="card">A card below the screen</div><ul id="list"><li>One</li><li>Two</li><li>Three</li></ul><div style="height:600px"></div>',
      {
        script:
          "revealWords(document.getElementById('h')); reveal(document.getElementById('intro'), { effect: 'fade', delay: 1 }); reveal(document.getElementById('card')); reveal(document.getElementById('list'), { stagger: true });"
      }
    )
  );
  // Its own observer, which ignores reduced motion: what is below the screen shows only once scrolled to. The cards'
  // text is inside them, so only an ancestor is transparent.
  put(
    'observer/index.html',
    page(
      '<h1>Our projects</h1><div style="height:1600px"></div><div class="card"><p>Harbour house</p></div><div class="card"><p>Hill studio</p></div>',
      {
        css: '.card{opacity:0;transform:translateY(12px);transition:opacity .3s,transform .3s}.card.in{opacity:1;transform:none}',
        script:
          "const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) e.target.classList.add('in'); }); for (const c of document.querySelectorAll('.card')) io.observe(c);"
      }
    )
  );
  // A reveal that never plays: its title shows only for a visitor who asks for reduced motion.
  put(
    'never/index.html',
    page('<h1 class="title">Welcome home</h1><p>Read on.</p>', {
      css: '.title{opacity:0}@media (prefers-reduced-motion: reduce){.title{opacity:1}}'
    })
  );
  // An entrance of its own as the page opens, for those who welcome motion: shown once it has played.
  put(
    'settles/index.html',
    page('<h1 class="title">Quiet rooms</h1>', {
      css: '@media (prefers-reduced-motion: no-preference){.title{animation:rise 1.2s cubic-bezier(0.22,1,0.36,1) both}}@keyframes rise{from{opacity:0;transform:translateY(12px)}}'
    })
  );
  // One that takes far longer than an entrance should: still moving when the check reads it.
  put(
    'slow/index.html',
    page('<h1 class="title">Quiet rooms</h1>', {
      css: '@media (prefers-reduced-motion: no-preference){.title{animation:rise 8s both}}@keyframes rise{from{opacity:0}}'
    })
  );
  // A page whose scripts never ran: what the server wrote shows, with nothing to say about its motion.
  put('static/index.html', page('<h1>Quiet rooms</h1>', { bridge: false }));
  // Text written straight into the placement, and a reveal that opens its height but never plays: cut away until it does.
  put(
    'clipped/index.html',
    page('Loose words<div class="fold"><p>Folded away</p></div>', {
      css: '.fold{height:0;overflow:hidden}@media (prefers-reduced-motion: reduce){.fold{height:auto}}'
    })
  );
  // A working reveal further down than the check scrolls: never reached, so never judged.
  put('far/index.html', page('<h1>Top</h1><div style="height:9000px"></div><div class="card"><p>Far down</p></div>', OBSERVED));
  // Only text written straight into the placement.
  put('loose/index.html', page('Loose words'));
  // A picture taken away for reduced motion, with nothing in its place.
  put(
    'dropped/index.html',
    page(`<p>The harbour at dawn</p><img class="shot" src="${GIF_A}" alt="The harbour" width="40" height="40">`, {
      css: '@media (prefers-reduced-motion: reduce){.shot{display:none}}'
    })
  );
  // Text below a box that clips only sideways: it shows.
  put(
    'sideways/index.html',
    page('<div style="height:20px;overflow-x:clip;overflow-y:visible"><div style="height:200px"></div><p>Below the box</p></div>')
  );
  // Its only content further down than the check scrolls.
  put('beyond/index.html', page('<div style="height:9000px"></div><p class="card">Far down</p>', OBSERVED));
  // A still picture in place of the moving one for reduced motion: the same picture.
  put(
    'still/index.html',
    page(
      `<picture><source media="(prefers-reduced-motion: reduce)" srcset="${GIF_B}"><img src="${GIF_A}" alt="The harbour" width="40" height="40"></picture>`
    )
  );
  // A picture shown only while its row is pointed at: hidden with and without motion, by design.
  put(
    'hover/index.html',
    page(
      '<ul><li class="row"><a href="#a">Harbour house</a><img class="preview" alt="The harbour house" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40"></li></ul>',
      { css: '.preview{opacity:0}.row:hover .preview{opacity:1}' }
    )
  );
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
  const cdp: CdpPage = {
    send: (method, params) => s.send(method as 'Page.enable', params as never),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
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

  it('waits for an entrance of its own to play before reading what shows', async () => {
    expect(await check('/settles/')).toEqual({ status: 'shown', count: 1 });
  });

  it('judges nothing still moving, or on a page whose scripts never ran', async () => {
    expect(await check('/slow/')).toEqual({ status: 'unchecked', why: 'Its motion was still running after three seconds.' });
    expect(await check('/static/')).toEqual({ status: 'unchecked', why: 'The page’s scripts did not start, so its motion never ran.' });
  });

  it('reads text written straight into the placement, and counts what is cut away as hidden', async () => {
    expect(await check('/clipped/')).toEqual({ status: 'hidden', moving: ['“Folded away”'], reduced: [] });
    expect(await check('/loose/')).toEqual({ status: 'shown', count: 1 });
    expect(await check('/sideways/')).toEqual({ status: 'shown', count: 1 });
  });

  it('finds a picture taken away for reduced motion with nothing in its place', async () => {
    expect(await check('/dropped/')).toEqual({ status: 'hidden', moving: [], reduced: ['the picture “The harbour”'] });
  });

  it('leaves alone what the scroll never reached, and a still picture standing in for a moving one', async () => {
    expect(await check('/far/')).toEqual({ status: 'shown', count: 2 });
    expect(await check('/beyond/')).toEqual({ status: 'unchecked', why: 'The check did not reach its content with motion allowed.' });
    expect(await check('/still/')).toEqual({ status: 'shown', count: 1 });
  });

  it('says it could not check a page that does not show the component', async () => {
    expect(await check('/helpers/', [{ ctx: 'page:p', node: 'n_other' }])).toEqual({
      status: 'unchecked',
      why: 'The component was not found on the page.'
    });
  });
});

describe('what the two loads of the page found (#3512)', () => {
  const item = (key: string, shown: boolean, waiting = false): MotionItem => ({ key, label: `“${key}”`, shown, waiting });

  it('names content one load shows and the other hides, or does not render at all, matched by what it is', () => {
    expect(compareMotion([item('a', true), item('b', false)], [item('b', true), item('a', true)])).toEqual({
      status: 'hidden',
      moving: ['“b”'],
      reduced: []
    });
    expect(compareMotion([item('a', true), item('b', true)], [item('a', true)])).toEqual({
      status: 'hidden',
      moving: [],
      reduced: ['“b”']
    });
    expect(compareMotion([item('a', true)], [item('a', true), item('b', true)])).toEqual({
      status: 'hidden',
      moving: ['“b”'],
      reduced: []
    });
    // A picture one load draws in place of another's is not missing.
    const picture = (key: string): MotionItem => ({ ...item(key, true), picture: true });
    expect(compareMotion([item('a', true), picture('moving')], [item('a', true), picture('still')])).toEqual({ status: 'shown', count: 2 });
    // One with nothing in its place is missing.
    expect(compareMotion([item('a', true), picture('moving')], [item('a', true)])).toEqual({
      status: 'hidden',
      moving: [],
      reduced: ['“moving”']
    });
    // A still picture stands in for one moving picture, not for every one.
    expect(compareMotion([item('a', true), picture('one'), picture('two')], [item('a', true), picture('still')])).toEqual({
      status: 'hidden',
      moving: [],
      reduced: ['“two”']
    });
    // Nor does a moving picture the check never reached stand in for one.
    expect(
      compareMotion([item('a', true), { ...picture('far'), waiting: true }], [item('a', true), picture('still'), picture('near')])
    ).toEqual({ status: 'hidden', moving: ['“still”', '“near”'], reduced: [] });
  });

  it('counts content hidden in both as hidden by design, unless nothing shows at all', () => {
    expect(compareMotion([item('b', false), item('a', true)], [item('b', false), item('a', true)])).toEqual({ status: 'shown', count: 1 });
    expect(compareMotion([item('a', false)], [item('a', false)])).toEqual({ status: 'hidden', moving: ['“a”'], reduced: ['“a”'] });
  });

  it('leaves what a helper still holds back to the helper', () => {
    expect(compareMotion([item('a', true), item('b', false, true)], [item('a', true), item('b', true)])).toEqual({
      status: 'shown',
      count: 2
    });
    // Hidden in both, never judged with motion: by design, as any content hidden in both is.
    expect(compareMotion([item('a', true), item('b', false, true)], [item('a', true), item('b', false)])).toEqual({
      status: 'shown',
      count: 1
    });
    expect(compareMotion([], [])).toMatchObject({ status: 'unchecked' });
    // With nothing reached with motion, what reduced motion hides is still found; with nothing hidden there, it is unchecked.
    expect(compareMotion([item('a', false, true)], [item('a', false)])).toEqual({ status: 'hidden', moving: [], reduced: ['“a”'] });
    expect(compareMotion([item('a', false, true)], [item('a', true)])).toMatchObject({ status: 'unchecked' });
  });
});
