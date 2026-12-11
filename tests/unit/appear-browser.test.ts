/**
 * Entrances (issue #355) in real headless browsers: the Home page of a site with entrances as an exported site
 * prerenders it (its generated route compiled for the server and rendered), its generated stylesheets, and the
 * generated observer started as the layout starts it. Checks what a visitor sees: everything without JavaScript, in
 * print, with reduced motion and in the editor's Edit mode, and otherwise only what is below the screen waiting, then
 * coming in as it scrolls into view, items of a staggered list one after another, each keeping its own shift.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { makeInstance } from '@engine/install';
import { P, item, prop, tok } from '@catalogue/dsl';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { appearJs } from '@generator/appear';
import { renderRoute } from './fixtures/render-route';
import { routeCss } from './fixtures/route-css';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));

const CARD = {
  layout: 'stack',
  gap: tok('space.md'),
  paddingBlock: tok('space.xl'),
  paddingInline: tok('space.xl'),
  border: tok('border.default'),
  radius: tok('radius.lg')
} as const;

/** A section of cards from a list, as a design of the project's own. */
function featuresDesign(s: ProjectState): ComponentDefinition {
  return projectDesign(s, {
    componentId: 'project.features',
    name: 'Features',
    properties: {
      items: P.list('Cards', 'Card', { title: P.str('Title', 'Card'), description: P.text('Description', '') }, [
        { title: 'Planning', description: 'We help you settle the brief, the budget and the schedule before any work starts.' },
        { title: 'Design', description: 'Drawings and finishes you can see and change before anything is built.' },
        { title: 'Delivery', description: 'We coordinate trusted specialists and keep you informed at every stage of the build.' }
      ])
    },
    parts: { root: { nodeId: 'root', label: 'Features' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Features', styles: { base: { paddingBlock: tok('space.3xl'), paddingInline: tok('space.lg') } } }, [
        b.el(
          'grid',
          'ul',
          {
            name: 'Card grid',
            styles: { base: { layout: 'grid', columns: 1, gap: tok('space.lg') }, tablet: { columns: 2 }, desktop: { columns: 3 } }
          },
          [
            b.repeat('cards', 'items', [
              b.el('card', 'li', { name: 'Card', styles: { base: CARD } }, [
                b.text('card-title', 'h3', item('title'), { name: 'Title', styles: { base: { textStyle: tok('text.h3') } } }),
                b.text('card-text', 'p', item('description'), { name: 'Description' })
              ])
            ])
          ]
        )
      ])
  });
}

/**
 * The business starter with entrances: the hero (on screen at once) lifts, the testimonials scale and the closing
 * banner fades in; the features design lifts each card, staggered, and shifts each card 6px down. Entrances are set
 * on sections built in the editor, and Foundation's are code components, so each of these is a design of the
 * project's own placed where the starter has Foundation's, between the starter's other sections.
 */
