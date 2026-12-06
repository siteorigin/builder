/**
 * Review edition pictures (#1133) in a real headless Chromium: the steps the app's hidden window runs
 * (src/main/review-shot.ts), driven through a DevTools session on a page of a website folder served as the review
 * server serves it, under a base path. A page is pictured whole at the width asked for, lazy images included; a page
 * whose font, background image or picture failed is unavailable at that width rather than pictured with a hole.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { chromium, type Browser, type BrowserContext, type CDPSession } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StaticPreviews } from '../../src/main/static-preview';
import { shootReviewPage, type CdpPage } from '../../src/main/review-shot';
import { routeUrl } from '../../src/shared/routes';

const browserInstalled = existsSync(chromium.executablePath());
const FONT = 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2';

let root = '';
let server = '';
let browser: Browser;
const previews = new StaticPreviews();

const page = (title: string, head: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>html,body{margin:0}${head}</style></head><body>${body}</body></html>`;

/** A red band at the very bottom of a page `height` pixels tall, so the picture shows it reached the end. */
const tall = (height: number) =>
  `<div style="height:${height - 40}px;background:#fff">Top</div><div id="end" style="height:40px;background:#f00"></div>`;

async function png(width: number, height: number, color: { r: number; g: number; b: number }) {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .png()
    .toBuffer();
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-review-shot-'));
  const put = (rel: string, body: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  copyFileSync(FONT, (mkdirSync(join(root, 'fonts'), { recursive: true }), join(root, 'fonts/mono.woff2')));
  put('blue.png', await png(40, 40, { r: 0, g: 0, b: 255 }));
  put('corrupt.png', Buffer.from('not a picture at all'));
  put('index.html', page('Home', '', tall(2600)));
  put(
    'narrow/index.html',
    page('Narrow', '.band{height:300px;background:#f00}@media (max-width: 600px){.band{background:#0f0}}', '<div class="band"></div>')
  );
  put(
    'font/index.html',
    page(
      'Font',
      "@font-face{font-family:Mono;src:url(/client/fonts/mono.woff2) format('woff2');font-display:block}body{font-family:Mono}",
      '<p>Settled type</p>'
    )
  );
  put(
    'missing-font/index.html',
    page(
      'Missing font',
      "@font-face{font-family:Gone;src:url(/client/fonts/gone.woff2) format('woff2');font-display:block}body{font-family:Gone}",
      '<p>Never settles</p>'
    )
  );
  // The phone layout shows a background picture the folder does not have; the desktop layout shows none.
  put(
    'phone/index.html',
    page(
      'Phone',
      '.hero{height:200px;background:#fff}@media (max-width: 600px){.hero{background:url(/client/missing-hero.png) #0f0}}',
      '<div class="hero">Hero</div>'
    )
  );
  // A font file the server delivers whole that is no font: no request fails, the face does.
  put(
    'bad-font/index.html',
    page(
      'Bad font',
      "@font-face{font-family:Bad;src:url(/client/corrupt.png) format('woff2');font-display:block}body{font-family:Bad}",
      '<p>Bad type</p>'
    )
  );
  // A background the server delivers whole that cannot be drawn: never among the page's images, nor a failed request.
  put(
    'bad-background/index.html',
    page('Bad background', '.hero{height:200px;background:url(/client/corrupt.png) #ccc}', '<div class="hero">Hero</div>')
  );
  // A background offering two pictures, the one painted at one pixel per pixel there, the other missing.
  put(
    'image-set/index.html',
    page(
      'Image set',
      '.hero{height:200px;background-image:image-set(url(/client/blue.png) 1x, url(/client/missing-2x.png) 2x)}',
      '<div class="hero">Hero</div>'
    )
  );
  // A background on a ::before that is never drawn (it has no content), of a file that arrives but cannot be drawn.
  put(
    'undrawn/index.html',
    page('Undrawn', '.hero{height:200px}.hero::before{content:none;background:url(/client/corrupt.png)}', '<div class="hero">Hero</div>')
  );
  // An image-set() whose painted picture arrives whole but cannot be drawn.
  put(
    'bad-set/index.html',
    page(
      'Bad set',
      '.hero{height:200px;background-image:image-set(url(/client/corrupt.png) 1x, url(/client/blue.png) 2x)}',
      '<div class="hero">Hero</div>'
    )
  );
  put('über/index.html', page('Über', '', '<p>Über uns</p>'));
  put('broken/index.html', page('Broken', '', '<img src="/client/corrupt.png" width="40" height="40">'));
  put(
    'analytics/index.html',
    page('Analytics', '', '<p>Counted</p>').replace(
      '</head>',
      '<script src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH" data-spa="auto" defer></script></head>'
    )
  );
  put(
    'blocked-style/index.html',
    page('Blocked', '', '<p>Unstyled</p>').replace('</head>', '<link rel="stylesheet" href="/client/blocked.css"></head>')
  );
  // A page's words, as a generated page lays them out: a header and footer around its main landmark, and text that is
  // shown at one width only, hidden, transparent or kept from assistive technology.
  put(
    'copy/index.html',
    page(
      'Copy',
      '.so-state-off:not(#so-print){display:none!important}.desk{display:block}.phone{display:none}@media (max-width: 600px){.desk{display:none}.phone{display:block}}.badge{display:inline-block;padding:0 4px}.btn{display:inline-block}.flex{display:inline-flex}',
      `<header><nav><a href="/">Site menu</a></nav></header>
      <main id="main">
        <h1>Follow the <span class="badge">covered</span> route</h1>
        <p>Take the <em>covered</em> <strong>route</strong> from the car park,<br>then the lift to <a class="flex" href="#"><span>level 2</span></a>.</p>
        <ul><li>Step-free entrance</li><li><p>Ramp at the back</p><p>with a rail</p></li></ul>
        <ul><li>Second list</li></ul>
        <ol><li>Take the lift</li><li>Turn left</li></ol>
        <h2>First<span style="display:block">Second</span>Third</h2>
        <div><span style="display:contents"><span>Shown through a wrapper</span></span></div>
        <div>Call us<a class="btn" href="#">Book now</a>today</div>
        <div>Before a box<div style="height:1em"></div>after it</div>
        <details><summary>More</summary>Folded words</details>
        <p class="desk">Wide directions</p><p class="phone">Phone directions</p>
        <p hidden>Hidden words</p><p style="opacity:0">Faded words</p><p aria-hidden="true">Decorative words</p>
        <div style="visibility:hidden">Invisible <span style="visibility:visible">but this</span></div>
        <p>Choose <select><option>Option words</option><option>Other option</option></select> a time<span aria-hidden="true">Icon words</span><span style="opacity:0">Faded inline</span>. Try <span class="badge">this</span>.</p>
        <ul class="cards"><li><h2>Card title</h2><p>Card excerpt</p></li></ul>
        <h3>Opening   hours</h3>
        <p>Phone us<a class="btn" href="#">Book now</a>today</p>
        <details><summary><h4>FAQ</h4></summary><p>Folded answer</p></details>
        <details name="g"><summary>One</summary>Answer one</details><details name="g"><summary>Two</summary>Answer two</details>
        <div role="tabpanel" data-tab-label="Second tab" hidden class="so-state-off"><p>Second tab words</p><script>window.panel = "Panel script"</script><p aria-hidden="true">Panel decoration</p></div>
        <ul><li><h2 hidden>Gone</h2>Item under a hidden heading</li></ul>
        <ul><li>Parent <ol><li>Child</li></ol> tail</li></ul>
        <ul><li>Options<div><ul style="display:contents"><li>Basic</li></ul></div>Details</li></ul>
        <script>window.secret = "Script words";</script>
        <select><option>Option words</option></select>
      </main>
      <footer><p>Footer words</p></footer>`
    )
  );
  put('plain-main/index.html', page('Plain main', '', '<p>Outside</p><main><p>Inside</p></main>'));
  put('boxless-main/index.html', page('Boxless main', '', '<main id="main" style="display:contents"><p>Visible copy</p></main>'));
  put('hidden-main/index.html', page('Hidden main', '', '<main aria-hidden="true">Kept from readers<p>and this</p></main>'));
  put(
    'lazy/index.html',
    page('Lazy', '', `${tall(3000)}<img id="late" loading="lazy" src="/client/blue.png" width="40" height="40" style="display:block">`)
  );
  server = await previews.serve(root, '/client');
  if (browserInstalled) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  previews.stopAll();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh page and a DevTools session on it, as the app opens a fresh hidden window for each picture. */
async function session(setup?: (context: BrowserContext) => Promise<void>): Promise<{ cdp: CdpPage; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: null });
  await setup?.(context);
  const p = await context.newPage();
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  const events = [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Page.loadEventFired'
  ] as const;
  for (const name of events) s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
  return {
    cdp: {
      send: (method, params) => s.send(method as 'Page.enable', params as never),
      listen: (l) => (listeners.add(l), () => void listeners.delete(l))
    },
    close: () => context.close()
  };
}

