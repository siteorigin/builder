/**
 * The preview bridge in a real browser frame, on markup shaped as the editor's preview renders a code component that
 * marks its text (#1074): its placement wrapped in an element carrying data-so-code, a heading, rich text and each
 * list item's title marked with data-so-text, and content placed in its slot. A double-click names the marked text
 * just inside its placement; the edit is of the occurrence double-clicked, as the property's kind of text; and an edit
 * of a row the page reuses for another item is handed back as text the update took away. A point asked about as a pick
 * (a press in Compare sizes, #5506) is named as a click there names it, and an edit asked for from there begins on the
 * copy and word named.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { inputReachesFrame } from './frame-input';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>body{margin:0;font:16px/1.4 sans-serif}h2,h3,p{margin:4px 0}</style></head><body>
<div style="display: contents" data-so-ctx="page:p" data-so-node="svc" data-so-code="true">
  <section>
    <h2 id="h0" style="display:none" data-so-text="heading">Our services</h2>
    <h2 id="h" data-so-text="heading">Our services</h2>
    <div id="body" class="so-rich" data-so-text="body"><p>What we do best.</p></div>
    <ul data-so-part="features"><li><h3 id="t1" data-so-text="features.title#a">Planning</h3></li><li><h3 id="t2" data-so-text="features.title#b">Building</h3></li></ul>
    <p id="dup1" data-so-text="tagline">Same words</p><div data-so-part="extra"><p id="dup2" data-so-text="tagline">Same words</p></div>
    <p id="veiled" style="visibility:hidden" data-so-text="veiled">Veiled</p><p style="display:none" data-so-text="gone">Gone</p>
    <div id="lead" data-so-text="lead">Lead words <a data-so-ctx="page:p" data-so-node="btn2">Go</a></div>
    <div id="outer" data-so-text="outer">Outer <span data-so-text="inner">inner</span></div>
    <svg width="120" height="20"><text id="svgt" data-so-text="caption" x="0" y="15">Caption</text></svg>
    <div class="extras"><a id="btn" data-so-ctx="page:p" data-so-node="btn"><span id="stray" data-so-text="heading">Book a call</span><span data-so-text="slotted">now</span></a></div>
  </section>
</div>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

type Message = { type: string; payload: Record<string, unknown> & { desc?: Record<string, unknown> } };
const messages = () => page.evaluate<Message[]>(`window.seen`);
const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const boxOf = (id: string) =>
  frame.evaluate<{ x: number; y: number; width: number; height: number }>(
    `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`
  );
const editable = (id: string) =>
  frame.evaluate<string | null>(`document.getElementById(${JSON.stringify(id)}).getAttribute('contenteditable')`);
const dblclick = async (id: string) => {
  const b = await boxOf(id);
  await page.mouse.dblclick(b.x + 4, b.y + b.height / 2);
};
const lastOf = async (type: string) => (await messages()).filter((m) => m.type === type).at(-1)?.payload;
const desc = (bind: string) => ({ ctx: 'page:p', node: 'svc', items: '', bind });
/** The middle of the `nth` of a word's appearances in an element's text, where the page shows it. */
const wordIn = (id: string, word: string, nth = 0) =>
  frame.evaluate<{ x: number; y: number }>(
    `(() => { const w = document.createTreeWalker(document.getElementById(${JSON.stringify(id)}), NodeFilter.SHOW_TEXT); let left = ${nth}; for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = n.nodeValue.indexOf(${JSON.stringify(word)}); i >= 0; i = n.nodeValue.indexOf(${JSON.stringify(word)}, i + 1)) if (left-- === 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${word.length}); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } return null; })()`
  );
/** Whether the selection is a caret after all of an element's text. */
const caretAtEnd = (id: string) =>
  frame.evaluate<boolean>(
    `(() => { const s = getSelection(); const el = document.getElementById(${JSON.stringify(id)}); const r = document.createRange(); r.selectNodeContents(el); r.setEnd(s.anchorNode, s.anchorOffset); return s.isCollapsed && r.toString() === el.textContent; })()`
  );

