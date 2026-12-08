/**
 * The page's side of a site style shown before its save (lib/token-preview), with the real preview bridge in a real
 * browser frame: a change shows across the page at once, keeps the cascade the saved token stylesheet has (a theme's
 * stronger rule, a section's own value, the dark palette), stays until the page's own stylesheet shows the same, and
 * never outlives a refused save, Preview, or a page that never catches up.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const BLUE = 'rgb(0, 0, 255)';
const NAVY = 'rgb(0, 0, 128)';
const RED = 'rgb(255, 0, 0)';
const GREEN = 'rgb(0, 128, 0)';

/** The saved token stylesheet as the generator writes it (light on :root, the dark palette under its toggle rules). */
const SAVED = (brand: string, dark = NAVY) => `:root{--so-color-brand:${brand};--so-text-eyebrow-transform:uppercase}
@media screen and (prefers-color-scheme: dark){:root:not([data-so-theme="light"]){--so-color-brand:${dark}}}
@media screen{:root[data-so-theme="dark"]{--so-color-brand:${dark}}}`;

const FRAME = `<!doctype html><html><head><style id="tokens" data-vite-dev-id="/site/src/lib/siteorigin/styles/tokens.css">${SAVED(BLUE)}</style><style>
:root:dir(rtl){--so-text-eyebrow-transform:none}
body{margin:0;font:16px/20px sans-serif}
#b{color:var(--so-color-brand)}
#slow{color:var(--so-color-brand);transition:color 2s linear}
#section{--so-color-brand:rgb(1, 2, 3)}
#own{color:var(--so-color-brand)}
#eyebrow{text-transform:var(--so-text-eyebrow-transform)}
</style><style id="global"></style></head><body>
<p id="b">Brand</p><p id="slow">Slow</p><p id="eyebrow">Eyebrow</p><section id="section"><p id="own">Own</p></section>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const ROOT = (decls: Array<[string, string]>) => ({ media: 'all', selector: ':root', decls });
const DARK = (decls: Array<[string, string]>) => [
  { media: 'screen and (prefers-color-scheme: dark)', selector: ':root:not([data-so-theme="light"])', decls },
  { media: 'screen', selector: ':root[data-so-theme="dark"]', decls }
];

describe.skipIf(!browserInstalled)('the page’s side of a site style shown before its save', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://tokens.test';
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
  const shown = () => inFrame<number>(`return doc.querySelectorAll('style[data-so-token-preview]').length;`);
  const show = (id: string, seq: number, rules: unknown[]) => send('tokenPreview', { id, seq, rules });
  const saved = (text: string) => inFrame(`doc.getElementById('tokens').textContent = ${JSON.stringify(text)};`);
  let revision = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    await inFrame(`for (const s of doc.querySelectorAll('style[data-so-token-preview]')) s.remove();
      doc.documentElement.removeAttribute('data-so-theme'); doc.documentElement.removeAttribute('dir');
      doc.getElementById('global').textContent = '';`);
    await page.emulateMedia({ colorScheme: 'light' });
    await send('mode', { mode: 'preview' });
    await send('mode', { mode: 'edit' });
    await saved(SAVED(BLUE));
    revision += 10;
    await send('revision', { revision });
  });

  it('shows a change across the page at once, and steps aside once the page’s own stylesheet shows the same', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    expect(await css('b', 'color')).toBe(RED);
    await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
    expect(await shown()).toBe(1);
    // The page has the save's revision but not yet its stylesheet: the change stays rather than flash back.
    await send('revision', { revision: revision + 1 });
    expect(await css('b', 'color')).toBe(RED);
    expect(await shown()).toBe(1);
    await saved(SAVED(RED));
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('b', 'color')).toBe(RED);
  });

  it('keeps what beats the saved value: a section’s own value, and a theme’s stronger rule', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    expect(await css('own', 'color')).toBe('rgb(1, 2, 3)');
    await show('b', 1, [ROOT([['--so-text-eyebrow-transform', 'lowercase']])]);
    expect(await css('eyebrow', 'text-transform')).toBe('lowercase');
    await inFrame(`doc.documentElement.setAttribute('dir', 'rtl');`);
    await settle();
    expect(await css('eyebrow', 'text-transform')).toBe('none');
  });

  it('sits right after the saved token stylesheet, so a stylesheet later on the page still wins as it does over the save', async () => {
    await inFrame(`doc.getElementById('global').textContent = ':root{--so-color-brand:rgb(9, 9, 9)}';`);
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    expect(await css('b', 'color')).toBe('rgb(9, 9, 9)');
    expect(
      await inFrame<string>(`return doc.getElementById('tokens').nextElementSibling.hasAttribute('data-so-token-preview') + '';`)
    ).toBe('true');
  });

  it('stays after the saved token stylesheet when the page moves it past the change', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await inFrame(`doc.head.appendChild(doc.getElementById('tokens'));`);
    await show('b', 1, [ROOT([['--so-text-eyebrow-transform', 'lowercase']])]);
    expect(await css('b', 'color')).toBe(RED);
    expect(
      await inFrame<string>(`return doc.getElementById('tokens').nextElementSibling.hasAttribute('data-so-token-preview') + '';`)
    ).toBe('true');
    await inFrame(`doc.head.insertBefore(doc.getElementById('tokens'), doc.head.firstChild);`);
  });

  it('keeps a newer change after an older one when a stylesheet is put between them and the saved one', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await inFrame(`const s = doc.createElement('style'); s.id = 'between'; doc.getElementById('tokens').after(s);`);
    await show('b', 1, [ROOT([['--so-color-brand', GREEN]])]);
    expect(await css('b', 'color')).toBe(GREEN);
    await inFrame(`doc.getElementById('between').remove();`);
  });

  it('takes a control’s earlier dark change along when its newer save settles on a light page', async () => {
    await show('d', 1, DARK([['--so-color-brand', RED]]));
    await send('tokenPreview', { id: 'd', seq: 1, handoff: revision + 1 });
    await show('d', 2, DARK([['--so-color-brand', GREEN]]));
    await send('tokenPreview', { id: 'd', seq: 2, handoff: revision + 2 });
    await send('revision', { revision: revision + 2 });
    await saved(SAVED(BLUE, GREEN));
    await settle();
    expect(await shown()).toBe(0);
    await inFrame(`doc.documentElement.setAttribute('data-so-theme', 'dark');`);
    expect(await css('b', 'color')).toBe(GREEN);
  });

  it('takes an earlier style variation chosen along when a later choice’s save settles (#4594)', async () => {
    await show('variation:chosen:1', 1, DARK([['--so-color-brand', RED]]));
    await send('tokenPreview', { id: 'variation:chosen:1', seq: 1, handoff: revision + 1 });
    await show('variation:chosen:2', 2, DARK([['--so-color-brand', GREEN]]));
    await send('tokenPreview', { id: 'variation:chosen:2', seq: 2, handoff: revision + 2 });
    await send('revision', { revision: revision + 2 });
    await saved(SAVED(BLUE, GREEN));
    await settle();
    expect(await shown()).toBe(0);
    await inFrame(`doc.documentElement.setAttribute('data-so-theme', 'dark');`);
    expect(await css('b', 'color')).toBe(GREEN);
  });

  it('hands a later style variation chosen over on the palette the page shows, past an earlier choice the page never got (#4594)', async () => {
    await show('variation:chosen:1', 1, [ROOT([['--so-color-brand', RED]])]);
    await send('tokenPreview', { id: 'variation:chosen:1', seq: 1, handoff: revision + 1 });
    await show('variation:chosen:2', 2, [ROOT([['--so-color-brand', GREEN]])]);
    await send('tokenPreview', { id: 'variation:chosen:2', seq: 2, handoff: revision + 2 });
    // Only the later save's stylesheet arrives.
    await saved(SAVED(GREEN));
    await send('revision', { revision: revision + 2 });
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('b', 'color')).toBe(GREEN);
  });

  it('checks the save against the saved token stylesheet alone, not another sheet saying the same', async () => {
    await show('d', 1, DARK([['--so-color-brand', GREEN]]));
    await inFrame(
      `doc.getElementById('global').textContent = '@media print{:root{--so-color-x:1}} @media screen and (prefers-color-scheme: dark){:root:not([data-so-theme="light"]){--so-color-brand:${GREEN}}} @media screen{:root[data-so-theme="dark"]{--so-color-brand:${GREEN}}}';`
    );
    await send('tokenPreview', { id: 'd', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown()).toBe(1);
  });

  it('keeps a change handed to its save while the control shows its next one, and lets it go once the page has it', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await show('a', 2, [ROOT([['--so-text-eyebrow-transform', 'lowercase']])]);
    // The next change names another property: the first is still shown beside it, its save not on the page yet.
    expect(await shown()).toBe(2);
    expect(await css('b', 'color')).toBe(RED);
    await send('revision', { revision: revision + 1 });
    await saved(SAVED(RED));
    await settle();
    expect(await shown()).toBe(1);
    expect(await css('b', 'color')).toBe(RED);
  });

  it('lets a dark palette change go only once the saved stylesheet has it, though the page shows light', async () => {
    await show('d', 1, DARK([['--so-color-brand', GREEN]]));
    await send('tokenPreview', { id: 'd', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    // Light shows the same with or without it; the saved dark rules still say navy: kept.
    expect(await shown()).toBe(1);
    await saved(SAVED(BLUE, GREEN));
    await settle();
    expect(await shown()).toBe(0);
  });

  it('keeps the dark palette over a light change, and shows a dark change only where the page is dark', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]]), ...DARK([['--so-color-brand', NAVY]])]);
    expect(await css('b', 'color')).toBe(RED);
    await inFrame(`doc.documentElement.setAttribute('data-so-theme', 'dark');`);
    await settle();
    expect(await css('b', 'color')).toBe(NAVY);
    await send('tokenPreview', { id: 'a', seq: 1, clear: true });
    await show('d', 1, DARK([['--so-color-brand', GREEN]]));
    expect(await css('b', 'color')).toBe(GREEN);
    await inFrame(`doc.documentElement.removeAttribute('data-so-theme');`);
    await settle();
    expect(await css('b', 'color')).toBe(BLUE);
    // The visitor's device asking for dark, with no switch set.
    await page.emulateMedia({ colorScheme: 'dark' });
    await settle();
    expect(await css('b', 'color')).toBe(GREEN);
  });

  it('lets the newest of two changes of one property win, and takes either off without the other', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await show('b', 1, [ROOT([['--so-color-brand', GREEN]])]);
    expect(await css('b', 'color')).toBe(GREEN);
    await send('tokenPreview', { id: 'b', seq: 1, clear: true });
    expect(await css('b', 'color')).toBe(RED);
    await send('tokenPreview', { id: 'a', seq: 1, clear: true });
    expect(await css('b', 'color')).toBe(BLUE);
    expect(await shown()).toBe(0);
  });

  it('ends a change whose save was refused, and leaves a later change to its own save', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await show('a', 2, [ROOT([['--so-color-brand', GREEN]])]);
    // The first change's answers, late: they neither clear nor hand over the second.
    await send('tokenPreview', { id: 'a', seq: 1, clear: true });
    await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await css('b', 'color')).toBe(GREEN);
    await send('tokenPreview', { id: 'a', seq: 2, clear: true });
    expect(await css('b', 'color')).toBe(BLUE);
    expect(await shown()).toBe(0);
  });

  it('settles at a later revision than its save’s, and goes within the hand-over window when the page never matches', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await send('revision', { revision: revision + 2 });
    await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
    // The page is past the save's revision, its stylesheet saying otherwise: kept a moment, then the save shows.
    expect(await css('b', 'color')).toBe(RED);
    await page.waitForTimeout(1700);
    expect(await shown()).toBe(0);
    expect(await css('b', 'color')).toBe(BLUE);
  });

  it('reads the saved token stylesheet’s rules once while a change waits on it, and again only once they change', async () => {
    // Count every read of the saved token stylesheet's rules.
    await inFrame(`const d = Object.getOwnPropertyDescriptor(win.CSSStyleSheet.prototype, 'cssRules');
      win.soReads = 0;
      win.soRestore = () => Object.defineProperty(win.CSSStyleSheet.prototype, 'cssRules', d);
      Object.defineProperty(win.CSSStyleSheet.prototype, 'cssRules', {
        configurable: true,
        get() {
          if (this.ownerNode && this.ownerNode.id === 'tokens') win.soReads++;
          return d.get.call(this);
        }
      });`);
    const reads = () => inFrame<number>(`return win.soReads;`);
    try {
      await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
      await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
      await send('revision', { revision: revision + 1 });
      // Checked against the saved stylesheet every frame while its save is on its way: read once.
      await page.waitForTimeout(300);
      expect(await shown()).toBe(1);
      expect(await reads()).toBe(1);
      // The stylesheet's text changes (a hot update): its new rules are read, and show the save.
      await saved(SAVED(RED));
      await settle();
      expect(await shown()).toBe(0);
      expect(await reads()).toBe(2);
    } finally {
      await inFrame(`win.soRestore();`);
    }
  });

  it('does not take a transition’s first step for the saved value', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await page.waitForTimeout(2100);
    expect(await css('slow', 'color')).toBe(RED);
    await send('tokenPreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    await page.waitForTimeout(300);
    expect(await shown()).toBe(1);
    expect(await css('slow', 'color')).toBe(RED);
  });

  it('never shows in Preview, and goes when Preview is entered', async () => {
    await show('a', 1, [ROOT([['--so-color-brand', RED]])]);
    await send('mode', { mode: 'preview' });
    expect(await shown()).toBe(0);
    expect(await css('b', 'color')).toBe(BLUE);
    await show('a', 2, [ROOT([['--so-color-brand', RED]])]);
    expect(await shown()).toBe(0);
  });

  it('shows at most eight changes, the oldest making way', async () => {
    for (let i = 0; i < 9; i++) await show(`n${i}`, 1, [ROOT([[`--so-space-${i}`, `${i}px`]])]);
    expect(await shown()).toBe(8);
    expect(await inFrame<string>(`return getComputedStyle(doc.documentElement).getPropertyValue('--so-space-0');`)).toBe('');
    expect(await inFrame<string>(`return getComputedStyle(doc.documentElement).getPropertyValue('--so-space-8');`)).toBe('8px');
  });

  it('shows nothing it cannot be sure of: another rule, a property not a site style, an unsafe value, too many', async () => {
    const many = Array.from({ length: 97 }, (_, i): [string, string] => [`--so-space-${i}`, '1px']);
    const rejected: unknown[][] = [
      [{ media: 'all', selector: 'body', decls: [['--so-color-brand', RED]] }],
      [{ media: 'print', selector: ':root', decls: [['--so-color-brand', RED]] }],
      [ROOT([['color', RED]])],
      [ROOT([['--so-color-brand', 'red; background: red']])],
      [ROOT([['--so-color-brand', 'url(x)']])],
      [ROOT([['--so-color-brand', 'calc(1px']])],
      [ROOT([['--so-color-brand', 'red /* x']])],
      [ROOT([['--so-color-brand', 'red}body{color:red']])],
      [ROOT(many)],
      []
    ];
    for (const [i, rules] of rejected.entries()) {
      await show(`x${i}`, 1, rules);
      expect(await shown(), `change ${i}`).toBe(0);
    }
  });

  it('shows a font stack for a font style alone, as a style variation’s font writes one (#4594)', async () => {
    const stack = "'Lora Variable', 'Lora', Georgia, -apple-system, serif";
    await send('tokenPreview', { id: 'v', seq: 1, rules: [ROOT([['--so-font-display', stack]])], pointed: true });
    expect(await shown()).toBe(1);
    expect(await inFrame<string>(`return getComputedStyle(doc.documentElement).getPropertyValue('--so-font-display');`)).toBe(stack);
    await send('tokenPreview', { id: 'v', seq: 1, clear: true });
    expect(await shown()).toBe(0);
    const rejected: unknown[][] = [
      [ROOT([['--so-color-brand', "'Lora'"]])],
      [ROOT([['--so-font-display', "'Lo'ra'"]])],
      [ROOT([['--so-font-display', "'Lora'; color: red"]])],
      [ROOT([['--so-text-h1-size', "'Lora'"]])]
    ];
    for (const [i, rules] of rejected.entries()) {
      await show(`f${i}`, 1, rules);
      expect(await shown(), `change ${i}`).toBe(0);
    }
  });

  it('takes changes on the port the editor gave the page, told apart from a part’s style', async () => {
    await page.evaluate(`(() => {
      const ch = new MessageChannel();
      frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'stylePort', payload: {} }, '*', [ch.port2]);
      window.tokenPort = ch.port1;
    })()`);
    await settle();
    await page.evaluate(
      `window.tokenPort.postMessage(${JSON.stringify({ tokens: true, id: 'a', seq: 1, rules: [ROOT([['--so-color-brand', RED]])] })})`
    );
    await settle();
    expect(await css('b', 'color')).toBe(RED);
    await page.evaluate(`window.tokenPort.postMessage({ tokens: true, id: 'a', seq: 1, clear: true })`);
    await settle();
    expect(await shown()).toBe(0);
  });
});