function site(): ProjectState {
  let s = createStarterState('business', 'Entrance Studio', false);
  const home = s.pages[s.site.homePageId];
  const o: OwnerRef = { kind: 'page', id: home.id };
  const section = (componentId: string) =>
    home.rootIds
      .map((id) => s.pages[home.id].nodes[id] as InstanceNode)
      .find((n) => s.components[n.definitionId]?.componentId === componentId)!;
  const features = featuresDesign(s);
  const banner = projectDesign(s, {
    componentId: 'project.banner',
    name: 'Banner',
    properties: {
      heading: P.str('Heading', 'Ready to start?'),
      lead: P.text('Text', 'Tell us about your project and we will be in touch within a day.')
    },
    parts: { root: { nodeId: 'root', label: 'Banner' } },
    build: (b) =>
      b.el(
        'root',
        'section',
        {
          name: 'Banner',
          styles: { base: { layout: 'stack', gap: tok('space.md'), paddingBlock: tok('space.3xl'), paddingInline: tok('space.lg') } }
        },
        [b.text('heading', 'h2', prop('heading'), { name: 'Heading' }), b.text('lead', 'p', prop('lead'), { name: 'Text' })]
      )
  });
  // As tall as the screen, as a hero is, so the cards after it start below the screen.
  const heroDesign = projectDesign(s, {
    componentId: 'project.hero',
    name: 'Hero',
    properties: { heading: P.str('Heading', 'Homes built around the way you live') },
    parts: { root: { nodeId: 'root', label: 'Hero' } },
    build: (b) =>
      b.el(
        'root',
        'section',
        { name: 'Hero', styles: { base: { minHeight: '720px', paddingBlock: tok('space.3xl'), paddingInline: tok('space.lg') } } },
        [b.text('heading', 'h1', prop('heading'), { name: 'Heading' })]
      )
  });
  /** Put a placement of the design where the starter placed the theme's section, and return it. */
  const replace = (componentId: string, def: ComponentDefinition): InstanceNode => {
    const old = section(componentId);
    const placed = makeInstance(def, {});
    home.nodes[placed.id] = placed;
    home.rootIds[home.rootIds.indexOf(old.id)] = placed.id;
    delete home.nodes[old.id];
    return placed;
  };
  const hero = replace('hero.split', heroDesign);
  replace('features.grid', features);
  const testimonials = replace('testimonials.grid', banner);
  const closing = replace('cta.banner', banner);
  const design: OwnerRef = { kind: 'component', id: features.id };
  const set = (owner: OwnerRef, nodeId: string, field: 'appear' | 'appearStagger', value: unknown): EditOperation => ({
    type: 'node.setContent',
    owner,
    nodeId,
    field,
    value
  });
  return applyOperations(s, [
    set(o, hero.id, 'appear', 'lift'),
    set(o, testimonials.id, 'appear', 'scale-subtle'),
    set(o, closing.id, 'appear', 'fade'),
    set(design, 'card', 'appear', 'lift'),
    set(design, 'cards', 'appearStagger', true),
    { type: 'node.setStyle', owner: design, nodeId: 'card', scope: 'base', property: 'translateY', value: '6px' }
  ]).state;
}

/**
 * A page of staggered lists that come into view together (#3488): one section holding two lists side by side, then
 * two placements of the features design, each with the cards its placement was given. Nothing else is on the page,
 * so the test puts it below the screen and scrolls it all into view at once.
 */
function listsSite(): ProjectState {
  let s = createStarterState('business', 'Entrance Studio', false);
  const home = s.pages[s.site.homePageId];
  const features = featuresDesign(s);
  const fields = { title: P.str('Title', 'Item') };
  const pair = projectDesign(s, {
    componentId: 'project.pair',
    name: 'Pair',
    properties: {
      left: P.list('Left', 'Item', fields, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]),
      right: P.list('Right', 'Item', fields, [{ title: 'Four' }, { title: 'Five' }, { title: 'Six' }])
    },
    parts: { root: { nodeId: 'root', label: 'Pair' } },
    build: (b) =>
      b.el(
        'root',
        'section',
        { name: 'Pair', styles: { base: { layout: 'grid', columns: 2, gap: tok('space.lg'), paddingBlock: tok('space.xl') } } },
        [
          b.el('left-list', 'ul', { name: 'Left list' }, [
            b.repeat('left-items', 'left', [
              b.el('left-item', 'li', { name: 'Left item' }, [b.text('left-title', 'span', item('title'), { name: 'Title' })])
            ])
          ]),
          b.el('right-list', 'ul', { name: 'Right list' }, [
            b.repeat('right-items', 'right', [
              b.el('right-item', 'li', { name: 'Right item' }, [b.text('right-title', 'span', item('title'), { name: 'Title' })])
            ])
          ])
        ]
      )
  });
  const placed = [makeInstance(pair, {}), makeInstance(features, {}), makeInstance(features, {})];
  home.nodes = Object.fromEntries(placed.map((n) => [n.id, n]));
  home.rootIds = placed.map((n) => n.id);
  const set = (owner: OwnerRef, nodeId: string, field: 'appear' | 'appearStagger', value: unknown): EditOperation => ({
    type: 'node.setContent',
    owner,
    nodeId,
    field,
    value
  });
  const pairs: OwnerRef = { kind: 'component', id: pair.id };
  const cards: OwnerRef = { kind: 'component', id: features.id };
  return applyOperations(s, [
    set(pairs, 'left-item', 'appear', 'fade'),
    set(pairs, 'left-items', 'appearStagger', true),
    set(pairs, 'right-item', 'appear', 'fade'),
    set(pairs, 'right-items', 'appearStagger', true),
    set(cards, 'card', 'appear', 'lift'),
    set(cards, 'cards', 'appearStagger', true)
  ]).state;
}

