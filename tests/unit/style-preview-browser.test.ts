/**
 * The page's side of a style shown before its save (lib/style-preview), with the real preview bridge in a real browser
 * frame: a pick shows on a code placement's part at once, stays until the page's own stylesheet shows the same, and
 * never outlives a refused save, a later revision, Preview, or a page that never catches up.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { styleToCss } from '../../src/shared/styles';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
:root{--so-color-accent:rgb(0, 0, 255);--so-text-h3-size:30px}
body{margin:0;font:16px/20px sans-serif;color:rgb(0, 0, 0)}
.slow{transition:color 2s linear}
a.so-btn{color:var(--so-btn-fg, rgb(0, 0, 0))}
.so-part--motion.so-part--motion.so-part--motion{transition-property:color !important;transition-duration:2s !important}
</style><style id="site" data-vite-dev-id="/site/src/lib/siteorigin/styles/site.css"></style><style id="global"></style></head><body>
<div style="display:contents" data-so-ctx="page:p" data-so-node="hero" data-so-code="true">
  <section id="root" class="so-code-root"><h1 id="h" class="hero__heading so-part--heading so-o-hero-heading">Hi</h1><h2 id="marked" data-so-part="heading">Marked</h2><p id="p" class="so-part--lede" style="color: rgb(9, 9, 9)">Lede</p><a id="two" class="so-part--link so-part--linkCurrent">Here</a><a id="one" class="so-part--link">There</a><span id="slow" class="slow so-part--slow">Slow</span><span id="motion" class="so-part--motion">Motion</span><b id="both" class="so-part--both so-o-hero-root">Both</b><i id="card-a" class="so-part--card so-oi-aaaa">A</i><i id="card-b" class="so-part--card so-oi-bbbb">B</i></section>
</div>
<div id="outer" style="--_so-translate-y: 30px"><div id="box" class="so-n-box" data-so-ctx="page:p" data-so-node="box">Box</div></div>
<a id="go" class="so-btn so-n-go" data-so-ctx="page:p" data-so-node="go">Go</a>
<div id="wrap" class="so-n-wrap" data-so-ctx="page:p" data-so-node="wrap"><div id="kid" class="so-n-kid" data-so-ctx="page:p" data-so-node="kid">Kid</div></div>
<div id="item-a" class="so-n-item" data-so-ctx="page:p" data-so-node="item" data-so-items="a">A</div><div id="item-b" class="so-n-item" data-so-ctx="page:p" data-so-node="item" data-so-items="b">B</div>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const WIDE = '(min-width: 1024px)';
const part = (p: string) => ({ ctx: 'page:p', node: 'hero', items: '', part: p });

describe.skipIf(!browserInstalled)('the page’s side of a style shown before its save', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://style.test';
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

  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  const css = (id: string, prop: string) =>
    inFrame<string>(`return getComputedStyle(doc.getElementById(${JSON.stringify(id)})).getPropertyValue(${JSON.stringify(prop)});`);
  const inline = (id: string) => inFrame<string>(`return doc.getElementById(${JSON.stringify(id)}).getAttribute('style') ?? '';`);
  /** The picks on the page: their stylesheets, and the elements they mark. */
  const shown = () =>
    inFrame<number>(`return doc.querySelectorAll('style[data-so-style-preview]').length + doc.querySelectorAll('[data-so-sp]').length;`);
  /** A code part's pick, as strong as its saved override (three classes, important). */
  const show = (id: string, seq: number, p: string, decls: Array<[string, string]>, media = WIDE) =>
    send('stylePreview', { id, seq, desc: part(p), decls, base: [], times: 3, important: true, cls: `so-o-hero-${p}`, rule: null, media });
  /** A page element's pick, as strong as its saved rule (its one class). */
  const showOwn = (id: string, seq: number, node: string, decls: Array<[string, string]>, more: object = {}) =>
    send('stylePreview', {
      id,
      seq,
      desc: { ctx: 'page:p', node, items: '' },
      decls,
      base: [],
      times: 1,
      important: false,
      cls: `so-n-${node}`,
      rule: null,
      media: WIDE,
      ...more
    });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastReply = (type: string) => page.evaluate<any>(`window.replies.filter((m) => m.type === ${JSON.stringify(type)}).pop()?.payload`);
  let revision = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    for (const id of ['a', 'b', 'k', 'm', 'w'])
      for (let seq = 0; seq < 40; seq++) await page.evaluate(`window.post('stylePreview', { id: '${id}', seq: ${seq}, clear: true })`);
    await inFrame(`doc.getElementById('site').textContent = ''; doc.getElementById('global').textContent = '';`);
    await settle();
    revision += 10;
    await send('revision', { revision });
  });

  it('shows a pick on the part at once, and steps aside once the page’s own stylesheet shows the same', async () => {
    await show('a', 1, 'heading', [['color', 'var(--so-color-accent)']]);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
    // Only the element the placement gave the part's class, never one the code marked itself; no inline style written.
    expect(await css('marked', 'color')).toBe('rgb(0, 0, 0)');
    expect(await inline('h')).toBe('');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    // The save is not on the page yet: the pick stays.
    expect(await shown()).toBe(2);
    await send('revision', { revision: revision + 1 });
    // The page has the revision but not yet its stylesheet: the pick stays rather than show the old colour.
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
    expect(await shown()).toBe(2);
    await inFrame(
      `doc.getElementById('site').textContent = '.so-o-hero-heading.so-o-hero-heading.so-o-hero-heading{color:var(--so-color-accent) !important}';`
    );
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
  });

  it('shows the complete text style on a heading before the save and hands off all eight declarations together', async () => {
    const cssText = styleToCss('textStyle', { token: 'text.h3' });
    const decls = cssText.map((s) => s.split(': ') as [string, string]);
    expect(decls).toHaveLength(8);
    await inFrame(
      `doc.documentElement.style.cssText = '--so-text-h3-family:monospace;--so-text-h3-line-height:1.5;--so-text-h3-weight:600;--so-text-h3-tracking:1px;--so-text-h3-transform:uppercase;--so-text-h3-features:"liga" 0;--so-text-h3-variations:"wght" 510';`
    );
    await show('text', 1, 'heading', decls);
    expect(await shown()).toBe(2);
    const typography = () => Promise.all(decls.map(([prop]) => css('h', prop)));
    const before = await typography();
    expect(before).toEqual(['monospace', '30px', '45px', '600', '1px', 'uppercase', '"liga" 0', '"wght" 510']);
    await send('stylePreview', { id: 'text', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown()).toBe(2);
    const rule = '.so-o-hero-heading.so-o-hero-heading.so-o-hero-heading{' + cssText.map((v) => v + ' !important;').join('') + '}';
    await inFrame(`doc.getElementById('site').textContent=${JSON.stringify(rule)}`);
    await settle();
    expect(await shown()).toBe(0);
    expect(await typography()).toEqual(before);
    await inFrame("doc.documentElement.style.cssText=''");
  });

  it('keeps font settings limited to the expected text style variables and literal settings', async () => {
    for (const [prop, suffix] of [
      ['font-feature-settings', 'features'],
      ['font-variation-settings', 'variations']
    ]) {
      for (const wrong of [
        'var(--unrelated, normal)',
        'var(--so-text-h3-' + (suffix === 'features' ? 'variations' : 'features') + ', normal)',
        'var(--so-text-heading-' + suffix + ', inherit)',
        'var(--so-text-heading-' + suffix + ', normal), "liga" 1'
      ]) {
        await show('bad', 1, 'heading', [
          [prop, wrong],
          ['color', 'red']
        ]);
        expect(await shown(), wrong).toBe(0);
      }
    }
  });

  it('wins over the part’s saved value, kept after the site’s stylesheet when it moves, and loses to what beats the saved rule', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    // The site's stylesheet replaced meanwhile by a new one after the pick's, with the part's old saved colour.
    await inFrame(
      `const s = doc.createElement('style'); s.id = 'late'; s.setAttribute('data-vite-dev-id', '/site/src/lib/siteorigin/styles/site.css'); s.textContent = '.so-part--heading.so-part--heading.so-part--heading{color:rgb(0, 128, 0) !important}'; doc.head.appendChild(s);`
    );
    await settle();
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    expect(
      await inFrame<boolean>(`return doc.getElementById('late').nextElementSibling?.hasAttribute('data-so-style-preview') ?? false;`)
    ).toBe(true);
    // A rule stronger than the saved one wins over both, as it will over the save.
    await inFrame(`doc.getElementById('late').textContent = '#h{color:rgb(1, 2, 3) !important}';`);
    await settle();
    expect(await css('h', 'color')).toBe('rgb(1, 2, 3)');
    await inFrame(`doc.getElementById('late').remove();`);
  });

  it('shows a page element’s spacing at once, as strong as its saved rule, and the selection’s report follows it', async () => {
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{padding-block-start:5px}';`);
    await send('track', { selected: { ctx: 'page:p', node: 'box', items: '' }, hovered: null });
    expect((await lastReply('rects')).spacing.padding.top).toBe(5);
    await showOwn('a', 1, 'box', [['padding-block-start', '20px']]);
    // Over the value the site's stylesheet gave it, and in the next report of the selection's spacing.
    expect(await css('box', 'padding-top')).toBe('20px');
    expect((await lastReply('rects')).spacing.padding.top).toBe(20);
    // A stylesheet after the site's, as strong as the saved rule, wins over it as it will over the save.
    await inFrame(`doc.getElementById('global').textContent = '.so-n-box{padding-block-start:7px}';`);
    await settle();
    expect(await css('box', 'padding-top')).toBe('7px');
    await inFrame(`doc.getElementById('global').textContent = '';`);
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown()).toBe(2);
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{padding-block-start:20px}';`);
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('box', 'padding-top')).toBe('20px');
    await send('track', { selected: null, hovered: null });
  });

  it('shows a clip shape dragged in the Inspector, even a polygon of the most points, and takes it off when cleared (#4523)', async () => {
    const points = Array.from({ length: 24 }, (_, i) => `${(i * 4.17).toFixed(2)}% 99.99%`).join(', ');
    const polygon = `polygon(${points})`;
    expect(polygon.length).toBeGreaterThan(300);
    await showOwn('a', 1, 'box', [['clip-path', 'circle(40% at 50% 50%)']]);
    expect(await css('box', 'clip-path')).toBe('circle(40% at 50% 50%)');
    await showOwn('a', 2, 'box', [['clip-path', polygon]]);
    expect(await css('box', 'clip-path')).toMatch(/^polygon\(/);
    await send('stylePreview', { id: 'a', seq: 2, clear: true });
    expect(await shown()).toBe(0);
    expect(await css('box', 'clip-path')).toBe('none');
    // Anything past the longest shape is never shown.
    const longer = `polygon(${Array.from({ length: 30 }, () => '99.99% 99.99%').join(', ')})`;
    expect(longer.length).toBeGreaterThan(400);
    await showOwn('a', 3, 'box', [['clip-path', longer]]);
    expect(await shown()).toBe(0);
  });

  it('shows on every copy of an element, as its saved rule does, whichever copy was picked', async () => {
    await send('stylePreview', {
      id: 'a',
      seq: 1,
      desc: { ctx: 'page:p', node: 'item', items: 'a' },
      decls: [['padding-inline-start', '9px']],
      base: [],
      times: 1,
      important: false,
      cls: 'so-n-item',
      media: WIDE
    });
    expect(await css('item-a', 'padding-left')).toBe('9px');
    expect(await css('item-b', 'padding-left')).toBe('9px');
  });

  it('shows a repeated part on every copy, each told apart by a class of its own', async () => {
    await show('a', 1, 'card', [['padding-inline-start', '9px']]);
    expect(await css('card-a', 'padding-left')).toBe('9px');
    expect(await css('card-b', 'padding-left')).toBe('9px');
  });

  it('shows a pick in the frame it is picked in, never eased there by the element’s own transition', async () => {
    await inFrame(`doc.getElementById('global').textContent = '#box{transition:padding-top 2s linear}';`);
    await settle();
    await showOwn('a', 1, 'box', [['padding-block-start', '40px']]);
    expect(await css('box', 'padding-top')).toBe('40px');
  });

  it('hands a pick over only once its own save shows, whatever another pick on the element shows meanwhile', async () => {
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{width:250px}';`);
    await showOwn('w', 1, 'box', [['width', '300px']]);
    // A narrower maximum shown on the same box: the box is 200px wide with or without the width shown.
    await showOwn('m', 1, 'box', [['max-width', '200px']]);
    expect(await css('box', 'width')).toBe('200px');
    await send('stylePreview', { id: 'w', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    await settle();
    // The width's save is not on the page yet: kept (both stylesheets, the box marked), so taking the maximum off
    // shows the width picked.
    expect(await shown()).toBe(3);
    await send('stylePreview', { id: 'm', seq: 1, clear: true });
    expect(await css('box', 'width')).toBe('300px');
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{width:300px}';`);
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('box', 'width')).toBe('300px');
  });

  it('hands a pick over only once its save shows with the other picks shown too, not just without them', async () => {
    // Read from the site's stylesheet, and (for a pick that does not say where its rule is) from the page itself.
    for (const [n, rule] of [
      [1, null],
      [2, undefined]
    ] as const) {
      await inFrame(`doc.getElementById('site').textContent = '.so-n-wrap{width:300px}';`);
      // A child picked as wide as its parent is, then the parent picked wider: the child, filling it, would follow.
      await showOwn('k', n, 'kid', [['width', '300px']], { rule });
      await showOwn('w', n, 'wrap', [['width', '400px']], { rule });
      await send('stylePreview', { id: 'k', seq: n, handoff: revision + n });
      await send('revision', { revision: revision + n });
      await settle();
      // The child's save is not on the page yet: it keeps its width rather than grow with the parent's pick.
      expect(await css('kid', 'width'), String(rule)).toBe('300px');
      expect(await shown(), String(rule)).toBe(4);
      await inFrame(`doc.getElementById('site').textContent = '.so-n-wrap{width:300px} .so-n-kid{width:300px}';`);
      await settle();
      expect(await shown(), String(rule)).toBe(2);
      expect(await css('kid', 'width'), String(rule)).toBe('300px');
      await send('stylePreview', { id: 'w', seq: n, clear: true });
      expect(await shown(), String(rule)).toBe(0);
    }
  });

  it('hands a pick over once the site’s stylesheet has its rule where its size keeps it, on an element that takes it', async () => {
    // A rule for the desktop width alone, which the site's stylesheet keeps inside that width's query.
    await showOwn('a', 1, 'box', [['padding-block-start', '20px']], { rule: WIDE });
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    // The same declaration for All sizes is not the save's rule.
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{padding-block-start:20px}';`);
    await settle();
    expect(await shown()).toBe(2);
    await inFrame(`doc.getElementById('site').textContent = '@media ${WIDE} { .so-n-box{padding-block-start:20px} }';`);
    await settle();
    expect(await shown()).toBe(0);
    // A part's first style: the site's stylesheet has the rule before the page gives the part its class. Kept until it does.
    await show('b', 1, 'lede', [['color', 'rgb(255, 0, 0)']]);
    await send('stylePreview', { id: 'b', seq: 1, handoff: revision + 2 });
    await send('revision', { revision: revision + 2 });
    await inFrame(
      `doc.getElementById('site').textContent = '.so-o-hero-lede.so-o-hero-lede.so-o-hero-lede{color:rgb(255, 0, 0) !important}';`
    );
    await settle();
    expect(await shown()).toBe(2);
    expect(await css('p', 'color')).toBe('rgb(255, 0, 0)');
    await inFrame(`doc.getElementById('p').classList.add('so-o-hero-lede');`);
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('p', 'color')).toBe('rgb(255, 0, 0)');
    await inFrame(`doc.getElementById('p').classList.remove('so-o-hero-lede');`);
  });

  it('shows a button’s colour through the variable it paints from, as its saved rule does', async () => {
    await showOwn('a', 1, 'go', [
      ['color', 'rgb(255, 0, 0)'],
      ['--so-btn-fg', 'rgb(255, 0, 0)']
    ]);
    expect(await css('go', 'color')).toBe('rgb(255, 0, 0)');
  });

  it('starts a shift’s other axis at zero beneath every rule, as the saved stylesheet does', async () => {
    const shift: Array<[string, string]> = [
      ['--_so-translate-x', '12px'],
      ['translate', 'var(--_so-translate-x, 0px) var(--_so-translate-y, 0px)']
    ];
    await showOwn('a', 1, 'box', shift, {
      base: [
        ['--_so-translate-x', '0px'],
        ['--_so-translate-y', '0px']
      ]
    });
    // The box's container sets the other axis, which the box would otherwise take from it.
    expect(await css('box', 'translate')).toBe('12px');
    // A rule naming the box sets its own other axis, over the starting value.
    await inFrame(`doc.getElementById('site').textContent = '.so-n-box{--_so-translate-y:4px}';`);
    await settle();
    expect(await css('box', 'translate')).toBe('12px 4px');
  });

  it('shows a code placement’s root style on the element its root’s class reaches, never on one that takes another of its styles', async () => {
    await send('stylePreview', {
      id: 'a',
      seq: 1,
      desc: { ctx: 'page:p', node: 'hero', items: '' },
      decls: [['padding-block', '12px']],
      base: [],
      times: 3,
      important: true,
      cls: 'so-o-hero-root',
      media: WIDE
    });
    expect(await css('root', 'padding-top')).toBe('12px');
    expect(await css('root', 'padding-bottom')).toBe('12px');
    // An element that is a part and also takes the root's styles: whichever of the two rules comes last wins there.
    await show('b', 1, 'both', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('both', 'color')).toBe('rgb(0, 0, 0)');
  });

  it('leaves the part’s own inline style alone, and shows every output of a text style', async () => {
    await show('a', 1, 'lede', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('p', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await inline('p')).toBe('color: rgb(9, 9, 9)');
    expect(await css('p', 'color')).toBe('rgb(9, 9, 9)');
    await show('b', 1, 'heading', [
      ['font-size', 'var(--so-text-h3-size)'],
      ['text-transform', 'var(--so-text-h3-transform, none)'],
      ['letter-spacing', '0.1em']
    ]);
    expect(await css('h', 'font-size')).toBe('30px');
    expect(await css('h', 'letter-spacing')).toBe('3px');
  });

  it('takes two picks of one part off in either order without either leaving anything behind', async () => {
    await show('a', 1, 'heading', [
      ['font-size', '30px'],
      ['line-height', '40px']
    ]);
    await show('b', 1, 'heading', [['font-size', '50px']]);
    expect(await css('h', 'font-size')).toBe('50px');
    await send('stylePreview', { id: 'b', seq: 1, clear: true });
    expect(await css('h', 'font-size')).toBe('30px');
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await css('h', 'font-size')).toBe('32px');
    expect(await shown()).toBe(0);
  });

  it('takes a pick off in one step inside the element too, and leaves a transition elsewhere on the page running (#4594)', async () => {
    await showOwn('a', 1, 'wrap', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('kid', 'color')).toBe('rgb(255, 0, 0)');
    // The element inside, inheriting the pick, eases its colour; another element is mid-slide.
    await inFrame(`doc.getElementById('global').textContent = '#kid,#go{transition:color 2s linear}';`);
    await settle();
    await inFrame(`doc.getElementById('go').style.color = 'rgb(0, 128, 0)';`);
    await settle();
    expect(await inFrame<number>(`return doc.getElementById('go').getAnimations().length;`)).toBe(1);
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await css('kid', 'color')).toBe('rgb(0, 0, 0)');
    expect(await inFrame<number>(`return doc.getElementById('kid').getAnimations().length;`)).toBe(0);
    expect(await inFrame<number>(`return doc.getElementById('go').getAnimations().length;`)).toBe(1);
    await inFrame(`doc.getElementById('go').style.color = '';`);
  });

  it('shows nothing on an element that is two parts, whichever of their saved rules wins there', async () => {
    await show('a', 1, 'link', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('one', 'color')).toBe('rgb(255, 0, 0)');
    expect(await css('two', 'color')).toBe('rgb(0, 0, 0)');
  });

  it('ends a pick whose save was refused, and leaves a later pick to its own save', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await show('a', 2, 'heading', [['color', 'rgb(0, 128, 0)']]);
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    // The first pick's answers, late: they neither clear nor hand over the second, even past the first's revision.
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 2 });
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    await send('stylePreview', { id: 'a', seq: 2, clear: true });
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
    expect(await shown()).toBe(0);
  });

  it('never outlives a later revision, Preview, a width it was not judged at, or a page that never shows the save', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    // Another change reached the page past this one's.
    await send('revision', { revision: revision + 2 });
    expect(await shown()).toBe(0);
    await show('a', 2, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await send('mode', { mode: 'preview' });
    expect(await shown()).toBe(0);
    await send('mode', { mode: 'edit' });
    // The canvas narrowed to a phone's width: a pick judged at a desktop's does not show there.
    await show('a', 3, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await page.evaluate(`document.querySelector('iframe').style.width = '600px'`);
    await settle();
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
    await page.evaluate(`document.querySelector('iframe').style.width = '1100px'`);
    await settle();
    await send('stylePreview', { id: 'a', seq: 3, handoff: revision + 2 });
    await send('revision', { revision: revision + 2 });
    // The page has the save, whose stylesheet says otherwise: within a second the page shows what was saved.
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    await page.waitForTimeout(1200);
    expect(await shown()).toBe(0);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
  });

  it('does not take a transition’s first step for the saved value', async () => {
    await show('a', 1, 'slow', [['color', 'rgb(255, 0, 0)']]);
    await page.waitForTimeout(2100);
    expect(await css('slow', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    // The saved stylesheet is not there yet: the pick is kept, the colour not animating back.
    await page.waitForTimeout(300);
    expect(await shown()).toBe(2);
    expect(await css('slow', 'color')).toBe('rgb(255, 0, 0)');
  });

  it('holds even a part’s own important transition while it compares', async () => {
    await show('a', 1, 'motion', [['color', 'rgb(255, 0, 0)']]);
    await page.waitForTimeout(2100);
    expect(await css('motion', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    await page.waitForTimeout(300);
    expect(await shown()).toBe(2);
    expect(await css('motion', 'color')).toBe('rgb(255, 0, 0)');
  });

  it('shows nothing of a pick for a page the frame has since left', async () => {
    await send('stylePreview', {
      id: 'a',
      seq: 1,
      desc: part('heading'),
      decls: [['color', 'rgb(255, 0, 0)']],
      base: [],
      times: 3,
      important: true,
      cls: 'so-o-hero-heading',
      media: WIDE,
      navigationId: 'gone.1'
    });
    expect(await shown()).toBe(0);
  });

  it('takes picks on the port the editor gave the page, the last one given replacing any before it', async () => {
    await page.evaluate(`(() => {
      for (const n of [1, 2]) {
        const ch = new MessageChannel();
        frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'stylePort', payload: {} }, '*', [ch.port2]);
        window['port' + n] = ch.port1;
      }
    })()`);
    await settle();
    await page.evaluate(
      `window.port1.postMessage({ id: 'a', seq: 1, desc: ${JSON.stringify(part('heading'))}, decls: [['color', 'rgb(255, 0, 0)']], base: [], times: 3, important: true, cls: 'so-o-hero-heading', media: '${WIDE}' })`
    );
    await settle();
    expect(await shown()).toBe(0);
    await page.evaluate(
      `window.port2.postMessage({ id: 'a', seq: 2, desc: ${JSON.stringify(part('heading'))}, decls: [['color', 'rgb(255, 0, 0)']], base: [], times: 3, important: true, cls: 'so-o-hero-heading', media: '${WIDE}' })`
    );
    await settle();
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    await page.evaluate(`window.port2.postMessage({ id: 'a', seq: 2, clear: true })`);
    await settle();
    expect(await shown()).toBe(0);
  });

  it('shows a box’s background, border, corners and shadow, and steps aside for the saved shorthands', async () => {
    const decls: Array<[string, string]> = [
      ['background', 'var(--so-color-accent)'],
      ['border', '2px dashed rgb(255, 0, 0)'],
      ['border-radius', '12px'],
      ['box-shadow', '0px 4px 12px 0px rgb(0 0 0 / 0.15), inset 0px 0px 2px #000000']
    ];
    await showOwn('a', 1, 'box', decls);
    expect(await css('box', 'background-color')).toBe('rgb(0, 0, 255)');
    expect(await css('box', 'border-top-style')).toBe('dashed');
    expect(await css('box', 'border-top-left-radius')).toBe('12px');
    expect(await css('box', 'box-shadow')).toContain('inset');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown()).toBe(2);
    await inFrame(
      `doc.getElementById('site').textContent = ${JSON.stringify(`.so-n-box { ${decls.map(([k, v]) => `${k}: ${v};`).join(' ')} }`)};`
    );
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('box', 'border-top-style')).toBe('dashed');
  });

  it('paints a button’s background through its variables, and takes a refused one off', async () => {
    await inFrame(`doc.getElementById('global').textContent = 'a.so-btn { background: var(--so-btn-bg, rgb(1, 1, 1)) }';`);
    const decls: Array<[string, string]> = [
      ['--so-btn-bg', 'linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))'],
      ['--so-btn-bg-hover', 'initial']
    ];
    await showOwn('a', 1, 'go', decls);
    expect(await css('go', 'background-image')).toContain('linear-gradient');
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await shown()).toBe(0);
    expect(await css('go', 'background-color')).toBe('rgb(1, 1, 1)');
    await showOwn('b', 1, 'go', decls);
    await send('stylePreview', { id: 'b', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    await inFrame(
      `doc.getElementById('site').textContent = ${JSON.stringify(`.so-n-go { ${decls.map(([k, v]) => `${k}: ${v};`).join(' ')} }`)};`
    );
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('go', 'background-image')).toContain('linear-gradient');
  });

  it('keeps a picture under a background shown over it, and steps aside by what the page shows', async () => {
    const rule = (colour: string) =>
      `.so-n-box { --_so-bg-image: linear-gradient(rgb(1, 1, 1), rgb(2, 2, 2)); background: ${colour}; background-image: var(--_so-bg-image, none); background-size: var(--_so-bg-size, auto); background-position: var(--_so-bg-position, 0% 0%); background-repeat: var(--_so-bg-repeat, repeat); }`;
    await inFrame(`doc.getElementById('site').textContent = ${JSON.stringify(rule('rgb(9, 9, 9)'))};`);
    await showOwn(
      'a',
      1,
      'box',
      [
        ['background', 'var(--so-color-accent)'],
        ['background-image', 'var(--_so-bg-image, none)'],
        ['background-size', 'var(--_so-bg-size, auto)'],
        ['background-position', 'var(--_so-bg-position, 0% 0%)'],
        ['background-repeat', 'var(--_so-bg-repeat, repeat)']
      ],
      { rule: undefined }
    );
    expect(await css('box', 'background-color')).toBe('rgb(0, 0, 255)');
    expect(await css('box', 'background-image')).toContain('linear-gradient');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown()).toBe(2);
    await inFrame(`doc.getElementById('site').textContent = ${JSON.stringify(rule('var(--so-color-accent)'))};`);
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('box', 'background-color')).toBe('rgb(0, 0, 255)');
  });

  it('takes the scrolling, origin and clip a stack’s rule paints again with a background (#4602)', async () => {
    await showOwn(
      'a',
      1,
      'box',
      [
        ['background', 'rgb(0, 0, 255)'],
        ['background-image', 'linear-gradient(rgb(1, 1, 1), rgb(2, 2, 2))'],
        ['background-attachment', 'fixed'],
        ['background-origin', 'content-box'],
        ['-webkit-background-clip', 'padding-box'],
        ['background-clip', 'padding-box']
      ],
      { rule: undefined }
    );
    expect(await css('box', 'background-attachment')).toBe('fixed');
    expect(await css('box', 'background-origin')).toBe('content-box');
    expect(await css('box', 'background-clip')).toBe('padding-box');
  });

  it('shows a secondary button’s border while it is hovered, over the theme’s hover border', async () => {
    await inFrame(`
      doc.getElementById('go').classList.add('so-btn--secondary');
      const theme = doc.createElement('style');
      theme.id = 'theme';
      theme.textContent = ':is(a, button).so-btn--secondary:hover { border-color: rgb(1, 1, 1) }';
      doc.getElementById('site').before(theme);
    `);
    try {
      await page.frames()[1].hover('#go');
      await showOwn('a', 1, 'go', [['border', '4px solid rgb(255, 0, 0)']], { edge: true });
      expect(await css('go', 'border-top-color')).toBe('rgb(255, 0, 0)');
    } finally {
      await page.mouse.move(1090, 590);
      await inFrame(`doc.getElementById('go').classList.remove('so-btn--secondary'); doc.getElementById('theme').remove();`);
    }
  });

  it('shows nothing it cannot be sure of: another width, a property or value it does not show, a rule it cannot weigh', async () => {
    const strong = { base: [], times: 3, important: true, cls: 'so-o-hero-heading' };
    const rejected: Array<[number, unknown]> = [
      [1, { ...strong, desc: part('heading'), decls: [['color', 'rgb(255, 0, 0)']], media: '(max-width: 767.98px)' }],
      [2, { ...strong, desc: part('heading'), decls: [['backdrop-filter', 'blur(4px)']], media: WIDE }],
      [3, { ...strong, desc: part('heading'), decls: [['color', 'url(x)']], media: WIDE }],
      [4, { ...strong, desc: part('heading'), decls: [['color', 'red; background: red']], media: WIDE }],
      [5, { desc: { ctx: 'page:p', node: 'hero', items: '' }, decls: [['color', 'red']], media: WIDE }],
      [6, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, times: 0 }],
      [7, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, times: 6 }],
      [8, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, cls: 'x y' }],
      [9, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, base: [['--_so-translate-y', '5px']] }],
      [10, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, base: [['color', '0px']] }],
      [11, { ...strong, desc: part('heading'), decls: [['padding', '5px']], media: WIDE }],
      [12, { ...strong, desc: part('heading'), decls: [['color', 'red']], media: WIDE, important: 'yes' }],
      [13, { ...strong, desc: part('heading'), decls: [['--_so-translate-x', '1px /*']], media: WIDE }],
      [14, { ...strong, desc: part('heading'), decls: [['--_so-translate-x', '1px */']], media: WIDE }],
      [15, { ...strong, desc: part('heading'), decls: [['background', 'url(x.png)']], media: WIDE }],
      [16, { ...strong, desc: part('heading'), decls: [['--so-btn-bg', 'var(--x, url(x.png))']], media: WIDE }]
    ];
    for (const [seq, p] of rejected) {
      await send('stylePreview', { id: `x${seq}`, seq, ...(p as object) });
      expect(await shown(), `pick ${seq}`).toBe(0);
    }
    // Nor in Preview.
    await send('mode', { mode: 'preview' });
    await show('a', 6, 'heading', [['color', 'rgb(255, 0, 0)']]);
    expect(await shown()).toBe(0);
  });
});

