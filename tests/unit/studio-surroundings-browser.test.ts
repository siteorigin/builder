/**
 * A placement's surroundings (#4533) in a real browser: the page's bridge measures what the element around a
 * placement hands it and the surface behind it, and the isolated preview's entry module sets them on its own page,
 * so the component computes the same type, colours and custom properties there as on the page.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { previewSurround, type PreviewSurround } from '@shared/component-preview';
import { previewEntry } from '@runtime/dev-plugin';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

/**
 * The site's tokens and base styles, as every page and every preview has them: one token set on the body rather than
 * the root, and a body background Custom CSS made important.
 */
const SITE = `
:root{--so-color-text:#111111;--so-color-background:#ffffff;--so-font-body:Arial, sans-serif;--so-gap:8px}
body{--so-ring:#ff0000;margin:0;background:var(--so-color-background) !important;color:var(--so-color-text);font-family:var(--so-font-body);font-size:16px;line-height:1.25}
.card{border:2px solid var(--so-color-text);outline:1px solid var(--so-ring, #00ff00);padding:var(--so-gap, 3px)}
.card h3{font-size:30px;margin:0}
main{text-align:left !important}`;

/** An inline picture far longer than any value the preview takes. */
const HUGE_PICTURE = `url('data:image/svg+xml,${'%20'.repeat(80_000)}')`;

/**
 * A page that places the card in a dark band (its own colours as custom properties, a gradient, its type), inside a
 * see-through panel and a wrapper with no box of its own (whose background paints nothing) that leaves two custom
 * properties without a value, one the root gives and one the body gives. A copy of it the page hides comes first.
 * Further down, the card inside a form whose control is named parentElement, and inside a section with a picture too
 * long to carry.
 */
const FRAME = `<!doctype html><html><head><style>${SITE}
.band{--so-color-text:#ffffff;--so-color-background:#102040;background:linear-gradient(#102040,#203050) #102040;color:var(--so-color-text);font-family:Georgia, serif;line-height:1.5;padding:40px}
.panel{background:rgba(255,255,255,0.5);padding:10px}
.wrap{display:contents;background:#ff00ff;--so-gap:initial;--so-ring:initial;text-align:center}
.away{color:rgb(1, 2, 3)}
</style></head><body>
<div class="away"><div class="card" style="visibility:hidden" data-so-ctx="page:p" data-so-node="card"><h3>Hidden</h3></div></div>
<section class="band"><div class="panel"><div class="wrap">
<div class="card" data-so-ctx="page:p" data-so-node="card"><h3>Card</h3><p>Text</p></div>
</div></div></section>
<div class="card" data-so-ctx="page:p" data-so-node="plain"><h3>Plain</h3></div>
<section style="background:#00ff00"><form><input name="parentElement" style="background:transparent">
<div class="card" data-so-ctx="page:p" data-so-node="form"><h3>Form</h3></div></form></section>
<section style="background:#203050 ${HUGE_PICTURE}"><div class="card" data-so-ctx="page:p" data-so-node="huge"><h3>Huge</h3></div></section>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:800px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload, navigationId) =>
    frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', navigationId, type, payload }, '*');
</script>`;

const KEY = 'abcdefabcdefabcdef';
const url = (rel: string) => `/k/${rel}`;
/** The preview's own module: the card on its own in the preview's main, as the generated module places it. */
const PREVIEW_MODULE_JS = `export default (target) => target.insertAdjacentHTML('beforeend', '<main id="main"><div class="card"><h3>Card</h3><p>Text</p></div></main>');`;

/**
 * The preview's entry module as the dev plugin makes it, run without Vite: the stylesheets it imports are on the page
 * already, Svelte's mount places the module above, and the bridge is left out.
 */
function runnableEntry(surround: PreviewSurround | undefined): string {
  return previewEntry(KEY, url, () => false, surround)
    .split('\n')
    .filter((line) => !/^import "[^"]+";$/.test(line))
    .join('\n')
    .replace(`import { flushSync, mount } from 'svelte';`, 'const mount = (C, o) => C(o.target);\nconst flushSync = () => {};')
    .replace(`await import('virtual:siteorigin-bridge');`, '');
}

