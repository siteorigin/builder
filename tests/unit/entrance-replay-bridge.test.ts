/**
 * The Inspector's Replay (#3500): the real preview bridge, in a real browser frame on another origin as the editor's
 * preview is, with the site's entrance stylesheet and the editor's observer, plays the selected element's entrance
 * once where it is, in Edit and in Preview, above the fold, with its list's stagger. Another selection, mode, page or
 * revision stops it, as does the canvas asking for reduced motion, and the element is left as designed.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appearCss, appearJs } from '@generator/appear';
// Imported, not read from disk, so a change to the bridge alone still selects this test on a pull request. The
// site's hot updates are played by the test: `window.applyRevision(n)` is a batch's revision arriving.
import { bridge as bridgeSource } from './bridge-script';

const bridge = bridgeSource.replaceAll('import.meta.hot', 'window.__hot');
const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const item = (list: string, id: string) =>
  `<li data-so-ctx="component:card" data-so-node="item" data-so-items="${list}-${id}" data-appear="fade" data-appear-stagger="${list} ${id}">${id}</li>`;
const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];
const FRAME = `<!doctype html><html><head><style>${appearCss()} body { margin: 0 } section { height: 120px } li { height: 16px } .tall { height: 1600px }</style></head><body>
<script>
  // Every element the replay marks, as it is marked: what played, however briefly.
  window.played = [];
  new MutationObserver((records) => {
    for (const r of records) if (r.target.hasAttribute('data-so-replay')) window.played.push(r.target.id || r.target.getAttribute('data-so-items'));
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-so-replay'] });
  const handlers = {};
  window.__hot = { on: (name, fn) => (handlers[name] = fn), send: () => undefined };
  window.applyRevision = (revision) => handlers['siteorigin:revision']({ revision, batch: 'b' + revision });
</script>
<main>
  <section id="hero" data-so-ctx="page:p" data-so-node="hero" data-appear="lift">Hero</section>
  <section id="plain" data-so-ctx="page:p" data-so-node="plain">Plain</section>
  <ul id="first">${IDS.map((id) => item('L1', id)).join('')}</ul>
  <ul id="second">${IDS.map((id) => item('L2', id)).join('')}</ul>
  <ul id="third"><li data-so-ctx="component:card" data-so-node="title" data-so-items="L3-a" data-appear="words" data-appear-stagger="L3 a">Only a heading</li>${item('L3', 'b')}</ul>
  <div style="display: contents" data-so-ctx="page:p" data-so-node="code-words" data-so-code="true"><h2 data-appear="words">Words first</h2><section id="code-words-root" data-appear="lift">Section</section></div>
  <div style="display: contents" data-so-ctx="page:p" data-so-node="code" data-so-code="true"><div id="code-outer">
    <div style="display: contents" data-so-ctx="page:p" data-so-node="nested" data-so-code="true"><p id="nested-inner" data-appear="fade">Nested</p></div>
    <section id="code-hidden" data-appear="scale-subtle" style="display: none">Wide only</section>
    <section id="code-inner" data-appear="scale-subtle">Code</section></div></div>
  <div style="display: contents" data-so-ctx="page:p" data-so-node="code-site" data-so-code="true"><section id="code-site-root">Theme section</section></div>
  <span class="so-img-frame" style="display: block; overflow: hidden; width: 40px; height: 20px"><picture class="so-img-mask" style="display: block; overflow: hidden"><img id="pic" data-so-ctx="page:p" data-so-node="pic" data-appear="settle" style="display: block; width: 40px; height: 20px" alt=""></picture></span>
  <section id="drop" data-so-ctx="page:p" data-so-node="drop" data-appear="lift" data-appear-from="above" data-appear-delay="2">Drop</section>
  <div class="tall"></div>
  <section id="below" data-so-ctx="page:p" data-so-node="below" data-appear="fade">Below</section>
</main>
<script type="module" src="/bridge.js"></script>
<script type="module">import { observeAppear } from '/appear.js'; observeAppear();</script>
</body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const desc = (node: string, items = '', ctx = 'page:p') => ({ ctx, node, items });
const itemDesc = (list: string, id: string) => desc('item', `${list}-${id}`, 'component:card');
// Page code goes in as text: this test project's types have no DOM.
const post = (type: string, payload: unknown, revision?: number) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)}${revision === undefined ? '' : `, revision: ${revision}`} }, '*')`
  );
const select = (d: object | null) => post('track', { selected: d });
const replay = (d: object, preset?: string) => post('replayEntrance', preset ? { desc: d, preset } : { desc: d });
/** Every element the replay marks: its id (or item), its preset and its step. */
const replaying = () =>
  frame.evaluate<string[]>(
    `[...document.querySelectorAll('[data-so-replay]')].map((el) => (el.id || el.getAttribute('data-so-items')) + '=' + el.getAttribute('data-so-replay') + (el.hasAttribute('data-so-replay-step') ? '@' + el.getAttribute('data-so-replay-step') : ''))`
  );
