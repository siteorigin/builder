/**
 * What the preview bridge reads of a button's fill (#6458), in a real browser frame: the colour a transition is
 * settling on rather than one it passes through, and whether the pointer is in the section around it, whose hover rules may
 * then be giving the fill.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>
body{margin:0}
a{display:block;width:120px;height:40px;background:var(--fill);transition:background-color 60s linear}
.band:hover a{background:rgb(1, 2, 3)}
</style></head><body><main>
<div data-so-ctx="page:home" data-so-node="band" class="band"><div data-so-ctx="page:home" data-so-node="hero" data-so-code="true"><section style="height:150px;--fill:rgb(16, 86, 83)">
  <a data-so-part="action">Arrange a visit</a>
</section></div><p style="margin:0;height:150px">Beside it</p></div>
</main><script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let asked = 0;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
type Answer = { requestId: string; values: Record<string, string>; hovered: boolean };
/** What the page answers for the button's fill now. */
const read = async (): Promise<Answer> => {
  const requestId = `r${++asked}`;
  await post('measureComputed', {
    requestId,
    desc: { ctx: 'page:home', node: 'hero', items: '', part: 'action' },
    names: ['background-color', 'background-image']
  });
  const got = () =>
    page.evaluate(`window.seen.find((m) => m.type === 'computedMeasured' && m.payload.requestId === '${requestId}')?.payload ?? null`);
  await expect.poll(got).not.toBeNull();
  return (await got()) as Answer;
};

describe.skipIf(!browserInstalled)('a button’s fill as the preview reads it (#6458)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    const frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await post('mode', { mode: 'edit' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('reads the colour a changed fill is settling on, not one it passes through', async () => {
    expect(await read()).toMatchObject({
      values: { 'background-color': 'rgb(16, 86, 83)', 'background-image': 'none' },
      hovered: false
    });
    const frame = page.frames().find((f) => f.name() === 'so-test')!;
    const midway = await frame.evaluate<string>(`(() => {
      document.querySelector('section').style.setProperty('--fill', 'rgb(105, 46, 136)');
      return getComputedStyle(document.querySelector('[data-so-part="action"]')).backgroundColor;
    })()`);
    // The browser's own answer is still on its way there.
    expect(midway).not.toBe('rgb(105, 46, 136)');
    expect((await read()).values['background-color']).toBe('rgb(105, 46, 136)');
  });

  it('says when the pointer is in the section around the button, and reads its fill at rest once it has left', async () => {
    const frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.evaluate(`document.querySelector('section').style.setProperty('--fill', 'rgb(105, 46, 136)')`);
    // Outside the button's own component, inside the section holding it.
    await page.mouse.move(400, 250);
    await expect.poll(async () => (await read()).hovered).toBe(true);
    await page.mouse.move(400, 450);
    await expect.poll(read).toMatchObject({ values: { 'background-color': 'rgb(105, 46, 136)' }, hovered: false });
  });

  it('still says a picture covers the fill where its address is too long to send', async () => {
    const frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.evaluate(
      `document.querySelector('[data-so-part="action"]').style.backgroundImage = 'url("data:image/svg+xml,' + 'a'.repeat(5000) + '")'`
    );
    expect((await read()).values['background-image']).toBe('url("")');
  });
});
