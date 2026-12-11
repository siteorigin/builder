/**
 * Text typed on the canvas is reported to the editor as it is typed, for the editor to keep through a crash of the
 * page or the editor (#3839): the real preview bridge in a real browser frame on another origin, as the editor's preview
 * is. An edit the editor keeps reports its first change at once and then at most every 750 ms while typing goes on,
 * never in the middle of a composition, and says when the text is typed back to what it was. Text kept from an edit a
 * crash ended is put back in its element to carry on with, plain or rich, and Escape still goes back to the element's
 * own text. Kept text the element can no longer take begins no edit, for the editor to keep offering it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blocksFromDom, richDom } from '../../src/renderer/src/lib/richtext';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const RICH = '<p>Intro words</p><ul><li>Alpha</li><li><strong>Beta</strong> <a href="/about/">link</a></li></ul>';
const FRAME = `<!doctype html><html><head><style>body{margin:0;font:18px/1.4 sans-serif}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <h1 data-so-node="h" data-so-ctx="page:p">Plain heading</h1>
  <div class="so-rich" data-so-node="r" data-so-ctx="page:p">${RICH}</div>
</main><script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

type Message = {
  type: string;
  at: number;
  payload: { editId?: string; text?: string; rich?: unknown; unchanged?: boolean; wordsOnly?: boolean; reason?: string; changed?: boolean };
};
const messages = () => page.evaluate<Message[]>(`window.seen`);
const ofType = async (type: string) => (await messages()).filter((m) => m.type === type);
const post = (type: string, payload: unknown) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const desc = (node: string) => ({ ctx: 'page:p', node, items: '' });
const text = (node: string) => frame.evaluate<string>(`document.querySelector('[data-so-node="${node}"]').innerText`);
const html = (node: string) => frame.evaluate<string>(`document.querySelector('[data-so-node="${node}"]').innerHTML`);
async function beginEdit(node: string, editId: string, extra: object = {}) {
  await page.evaluate(`window.seen = []`);
  await post('beginTextEdit', { desc: desc(node), editId, ...extra });
  // Named by its edit, which the editor takes kept text off its notice by.
  await expect.poll(async () => (await ofType('textEditStarted')).map((m) => m.payload.editId)).toEqual([editId]);
}

describe.skipIf(!browserInstalled)('text typed on the canvas, kept as it is typed', () => {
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
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(`if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => {
      if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, at: Date.now(), payload: e.data.payload });
    }); }`);
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  beforeEach(async () => {
    // Whatever an earlier test left open goes back to the page's own text.
    await post('commitTextEdit', {});
    await frame.evaluate(`(() => {
      document.querySelector('[data-so-node="h"]').textContent = 'Plain heading';
      document.querySelector('[data-so-node="r"]').innerHTML = ${JSON.stringify(RICH)};
    })()`);
    await page.evaluate(`document.querySelector('iframe').focus()`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('hands an edit back once its composition ends, when asked to wait for it (Live writing, #5505)', async () => {
    // Kept, as Live's are: a composition is followed only in an edit the editor keeps.
    await beginEdit('h', 'e-compose', { keep: true });
    const at = `document.querySelector('[data-so-node="h"]')`;
    await frame.evaluate(`${at}.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))`);
    await post('commitTextEdit', { afterComposition: true });
    await page.waitForTimeout(150);
    expect([...(await ofType('textCommit')), ...(await ofType('textCancel'))]).toEqual([]);
    // The composition's text, then its end: handed back with it.
    await frame.evaluate(`${at}.lastChild.textContent += ' é'`);
    await frame.evaluate(`${at}.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))`);
    await expect
      .poll(async () => (await ofType('textCommit')).map((m) => [m.payload.editId, m.payload.text]))
      .toEqual([['e-compose', 'Plain heading é']]);
  });

  it('hands an edit back that waited for a composition whose end was never heard, as typing goes on', async () => {
    await beginEdit('h', 'e-compose-lost', { keep: true });
    const at = `document.querySelector('[data-so-node="h"]')`;
    await frame.evaluate(`${at}.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))`);
    await post('commitTextEdit', { afterComposition: true });
    await page.waitForTimeout(150);
    expect(await ofType('textCommit')).toEqual([]);
    await page.keyboard.type('!');
    await expect
      .poll(async () => (await ofType('textCommit')).map((m) => [m.payload.editId, m.payload.text]))
      .toEqual([['e-compose-lost', 'Plain heading!']]);
  });

  it('hands an edit back at once when not composing, though asked to wait for a composition', async () => {
    await beginEdit('h', 'e-no-compose', { keep: true });
    await post('commitTextEdit', { afterComposition: true });
    await expect
      .poll(async () => [...(await ofType('textCommit')), ...(await ofType('textCancel'))].map((m) => m.payload.editId))
      .toEqual(['e-no-compose']);
  });

  it('says what the element showed as the edit began, when asked to (Live writing, #5505)', async () => {
    type Started = { payload: { shown?: unknown } };
    await beginEdit('h', 'e-report-plain', { report: true });
    expect(((await ofType('textEditStarted')) as Started[])[0].payload.shown).toBe('Plain heading');
    await post('commitTextEdit', {});
    await beginEdit('r', 'e-report-rich', { report: true });
    const shown = ((await ofType('textEditStarted')) as Started[])[0].payload.shown;
    // The element's text as it was, read back as the commit's copy is.
    expect(blocksFromDom(richDom(shown)!, { pg_about: { id: 'pg_about', route: '/about/' } } as never).blocks).toEqual([
      { type: 'p', spans: [{ text: 'Intro words' }] },
      {
        type: 'ul',
        items: [
          [{ text: 'Alpha' }],
          [{ text: 'Beta', strong: true }, { text: ' ' }, { text: 'link', link: { type: 'page', target: 'pg_about' } }]
        ]
      }
    ]);
    await post('commitTextEdit', {});
    await beginEdit('h', 'e-report-none');
    expect(((await ofType('textEditStarted')) as Started[])[0].payload).not.toHaveProperty('shown');
    await post('commitTextEdit', {});
  });

  it('reports the first change at once and then at most every 750 ms while typing goes on, before the edit ends', async () => {
    await beginEdit('h', 'e-steady', { keep: true });
    await page.keyboard.type(' one', { delay: 20 });
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe('Plain heading one');
    // Typing that never pauses is still reported while it goes on.
    for (let i = 0; i < 10; i++) await page.keyboard.type(' x', { delay: 90 });
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe(`Plain heading one${' x'.repeat(10)}`);
    const drafts = await ofType('textDraft');
    expect(drafts.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < drafts.length; i++) expect(drafts[i].at - drafts[i - 1].at).toBeGreaterThanOrEqual(700);
    expect(drafts.every((d) => d.payload.editId === 'e-steady')).toBe(true);
    // Nothing was handed back meanwhile: the text is still being edited.
    expect(await ofType('textCommit')).toHaveLength(0);
  });

  it('reports nothing for an edit the editor does not keep', async () => {
    await beginEdit('h', 'e-unkept');
    await page.keyboard.type(' more', { delay: 20 });
    expect(await text('h')).toBe('Plain heading more');
    await page.waitForTimeout(900);
    expect(await ofType('textDraft')).toHaveLength(0);
  });

  it('says when the text is typed back to what it was, and reports nothing once the edit has ended', async () => {
    await beginEdit('h', 'e-back', { keep: true });
    await page.keyboard.type('!');
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe('Plain heading!');
    await page.keyboard.press('Backspace');
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.unchanged).toBe(true);
    await page.keyboard.type('?');
    await page.keyboard.press('Escape');
    const after = (await ofType('textDraft')).length;
    // A report waiting to go when the edit ended never goes, nor reports for the next edit as this one.
    await beginEdit('h', 'e-next', { keep: true });
    await page.waitForTimeout(900);
    expect((await ofType('textDraft')).filter((d) => d.payload.editId === 'e-back')).toHaveLength(0);
    await page.keyboard.type('#');
    await expect
      .poll(async () => (await ofType('textDraft')).map((d) => [d.payload.editId, d.payload.text]))
      .toEqual([['e-next', 'Plain heading#']]);
    expect(after).toBeGreaterThan(0);
  });

  it('holds back a composition until it ends, then reports its text', async () => {
    await beginEdit('h', 'e-ime', { keep: true });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
    await page.waitForTimeout(900);
    expect(await ofType('textDraft')).toHaveLength(0);
    await cdp.send('Input.insertText', { text: 'é' });
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe('Plain headingé');
  });

  it('reports again once typing goes on after a composition whose end was never heard', async () => {
    await beginEdit('h', 'e-lost-end', { keep: true });
    await frame.evaluate(
      `document.querySelector('[data-so-node="h"]').dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))`
    );
    await page.keyboard.type('z');
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe('Plain headingz');
  });

  it('reports rich text as the copy a commit sends, which the editor reads back into blocks', async () => {
    await beginEdit('r', 'e-rich', { keep: true });
    await page.keyboard.type(' more');
    // The first change is reported at once, the rest once typing has gone on.
    await expect.poll(async () => JSON.stringify((await ofType('textDraft')).at(-1)?.payload.rich ?? null)).toContain('more');
    const read = (rich: unknown) => blocksFromDom(richDom(rich)!, { pg_about: { id: 'pg_about', route: '/about/' } } as never).blocks;
    const kept = read((await ofType('textDraft')).at(-1)!.payload.rich);
    expect(kept).toEqual([
      { type: 'p', spans: [{ text: 'Intro words' }] },
      {
        type: 'ul',
        items: [
          [{ text: 'Alpha' }],
          [{ text: 'Beta', strong: true }, { text: ' ' }, { text: 'link', link: { type: 'page', target: 'pg_about' } }, { text: ' more' }]
        ]
      }
    ]);
    // Exactly what the commit then hands back.
    await post('commitTextEdit', {});
    await expect.poll(async () => (await ofType('textCommit')).length).toBe(1);
    expect(read((await ofType('textCommit'))[0].payload.rich)).toEqual(kept);
  });

  it('reports rich text too large to copy whole as its words, to be copied', async () => {
    const items = Array.from({ length: 2100 }, (_, i) => `<li>i${i}</li>`).join('');
    await frame.evaluate(`document.querySelector('[data-so-node="r"]').innerHTML = ${JSON.stringify(`<ul>${items}</ul>`)}`);
    await beginEdit('r', 'e-huge', { keep: true });
    await page.keyboard.type('!');
    await expect.poll(async () => (await ofType('textDraft')).length).toBeGreaterThan(0);
    const last = (await ofType('textDraft')).at(-1)!.payload;
    expect(last.wordsOnly).toBe(true);
    expect(last.rich).toBeUndefined();
    expect(last.text).toContain('i0');
    expect(last.text).toContain('i2099!');
  });

  it('reports what was typed since the last report before an edit too large to save is handed back', async () => {
    const items = Array.from({ length: 2100 }, (_, i) => `<li>i${i}</li>`).join('');
    await frame.evaluate(`document.querySelector('[data-so-node="r"]').innerHTML = ${JSON.stringify(`<ul>${items}</ul>`)}`);
    await beginEdit('r', 'e-huge-commit', { keep: true });
    await page.keyboard.type('1');
    await expect.poll(async () => (await ofType('textDraft')).length).toBe(1);
    // Typed again and left before its report was due.
    await page.keyboard.type('2');
    await post('commitTextEdit', {});
    await expect
      .poll(async () => (await messages()).filter((m) => m.type === 'textDraft' || m.type === 'textCancel').map((m) => m.type))
      .toEqual(['textDraft', 'textDraft', 'textCancel']);
    const last = (await ofType('textDraft')).at(-1)!.payload;
    expect(last.wordsOnly).toBe(true);
    expect(last.text!.endsWith('i2099 12') || last.text!.endsWith('i209912')).toBe(true);
    expect((await ofType('textCancel'))[0].payload.reason).toBe('too-large');
  });

  it('reports plain text longer than a commit takes as far as it goes, as it is sent, to be copied', async () => {
    // Backslashes are sent as two characters each.
    await frame.evaluate(`document.querySelector('[data-so-node="h"]').textContent = '\\\\'.repeat(149999)`);
    await beginEdit('h', 'e-long', { keep: true });
    await page.keyboard.type('!');
    await expect.poll(async () => (await ofType('textDraft')).length).toBeGreaterThan(0);
    const last = (await ofType('textDraft')).at(-1)!.payload;
    expect(last.wordsOnly).toBe(true);
    expect(last.text!.startsWith('\\'.repeat(1000))).toBe(true);
    expect(JSON.stringify(last.text).length).toBeLessThanOrEqual(150000);
  });

  it('puts kept plain text back in its element to carry on with, kept again at once; Escape goes back to the page’s text', async () => {
    await beginEdit('h', 'e-seed', { keep: true, seed: { text: 'Heading typed before the crash' } });
    expect(await text('h')).toBe('Heading typed before the crash');
    await expect.poll(async () => (await ofType('textDraft')).at(-1)?.payload.text).toBe('Heading typed before the crash');
    // Not the page's saved text: the editor says Unsaved change before anything more is typed (#3768).
    expect((await ofType('textEditChanged')).map((m) => [m.payload.editId, m.payload.changed])).toEqual([['e-seed', true]]);
    await page.keyboard.type(' and after');
    await post('commitTextEdit', {});
    await expect.poll(async () => (await ofType('textCommit')).at(-1)?.payload.text).toBe('Heading typed before the crash and after');

    // The page shows its own text again, as a save rebuilds it.
    await frame.evaluate(`document.querySelector('[data-so-node="h"]').textContent = 'Plain heading'`);
    await beginEdit('h', 'e-seed-esc', { keep: true, seed: { text: 'Thrown away' } });
    expect(await text('h')).toBe('Thrown away');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await ofType('textCancel')).length).toBe(1);
    expect(await text('h')).toBe('Plain heading');
  });

  it('puts kept rich text back as it was copied, its formatting and links included, but never a script link', async () => {
    const seed = [
      {
        tag: 'p',
        children: [
          'Kept ',
          { tag: 'strong', children: ['bold'] },
          ' ',
          { tag: 'a', href: '/about/', event: '', newTab: true, rel: ['nofollow'], children: ['about'] },
          ' ',
          { tag: 'a', href: 'javascript:alert(1)', children: ['bad'] },
          ' ',
          { tag: 'a', href: 'java\tscript:alert(2)', children: ['worse'] },
          ' ',
          { tag: 'a', href: ' data:text/html,x', children: ['data'] }
        ]
      }
    ];
    await beginEdit('r', 'e-rich-seed', { keep: true, seed: { rich: seed } });
    const shown = await html('r');
    expect(shown).toContain('<strong>bold</strong>');
    expect(shown).toContain('<a href="/about/" target="_blank" rel="nofollow" data-siteorigin-event="">about</a>');
    // Script and data links keep their words, not where they went.
    expect(await frame.evaluate(`document.querySelectorAll('[data-so-node="r"] a[href]').length`)).toBe(1);
    expect(shown).not.toMatch(/script|data:/);
    expect(await text('r')).toContain('bad worse data');
    await post('commitTextEdit', {});
    await expect.poll(async () => (await ofType('textCommit')).length).toBe(1);
    const blocks = blocksFromDom(richDom((await ofType('textCommit'))[0].payload.rich)!, {
      pg_about: { id: 'pg_about', route: '/about/' }
    } as never).blocks;
    expect(JSON.stringify(blocks)).toContain('bold');
  });

  it('begins no edit with kept text its element can no longer take, and leaves the element as it was', async () => {
    await page.evaluate(`window.seen = []`);
    await post('beginTextEdit', {
      desc: desc('h'),
      editId: 'e-seed-fails',
      keep: true,
      seed: { rich: [{ tag: 'p', children: ['Rich now plain'] }] }
    });
    await expect
      .poll(async () => (await ofType('textCancel')).map((m) => [m.payload.editId, m.payload.reason]))
      .toEqual([['e-seed-fails', 'seed']]);
    expect(await ofType('textEditStarted')).toHaveLength(0);
    expect(await text('h')).toBe('Plain heading');
    expect(await frame.evaluate(`document.querySelector('[data-so-node="h"]').getAttribute('contenteditable')`)).toBeNull();
    // Nothing is left open: the next edit begins as usual.
    await beginEdit('h', 'e-after', { keep: true });
  });
});