/** The animations an element runs, by name, with the delay each starts after. */
const animations = (sel: string) =>
  frame.evaluate<string[]>(
    `document.querySelector(${JSON.stringify(sel)}).getAnimations().map((a) => a.animationName + '+' + a.effect.getTiming().delay)`
  );
/** What the replay has marked since the test started. */
const played = () => frame.evaluate<string[]>(`window.played`);
/** What the editor heard the page say, by type. */
const said = (type: string) =>
  page.evaluate(`window.seen.filter((m) => m.type === ${JSON.stringify(type)}).map((m) => m.payload)`) as Promise<
    Array<Record<string, unknown>>
  >;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!browserInstalled)('replaying the selected element’s entrance in the canvas (#3500)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/appear.js')
        return route.fulfill({ contentType: 'text/javascript', body: appearJs(true) });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><script>window.seen = []; addEventListener('message', (e) => window.seen.push(e.data));</script><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await post('mode', { mode: 'edit' });
    await select(null);
    await frame.evaluate(`window.scrollTo(0, 0)`);
    await expect.poll(replaying).toEqual([]);
    await frame.evaluate(`window.played = []`);
  });

  it('plays the selection’s entrance once in Edit, above the fold, and leaves it as designed when it ends', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    // The site's keyframes under the editor's names, running despite Edit's rule against the site's own.
    expect((await animations('#hero')).sort()).toEqual(['so-replay-fade+0', 'so-replay-lift+0']);
    // Let go when its animations end, well before the timer for one that never starts would.
    await expect.poll(replaying, { timeout: 1100, interval: 50 }).toEqual([]);
    expect(await animations('#hero')).toEqual([]);
    expect(await frame.evaluate(`getComputedStyle(document.getElementById('hero')).opacity`)).toBe('1');
  });

  it('replays a staggered item with the rest of its list, in order, each list counting its own steps', async () => {
    await select(itemDesc('L2', 'c'));
    await replay(itemDesc('L2', 'c'));
    // The step is capped as the site's is: later items start with the last.
    await expect.poll(replaying).toEqual(['L2-a=fade', 'L2-b=fade@1', 'L2-c=fade@2', 'L2-d=fade@3', 'L2-e=fade@4', 'L2-f=fade@4']);
    expect(await animations('[data-so-items="L2-b"]')).toEqual(['so-replay-fade+90']);
    expect(await animations('[data-so-items="L2-f"]')).toEqual(['so-replay-fade+360']);
    expect(await animations('[data-so-items="L1-b"]')).toEqual([]);
    await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
  });

  it('plays a lift from above downwards, after its delay, at the site’s speed', async () => {
    await select(desc('drop'));
    await replay(desc('drop'));
    await expect.poll(replaying).toEqual(['drop=lift@2']);
    expect((await animations('#drop')).sort()).toEqual(['so-replay-drop+180', 'so-replay-fade+180']);
    await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
    // A brisker site: its step and its duration.
    await frame.evaluate(
      `document.documentElement.style.setProperty('--so-appear-step', '60ms'); document.documentElement.style.setProperty('--so-appear-duration', '400ms')`
    );
    try {
      await replay(desc('drop'));
      await expect.poll(replaying).toEqual(['drop=lift@2']);
      expect((await animations('#drop')).sort()).toEqual(['so-replay-drop+120', 'so-replay-fade+120']);
      expect(await frame.evaluate(`document.getElementById('drop').getAnimations().map((a) => a.effect.getTiming().duration)`)).toEqual([
        400, 400
      ]);
      await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
    } finally {
      await frame.evaluate(
        `document.documentElement.style.removeProperty('--so-appear-step'); document.documentElement.style.removeProperty('--so-appear-duration')`
      );
    }
  });

  it('counts an item whose only entrance is its heading’s words towards the steps, as the site does, and plays the rest', async () => {
    await select(itemDesc('L3', 'b'));
    await replay(itemDesc('L3', 'b'));
    await expect.poll(replaying).toEqual(['L3-b=fade@1']);
  });

  it('plays a code placement’s section entrance past a heading of its own whose words reveal', async () => {
    await select(desc('code-words'));
    await replay(desc('code-words'));
    await expect.poll(replaying).toEqual(['code-words-root=lift']);
  });

  it('plays a code placement’s own entrance where it shows, never the wrapper, a hidden branch or a placement inside', async () => {
    await select(desc('code'));
    await replay(desc('code'));
    await expect.poll(replaying).toEqual(['code-inner=scale-subtle']);
    expect(await played()).toEqual(['code-inner']);
  });

  it('settles an image in its frame', async () => {
    await select(desc('pic'));
    await replay(desc('pic'));
    await expect.poll(replaying).toEqual(['pic=settle']);
    expect((await animations('#pic')).sort()).toEqual(['so-replay-fade+0', 'so-replay-settle+0']);
  });

  it('plays the entrance the site’s motion style gives an element the page has none for, and nothing without one', async () => {
    await select(desc('plain'));
    await replay(desc('plain'));
    await sleep(50);
    expect(await replaying()).toEqual([]);
    await replay(desc('plain'), 'fade');
    await expect.poll(replaying).toEqual(['plain=fade']);
    // A theme section (code) the site's style reaches: on its root, as the style will place it.
    await select(desc('code-site'));
    await replay(desc('code-site'));
    await sleep(50);
    expect(await replaying()).toEqual([]);
    await replay(desc('code-site'), 'lift');
    await expect.poll(replaying).toEqual(['code-site-root=lift']);
  });

  it('plays nothing for an element that is not the selection, another item of it, or a page since changed', async () => {
    await select(desc('hero'));
    await replay(desc('below'));
    await select(itemDesc('L1', 'a'));
    await replay(itemDesc('L1', 'b'));
    await select(desc('hero'));
    await frame.evaluate(`window.applyRevision(5)`);
    await post('replayEntrance', { desc: desc('hero') }, 4);
    await sleep(50);
    expect(await played()).toEqual([]);
    await post('replayEntrance', { desc: desc('hero') }, 5);
    await expect.poll(replaying).toEqual(['hero=lift']);
  });

  it('stops for another selection, but not for a change of hover', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await post('track', { selected: desc('hero'), hovered: desc('plain') });
    await sleep(30);
    expect(await replaying()).toEqual(['hero=lift']);
    await select(desc('plain'));
    await expect.poll(replaying).toEqual([]);
    expect(await animations('#hero')).toEqual([]);
    // Nothing selected stops it too.
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await select(null);
    await expect.poll(replaying).toEqual([]);
  });

  it('stops for another mode, but not for the same mode said again', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await post('mode', { mode: 'edit' });
    await sleep(30);
    expect(await replaying()).toEqual(['hero=lift']);
    await post('mode', { mode: 'preview' });
    await expect.poll(replaying).toEqual([]);
    // And back to Edit from Preview.
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await post('mode', { mode: 'edit' });
    await expect.poll(replaying).toEqual([]);
  });

  it('stops when the page moves to another page', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await frame.evaluate(`window.dispatchEvent(new Event('siteorigin:navigated'))`);
    await expect.poll(replaying).toEqual([]);
  });

  it('stops when a revision arrives, whether the editor says it or the site’s hot update applies it', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await frame.evaluate(`window.applyRevision(7)`);
    await expect.poll(replaying).toEqual([]);
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await post('revision', { revision: 8 });
    await expect.poll(replaying).toEqual([]);
  });

  it('lets go of an element a re-render took off the page', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await frame.evaluate(
      `window.taken = document.getElementById('hero'); window.taken.replaceWith(window.taken.cloneNode(true)); document.getElementById('hero').removeAttribute('data-so-replay'); window.applyRevision(9)`
    );
    await expect.poll(() => frame.evaluate(`window.taken.hasAttribute('data-so-replay')`)).toBe(false);
  });

  it('starts afresh when pressed again before the last one ended', async () => {
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await sleep(200);
    await replay(desc('hero'));
    // The first run's fade, stopped by the second, never ends the second.
    await sleep(250);
    expect(await replaying()).toEqual(['hero=lift']);
    const time = await frame.evaluate<number>(`document.getElementById('hero').getAnimations()[0].currentTime`);
    expect(time).toBeLessThan(400);
    await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
  });

  it('in Preview, plays an entrance the site still holds back below the fold, and never hands it back hidden', async () => {
    await post('mode', { mode: 'preview' });
    await expect.poll(() => frame.evaluate(`document.getElementById('below').getAttribute('data-appear-state')`)).toBe('waiting');
    await select(desc('below'));
    await replay(desc('below'));
    await expect.poll(replaying).toEqual(['below=fade']);
    expect(await frame.evaluate(`document.getElementById('below').hasAttribute('data-appear-state')`)).toBe(false);
    await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
    // Scrolled to, it shows as designed: no second entrance, nothing hidden.
    await frame.evaluate(`document.getElementById('below').scrollIntoView()`);
    await sleep(100);
    expect(await frame.evaluate(`document.getElementById('below').hasAttribute('data-appear-state')`)).toBe(false);
    expect(await frame.evaluate(`getComputedStyle(document.getElementById('below')).opacity`)).toBe('1');
  });

  it('in Preview, keeps the site from arming an element that arrived just before the replay', async () => {
    await post('mode', { mode: 'preview' });
    // A section the page adds below the fold: the site measures it once the page has been still for a moment.
    await frame.evaluate(
      `(() => { const s = document.createElement('section'); s.id = 'late'; s.setAttribute('data-so-ctx', 'page:p'); s.setAttribute('data-so-node', 'late'); s.setAttribute('data-appear', 'fade'); s.textContent = 'Late'; document.getElementById('below').before(s); })()`
    );
    await select(desc('late'));
    await replay(desc('late'));
    await expect.poll(replaying).toEqual(['late=fade']);
    await sleep(400);
    expect(await frame.evaluate(`document.getElementById('late').hasAttribute('data-appear-state')`)).toBe(false);
    await expect.poll(replaying, { timeout: 3000 }).toEqual([]);
    expect(await frame.evaluate(`document.getElementById('late').hasAttribute('data-appear-state')`)).toBe(false);
    await frame.evaluate(`document.getElementById('late').remove()`);
  });

  it('tells the editor when the canvas shows reduced motion, plays nothing then, and stops a replay it asks for', async () => {
    expect((await said('motion')).at(-1)).toEqual({ reduce: false });
    await select(desc('hero'));
    await replay(desc('hero'));
    await expect.poll(replaying).toEqual(['hero=lift']);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(replaying).toEqual([]);
    await expect.poll(async () => (await said('motion')).at(-1)).toEqual({ reduce: true });
    await frame.evaluate(`window.played = []`);
    await replay(desc('hero'));
    await sleep(50);
    expect(await played()).toEqual([]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(async () => (await said('motion')).at(-1)).toEqual({ reduce: false });
  });
});