describe.skipIf(!browserInstalled)('marked text of a code component in the preview', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:400px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    // Whatever an earlier test left open ends, as the editor ends it on leaving the page.
    await page.keyboard.press('Escape');
    await page.evaluate(`window.seen = []`);
  });

  it('names the marked text double-clicked inside its placement, and none inside content placed in its slot', async () => {
    await dblclick('t2');
    await expect.poll(() => lastOf('dblclick').then((p) => p?.bind)).toEqual(desc('features.title#b'));
    await page.evaluate(`window.seen = []`);
    await dblclick('stray');
    await expect.poll(() => lastOf('dblclick').then((p) => p && ('bind' in p ? p.bind : null))).toBeNull();
  });

  it('edits the occurrence double-clicked, and commits it under the marker it was begun on', async () => {
    await dblclick('dup2');
    // The frame's message can reach the host after the click returns. Begun without its hit, the edit is of the first copy.
    await expect.poll(() => lastOf('dblclick').then((p) => p?.bind)).toEqual(desc('tagline'));
    const hit = (await lastOf('dblclick'))?.hit;
    expect(hit).toEqual(expect.any(String));
    await post('beginTextEdit', { desc: desc('tagline'), editId: 'e1', hit, rich: false });
    await expect.poll(() => editable('dup2')).toBe('plaintext-only');
    expect(await editable('dup1')).toBeNull();
    await page.keyboard.press('Escape');

    // Begun from the editor's controls (no double-click), the text is found by its marker inside its placement.
    await post('beginTextEdit', { desc: desc('features.title#b'), editId: 'e2', rich: false });
    await expect.poll(() => editable('t2')).toBe('plaintext-only');
    expect(await editable('t1')).toBeNull();
    await page.keyboard.type(' things');
    await page.keyboard.press('Enter');
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc('features.title#b'), editId: 'e2', text: 'Building things' });
  });

  // #6366: the editor says a double-click types there only where one would.
  it('says how marked text pressed is shown where an edit of it can begin, and nothing where one is refused', async () => {
    for (const [id, bind, rich] of [
      ['h', 'heading', false],
      ['body', 'body', true],
      ['svgt', 'caption', undefined],
      ['outer', 'outer', undefined]
    ] as const) {
      await page.evaluate(`window.seen = []`);
      const b = await boxOf(id);
      await page.mouse.click(b.x + 4, b.y + b.height / 2);
      await expect.poll(() => lastOf('select').then((p) => p?.bind), { message: id }).toEqual(desc(bind));
      expect((await lastOf('select'))!.rich, id).toBe(rich);
    }
  });

  // #4994: a new site's main heading takes the caret from a single press, and Get started's step selects its words.
  it('puts the caret where a press on marked text landed, and selects the whole text for an edit begun to type over', async () => {
    const b = await boxOf('h');
    await page.mouse.click(b.x + 4, b.y + b.height / 2);
    await page.mouse.click(b.x + 40, b.y + b.height / 2);
    await expect.poll(() => messages().then((all) => all.filter((m) => m.type === 'select').length)).toBe(2);
    const [first, second] = (await messages()).filter((m) => m.type === 'select').map((m) => m.payload);
    expect(second.bind).toEqual(desc('heading'));
    expect(first.hit).toEqual(expect.any(String));
    expect(second.hit).toEqual(expect.any(String));
    // The answer to an older press begins nothing: the author has pressed again since.
    await post('beginTextEdit', { desc: desc('heading'), editId: 'p1', hit: first.hit, rich: false });
    await expect.poll(() => lastOf('textCancel')).toEqual({ desc: desc('heading'), editId: 'p1' });
    expect(await editable('h')).toBeNull();
    // The latest press's begins with a caret where it landed, inside the words, with nothing selected.
    await post('beginTextEdit', { desc: desc('heading'), editId: 'p2', hit: second.hit, rich: false });
    await expect.poll(() => editable('h')).toBe('plaintext-only');
    const caret = await frame.evaluate<{ collapsed: boolean; offset: number }>(
      `(() => { const s = getSelection(); return { collapsed: s.isCollapsed, offset: s.anchorOffset }; })()`
    );
    expect(caret.collapsed).toBe(true);
    expect(caret.offset).toBeGreaterThan(0);
    expect(caret.offset).toBeLessThan('Our services'.length);
    await page.keyboard.press('Escape');
    await expect.poll(() => editable('h')).toBeNull();

    // Begun to type over (`all`): the whole text is selected, and what is typed replaces it.
    await post('beginTextEdit', { desc: desc('heading'), editId: 'p3', rich: false, all: true });
    await expect.poll(() => editable('h')).toBe('plaintext-only');
    expect(await frame.evaluate(`getSelection().toString()`)).toBe('Our services');
    await page.keyboard.type('Fresh words');
    await page.keyboard.press('Enter');
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc('heading'), editId: 'p3', text: 'Fresh words' });
    await frame.evaluate(`document.getElementById('h').textContent = 'Our services'`);
  });

  it('ends a plain text edit on Shift+Enter, as Enter does, putting no line break in it', async () => {
    await post('beginTextEdit', { desc: desc('tagline'), editId: 's1', rich: false });
    await expect.poll(() => editable('dup1')).toBe('plaintext-only');
    await page.keyboard.type(' twice');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc('tagline'), editId: 's1', text: 'Same words twice' });
    expect(await editable('dup1')).toBeNull();
    expect(await frame.evaluate(`document.getElementById('dup1').innerHTML`)).toBe('Same words twice');
    await frame.evaluate(`document.getElementById('dup1').textContent = 'Same words'`);
  });

  it('edits rich text as rich text, and refuses text shown otherwise than its property is', async () => {
    await post('beginTextEdit', { desc: desc('body'), editId: 'r1', rich: true });
    await expect.poll(() => editable('body')).toBe('true');
    await page.keyboard.press('Escape');
    await post('beginTextEdit', { desc: desc('heading'), editId: 'r2', rich: true });
    await expect.poll(() => lastOf('textCancel')).toEqual({ desc: desc('heading'), editId: 'r2' });
    expect(await editable('h')).toBeNull();
    await post('beginTextEdit', { desc: desc('body'), editId: 'r3', rich: false });
    await expect.poll(() => lastOf('textCancel')).toEqual({ desc: desc('body'), editId: 'r3' });
    expect(await editable('body')).toBeNull();
  });

  it('refuses marked text that holds the editor’s own content or other marked text, or is not HTML', async () => {
    for (const [bind, id] of [
      ['lead', 'lead'],
      ['outer', 'outer'],
      ['caption', 'svgt']
    ]) {
      await post('beginTextEdit', { desc: desc(bind), editId: `c-${bind}`, rich: false });
      await expect.poll(() => lastOf('textCancel'), { message: bind }).toEqual({ desc: desc(bind), editId: `c-${bind}` });
      expect(await editable(id), bind).toBeNull();
    }
  });

  it('hands back an edit of a row the page reused for another item as text the update took away', async () => {
    await post('beginTextEdit', { desc: desc('features.title#a'), editId: 'u1', rich: false });
    await expect.poll(() => editable('t1')).toBe('plaintext-only');
    await page.keyboard.type(' ahead now');
    // A list shown without keys gives the row to the next item: its marker and words change in place.
    await frame.evaluate(
      `(() => { const el = document.getElementById('t1'); el.setAttribute('data-so-text', 'features.title#c'); el.firstChild.nodeValue = 'Launch'; })()`
    );
    // What was typed goes back, never the other item's words the page wrote over it, and nothing is put back there.
    await expect
      .poll(() => lastOf('textCommit'))
      .toEqual({ desc: desc('features.title#a'), editId: 'u1', text: 'Planning ahead now', detached: true, before: 'Planning' });
    expect(await editable('t1')).toBeNull();
    const shown = await frame.evaluate<string>(`document.getElementById('t1').textContent`);
    expect(shown.startsWith('Launch') && !shown.includes('Planning'), shown).toBe(true);
  });

  it('ends an edit whose row only changed item, with the same words', async () => {
    // The row's words as this test begins, whatever an earlier test typed in it.
    await frame.evaluate(`document.getElementById('t2').textContent = 'Building'`);
    await post('beginTextEdit', { desc: desc('features.title#b'), editId: 'u2', rich: false });
    await expect.poll(() => editable('t2')).toBe('plaintext-only');
    await page.keyboard.press('End');
    await page.keyboard.type(' more');
    await frame.evaluate(`document.getElementById('t2').setAttribute('data-so-text', 'features.title#d')`);
    await expect
      .poll(() => lastOf('textCommit'))
      .toMatchObject({ desc: desc('features.title#b'), editId: 'u2', detached: true, before: 'Building' });
    expect((await lastOf('textCommit'))?.text).toMatch(/ more$/);
    expect(await editable('t2')).toBeNull();
    // The page wrote nothing over the typing (the other item's words are the ones shown): the row shows them again.
    expect(await frame.evaluate(`document.getElementById('t2').textContent`)).toBe('Building');
  });

  it('reports, with the selection, the marked text an edit can begin on without a double-click (#2263)', async () => {
    const texts = async () => (await lastOf('rects'))?.selectedTexts;
    const at = (bind: string, rich = false) => ({ ...desc(bind), rich });
    // The rows as the page first showed them, whatever an earlier test gave them.
    await frame.evaluate(
      `['a', 'b'].forEach((id, i) => document.getElementById('t' + (i + 1)).setAttribute('data-so-text', 'features.title#' + id))`
    );
    // The section: its own marked text, one per property or list field (a list's first item), and
    // none that holds other marked text or the editor's own elements, none that is not HTML, none that is hidden, and
    // none in content placed in its slot.
    await post('track', { selected: { ctx: 'page:p', node: 'svc', items: '' }, hovered: null });
    // Text in a heading first, the highest first, then the rest in the page's order (#4948).
    await expect.poll(texts).toEqual([at('heading'), at('features.title#a'), at('body', true), at('tagline'), at('inner')]);
    // One of its parts: the marked text inside it.
    await post('track', { selected: { ctx: 'page:p', node: 'svc', items: '', part: 'extra' }, hovered: null });
    await expect.poll(texts).toEqual([at('tagline')]);
    // Content placed in its slot reports none.
    await post('track', { selected: { ctx: 'page:p', node: 'btn', items: '' }, hovered: null });
    await expect.poll(async () => (await lastOf('rects'))?.selectedDesc).toEqual({ ctx: 'page:p', node: 'btn', items: '' });
    expect(await texts()).toBeUndefined();
    await post('track', { selected: null, hovered: null });

    // Begun from Edit text (no double-click), the edit is of the copy that shows, not one hidden before it.
    await post('beginTextEdit', { desc: desc('heading'), editId: 'k1', rich: false });
    await expect.poll(() => editable('h')).toBe('plaintext-only');
    expect(await editable('h0')).toBeNull();
    await page.keyboard.press('Escape');
    // And of the copy inside the selection it was begun from, where the editor found it, not an earlier one outside it.
    await post('beginTextEdit', {
      desc: desc('tagline'),
      editId: 'k2',
      rich: false,
      within: { ctx: 'page:p', node: 'svc', items: '', part: 'extra' }
    });
    await expect.poll(() => editable('dup2')).toBe('plaintext-only');
    expect(await editable('dup1')).toBeNull();
    await page.keyboard.press('Escape');
  });

  it('begins Edit text on a section on its heading, not the eyebrow above it, and outlines the text edited (#4948)', async () => {
    const texts = async () => (await lastOf('rects'))?.selectedTexts as { bind: string }[] | undefined;
    const outline = (id: string) =>
      frame.evaluate<string>(
        `(() => { const s = getComputedStyle(document.getElementById(${JSON.stringify(id)})); return s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor; })()`
      );
    await frame.evaluate(
      `document.getElementById('h0').insertAdjacentHTML('beforebegin', '<p id="eyebrow" data-so-text="eyebrow">Interior design studio</p><p id="pre" data-so-text="heading">Our services</p>')`
    );
    try {
      const section = { ctx: 'page:p', node: 'svc', items: '' };
      await post('track', { selected: section, hovered: null });
      await expect.poll(async () => (await texts())?.map((t) => t.bind).slice(0, 2)).toEqual(['heading', 'features.title#a']);
      expect((await texts())?.map((t) => t.bind)).toContain('eyebrow');

      // Edited inside the selected section, the heading shows which text the typing goes into, until the edit ends.
      expect(await outline('h')).not.toMatch(/^solid/);
      await post('beginTextEdit', { desc: desc('heading'), editId: 'o1', rich: false, within: section });
      await expect.poll(() => editable('h')).toBe('plaintext-only');
      expect(await outline('h')).toBe('solid 2px rgb(23, 102, 192)');
      // The copy in the heading, as the selection reported it, not a copy of the same text before it.
      expect(await editable('pre')).toBeNull();
      await page.keyboard.press('Escape');
      await expect.poll(() => editable('h')).toBeNull();
      expect(await outline('h')).not.toMatch(/^solid/);
      // An outline the page gave the text itself is its own again once the edit ends.
      await frame.evaluate(`document.getElementById('h').style.outline = '3px dotted red'`);
      await post('beginTextEdit', { desc: desc('heading'), editId: 'o3', rich: false, within: section });
      await expect.poll(() => outline('h')).toBe('solid 2px rgb(23, 102, 192)');
      await page.keyboard.press('Escape');
      await expect.poll(() => editable('h')).toBeNull();
      expect(await outline('h')).toBe('dotted 3px rgb(255, 0, 0)');
      await frame.evaluate(`document.getElementById('h').style.removeProperty('outline')`);

      // Marked text that is the selection itself has the selection's own outline, and none of its own.
      await frame.evaluate(`document.getElementById('dup2').setAttribute('data-so-part', 'solo')`);
      const solo = { ...section, part: 'solo' };
      await post('track', { selected: solo, hovered: null });
      await expect.poll(async () => (await lastOf('rects'))?.selectedDesc).toEqual(solo);
      await post('beginTextEdit', { desc: desc('tagline'), editId: 'o2', rich: false, within: solo });
      await expect.poll(() => editable('dup2')).toBe('plaintext-only');
      expect(await outline('dup2')).not.toMatch(/^solid/);
      await page.keyboard.press('Escape');
    } finally {
      await post('track', { selected: null, hovered: null });
      await frame.evaluate(
        `document.getElementById('eyebrow')?.remove(); document.getElementById('pre')?.remove(); document.getElementById('dup2').removeAttribute('data-so-part')`
      );
    }
  });
  it('begins Edit text on a later item a press selected its section from, which the selection does not report (#6360)', async () => {
    await frame.evaluate(
      `['a', 'b'].forEach((id, i) => document.getElementById('t' + (i + 1)).setAttribute('data-so-text', 'features.title#' + id))`
    );
    const section = { ctx: 'page:p', node: 'svc', items: '' };
    try {
      await post('track', { selected: section, hovered: null });
      // The section reports its heading and the list's first item only.
      const binds = async () => ((await lastOf('rects'))?.selectedTexts as { bind: string }[] | undefined)?.map((t) => t.bind) ?? [];
      await expect.poll(binds).toContain('features.title#a');
      expect(await binds()).not.toContain('features.title#b');
      // Edit text on the item pressed: that item's words, not the heading's or the first item's.
      await post('beginTextEdit', { desc: desc('features.title#b'), editId: 'i1', rich: false, within: section });
      await expect.poll(() => editable('t2')).toBe('plaintext-only');
      expect(await editable('t1')).toBeNull();
      expect(await editable('h')).toBeNull();
      await page.keyboard.press('Escape');
      await expect.poll(() => editable('t2')).toBeNull();
      // Hidden at this width, it begins no edit out of sight: the editor is told, and begins on the section's first text.
      await frame.evaluate(`document.getElementById('t2').style.display = 'none'`);
      await post('beginTextEdit', { desc: desc('features.title#b'), editId: 'i2', rich: false, within: section });
      await expect.poll(async () => (await lastOf('textCancel'))?.editId).toBe('i2');
      expect(await editable('t2')).toBeNull();
    } finally {
      await frame.evaluate(`document.getElementById('t2').style.removeProperty('display')`);
      await post('track', { selected: null, hovered: null });
    }
  });

  it('names a point asked about as a pick as a click there names it, with which copy it is and the word under it (#5506)', async () => {
    const b = await boxOf('dup2');
    const x = b.x + 4;
    const y = b.y + b.height / 2;
    await page.mouse.click(x, y);
    await expect.poll(() => lastOf('select')).toBeTruthy();
    const click = (await lastOf('select'))!;
    await post('pointAt', { requestId: 'q1', x, y, parts: true });
    await expect.poll(() => lastOf('pointed').then((p) => p?.requestId)).toBe('q1');
    const pointed = (await lastOf('pointed'))!;
    // The same elements a click names, its part included, and the same marked text.
    expect(pointed.chain).toEqual(click.chain);
    expect((pointed.chain as Array<{ part?: string }>)[0].part).toBe('extra');
    expect(pointed.bind).toEqual(desc('tagline'));
    // The second copy of those words, and the first of the part and the placement it is in.
    expect(pointed.bindNth).toBe(1);
    expect(pointed.nths).toEqual([0, 0]);
    // The words, and which of the text nodes holding them it is: the part's only one, the placement's second (the first
    // is the other copy's), and the copy's only one.
    expect(pointed.place).toEqual({
      text: 'Same words',
      caret: expect.any(Number),
      char: expect.any(Number),
      within: [0, 1],
      withinBind: 0
    });
    // Asked without `parts`, as a drag over the page asks, it is named as before: the placement alone.
    await post('pointAt', { requestId: 'q2', x, y });
    await expect.poll(() => lastOf('pointed').then((p) => p?.requestId)).toBe('q2');
    const plain = (await lastOf('pointed'))!;
    expect((plain.chain as Array<{ node: string; part?: string }>).map((d) => [d.node, d.part ?? null])).toEqual([['svc', null]]);
    expect(plain).not.toHaveProperty('bind');
    expect(plain).not.toHaveProperty('nths');
  });

  it('begins an edit asked for from another frame of the page on the copy and word named there (#5506)', async () => {
    const at = await wordIn('dup2', 'words');
    await post('pointAt', { requestId: 'q3', ...at, parts: true });
    await expect.poll(() => lastOf('pointed').then((p) => p?.requestId)).toBe('q3');
    const pointed = (await lastOf('pointed'))!;
    const place = pointed.place as { text: string; caret: number; char: number; withinBind: number };
    expect(place.char).toBeGreaterThanOrEqual(5);
    await post('beginTextEdit', {
      desc: desc('tagline'),
      editId: 'f1',
      rich: false,
      from: { nth: pointed.bindNth, place: { text: place.text, caret: place.caret, char: place.char, nth: place.withinBind } }
    });
    // The second copy, not the first that shows, with the word under the point selected as a double-click selects it.
    await expect.poll(() => editable('dup2')).toBe('plaintext-only');
    expect(await editable('dup1')).toBeNull();
    expect(await frame.evaluate('getSelection().toString()')).toBe('words');
    await page.keyboard.press('Escape');
    // A word place whose character is out of its words: no word, and a caret at the end of the copy named.
    await post('beginTextEdit', {
      desc: desc('tagline'),
      editId: 'f0',
      rich: false,
      from: { nth: 1, place: { text: 'Same words', caret: 6, char: 99 } }
    });
    await expect.poll(() => editable('dup2')).toBe('plaintext-only');
    expect(await caretAtEnd('dup2')).toBe(true);
    await page.keyboard.press('Escape');
    // A copy this frame hides at its width: the first copy it shows instead, with a caret at its end.
    await post('beginTextEdit', {
      desc: desc('heading'),
      editId: 'f2',
      rich: false,
      from: { nth: 0, place: { text: 'Our services', caret: 1, char: 1 } }
    });
    await expect.poll(() => editable('h')).toBe('plaintext-only');
    expect(await editable('h0')).toBeNull();
    expect(await frame.evaluate('getSelection().toString()')).toBe('Our');
    await page.keyboard.press('Escape');
    // A word named that this text does not have: the edit begins with a caret at its end. Nonsense is passed over.
    await post('beginTextEdit', {
      desc: desc('tagline'),
      editId: 'f3',
      rich: false,
      from: { nth: 7, place: { text: 'Elsewhere', caret: 2, char: 2 } }
    });
    await expect.poll(() => editable('dup1')).toBe('plaintext-only');
    expect(await caretAtEnd('dup1')).toBe(true);
    await page.keyboard.press('Escape');
    await post('beginTextEdit', {
      desc: desc('tagline'),
      editId: 'f4',
      rich: false,
      from: { nth: -1, place: { text: 'Same words', caret: 99, char: 0 } }
    });
    await expect.poll(() => editable('dup1')).toBe('plaintext-only');
    expect(await frame.evaluate('getSelection().isCollapsed')).toBe(true);
  });
  it('names the innermost copy of marked text pressed, and the same words twice in one text by which they are (#5506)', async () => {
    await frame.evaluate(
      `document.getElementById('dup1').insertAdjacentHTML('beforebegin', '<p id="nest0" data-so-text="nest">Inner words</p><div id="outer" data-so-text="nest"><p id="inner" data-so-text="nest">Inner words</p></div><div id="twice" class="so-rich" data-so-text="twice"><p><b>Go</b> and <b>Go</b></p></div>')`
    );
    try {
      // A copy inside another copy of the same text: the inner one, which the point is on, not the outer that holds it.
      await post('pointAt', { requestId: 'n1', ...(await wordIn('inner', 'Inner')), parts: true });
      await expect.poll(() => lastOf('pointed').then((p) => p?.requestId)).toBe('n1');
      const nested = (await lastOf('pointed'))!;
      expect(nested.bind).toEqual(desc('nest'));
      expect(nested.bindNth).toBe(2);
      // The second of two "Go"s: named as the second text node holding those words, and the edit selects that one.
      await post('pointAt', { requestId: 'n2', ...(await wordIn('twice', 'Go', 1)), parts: true });
      await expect.poll(() => lastOf('pointed').then((p) => p?.requestId)).toBe('n2');
      const place = (await lastOf('pointed'))!.place as { text: string; caret: number; char: number; withinBind: number };
      expect(place).toMatchObject({ text: 'Go', withinBind: 1 });
      await post('beginTextEdit', {
        desc: desc('twice'),
        editId: 'n3',
        rich: true,
        from: { nth: 0, place: { text: place.text, caret: place.caret, char: place.char, nth: place.withinBind } }
      });
      await expect.poll(() => editable('twice')).toBeTruthy();
      expect(
        await frame.evaluate(
          `(() => { const s = getSelection(); return [s.toString(), [...document.querySelectorAll('#twice b')].indexOf(s.anchorNode.parentElement)]; })()`
        )
      ).toEqual(['Go', 1]);
      await page.keyboard.press('Escape');
      // An ordinal past the text nodes this text has: the first holding the words.
      await post('beginTextEdit', {
        desc: desc('twice'),
        editId: 'n4',
        rich: true,
        from: { nth: 0, place: { text: place.text, caret: place.caret, char: place.char, nth: 5 } }
      });
      await expect.poll(() => editable('twice')).toBeTruthy();
      expect(
        await frame.evaluate(
          `(() => { const s = getSelection(); return [s.toString(), [...document.querySelectorAll('#twice b')].indexOf(s.anchorNode.parentElement)]; })()`
        )
      ).toEqual(['Go', 0]);
      await page.keyboard.press('Escape');
    } finally {
      await frame.evaluate(`['nest0', 'outer', 'twice'].forEach((id) => document.getElementById(id)?.remove())`);
    }
  });
});