let body = '';
let listsBody = '';
let inheritedBody = '';
let css = '';
let listsCss = '';
let inheritedCss = '';

/**
 * The business starter with the site's motion style only (#3497): no section or design chooses an entrance, so each
 * of Home's sections (Foundation's code, which places the entrance its placement gives it) fades in as the site says,
 * at its brisk speed.
 */
function inheritedSite(): ProjectState {
  const s = createStarterState('business', 'Entrance Studio', false);
  return applyOperations(s, [{ type: 'token.setMotion', motion: { entrance: 'fade', speed: 'brisk' } }]).state;
}

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join('\n');
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]));
  const lists = listsSite();
  const listFiles = generateProject(lists);
  listsCss = [
    ...['tokens', 'theme', 'components', 'site'].map((n) => listFiles.get(`${STYLES_DIR}/${n}.css`) ?? ''),
    routeCss(listFiles)
  ].join('\n');
  listsBody = await renderRoute(listFiles, pageFile(lists.pages[lists.site.homePageId]));
  const inherited = inheritedSite();
  const inheritedFiles = generateProject(inherited);
  inheritedCss = [
    ...['tokens', 'theme', 'components', 'site'].map((n) => inheritedFiles.get(`${STYLES_DIR}/${n}.css`) ?? ''),
    routeCss(inheritedFiles)
  ].join('\n');
  inheritedBody = await renderRoute(inheritedFiles, pageFile(inherited.pages[inherited.site.homePageId]));
}, 60_000);

describe('a theme section’s entrance, prerendered (#1790)', () => {
  it('lands on the section’s root, and nowhere while it has none', async () => {
    let s = createStarterState('business', 'Entrance Studio', false);
    const home = s.pages[s.site.homePageId];
    const stats = home.rootIds.find((id) => s.components[(home.nodes[id] as InstanceNode).definitionId]?.componentId === 'stats.row')!;
    const route = pageFile(home);
    expect(await renderRoute(generateProject(s), route)).not.toContain('data-appear');
    s = applyOperations(s, [
      { type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: stats, field: 'appear', value: 'lift' }
    ]).state;
    const html = await renderRoute(generateProject(s), route);
    expect(html.match(/<section\b[^>]*>/g)!.filter((tag) => tag.includes('data-appear'))).toEqual([
      expect.stringMatching(/^<section [^>]*class="[^"]*\bstats\b[^"]*"[^>]*data-appear="lift"/)
    ]);
    expect(html).not.toContain('data-appear-stagger');
  }, 60_000);
});