async function shoot(
  path: string,
  width: number,
  opts: { timeoutMs?: number; fontMs?: number } = {},
  setup?: (context: BrowserContext) => Promise<void>
) {
  const { cdp, close } = await session(setup);
  try {
    return await shootReviewPage(cdp, new URL(path, server).href, width, opts);
  } finally {
    await close();
  }
}

/** The colour of the picture's pixel at (x, y). */
async function pixel(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}

describe.skipIf(!browserInstalled)('a review page pictured in Chromium', () => {
  it('pictures the whole page at the width asked for, down to its last row', async () => {
    const shot = await shoot('./', 1440);
    expect(shot.ok).toBe(true);
    if (!shot.ok) return;
    expect(shot.height).toBe(2600);
    expect(await sharp(shot.png).metadata()).toMatchObject({ width: 1440, height: 2600 });
    expect(await pixel(shot.png, 700, 2590)).toEqual([255, 0, 0]);
    expect(await pixel(shot.png, 700, 10)).toEqual([255, 255, 255]);
  });

  it('pictures a page whose analytics script the window leaves out, as the app’s hidden window does (#1485)', async () => {
    // The app's capture window cancels an integration's script (main/hidden-page), which Chromium reports as blocked.
    const blocked = async (context: BrowserContext) =>
      void (await context.route('https://cdn.usefathom.com/**', (route) => route.abort('blockedbyclient')));
    expect(await shoot('analytics/', 800, {}, blocked)).toMatchObject({ ok: true });
    // Anything else left out is still a page that did not load whole.
    const stylesheet = async (context: BrowserContext) =>
      void (await context.route('**/client/blocked.css', (route) => route.abort('blockedbyclient')));
    expect(await shoot('blocked-style/', 800, {}, stylesheet)).toMatchObject({ ok: false, reason: 'assets' });
  });

  it('reads the words of the page it pictured, as laid out at its width, with its shell, folded and tabbed copy, and nothing it does not show (#1863, #2139)', async () => {
    const desk = await shoot('copy/', 1440);
    expect(desk.ok).toBe(true);
    if (!desk.ok) return;
    const blocks = [
      { type: 'group', text: 'Header' },
      { type: 'text', text: 'Site menu' },
      { type: 'group', text: 'Page content' },
      { type: 'heading', level: 1, text: 'Follow the covered route' },
      { type: 'text', text: 'Take the covered route from the car park, then the lift to level 2.' },
      { type: 'item', list: 0, ordered: false, text: 'Step-free entrance' },
      { type: 'item', list: 0, ordered: false, text: 'Ramp at the back with a rail' },
      { type: 'item', list: 1, ordered: false, text: 'Second list' },
      { type: 'item', list: 2, ordered: true, text: 'Take the lift' },
      { type: 'item', list: 2, ordered: true, text: 'Turn left' },
      { type: 'heading', level: 2, text: 'First Second Third' },
      { type: 'text', text: 'Shown through a wrapper' },
      { type: 'text', text: 'Call us Book now today' },
      { type: 'text', text: 'Before a box' },
      { type: 'text', text: 'after it' },
      { type: 'text', text: 'More' },
      { type: 'text', text: 'Folded words' },
      { type: 'text', text: 'Wide directions' },
      { type: 'text', text: 'but this' },
      { type: 'text', text: 'Choose a time. Try this.' },
      { type: 'heading', level: 2, text: 'Card title' },
      { type: 'text', text: 'Card excerpt' },
      { type: 'heading', level: 3, text: 'Opening hours' },
      { type: 'text', text: 'Phone us Book now today' },
      { type: 'heading', level: 4, text: 'FAQ' },
      { type: 'text', text: 'Folded answer' },
      { type: 'text', text: 'One' },
      { type: 'text', text: 'Answer one' },
      { type: 'text', text: 'Two' },
      { type: 'text', text: 'Answer two' },
      { type: 'group', text: 'Tab: Second tab' },
      { type: 'text', text: 'Second tab words' },
      { type: 'item', list: 3, ordered: false, text: 'Item under a hidden heading' },
      { type: 'item', list: 4, ordered: false, text: 'Parent tail' },
      { type: 'item', list: 5, ordered: true, text: 'Child' },
      { type: 'item', list: 6, ordered: false, text: 'Options Details' },
      { type: 'item', list: 7, ordered: false, text: 'Basic' },
      { type: 'group', text: 'Footer' },
      { type: 'text', text: 'Footer words' }
    ];
    expect(desk.copy).toEqual({ complete: true, blocks });
    // At a phone width, the phone's words in place of the desktop's, and the rest as they were.
    const phone = await shoot('copy/', 390);
    expect(phone.ok && phone.copy).toEqual({
      complete: true,
      blocks: blocks.map((b) => (b.text === 'Wide directions' ? { ...b, text: 'Phone directions' } : b))
    });
    // A main landmark without the generator's id, else the whole body; a main kept from assistive technology gives none.
    expect(await shoot('plain-main/', 800)).toMatchObject({
      ok: true,
      copy: { complete: true, blocks: [{ type: 'text', text: 'Inside' }] }
    });
    expect(await shoot('über/', 800)).toMatchObject({ ok: true, copy: { complete: true, blocks: [{ type: 'text', text: 'Über uns' }] } });
    expect(await shoot('hidden-main/', 800)).toMatchObject({ ok: true, copy: { complete: true, blocks: [] } });
    // A main laid out without a box of its own still shows its children.
    expect(await shoot('boxless-main/', 800)).toMatchObject({
      ok: true,
      copy: { complete: true, blocks: [{ type: 'text', text: 'Visible copy' }] }
    });
  });

  it('lays the page out at a phone width', async () => {
    const shot = await shoot('narrow/', 390);
    expect(shot.ok).toBe(true);
    if (!shot.ok) return;
    // A page shorter than the screen is pictured as the screen shows it.
    expect(await sharp(shot.png).metadata()).toMatchObject({ width: 390, height: 900 });
    expect(await pixel(shot.png, 10, 10)).toEqual([0, 255, 0]);
  });

  it('waits for a web font that arrives', async () => {
    expect(await shoot('font/', 800)).toMatchObject({ ok: true });
  });

  it('loads a lazy image far below the first screen before the picture', async () => {
    const shot = await shoot('lazy/', 800);
    expect(shot.ok).toBe(true);
    if (shot.ok) expect(await pixel(shot.png, 20, 3020)).toEqual([0, 0, 255]);
  });

  it('marks a page whose font failed to load unavailable', async () => {
    const shot = await shoot('missing-font/', 800);
    expect(shot).toMatchObject({ ok: false });
    expect(!shot.ok && ['fonts', 'assets']).toContain(!shot.ok && shot.reason);
    expect(!shot.ok && shot.detail).toMatch(/gone\.woff2|Gone/);
  });

  it('marks only the width whose layout lost a background picture unavailable', async () => {
    const desktop = await shoot('phone/', 1440);
    expect(desktop.ok).toBe(true);
    // The picture is of the desktop layout, not of the one Chromium lays out for a moment while taking it (read
    // inside the hero, clear of its text, whose glyphs each system draws its own way).
    if (desktop.ok) expect(await pixel(desktop.png, 700, 150)).toEqual([255, 255, 255]);
    expect(await shoot('phone/', 390)).toMatchObject({
      ok: false,
      reason: 'assets',
      detail: expect.stringContaining('/client/missing-hero.png (404)')
    });
  });

  it('marks a page whose font arrived but cannot be used unavailable, for its font', async () => {
    expect(await shoot('bad-font/', 800)).toMatchObject({ ok: false, reason: 'fonts', detail: 'Some fonts failed to load: Bad.' });
  });

  it('marks a page whose background picture arrived but cannot be drawn unavailable', async () => {
    expect(await shoot('bad-background/', 800)).toMatchObject({
      ok: false,
      reason: 'assets',
      detail: expect.stringContaining('/client/corrupt.png')
    });
  });

  it('does not hold the picture a background offers but does not paint against the page', async () => {
    expect(await shoot('image-set/', 800)).toMatchObject({ ok: true });
  });

  it('does not hold a background that is never drawn against the page', async () => {
    expect(await shoot('undrawn/', 800)).toMatchObject({ ok: true });
  });

  it('marks a page whose image-set() paints a picture that cannot be drawn unavailable', async () => {
    expect(await shoot('bad-set/', 800)).toMatchObject({
      ok: false,
      reason: 'assets',
      detail: expect.stringContaining('/client/corrupt.png')
    });
  });

  it('pictures a page at an address of any script, under the base path', async () => {
    expect(await shoot(routeUrl('/über/').slice(1), 800)).toMatchObject({ ok: true });
  });

  it('marks a page with a picture that arrived but cannot be shown unavailable', async () => {
    expect(await shoot('broken/', 800)).toMatchObject({
      ok: false,
      reason: 'assets',
      detail: expect.stringContaining('/client/corrupt.png')
    });
  });

  it('refuses a page the review server does not have', async () => {
    expect(await shoot('nowhere/', 800)).toMatchObject({ ok: false, reason: 'navigation' });
  });

  it('gives up on a page that never settles in time', async () => {
    expect(await shoot('./', 800, { timeoutMs: 1 })).toMatchObject({ ok: false, reason: 'timeout' });
  });
});