describe.skipIf(!browserInstalled)('a picture’s focus shown on one of Compare sizes’ pages (#6935)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;
  const origin = 'http://focus.test';
  const frame = `<!doctype html><style>img{object-fit:cover;width:100px;height:100px}</style><img id="pic" class="so-n-pic" data-so-ctx="page:p" data-so-node="pic" alt=""><script type="module" src="/bridge.js"></script>`;
  const host = `<!doctype html><title>host</title><iframe name="so-measure-1" src="/frame" style="width:1100px;height:300px"></iframe>
<script>window.replies=[];window.addEventListener('message',(e)=>window.replies.push(e.data));
window.post=(type,payload)=>frames[0].postMessage({protocolVersion:1,sessionId:'so-measure-1',type,payload},'*');</script>`;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      return route.fulfill({ contentType: 'text/html', body: path === '/frame' ? frame : host });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  const position = () => page.frames()[1].evaluate(`getComputedStyle(document.getElementById('pic')).objectPosition`);
  const send = (type: string, payload: unknown) => page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);

  it('shows it while the page is as visitors see it, and takes it off again', async () => {
    await send('mode', { mode: 'preview' });
    await send('stylePreview', {
      id: 'focus',
      seq: 1,
      desc: { ctx: 'page:p', node: 'pic', items: '' },
      decls: [['object-position', '30% 60%']],
      base: [],
      times: 1,
      important: false,
      cls: 'so-n-pic',
      rule: null,
      media: '(min-width: 1024px)'
    });
    await expect.poll(position).toBe('30% 60%');
    await send('stylePreview', { id: 'focus', seq: 1, clear: true });
    await expect.poll(position).toBe('50% 50%');
  });
});