if (!ENGINES.length) describe.skip('entrances in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

/*
 * What runs in the page is written as source, as in motion-browser.test.ts: these tests compile without the DOM's types.
 */
type Read = {
  state: string | null;
  step: string | null;
  opacity: string;
  animation: string;
  transform: string;
  translate: string;
  top: number;
};
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
/** The entrance state, opacity, animation and shifts of the element a selector finds. */
const READ = (sel: string) =>
  `(() => { const el = ${q(sel)}; const cs = getComputedStyle(el); return { state: el.getAttribute('data-appear-state'), step: el.getAttribute('data-appear-step'), opacity: cs.opacity, animation: cs.animationName, transform: cs.transform, translate: cs.translate, top: el.getBoundingClientRect().top }; })()`;
const stateOf = (sel: string) => `${q(sel)}.getAttribute('data-appear-state')`;
const ARMED = `document.querySelectorAll('[data-appear-state]').length`;
const HERO = '[data-appear="lift"]:not([data-appear-stagger])';
const BANNER = '[data-appear="fade"]';
const CARDS = '[data-appear-stagger]';

describe.each(ENGINES)('entrances in %s', { timeout: 20_000 }, (name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** The page with the observer started as the generated layout starts it, or without it (`script: false`). */
  async function open(
    options: BrowserContextOptions & {
      instrument?: boolean;
      before?: string;
      extraCss?: string;
      script?: boolean;
      html?: string;
      styles?: string;
    } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { instrument, before = '', extraCss = '', script: run = true, html = body, styles = css, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run
      ? `<script type="module">${before}\n${appearJs(instrument)}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>`
      : '';
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>${styles}\n${extraCss}</style></head><body><main id="main">${html}</main>${script}</body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, sel: string) => page.evaluate<Read>(READ(sel));
  const armed = (page: Page) => page.evaluate<number>(ARMED);

  it('renders the presets on the sections and cards they belong to', () => {
    expect(body).toMatch(/<section [^>]*data-appear="lift"/);
    expect(body).toMatch(/data-appear="scale-subtle"/);
    expect(body).toMatch(/data-appear="fade"/);
    expect(body.match(/data-appear="lift" data-appear-stagger="[^"]+"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(body).not.toContain('data-appear-state');
  });

  it('shows everything without JavaScript', async () => {
    // WebKit cannot open a page with JavaScript turned off here; leaving the observer out is the same page to it.
    const { page, close } = await open({ script: false, ...(name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      for (const sel of [HERO, BANNER, CARDS])
        expect(await read(page, sel)).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('leaves what is on screen alone and brings the rest in as it scrolls into view', async () => {
    const { page, close } = await open();
    try {
      expect(await read(page, HERO)).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      const waiting = await read(page, BANNER);
      expect(waiting.top).toBeGreaterThan(720);
      expect(waiting).toMatchObject({ state: 'waiting', opacity: '0' });
      await page.evaluate(`${q(BANNER)}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`${stateOf(BANNER)} === 'running'`);
      // Once in, nothing of the entrance is left behind.
      await page.waitForFunction(`${stateOf(BANNER)} === null`, undefined, { timeout: 5_000 });
      expect(await read(page, BANNER)).toMatchObject({ state: null, opacity: '1', animation: 'none', transform: 'none' });
    } finally {
      await close();
    }
  });

  it('starts list items that enter together one after another, each keeping its own shift', async () => {
    // Slowed down, so every card is caught while it comes in.
    const { page, close } = await open({ extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }' });
    try {
      const count = await page.evaluate<number>(`document.querySelectorAll(${JSON.stringify(CARDS)}).length`);
      const cards = Array.from({ length: count }, (_, i) => `${CARDS}:nth-child(${i + 1} of ${CARDS})`);
      expect((await read(page, cards[0])).state).toBe('waiting');
      await page.evaluate(`${q(CARDS)}.parentElement.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(
        `[...document.querySelectorAll(${JSON.stringify(CARDS)})].every((el) => el.getAttribute('data-appear-state') === 'running')`
      );
      const now = await Promise.all(cards.map((c) => read(page, c)));
      expect(now.map((c) => c.step)).toEqual(now.map((_, i) => (i ? String(Math.min(i, 4)) : null)));
      // The first is on its way up; the others wait out their delay at the start, unseen.
      expect(now[0].transform).not.toBe('none');
      expect(now.slice(1).every((c) => parseFloat(c.opacity) < 0.1)).toBe(true);
      // The lift moves `transform`; the card's own shift stays as designed throughout.
      expect(now.every((c) => c.translate === '0px 6px')).toBe(true);
      // Past every delay, each card is still on its way in, none cut short.
      await page.waitForTimeout(600);
      const later = await Promise.all(cards.map((c) => read(page, c)));
      expect(later.map((c) => c.state)).toEqual(cards.map(() => 'running'));
      expect(later.every((c) => c.transform !== 'none' && parseFloat(c.opacity) < 1)).toBe(true);
    } finally {
      await close();
    }
  });

  it('counts each staggered list’s steps on its own when several come into view together (#3488)', async () => {
    // Two lists in one section and two placements of one design, all below the screen, then all in view at once.
    const { page, close } = await open({
      html: `<div style="height: 1600px"></div>${listsBody}`,
      styles: listsCss,
      viewport: { width: 1280, height: 1400 },
      extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }'
    });
    try {
      const STEPS = `[...document.querySelectorAll('ul')].filter((ul) => ul.querySelector('[data-appear-stagger]')).map((ul) => [...ul.querySelectorAll('[data-appear-stagger]')].map((el) => [el.getAttribute('data-appear-state'), el.getAttribute('data-appear-step')]))`;
      const before = await page.evaluate<Array<Array<[string | null, string | null]>>>(STEPS);
      expect(before).toHaveLength(4);
      expect(before.flat().every(([state]) => state === 'waiting')).toBe(true);
      await page.evaluate(`window.scrollTo({ top: 1600, behavior: 'instant' })`);
      await page.waitForFunction(
        `[...document.querySelectorAll('[data-appear-stagger]')].every((el) => el.getAttribute('data-appear-state') === 'running')`
      );
      const lists = await page.evaluate<Array<Array<[string | null, string | null]>>>(STEPS);
      // Each list's first item starts at once, and the rest follow it, whatever the other lists do.
      expect(lists.map((l) => l.map(([, step]) => step))).toEqual(lists.map(() => [null, '1', '2']));
    } finally {
      await close();
    }
  });

  it('ranks items by their own list within one callback, and afresh in each callback (#3488)', async () => {
    // The observer is driven by hand, so which items enter together is certain. Each key is its list, a space, then its item.
    const keys = [
      ['a1', 's1.cards one'],
      ['a2', 's1.cards two'],
      // The second placement of the same design, with the same items in the other order.
      ['b1', 's2.cards two'],
      ['b2', 's2.cards one'],
      // An item of two elements, and an item whose ID holds a space.
      ['c1', 's3.tags red'],
      ['c2', 's3.tags red'],
      ['c3', 's3.tags blue sky'],
      ['c4', 's3.tags green'],
      // Later items that enter together start with the last of them.
      ...[1, 2, 3, 4, 5, 6].map((n) => [`d${n}`, `s4.rows ${n}`]),
      // A key with no item is a list of its own.
      ['e1', 's5'],
      ['f1', 's6.later one'],
      ['f2', 's6.later two']
    ];
    const html = `<div style="height: 2000px"></div>${keys.map(([id, key]) => `<div id="${id}" data-appear="fade" data-appear-stagger="${key}">${id}</div>`).join('')}`;
    const fake = `window.__io = []; window.IntersectionObserver = class { constructor(cb) { this.cb = cb; window.__io.push(this); } observe() {} unobserve() {} disconnect() {} };`;
    const { page, close } = await open({ html, styles: '', before: fake });
    try {
      const enter = (ids: string[]) =>
        page.evaluate(
          `window.__io[0].cb(${JSON.stringify(ids)}.map((id) => ({ isIntersecting: true, target: document.getElementById(id) })))`
        );
      const steps = (ids: string[]) =>
        page.evaluate<Array<string | null>>(
          `${JSON.stringify(ids)}.map((id) => document.getElementById(id).getAttribute('data-appear-step'))`
        );
      const together = keys.map(([id]) => id).filter((id) => !id.startsWith('f'));
      await enter(together);
      expect(await steps(together)).toEqual([null, '1', null, '1', null, null, '1', '2', null, '1', '2', '3', '4', '4', null]);
      // Items of one list that enter in separate callbacks each start at once.
      await enter(['f1']);
      await enter(['f2']);
      expect(await steps(['f1', 'f2'])).toEqual([null, null]);
    } finally {
      await close();
    }
  });

  it('prints everything, even what is still waiting', async () => {
    const { page, close } = await open();
    try {
      expect(await read(page, BANNER)).toMatchObject({ state: 'waiting', opacity: '0' });
      await page.emulateMedia({ media: 'print' });
      expect(await read(page, BANNER)).toMatchObject({ opacity: '1', animation: 'none' });
      expect(await read(page, CARDS)).toMatchObject({ opacity: '1', animation: 'none', transform: 'none' });
      await page.emulateMedia({ media: 'screen' });
      expect(await read(page, BANNER)).toMatchObject({ state: 'waiting', opacity: '0' });
    } finally {
      await close();
    }
  });

  it('arms nothing for a visitor who asks for reduced motion, and lets go when they ask mid-visit', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      expect(await armed(reduced.page)).toBe(0);
      for (const sel of [BANNER, CARDS]) expect(await read(reduced.page, sel)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await reduced.close();
    }
    const { page, close } = await open();
    try {
      expect((await read(page, BANNER)).state).toBe('waiting');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction(`${ARMED} === 0`);
      expect(await read(page, BANNER)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('arms content that arrives later, and lets everything go when stopped', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(`(() => {
        const late = document.createElement('div');
        late.id = 'late';
        late.setAttribute('data-appear', 'fade');
        late.textContent = 'Late arrival';
        document.querySelector('main').append(late);
      })()`);
      await page.waitForFunction(`${stateOf('#late')} === 'waiting'`);
      // A preset taken away lets go at once; given back, it counts afresh.
      await page.evaluate(`${q('#late')}.removeAttribute('data-appear')`);
      await page.waitForFunction(`${stateOf('#late')} === null`);
      await page.evaluate(`${q('#late')}.setAttribute('data-appear', 'lift')`);
      await page.waitForFunction(`${stateOf('#late')} === 'waiting'`);
      // Stopping lets go of everything, even an element taken out of the page in the same moment.
      const reinserted = await page.evaluate(`(() => {
        const el = ${q('#late')};
        el.remove();
        window.__stop();
        document.querySelector('main').append(el);
        return el.getAttribute('data-appear-state');
      })()`);
      expect(reinserted).toBe(null);
      expect(await armed(page)).toBe(0);
      expect(await read(page, BANNER)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('measures a page a visitor moves to where it starts, not where the last one was scrolled to', async () => {
    const { page, close } = await open();
    try {
      // As a client-side navigation does: the new page's content arrives while the old scroll position holds, and
      // the page goes back to its top only after that, gliding there (the theme scrolls smoothly).
      await page.evaluate(`window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })`);
      await page.waitForFunction('window.scrollY > 720');
      await page.evaluate(`(() => {
        document.querySelector('main').innerHTML = '<div style="height: 1400px"></div><div id="next" data-appear="fade" style="height: 200px">Next page</div><div style="height: 200px"></div>';
        queueMicrotask(() => window.scrollTo(0, 0));
      })()`);
      await page.waitForFunction(`${stateOf('#next')} === 'waiting'`);
      expect((await read(page, '#next')).top).toBeGreaterThan(720);
    } finally {
      await close();
    }
  });

  it('shows an element at once, and for good, when keyboard focus moves inside it', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(`(() => {
        const box = document.createElement('div');
        box.id = 'focusable';
        box.setAttribute('data-appear', 'lift');
        box.innerHTML = '<a href="#x">A link</a>';
        document.querySelector('main').append(box);
      })()`);
      await page.waitForFunction(`${stateOf('#focusable')} === 'waiting'`);
      await page.focus('#focusable a');
      await page.waitForFunction(`${stateOf('#focusable')} === null`);
      expect(await read(page, '#focusable')).toMatchObject({ opacity: '1', animation: 'none' });
      // Leaving it plays nothing afterwards.
      await page.evaluate(`document.activeElement.blur()`);
      await page.waitForTimeout(50);
      expect(await read(page, '#focusable')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('plays the site’s entrance on a section that leaves it to the site, at the site’s speed (#3497)', async () => {
    // Every section of Home takes the site's fade, and its rules play it briskly.
    expect(inheritedBody.match(/<section\b[^>]*data-appear="fade"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(inheritedBody).not.toMatch(/data-appear="(?!fade")/);
    expect(inheritedCss).toContain(':root { --so-appear-duration: 400ms; --so-appear-step: 60ms; }');
    // The last section's own fade, read as it starts and as it ends: other sections may come in on the way down.
    // Listened for before the observer starts, so each is heard before the observer lets go of the section.
    const before = `{ const all = document.querySelectorAll('[data-appear]'); all[0].id = 'first'; all[all.length - 1].id = 'inherited'; }
      window.__fade = { start: null, end: null, cancelled: false };
      const mine = (e) => e.target.id === 'inherited' && e.animationName === 'so-appear-fade';
      document.addEventListener('animationstart', (e) => { if (mine(e)) window.__fade.start = getComputedStyle(e.target).animationDuration; }, true);
      document.addEventListener('animationend', (e) => { if (mine(e)) window.__fade.end = e.elapsedTime; }, true);
      document.addEventListener('animationcancel', (e) => { if (mine(e)) window.__fade.cancelled = true; }, true);`;
    const { page, close } = await open({ html: inheritedBody, styles: inheritedCss, before });
    try {
      // The first section is on screen from the start, and stays as it is; the last waits below the screen.
      expect(await read(page, '#first')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      const waiting = await read(page, '#inherited');
      expect(waiting.top).toBeGreaterThan(720);
      expect(waiting).toMatchObject({ state: 'waiting', opacity: '0' });
      await page.evaluate(`${q('#inherited')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction('window.__fade.end !== null || window.__fade.cancelled', undefined, { timeout: 5_000 });
      const fade = await page.evaluate<{ start: string | null; end: number | null; cancelled: boolean }>('window.__fade');
      // It played whole, at the brisk speed.
      expect(fade).toMatchObject({ start: '0.4s', cancelled: false });
      expect(fade.end).toBeCloseTo(0.4, 2);
      await page.waitForFunction(`${stateOf('#inherited')} === null`);
      expect(await read(page, '#inherited')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('hides nothing in a browser without IntersectionObserver', async () => {
    const { page, close } = await open({ before: 'delete window.IntersectionObserver;' });
    try {
      expect(await armed(page)).toBe(0);
      expect(await read(page, BANNER)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('in the editor, arms nothing until Preview, and shows everything again in Edit', async () => {
    const { page, close } = await open({ instrument: true });
    try {
      // Before the editor's bridge runs, and once it starts in Edit.
      expect(await armed(page)).toBe(0);
      await page.evaluate(`window.__siteoriginBridge = true; document.documentElement.setAttribute('data-so-editing', '')`);
      expect(await armed(page)).toBe(0);
      // Preview.
      await page.evaluate(`document.documentElement.removeAttribute('data-so-editing')`);
      await page.waitForFunction(`${stateOf(BANNER)} === 'waiting'`);
      expect((await read(page, HERO)).state).toBe(null);
      // Back to Edit.
      await page.evaluate(`document.documentElement.setAttribute('data-so-editing', '')`);
      await page.waitForFunction(`${ARMED} === 0`);
      expect(await read(page, BANNER)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });
});
