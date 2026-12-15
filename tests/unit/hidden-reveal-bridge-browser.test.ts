/**
 * An element selected inside something that hides it (#4516), in a real browser frame: an inactive tab panel, a
 * closed disclosure, a dialog or drawer's stand-in while editing, or a closed native dialog. Asked to be shown (Layers,
 * Find, Project health), what hides it is shown for the moment, without the component's own state changing (no class
 * of the site's changes, no disclosure opens), the element is scrolled to and reported, and selecting anything outside
 * puts every one of them back as it was. Nothing of it lasts into Preview, and a hot update that renders the container
 * afresh shows it again while the selection stays inside.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const at = (node: string, extra = '') => `data-so-ctx="page:home" data-so-node="${node}"${extra}`;
const FRAME = `<!doctype html><html class="so-js"><head><style>
body{margin:0} section{height:100px} p{margin:0;height:20px}
@media not print { .so-js .so-state-off:not(#so-print):not(html[data-so-editing] [data-so-shown]) { display: none !important; } }
.so-js .so-choice-off:not(#so-print):not(html[data-so-editing] [data-so-shown]) { display: none !important; }
.panel { display: grid; }
</style></head><body>
<main id="main">
<section ${at('top')}>Top</section>
<section style="height:1500px">Long</section>
<div ${at('tabs')}>
  <div role="tablist"><button ${at('tab-a')}>A</button><button ${at('tab-b')}>B</button></div>
  <div role="tabpanel" class="panel" ${at('panel-a')}><p ${at('in-a')}>In A</p></div>
  <div role="tabpanel" class="panel so-state-off" ${at('panel-b')}><p ${at('in-b')}>In B</p><p ${at('in-b2')}>Also in B</p><div style="display:none"><p ${at('dup')}>Dup in B, hidden at this size</p></div>
    <details ${at('faq')}><summary>Q</summary><p ${at('in-faq-b')}>Answer</p></details></div>
  <div role="tabpanel" class="panel so-state-off" ${at('panel-c')}><p ${at('in-c')}>In C</p><p ${at('dup')}>Dup in C</p></div>
  <div class="panel so-state-off" ${at('panel-d')}><div style="display:none"><p ${at('copy')}>Copy, hidden at this size</p></div>
    <details ${at('copy-holder')}><summary>S</summary><p ${at('copy')}>Copy</p></details></div>
</div>
<details ${at('more')}><summary>More</summary><p ${at('in-details')}>Inside</p></details>
<details ${at('wrapped')}><summary>Wrapped</summary><div style="display:contents" ${at('in-wrapper')}><p>A code component</p></div></details>
<details name="faqs" open ${at('faq-1')}><summary>One</summary><p ${at('in-faq-1')}>First</p></details>
<details name="faqs" ${at('faq-2')}><summary>Two</summary><p ${at('in-faq-2')}>Second</p></details>
<button type="button" data-so-overlay-peek aria-controls="dlg" aria-expanded="false">Dialog: Signup</button>
<div id="dlg" data-so-overlay="dialog" ${at('dialog')}><p ${at('in-dialog')}>Signup form</p></div>
<button type="button" data-so-overlay-peek aria-controls="drw" aria-expanded="false">Drawer: Menu</button>
<div id="drw" data-so-overlay="drawer" ${at('drawer')}><p ${at('in-drawer')}>Menu</p></div>
<dialog ${at('native')}><p ${at('in-native')}>Native</p></dialog>
<span class="so-choice-off" ${at('annual')}>$90 a year</span>
<div hidden ${at('hidden-attr')}><p ${at('in-hidden-attr')}>Hidden attr</p></div>
<div style="display:none"><p ${at('in-display-none')}>Hidden at this size</p></div>
<details data-so-ctx="page:home|faq" data-so-node="item" data-so-items="q1"><summary data-so-ctx="page:home|faq" data-so-node="summary" data-so-items="q1">Q1</summary><p data-so-ctx="page:home|faq" data-so-node="answer" data-so-items="q1">A1</p></details>
<div ${at('faq-edit-list')}><details ${at('faq-edit')}><summary ${at('faq-edit-q')}>Edited</summary><p ${at('in-faq-edit')}>Answer</p><p ${at('in-faq-edit-2')}>More of it</p></details></div>
<p ${at('after-faq-edit')}>Next question</p>
<section ${at('bottom')}>Bottom</section>
</main>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
type Box = { x: number; y: number; width: number; height: number; anchor?: true };
type Report = { selected: Box[]; selectedDesc: { node: string } | null };
const selectedFor = async (node: string) => {
  const r = (await page.evaluate(`window.seen.filter((m) => m.type === 'rects').at(-1)?.payload`)) as Report | undefined;
  return r?.selectedDesc?.node === node ? r.selected : undefined;
};
const desc = (node: string) => ({ ctx: 'page:home', node, items: '' });
/** Selected as Layers, Find or Project health selects it: the selection, then a request to show it. */
const jump = async (node: string) => {
  await post('track', { selected: desc(node), hovered: null, slots: [] });
  await post('scrollTo', { desc: desc(node), show: true });
};
/** Selected on the page itself: the selection alone. */
const select = (node: string | null) => post('track', { selected: node ? desc(node) : null, hovered: null, slots: [] });
const shows = (node: string) => selectedFor(node).then((b) => !!b && b.length > 0 && b[0].height > 0);
const q = (node: string) => `document.querySelector('[data-so-node="${node}"]')`;
const classOf = (node: string) => frame.evaluate(`${q(node)}.className`);
const marked = (node: string) => frame.evaluate(`${q(node)}.hasAttribute('data-so-shown')`);
const displayOf = (node: string) => frame.evaluate(`getComputedStyle(${q(node)}).display`);
const isOpen = (node: string) => frame.evaluate(`${q(node)}.open`);
/** Whether the page shows the element (laid out and painted: content in a closed disclosure is laid out only). */
const visible = (node: string) => frame.evaluate(`${q(node)}.checkVisibility()`);
const peeked = (id: string) => frame.evaluate(`document.getElementById('${id}').hasAttribute('data-so-peek')`);
const expanded = (id: string) => frame.evaluate(`document.querySelector('[aria-controls="${id}"]').getAttribute('aria-expanded')`);
const settle = () => new Promise((r) => setTimeout(r, 150));
/** Whether the frame lays the element out and shows it in view. */
const inView = (node: string) =>
  frame.evaluate(
    `(() => { const r = ${q(node)}.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; })()`
  );

