/**
 * Design direction cards (#5179) in a real browser with the real Chat.css, at the chat's narrowest column (320px): each
 * card stacks its name, rationale, swatches, fonts and layout inside the column however long they run; its button
 * tries it as a variation in a branch of its own, opens that variation once there is one, and says when it is being
 * started or can't be, in the words of Design Variations (#5432); Compare all directions branches every card of a reply
 * with two or three, and an ordinary reply shows nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-directions.test';
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/Chat.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** A long word with no break in it, as a font named without spaces can be. */
const LONG = 'Supercalifragilisticexpialidociousgrotesk';
const CARDS = [
  {
    id: 'dd_quiet0000',
    // As long as a title may be, its last word with no break in it.
    title: 'Quiet Modernism Kaleidoscopicallyunbrokenwording',
    rationale: `Calm space lets the studio’s photography lead, with generous margins around every project: ${'Unbroken'.repeat(8)}.`,
    palette: [
      { color: '#f4f1ec', name: 'Paper' },
      { color: '#1f2a33', name: 'Ink' },
      { color: '#c8a96a', name: 'Brass' },
      { color: '#7d8c80' },
      { color: '#e2ddd3' },
      { color: '#3b4a54' }
    ],
    headingFont: LONG,
    bodyFont: 'Source Serif 4',
    emphasis: `A full-width project gallery straight after the hero, then a ${'contactband'.repeat(5)}.`
  },
  {
    id: 'dd_craft0000',
    title: 'Warm Craft',
    rationale: 'Earthy colours and a serif voice for a hands-on practice.',
    palette: [
      { color: '#b5653a', name: 'Clay' },
      { color: '#f2e6d8', name: 'Linen' }
    ],
    headingFont: 'Fraunces',
    bodyFont: 'Work Sans',
    emphasis: 'Story-led about section first, then process steps.'
  },
  {
    id: 'dd_grid00000',
    title: 'Brutalist Grid',
    rationale: 'Raw concrete tones and a strict grid echo the buildings.',
    palette: [
      { color: '#8a8a85', name: 'Concrete' },
      { color: '#ff4f00', name: 'Signal' }
    ],
    headingFont: 'Space Grotesk',
    bodyFont: 'IBM Plex Sans',
    emphasis: 'Dense project index with large numbers.'
  }
];

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { DesignDirections, TurnDirectionsContext } from ${renderer('panels/chat/DesignDirections')};`,
  `import { TooltipProvider } from ${renderer('components/Tooltip')};`,
  'window.__calls = [];',
  'function Host() {',
  '  const [s, set] = useState(window.__initial);',
  '  window.__set = (next) => flushSync(() => set((was) => ({ ...was, ...next })));',
  '  const ctx = s.actions ? {',
  '    branches: new Map(Object.entries(s.branches ?? {})),',
  '    busy: new Set(s.busy ?? []),',
  '    blocked: s.blocked ?? null,',
  "    branch: (messageId, ids, compare) => window.__calls.push(['branch', messageId, ids, compare]),",
  "    open: (id) => window.__calls.push(['open', id])",
  '  } : null;',
  "  const m = { id: 'm_reply', role: 'assistant', text: 'Three.', time: '2026-12-10T00:00:00.000Z', result: { status: 'no-changes', summary: 'Three.', changes: [], validation: [], canUndo: false, ...(s.cards ? { directions: s.cards } : {}) } };",
  "  return h(TooltipProvider, null, h('div', { className: 'column', id: 'column' }, h('div', { className: 'reply' }, h(TurnDirectionsContext.Provider, { value: ctx }, h(DesignDirections, { m })))));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'chat-directions',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The cards did not bundle');
  return chunk.code;
}

type Shown = { cards?: unknown[]; actions?: boolean; branches?: Record<string, string>; busy?: string[]; blocked?: string };

describe.skipIf(!browserInstalled)('design direction cards in a 320px chat column', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function show(initial: Shown) {
    page = await (await browser.newContext({ viewport: { width: 500, height: 1400 } })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}
              body { margin: 0; font: 13px/1.5 sans-serif; }
              /* The chat log at its narrowest, with its gutters. */
              .column { width: 320px; box-sizing: border-box; padding: 0 14px 0 12px; overflow: hidden; }</style>
              <body><div id="root"></div><script>${BRIDGE}window.__initial = ${JSON.stringify(initial)};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  }
  const key = (directionId: string) => `m_reply\n${directionId}`;
  const calls = () => page.evaluate<unknown[]>('window.__calls');
  const button = (title: string) => page.locator('.direction', { hasText: title }).locator('.direction-branch');

  it('stacks every card inside the column, its long words wrapping rather than reaching past it', async () => {
    await show({ cards: CARDS, actions: true });
    await page.locator('.directions').waitFor();
    const m = await page.evaluate<{ over: string[]; scrolls: boolean; lefts: number[]; widths: number[] }>(`(() => {
      const col = document.getElementById('column');
      const style = getComputedStyle(col);
      const box = col.getBoundingClientRect();
      const left = box.left + parseFloat(style.paddingLeft) - 0.5;
      const right = box.right - parseFloat(style.paddingRight) + 0.5;
      const over = [];
      for (const el of col.querySelectorAll('.directions *:not(.sr-only):not(.sr-only *)')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > right || r.left < left)) over.push(el.className || el.tagName);
      }
      const cards = [...col.querySelectorAll('.direction')].map((c) => c.getBoundingClientRect());
      return { over, scrolls: col.scrollWidth > col.clientWidth, lefts: cards.map((c) => Math.round(c.left)), widths: cards.map((c) => Math.round(c.width)) };
    })()`);
    expect(m.over).toEqual([]);
    expect(m.scrolls).toBe(false);
    // One above the other, each the column's width.
    expect(new Set(m.lefts).size).toBe(1);
    expect(new Set(m.widths).size).toBe(1);
    expect(m.widths[0]).toBe(320 - 26);
  });

  it('says what each direction proposes: its name, rationale, colours by name and value, fonts and layout', async () => {
    await show({ cards: CARDS, actions: true });
    const first = page.locator('.direction').first();
    await expect.poll(() => first.locator('.direction-title').textContent()).toBe(CARDS[0].title);
    expect(await first.locator('.direction-rationale').textContent()).toBe(CARDS[0].rationale);
    // Each swatch shows its color, and says it to a reader who can't see it, with no native tooltip.
    const swatches = await page.evaluate<
      Array<[string, string, string | null, number]>
    >(`[...document.querySelector('.direction').querySelectorAll('.direction-swatch')].map((el) => {
      const label = el.querySelector('.sr-only');
      return [getComputedStyle(el).backgroundColor, label.textContent, el.getAttribute('title'), label.getBoundingClientRect().width];
    })`);
    expect(swatches).toHaveLength(6);
    // Its words are for a reader who can't see the colour: nothing of them on screen.
    expect(swatches[0]).toEqual(['rgb(244, 241, 236)', 'Paper, #f4f1ec', null, 1]);
    expect(swatches[3]).toEqual(['rgb(125, 140, 128)', '#7d8c80', null, 1]);
    expect(await first.getByRole('list', { name: `Colors of ${CARDS[0].title}` }).count()).toBe(1);
    // Labelled pairs, never facts joined by a mark.
    const pairs = await page.evaluate<string[][]>(
      `[...document.querySelector('.direction').querySelectorAll('.direction-facts > div')].map((el) => [el.querySelector('dt').textContent, el.querySelector('dd').textContent])`
    );
    expect(pairs).toEqual([
      ['Headings', LONG],
      ['Body text', 'Source Serif 4'],
      ['Layout', CARDS[0].emphasis]
    ]);
    expect(await page.locator('.directions').textContent()).not.toMatch(/[·•|]/);
  });

  it('branches one card, or every card at once, and opens a card’s branch once it has one', async () => {
    await show({ cards: CARDS, actions: true, branches: { [key('dd_craft0000')]: 'c_craft' } });
    expect(await button('Quiet Modernism').textContent()).toBe('Try this direction');
    expect(await button('Warm Craft').textContent()).toBe('Open variation');
    // Plain words on the button (#5432), and the branch it lives in named where it is told.
    expect(await button('Quiet Modernism').getAttribute('aria-description')).toBe(
      'Try “Quiet Modernism Kaleidoscopicallyunbrokenwording” as a variation, in a branch of this conversation that starts at this reply'
    );
    expect(await button('Warm Craft').getAttribute('aria-description')).toBe(
      'Open the variation of “Warm Craft”, a branch of this conversation'
    );
    await button('Quiet Modernism').click();
    await button('Warm Craft').click();
    await page.getByRole('button', { name: 'Compare all directions' }).click();
    expect(await calls()).toEqual([
      ['branch', 'm_reply', ['dd_quiet0000'], false],
      ['open', 'c_craft'],
      ['branch', 'm_reply', ['dd_quiet0000', 'dd_craft0000', 'dd_grid00000'], true]
    ]);
  });

  it('says a card is being branched, and while nothing can be branched, says why without branching', async () => {
    await show({ cards: CARDS, actions: true, busy: [key('dd_quiet0000')] });
    expect(await button('Quiet Modernism').textContent()).toBe('Starting variation…');
    expect(await button('Quiet Modernism').getAttribute('aria-busy')).toBe('true');
    await button('Quiet Modernism').click({ force: true });
    // Every card is asked for together: one being branched holds the rest until it is.
    const compare = page.getByRole('button', { name: 'Compare all directions' });
    await compare.click({ force: true });
    expect(await compare.getAttribute('aria-disabled')).toBe('true');
    // Why it waits, where a screen reader hears it: not a promise to compare them later.
    expect(await compare.getAttribute('aria-description')).toBe('A direction is being started as a variation. Compare them once it is.');
    expect(await button('Quiet Modernism').getAttribute('aria-description')).toBe(
      '“Quiet Modernism Kaleidoscopicallyunbrokenwording” is being started as a variation'
    );
    expect(await calls()).toEqual([]);

    await page.evaluate(
      `window.__set({ busy: [], blocked: 'This project is open read-only here, so its directions can’t be tried.', branches: { [${JSON.stringify(key('dd_craft0000'))}]: 'c_craft' } })`
    );
    expect(await button('Quiet Modernism').getAttribute('aria-disabled')).toBe('true');
    expect(await button('Quiet Modernism').getAttribute('aria-description')).toBe(
      'This project is open read-only here, so its directions can’t be tried.'
    );
    expect(await compare.getAttribute('aria-description')).toBe('This project is open read-only here, so its directions can’t be tried.');
    await button('Quiet Modernism').click({ force: true });
    await compare.click({ force: true });
    // A branch made before still opens.
    expect(await button('Warm Craft').getAttribute('aria-disabled')).toBeNull();
    await button('Warm Craft').click();
    expect(await calls()).toEqual([['open', 'c_craft']]);
  });

  it('offers Compare all directions only with two cards or more, and shows nothing on an ordinary reply', async () => {
    await show({ cards: CARDS.slice(1), actions: true });
    await page.getByRole('button', { name: 'Compare all directions' }).click();
    expect(await calls()).toEqual([['branch', 'm_reply', ['dd_craft0000', 'dd_grid00000'], true]]);
    await page.evaluate(`window.__set({ cards: ${JSON.stringify([CARDS[1]])} })`);
    await page.locator('.direction').waitFor();
    expect(await page.locator('.direction').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Compare all directions' }).count()).toBe(0);
    await page.evaluate('window.__set({ cards: undefined })');
    expect(await page.locator('.directions').count()).toBe(0);
    // Shown where the chat can't branch them (another view of the reply): the cards alone.
    await page.evaluate(`window.__set({ cards: ${JSON.stringify(CARDS)}, actions: false })`);
    expect(await page.locator('.direction').count()).toBe(3);
    expect(await page.locator('.direction-branch, .direction-compare').count()).toBe(0);
  });
});