/** What the card computes, where the page or the preview shows it. */
const CARD = `(() => {
  const card = document.querySelector('.band .card') || document.querySelector('.card');
  const h3 = card.querySelector('h3');
  const c = getComputedStyle(card);
  const h = getComputedStyle(h3);
  return {
    color: c.color,
    border: c.borderTopColor,
    ring: c.outlineColor,
    font: c.fontFamily,
    align: c.textAlign,
    padding: c.paddingTop,
    headingLine: h.lineHeight,
    text: c.getPropertyValue('--so-color-text').trim(),
    background: c.getPropertyValue('--so-color-background').trim()
  };
})()`;

describe.skipIf(!browserInstalled)('a placement’s surroundings, from the page to Component Studio’s preview', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://surround.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const measure = async (node: string, requestId: string, navigationId?: string): Promise<any> => {
    await page.evaluate(
      `window.post('measureSurroundings', ${JSON.stringify({ requestId, desc: { ctx: 'page:p', node, items: '' } })}, ${JSON.stringify(navigationId ?? '')})`
    );
    await page.waitForFunction(
      `window.replies.some((m) => m.type === 'surroundingsMeasured' && m.payload.requestId === ${JSON.stringify(requestId)})`
    );
    return page.evaluate(
      `window.replies.find((m) => m.type === 'surroundingsMeasured' && m.payload.requestId === ${JSON.stringify(requestId)}).payload`
    );
  };

  it('measures what the element around the placement hands it, and the surface seen behind it', async () => {
    const { surround, unmeasured } = await measure('card', 'band');
    expect(unmeasured).toBeUndefined();
    // Custom properties as the element around it holds them: the band's colours, those left without a value (one the
    // root gives, one the body gives), the rest. Measured around the copy that shows, not the hidden one before it.
    expect(surround.vars).toMatchObject({
      '--so-color-text': '#ffffff',
      '--so-color-background': '#102040',
      '--so-gap': 'initial',
      '--so-ring': 'initial',
      '--so-font-body': 'Arial, sans-serif'
    });
    expect(surround.scheme).toBe('light');
    // Those the band changes come first, so a long list is never cut in them.
    expect(Object.keys(surround.vars).indexOf('--so-font-body')).toBeGreaterThan(Object.keys(surround.vars).indexOf('--so-gap'));
    // Type and colour handed down through the wrapper with no box, its line height as a plain number.
    expect(surround.text).toMatchObject({
      color: 'rgb(255, 255, 255)',
      'font-family': 'Georgia, serif',
      'line-height': '1.5',
      'text-align': 'center'
    });
    // The band's gradient over its colour, and the see-through panel drawn over the gradient, as the page draws it;
    // the wrapper with no box paints nothing.
    expect(surround.surface).toEqual({
      'background-color': 'rgb(16, 32, 64)',
      'background-image':
        'linear-gradient(rgba(255, 255, 255, 0.5), rgba(255, 255, 255, 0.5)), linear-gradient(rgb(16, 32, 64), rgb(32, 48, 80))',
      'background-position': '0% 0%, 0% 0%',
      'background-repeat': 'repeat, repeat',
      'background-size': 'auto, auto'
    });
    const { scheme, ...styles } = surround;
    expect(scheme).toBe('light');
    expect(previewSurround(surround)).toEqual(styles);
  });

  it('measures a placement on the page itself as the site’s own surface', async () => {
    const { surround } = await measure('plain', 'plain');
    expect(surround.surface).toEqual({ 'background-color': 'rgb(255, 255, 255)', 'background-image': 'none' });
    expect(surround.text).toMatchObject({ color: 'rgb(17, 17, 17)', 'line-height': '1.25' });
  });

  it('leaves out a custom property holding a control character', async () => {
    const frame = page.frames()[1];
    await frame.evaluate(`document.querySelector('.wrap').style.setProperty('--so-odd', 'a\\u0001b')`);
    try {
      const { surround } = await measure('card', 'control');
      expect(surround.vars).not.toHaveProperty('--so-odd');
      expect(surround.vars).toHaveProperty('--so-color-text', '#ffffff');
    } finally {
      await frame.evaluate(`document.querySelector('.wrap').style.removeProperty('--so-odd')`);
    }
  });

  it('walks out of a form whose control takes the name of an element’s parent', async () => {
    const { surround } = await measure('form', 'form');
    expect(surround.surface).toEqual({ 'background-color': 'rgb(0, 255, 0)', 'background-image': 'none' });
  });

  it('leaves out a picture too long to carry, and answers within what the editor takes', async () => {
    await page.evaluate(
      `window.post('measureSurroundings', ${JSON.stringify({ requestId: 'huge', desc: { ctx: 'page:p', node: 'huge', items: '' } })}, '')`
    );
    await page.waitForFunction(`window.replies.some((m) => m.type === 'surroundingsMeasured' && m.payload.requestId === 'huge')`);
    const size = await page.evaluate(
      `JSON.stringify(window.replies.find((m) => m.type === 'surroundingsMeasured' && m.payload.requestId === 'huge')).length`
    );
    expect(size).toBeLessThan(100_000);
    const { surround } = await measure('huge', 'huge');
    expect(surround.surface).toEqual({ 'background-color': 'rgb(32, 48, 80)', 'background-image': 'none' });
    expect(surround.text).toHaveProperty('font-family');
  });

  it('measures what shows through a page with no background of its own: the dark canvas in a dark scheme', async () => {
    const frame = page.frames()[1];
    // A page that takes either palette, asked for the light one: the light canvas.
    await frame.evaluate(`document.body.style.setProperty('background', 'transparent', 'important');
      document.documentElement.style.colorScheme = 'light dark';`);
    try {
      const light = await measure('plain', 'either');
      expect(light.surround.surface['background-color']).toBe('rgb(255, 255, 255)');
      await page.emulateMedia({ colorScheme: 'dark' });
      await frame.evaluate(`document.documentElement.style.colorScheme = 'dark';`);
      const { surround } = await measure('plain', 'canvas');
      expect(surround.surface).toEqual({ 'background-color': 'rgb(18, 18, 18)', 'background-image': 'none' });
      // Measured in the dark palette, and named so.
      expect(surround.scheme).toBe('dark');
    } finally {
      await frame.evaluate(`document.body.style.removeProperty('background'); document.documentElement.style.colorScheme = '';`);
      await page.emulateMedia({ colorScheme: 'light' });
    }
  });

  it('answers as unmeasured for a placement the page does not have, or a page the frame has left', async () => {
    expect(await measure('gone', 'gone')).toEqual({ requestId: 'gone', unmeasured: true });
    expect(await measure('card', 'left', 'another-document.3')).toEqual({ requestId: 'left', unmeasured: true });
  });

  it('shows the component in the preview with what it computes on the page', async () => {
    const { surround } = await measure('card', 'trip');
    const onPage = (await page.frames()[1].evaluate(CARD)) as Record<string, string>;
    const shown = async (s: PreviewSurround | undefined) => {
      const preview = await browser.newPage();
      try {
        const origin = 'http://preview.test';
        await preview.route(`${origin}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === url('src/lib/siteorigin/preview/Preview.svelte'))
            return route.fulfill({ contentType: 'text/javascript', body: PREVIEW_MODULE_JS });
          if (path === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: runnableEntry(s) });
          return route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><html><head><style>${SITE}</style></head><body><script type="module" src="/entry.js"></script></body></html>`
          });
        });
        await preview.goto(`${origin}/__siteorigin/component/${KEY}/`);
        await preview.waitForFunction('window.__siteoriginPreview && window.__siteoriginPreview.mounted');
        return {
          card: await preview.evaluate(CARD),
          body: await preview.evaluate(
            `(() => { const b = getComputedStyle(document.body); return { color: b.backgroundColor, image: b.backgroundImage }; })()`
          )
        };
      } finally {
        await preview.close();
      }
    };
    const inStudio = await shown(previewSurround(surround));
    expect(inStudio.card).toEqual(onPage);
    // The body token the wrapper leaves without a value stays without one: the outline takes its own fallback.
    expect(onPage.ring).toBe('rgb(0, 255, 0)');
    expect(inStudio.body).toEqual({ color: surround.surface['background-color'], image: surround.surface['background-image'] });
    // Without them, the site's own surface and type: what Component Studio shows opened from the Components list.
    const bare = await shown(undefined);
    expect(bare.card).toMatchObject({
      color: 'rgb(17, 17, 17)',
      align: 'left',
      padding: '8px',
      headingLine: '37.5px',
      ring: 'rgb(255, 0, 0)'
    });
    expect(bare.body).toEqual({ color: 'rgb(255, 255, 255)', image: 'none' });
  }, 20000);
});