describe.skipIf(!browserInstalled)('an element selected inside something that hides it (#4516)', () => {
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
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await post('mode', { mode: 'edit' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await post('mode', { mode: 'edit' });
    await select('top');
    await expect.poll(() => shows('top')).toBe(true);
    // At the top, and staying there: a smooth scroll the test before started has ended.
    await expect
      .poll(async () => {
        await frame.evaluate(`window.scrollTo(0, 0)`);
        await new Promise((r) => setTimeout(r, 100));
        return frame.evaluate(`scrollY`);
      })
      .toBe(0);
  });

  it('shows an inactive tab panel for an element in it, scrolls to it, and hides the panel again once the selection leaves', async () => {
    await jump('in-b');
    await expect.poll(() => shows('in-b')).toBe(true);
    await expect.poll(() => inView('in-b')).toBe(true);
    // Laid out as its own styles say, its classes (the component's state) untouched; the tab chosen stays chosen.
    expect(await displayOf('panel-b')).toBe('grid');
    expect(await classOf('panel-b')).toBe('panel so-state-off');
    expect(await displayOf('panel-a')).toBe('grid');
    // Another element in the same panel, selected with or without asking to show it, and the panel itself, keep it.
    await select('in-b2');
    await expect.poll(() => shows('in-b2')).toBe(true);
    await jump('in-b');
    await expect.poll(() => shows('in-b')).toBe(true);
    await select('panel-b');
    await expect.poll(() => shows('panel-b')).toBe(true);
    expect(await marked('panel-b')).toBe(true);
    // Anything outside it hides it again.
    await select('tab-a');
    await expect.poll(() => displayOf('panel-b')).toBe('none');
    expect(await marked('panel-b')).toBe(false);
    await expect.poll(() => shows('tab-a')).toBe(true);
    // And so does nothing selected.
    await jump('in-b');
    await expect.poll(() => marked('panel-b')).toBe(true);
    await select(null);
    await expect.poll(() => marked('panel-b')).toBe(false);
  });

  it('shows a closed disclosure for a component wrapper laid out as its content, directly inside it', async () => {
    await jump('in-wrapper');
    await expect.poll(() => shows('in-wrapper')).toBe(true);
    expect(await marked('wrapped')).toBe(true);
    expect(await isOpen('wrapped')).toBe(false);
  });

  it('shows what a closed disclosure holds without opening it, and hides it again once the selection leaves', async () => {
    await jump('in-details');
    await expect.poll(() => shows('in-details')).toBe(true);
    expect(await visible('in-details')).toBe(true);
    // Never opened: no toggle for the site's code to hear, and no other disclosure of its group closed.
    expect(await isOpen('more')).toBe(false);
    await select('top');
    await expect.poll(() => visible('in-details')).toBe(false);
    expect(await marked('more')).toBe(false);
  });

  it('leaves a closed disclosure as it is for its own summary', async () => {
    await jump('more');
    await expect.poll(() => shows('more')).toBe(true);
    await settle();
    expect(await marked('more')).toBe(false);
    expect(await visible('in-details')).toBe(false);
  });

  it('shows every hiding container around the element, and puts every one back', async () => {
    await jump('in-faq-b');
    await expect.poll(() => shows('in-faq-b')).toBe(true);
    expect(await marked('panel-b')).toBe(true);
    expect(await marked('faq')).toBe(true);
    // Up to the panel but out of the disclosure: the disclosure hides again, the panel stays.
    await select('in-b');
    await expect.poll(() => visible('in-faq-b')).toBe(false);
    expect(await marked('panel-b')).toBe(true);
    await select('top');
    await expect.poll(() => marked('panel-b')).toBe(false);
  });

  it('shows a disclosure in a named group without closing the one the group has open', async () => {
    await jump('in-faq-2');
    await expect.poll(() => shows('in-faq-2')).toBe(true);
    expect(await isOpen('faq-1')).toBe(true);
    expect(await isOpen('faq-2')).toBe(false);
    await select('top');
    await expect.poll(() => visible('in-faq-2')).toBe(false);
    expect(await isOpen('faq-1')).toBe(true);
  });

  it("shows a dialog's or a drawer's stand-in for the moment, apart from the ones the author shows", async () => {
    await jump('in-dialog');
    await expect.poll(() => shows('in-dialog')).toBe(true);
    expect(await peeked('dlg')).toBe(true);
    expect(await expanded('dlg')).toBe('true');
    // The page hiding it again in place: shown again.
    await frame.evaluate(`document.getElementById('dlg').removeAttribute('data-so-peek')`);
    await expect.poll(() => peeked('dlg')).toBe(true);
    await select('top');
    await expect.poll(() => peeked('dlg')).toBe(false);
    expect(await expanded('dlg')).toBe('false');
    // One the author showed with its own button stays shown when the selection leaves it.
    await frame.evaluate(`document.querySelector('[aria-controls="drw"]').click()`);
    await expect.poll(() => peeked('drw')).toBe(true);
    await jump('in-drawer');
    await expect.poll(() => shows('in-drawer')).toBe(true);
    await select('top');
    await expect.poll(() => shows('top')).toBe(true);
    expect(await peeked('drw')).toBe(true);
    await frame.evaluate(`document.querySelector('[aria-controls="drw"]').click()`);
    await expect.poll(() => peeked('drw')).toBe(false);
  });

  it('hides a stand-in at the first press of its button, whatever showed it, and keeps it hidden for that selection', async () => {
    await jump('in-dialog');
    await expect.poll(() => peeked('dlg')).toBe(true);
    await frame.evaluate(`document.querySelector('[aria-controls="dlg"]').click()`);
    await expect.poll(() => peeked('dlg')).toBe(false);
    expect(await expanded('dlg')).toBe('false');
    // The page changing, or the same selection sent again, does not show it again; asking for it again does.
    await frame.evaluate(`${q('in-dialog')}.append(document.createElement('i'))`);
    await post('track', { selected: desc('in-dialog'), hovered: null, slots: [] });
    await settle();
    expect(await peeked('dlg')).toBe(false);
    await jump('in-dialog');
    await expect.poll(() => peeked('dlg')).toBe(true);
    // Shown by the author's button as well (it was pressed while the selection showed it): one press still hides it.
    await frame.evaluate(`document.querySelector('[aria-controls="dlg"]').click()`);
    await expect.poll(() => peeked('dlg')).toBe(false);
    await frame.evaluate(`document.querySelector('[aria-controls="dlg"]').click()`);
    await expect.poll(() => peeked('dlg')).toBe(true);
    await jump('in-dialog');
    await frame.evaluate(`document.querySelector('[aria-controls="dlg"]').click()`);
    await expect.poll(() => peeked('dlg')).toBe(false);
    await select('top');
    await settle();
    expect(await peeked('dlg')).toBe(false);
  });

  it('puts a stand-in back when its button is missing meanwhile (a state Component Studio previews open)', async () => {
    await jump('in-drawer');
    await expect.poll(() => peeked('drw')).toBe(true);
    const button = await frame.evaluate(
      `(() => { const b = document.querySelector('[aria-controls="drw"]'); window.held = b; b.remove(); return true; })()`
    );
    expect(button).toBe(true);
    await select('top');
    await expect.poll(() => peeked('drw')).toBe(false);
    await frame.evaluate(`document.getElementById('drw').before(window.held)`);
    await settle();
    expect(await peeked('drw')).toBe(false);
    expect(await expanded('drw')).toBe('false');
  });

  it('opens a closed native dialog in place, without making it modal, and closes it again', async () => {
    await jump('in-native');
    await expect.poll(() => shows('in-native')).toBe(true);
    expect(await isOpen('native')).toBe(true);
    expect(await frame.evaluate(`${q('native')}.matches(':modal')`)).toBe(false);
    // The page closing it by itself in place while the selection is inside: shown again.
    await frame.evaluate(`${q('native')}.removeAttribute('open')`);
    await expect.poll(() => isOpen('native')).toBe(true);
    await select('top');
    await expect.poll(() => isOpen('native')).toBe(false);
  });

  it("shows another option's content, and content hidden with the hidden attribute, and puts its value back", async () => {
    await jump('annual');
    await expect.poll(() => shows('annual')).toBe(true);
    expect(await classOf('annual')).toBe('so-choice-off');
    await jump('in-hidden-attr');
    await expect.poll(() => shows('in-hidden-attr')).toBe(true);
    await expect.poll(() => marked('annual')).toBe(false);
    await select('top');
    await expect.poll(() => frame.evaluate(`${q('hidden-attr')}.getAttribute('hidden')`)).toBe('');
    // Its value, whatever it was, is the one put back.
    await frame.evaluate(`${q('hidden-attr')}.setAttribute('hidden', 'until-found')`);
    await jump('in-hidden-attr');
    await expect.poll(() => shows('in-hidden-attr')).toBe(true);
    await select('top');
    await expect.poll(() => frame.evaluate(`${q('hidden-attr')}.getAttribute('hidden')`)).toBe('until-found');
    await frame.evaluate(`${q('hidden-attr')}.setAttribute('hidden', '')`);
  });

  it('leaves an element hidden by its own styles where it is: Layers says it is hidden at this size', async () => {
    await jump('in-display-none');
    await expect.poll(() => selectedFor('in-display-none')).toEqual([]);
    expect(await frame.evaluate(`scrollY`)).toBe(0);
  });

  it('shows the copy of a repeated element that can show, and keeps showing that one', async () => {
    await jump('copy');
    await expect.poll(() => visible('copy-holder')).toBe(true);
    await expect.poll(() => frame.evaluate(`document.querySelectorAll('[data-so-node="copy"]')[1].checkVisibility()`)).toBe(true);
    // Measured again after the page changes: the copy under the hidden one is not taken for it.
    await frame.evaluate(`${q('panel-d')}.append(document.createElement('i'))`);
    await settle();
    expect(await frame.evaluate(`document.querySelectorAll('[data-so-node="copy"]')[1].checkVisibility()`)).toBe(true);
    expect(await marked('copy-holder')).toBe(true);
    await select('top');
    await expect.poll(() => marked('panel-d')).toBe(false);
    expect(await marked('copy-holder')).toBe(false);
  });

  it('shows the panel again when a hot update renders it afresh while the selection is inside', async () => {
    await jump('in-b');
    await expect.poll(() => shows('in-b')).toBe(true);
    // The page renders the panel again, as hidden as its state says it is.
    const before = (await frame.evaluate(`${q('panel-b')}.outerHTML`)) as string;
    await frame.evaluate(
      `${q('panel-b')}.outerHTML = ${JSON.stringify(`<div role="tabpanel" class="panel so-state-off" ${at('panel-b')}><p ${at('in-b')}>In B, updated</p><p ${at('in-b2')}>Also in B</p></div>`)}`
    );
    await expect.poll(() => marked('panel-b')).toBe(true);
    await expect.poll(() => shows('in-b')).toBe(true);
    await select('top');
    await expect.poll(() => marked('panel-b')).toBe(false);
    await frame.evaluate(`${q('panel-b')}.outerHTML = ${JSON.stringify(before.replace(' data-so-shown=""', ''))}`);
  });

  it('keeps the panel shown while the selected element is rendered again inside it', async () => {
    await jump('in-c');
    await expect.poll(() => shows('in-c')).toBe(true);
    const html = (await frame.evaluate(`${q('in-c')}.outerHTML`)) as string;
    await frame.evaluate(`${q('in-c')}.remove()`);
    await settle();
    // Other changes to the page meanwhile, or a press on the page, do not end the wait.
    await frame.evaluate(`document.body.append(document.createElement('i'))`);
    await frame.evaluate(`window.dispatchEvent(new PointerEvent('pointerdown'))`);
    await settle();
    expect(await marked('panel-c')).toBe(true);
    await frame.evaluate(`${q('panel-c')}.insertAdjacentHTML('beforeend', ${JSON.stringify(html)})`);
    await expect.poll(() => shows('in-c')).toBe(true);
    expect(await marked('panel-c')).toBe(true);
  });

  it('puts everything back in Preview, and leaves it so back in Edit until it is asked for again', async () => {
    await jump('in-b');
    await expect.poll(() => shows('in-b')).toBe(true);
    await post('mode', { mode: 'preview' });
    await expect.poll(() => marked('panel-b')).toBe(false);
    expect(await displayOf('panel-b')).toBe('none');
    await post('mode', { mode: 'edit' });
    await settle();
    expect(await marked('panel-b')).toBe(false);
    await jump('in-b');
    await expect.poll(() => marked('panel-b')).toBe(true);
  });

  it("leaves the panel as the page's own state has it once the selection leaves: its tab chosen meanwhile, it shows", async () => {
    await jump('in-b');
    await expect.poll(() => marked('panel-b')).toBe(true);
    // The component's state chooses the panel's tab: it writes the panel's classes without the hiding one.
    await frame.evaluate(`${q('panel-b')}.className = 'panel'`);
    await select('top');
    await expect.poll(() => marked('panel-b')).toBe(false);
    expect(await displayOf('panel-b')).toBe('grid');
    await frame.evaluate(`${q('panel-b')}.className = 'panel so-state-off'`);
  });

  it('shows nothing for a selection made without asking to show it: a pick on the page shows what it picks already', async () => {
    await select('in-b');
    await settle();
    expect(await marked('panel-b')).toBe(false);
    expect(await selectedFor('in-b')).toEqual([]);
  });

  it('shows it when the request to show it arrives before the selection, also from inside another one shown', async () => {
    await post('scrollTo', { desc: desc('in-b2') });
    await post('track', { selected: desc('in-b2'), hovered: null, slots: [] });
    await expect.poll(() => shows('in-b2')).toBe(true);
    await expect.poll(() => inView('in-b2')).toBe(true);
    expect(await marked('panel-b')).toBe(true);
    // From the shown panel to another hidden one, the request first again.
    await post('scrollTo', { desc: desc('in-c'), show: true });
    await post('track', { selected: desc('in-c'), hovered: null, slots: [] });
    await expect.poll(() => shows('in-c')).toBe(true);
    expect(await marked('panel-c')).toBe(true);
    await expect.poll(() => marked('panel-b')).toBe(false);
  });

  it('shows the copy another hidden container holds over one in what is shown already that cannot show', async () => {
    await jump('in-b');
    await expect.poll(() => marked('panel-b')).toBe(true);
    await post('scrollTo', { desc: desc('dup'), show: true });
    await post('track', { selected: desc('dup'), hovered: null, slots: [] });
    await expect.poll(() => marked('panel-c')).toBe(true);
    await expect.poll(() => shows('dup')).toBe(true);
    expect(await marked('panel-b')).toBe(false);
  });

  it('shows nothing for an element still awaited once the author takes the page over', async () => {
    await jump('later');
    await frame.evaluate(`window.dispatchEvent(new WheelEvent('wheel'))`);
    await frame.evaluate(`${q('panel-c')}.insertAdjacentHTML('beforeend', ${JSON.stringify(`<p ${at('later')}>Later</p>`)})`);
    await settle();
    expect(await marked('panel-c')).toBe(false);
    await frame.evaluate(`${q('later')}.remove()`);
  });

  it('waits for the revision a request is about before it shows anything', async () => {
    const revision = (await frame.evaluate(`Number(document.documentElement.dataset.soRevision || 0)`)) as number;
    await post('revision', { revision: revision + 1 });
    await jump('in-a');
    await expect.poll(() => shows('in-a')).toBe(true);
    // Asked about the next revision, in which the element is in the hidden panel.
    await post('track', { selected: desc('in-c'), hovered: null, slots: [] });
    await post('scrollTo', { desc: desc('in-c'), show: true, revision: revision + 2 });
    await settle();
    expect(await marked('panel-c')).toBe(false);
    await post('revision', { revision: revision + 2 });
    await expect.poll(() => marked('panel-c')).toBe(true);
    await expect.poll(() => shows('in-c')).toBe(true);
  });

  it('leaves the selection hidden when the page itself hides it later (a previewed state closed)', async () => {
    await jump('in-a');
    await expect.poll(() => shows('in-a')).toBe(true);
    await frame.evaluate(`${q('panel-a')}.className = 'panel so-state-off'`);
    await frame.evaluate(`${q('in-a')}.append(document.createElement('i'))`);
    await expect.poll(() => selectedFor('in-a')).toEqual([]);
    expect(await marked('panel-a')).toBe(false);
    // Nor when the inspector closes a disclosure elsewhere on the page.
    const item = (on: boolean) =>
      post('reveal', {
        target: on
          ? { ctx: 'page:home|faq', list: 'items', items: 'q1', nodes: ['item'], within: { item: 0, summary: 0, answer: 0 } }
          : null
      });
    await item(true);
    await expect.poll(() => frame.evaluate(`document.querySelector('[data-so-node="item"]').open`)).toBe(true);
    await item(false);
    await expect.poll(() => frame.evaluate(`document.querySelector('[data-so-node="item"]').open`)).toBe(false);
    await settle();
    expect(await marked('panel-a')).toBe(false);
    await frame.evaluate(`${q('panel-a')}.className = 'panel'`);
  });

  it('keeps a disclosure the author closed on the page hidden for that selection, until it is asked for again', async () => {
    await jump('in-details');
    await expect.poll(() => visible('in-details')).toBe(true);
    // Its summary pressed: it shows closed, as it is, and is not opened.
    await frame.evaluate(`${q('more')}.querySelector('summary').click()`);
    await expect.poll(() => visible('in-details')).toBe(false);
    expect(await isOpen('more')).toBe(false);
    await frame.evaluate(`${q('in-details')}.append(document.createElement('i'))`);
    await settle();
    expect(await visible('in-details')).toBe(false);
    await jump('in-details');
    await expect.poll(() => visible('in-details')).toBe(true);
  });

  it("shares a disclosure with the inspector's reveal of its item: it hides once neither wants it, in either order", async () => {
    const answer = { ctx: 'page:home|faq', node: 'answer', items: 'q1' };
    const item = (on: boolean) =>
      post('reveal', {
        target: on
          ? { ctx: 'page:home|faq', list: 'items', items: 'q1', nodes: ['item'], within: { item: 0, summary: 0, answer: 0 } }
          : null
      });
    const seen = () => frame.evaluate(`document.querySelector('[data-so-node="answer"]').checkVisibility()`);
    const open = () => frame.evaluate(`document.querySelector('[data-so-node="item"]').open`);
    const shownMark = () => frame.evaluate(`document.querySelector('[data-so-node="item"]').hasAttribute('data-so-shown')`);
    const jumpAnswer = async () => {
      await post('track', { selected: answer, hovered: null, slots: [] });
      await post('scrollTo', { desc: answer, show: true });
    };
    // The inspector's first, then the selection's: the inspector lets go (closes it), the selection still shows it.
    await item(true);
    await expect.poll(open).toBe(true);
    await jumpAnswer();
    await item(false);
    await expect.poll(open).toBe(false);
    await expect.poll(shownMark).toBe(true);
    expect(await seen()).toBe(true);
    await select('top');
    await expect.poll(seen).toBe(false);
    // The selection's first, then the inspector's: the selection leaves, the inspector still has it open.
    await jumpAnswer();
    await expect.poll(seen).toBe(true);
    expect(await open()).toBe(false);
    await item(true);
    await expect.poll(open).toBe(true);
    await select('top');
    await expect.poll(shownMark).toBe(false);
    expect(await open()).toBe(true);
    expect(await seen()).toBe(true);
    await item(false);
    await expect.poll(seen).toBe(false);
    // Both at once, and the author presses its summary: it closes, for both.
    await jumpAnswer();
    await expect.poll(shownMark).toBe(true);
    await item(true);
    await expect.poll(open).toBe(true);
    await frame.evaluate(`document.querySelector('[data-so-node="summary"]').click()`);
    await expect.poll(seen).toBe(false);
    expect(await open()).toBe(false);
    expect(await shownMark()).toBe(false);
    await item(false);
    await select('top');
    // The inspector's disclosure rendered afresh, closed, as the inspector lets go of it: the selection still shows it.
    await item(true);
    await expect.poll(open).toBe(true);
    await jumpAnswer();
    await expect.poll(seen).toBe(true);
    await frame.evaluate(
      `(() => { const d = document.querySelector('[data-so-node="item"]'); const fresh = d.cloneNode(true); fresh.open = false; window.stale = d; d.replaceWith(fresh); })()`
    );
    await item(false);
    await expect.poll(shownMark).toBe(true);
    expect(await seen()).toBe(true);
    await select('top');
    await expect.poll(shownMark).toBe(false);
  });

  it('reports no box for a selection in a closed disclosure, never the place of what follows it (#6423)', async () => {
    await select('in-faq-edit');
    await settle();
    expect(await isOpen('faq-edit')).toBe(false);
    expect(await selectedFor('in-faq-edit')).toEqual([]);
    // Nor for a wrapper laid out as its content (a code component's), measured by what it holds.
    await select('in-wrapper');
    await settle();
    expect(await isOpen('wrapped')).toBe(false);
    expect(await selectedFor('in-wrapper')).toEqual([]);
  });

  it('keeps an answer edited on the page shown while it stays selected, as the page closes it after the save (#6423)', async () => {
    const box = (node: string) =>
      frame.evaluate(`(() => { const r = ${q(node)}.getBoundingClientRect(); return { y: r.top, height: r.height }; })()`) as Promise<{
        y: number;
        height: number;
      }>;
    // Opened by the author on the page, as a visitor opens it, then the answer selected and edited there.
    await frame.evaluate(`${q('faq-edit')}.querySelector('summary').click()`);
    await expect.poll(() => isOpen('faq-edit')).toBe(true);
    await select('in-faq-edit');
    await post('beginTextEdit', { desc: desc('in-faq-edit'), editId: 'e-6423' });
    await expect.poll(() => frame.evaluate(`${q('in-faq-edit')}.isContentEditable`)).toBe(true);
    await frame.evaluate(`${q('in-faq-edit')}.textContent = 'Replaced answer'`);
    await post('commitTextEdit', {});
    await expect.poll(() => frame.evaluate(`${q('in-faq-edit')}.isContentEditable`)).toBe(false);
    // The save arrives and the page sets the disclosure back to its own first state, in place: closed.
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await expect.poll(() => visible('in-faq-edit')).toBe(true);
    expect(await isOpen('faq-edit')).toBe(false);
    // Outlined where the answer is, under its own question, not over the next one.
    const answer = await box('in-faq-edit');
    await expect.poll(() => selectedFor('in-faq-edit').then((b) => b?.[0] && Math.round(b[0].y))).toBe(Math.round(answer.y));
    expect((await box('after-faq-edit')).y).toBeGreaterThanOrEqual(answer.y + answer.height);
    // Rendered afresh, closed: the new copy shows too.
    await frame.evaluate(
      `(() => { const d = ${q('faq-edit')}; const fresh = d.cloneNode(true); fresh.removeAttribute('data-so-shown'); fresh.open = false; d.replaceWith(fresh); })()`
    );
    await expect.poll(() => marked('faq-edit')).toBe(true);
    expect(await visible('in-faq-edit')).toBe(true);
    expect(await isOpen('faq-edit')).toBe(false);
    // Rendered afresh open (a site whose answers start open), then closed in place: it still shows.
    await frame.evaluate(
      `(() => { const d = ${q('faq-edit')}; const fresh = d.cloneNode(true); fresh.removeAttribute('data-so-shown'); fresh.open = true; d.replaceWith(fresh); })()`
    );
    await expect.poll(() => marked('faq-edit')).toBe(true);
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await settle();
    expect(await visible('in-faq-edit')).toBe(true);
    // Another selection: the page's own state, closed, is back.
    await select('top');
    await expect.poll(() => visible('in-faq-edit')).toBe(false);
    expect(await marked('faq-edit')).toBe(false);
    expect(await isOpen('faq-edit')).toBe(false);
    // Edited again, then its question selected: the answer goes back to the page's state, closed.
    await frame.evaluate(`${q('faq-edit')}.open = true`);
    await select('in-faq-edit');
    await post('beginTextEdit', { desc: desc('in-faq-edit'), editId: 'e-6423-again' });
    await expect.poll(() => frame.evaluate(`${q('in-faq-edit')}.isContentEditable`)).toBe(true);
    await post('commitTextEdit', {});
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await expect.poll(() => visible('in-faq-edit')).toBe(true);
    await select('faq-edit-q');
    await expect.poll(() => visible('in-faq-edit')).toBe(false);
    expect(await marked('faq-edit')).toBe(false);
  });

  it('lets the author close an answer held after its edit, and leaves it closed for that selection (#6423)', async () => {
    await frame.evaluate(`${q('faq-edit')}.open = true`);
    // The edit begins before the editor's selection of the answer reaches the page, a section around it selected.
    await select('top');
    await post('beginTextEdit', { desc: desc('in-faq-edit'), editId: 'e-6423-close' });
    await expect.poll(() => frame.evaluate(`${q('in-faq-edit')}.isContentEditable`)).toBe(true);
    await select('in-faq-edit');
    await post('commitTextEdit', {});
    await expect.poll(() => marked('faq-edit')).toBe(true);
    // Closed by the page as the save arrives, shown for the selection, then closed by the author's press.
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await expect.poll(() => visible('in-faq-edit')).toBe(true);
    await frame.evaluate(`${q('faq-edit')}.querySelector('summary').click()`);
    await expect.poll(() => visible('in-faq-edit')).toBe(false);
    expect(await isOpen('faq-edit')).toBe(false);
    await frame.evaluate(`${q('in-faq-edit')}.append(document.createElement('i'))`);
    await settle();
    expect(await visible('in-faq-edit')).toBe(false);
    expect(await marked('faq-edit')).toBe(false);
    expect(await selectedFor('in-faq-edit')).toEqual([]);
    await frame.evaluate(`${q('in-faq-edit')}.querySelector('i').remove()`);
  });

  it('never hands the hold of an edited answer to the selection made just after it, nor takes a request to show it back (#6423)', async () => {
    const edit = async (id: string) => {
      await frame.evaluate(`${q('faq-edit')}.open = true`);
      await select('in-faq-edit');
      await post('beginTextEdit', { desc: desc('in-faq-edit'), editId: id });
      await expect.poll(() => frame.evaluate(`${q('in-faq-edit')}.isContentEditable`)).toBe(true);
    };
    // The section around it selected as soon as the edit ends: the answer goes back to the page's state.
    await edit('e-6423-next');
    await post('commitTextEdit', {});
    await select('faq-edit-list');
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await settle();
    expect(await visible('in-faq-edit')).toBe(false);
    expect(await marked('faq-edit')).toBe(false);
    // Asked for from Layers while it is held, then more of the answer selected: shown for that, as any request is.
    await edit('e-6423-asked');
    await post('commitTextEdit', {});
    await frame.evaluate(`${q('faq-edit')}.open = false`);
    await expect.poll(() => visible('in-faq-edit')).toBe(true);
    await jump('in-faq-edit');
    await select('in-faq-edit-2');
    await settle();
    expect(await visible('in-faq-edit-2')).toBe(true);
    await select('top');
    await expect.poll(() => visible('in-faq-edit-2')).toBe(false);
    expect(await isOpen('faq-edit')).toBe(false);
  });
});
