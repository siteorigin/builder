/**
 * The HTML Foundation sections actually render, as an exported site prerenders it: each generated component is
 * compiled for the server, bundled with Svelte's server runtime and rendered with the properties an author set.
 * Foundation's sections are the Svelte code of its release, built and styled in the theme's own repository: what is
 * checked here is what a placement renders for visitors (its elements, names, headings and links), not the theme's
 * styles or the text of its source.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { STYLES_DIR, generateProject, nestedOverrideClass, pageFile, resolveInstanceProps } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { applyOperations } from '@pipeline/apply';
import { getTheme } from '@catalogue/index';
import { checkSvelteSource } from '../../src/main/codecheck';
import { menuSection } from '@generator/menu-section';
import { scheduleSection } from '@generator/schedule-section';
import { TABLE_SVELTE } from '@generator/table';
import { addEntryList, addPosts } from './fixtures/entry-list-design';
import { entryRoute } from '@shared/collections';
import { ARCHIVE_LAYOUTS, ARCHIVE_LAYOUT_OPTIONS } from '@shared/archive-presets';

const COMPONENTS = [
  'stats.row',
  'shell.footer',
  'shell.header',
  'team.grid',
  'testimonials.grid',
  'logos.strip',
  'features.grid',
  'media.gallery',
  'pricing.plans',
  'faq.list',
  'pricing.menu',
  'content.schedule',
  'contact.details',
  'hero.centered',
  'hero.split',
  'hero.screenshot',
  'intro.page',
  'content.media',
  'cta.banner',
  'content.pages',
  'data.table',
  'media.video',
  'media.audio',
  'media.carousel',
  'tabs.showcase',
  'pricing.toggle',
  'block.feature',
  'block.stat',
  'block.testimonial',
  'block.callout',
  'block.signup',
  'block.video',
  'block.map',
  'block.embed',
  'block.audio',
  'contact.form',
  'site.search',
  'blog.posts',
  'blog.featured'
] as const;
type ComponentId = (typeof COMPONENTS)[number];

interface Rendered {
  render: (component: unknown, options: { props: Record<string, unknown> }) => { body: string };
  components: Record<string, unknown>;
}

const GEN = '\0gen:';

/** Every listed component, generated into one project and bundled for the server. */
async function bundleComponents(): Promise<{
  module: Rendered;
  files: Map<string, string>;
  defs: Record<string, ComponentDefinition>;
  state: ProjectState;
  dir: string;
}> {
  const s = createStarterState('business', 'Test Studio', false);
  const home = s.pages[s.site.homePageId];
  const defs: Record<string, ComponentDefinition> = {};
  for (const componentId of COMPONENTS) {
    const existing = Object.values(s.components).find((d) => d.componentId === componentId);
    const def = existing ?? s.components[installComponent(s, componentId)];
    defs[componentId] = def;
    if (!existing) {
      const node = makeInstance(def, {});
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
    }
  }
  const files = generateProject(s);
  const entry = [
    "export { render } from 'svelte/server';",
    ...COMPONENTS.map((id, i) => `import C${i} from ${JSON.stringify(GEN + defFile(defs[id]))};`),
    `export const components = { ${COMPONENTS.map((id, i) => `${JSON.stringify(id)}: C${i}`).join(', ')} };`
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';";
          if (id === '\0$app/state')
            return "export const page = { get route() { return { id: globalThis.soTestRouteId ?? '/' }; }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The components did not bundle');
  const dir = mkdtempSync(join(tmpdir(), 'so-foundation-html-'));
  const file = join(dir, 'components.mjs');
  writeFileSync(file, chunk.code);
  return { module: (await import(pathToFileURL(file).href)) as Rendered, files, defs, state: s, dir };
}

/**
 * A page of a project as the exported site prerenders it: its generated route, with every generated file it imports,
 * compiled for the server and rendered. Returns the page's body HTML without hydration comments.
 */
async function renderRoute(state: ProjectState, pageId: string): Promise<string> {
  const files = generateProject(state);
  const route = pageFile(state.pages[pageId]);
  const entry = `export { render } from 'svelte/server';\nexport { default as Page } from ${JSON.stringify(GEN + route)};`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-route',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';";
          if (id === '\0$app/state')
            return "export const page = { get route() { return { id: globalThis.soTestRouteId ?? '/' }; }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The route did not bundle');
  const dir = mkdtempSync(join(tmpdir(), 'so-route-html-'));
  try {
    const file = join(dir, 'route.mjs');
    writeFileSync(file, chunk.code);
    const mod = (await import(pathToFileURL(file).href)) as { render: Rendered['render']; Page: unknown };
    return mod.render(mod.Page, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let bundle: Awaited<ReturnType<typeof bundleComponents>>;

beforeAll(async () => {
  bundle = await bundleComponents();
}, 60_000);

afterAll(() => {
  if (bundle?.dir) rmSync(bundle.dir, { recursive: true, force: true });
});

/** The component's HTML with these properties (the rest keep their defaults), without hydration comments. */
function html(componentId: ComponentId, props: Record<string, unknown> = {}): string {
  const { body } = bundle.module.render(bundle.module.components[componentId], { props });
  return body.replace(/<!--[\s\S]*?-->/g, '');
}

/** The HTML for a placement holding these authored (stored) property values, resolved the way the export resolves them. */
function authoredHtml(componentId: ComponentId, props: Record<string, unknown>): string {
  const def = bundle.defs[componentId];
  const node: InstanceNode = { id: 'n_test', kind: 'instance', definitionId: def.id, props };
  return html(componentId, resolveInstanceProps(def, node, { state: bundle.state }));
}

const tags = (markup: string, tag: string) =>
  [...markup.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
const EMPTY_HEADING = /<h[1-6]\b[^>]*>\s*<\/h[1-6]>/;
/** Matches an element carrying this exact class (not just a class that starts with it). */
const classed = (cls: string) => new RegExp(`class="(?:[^"]*\\s)?${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s[^"]*)?"`);
/** The class the release gives an element of a section, `{block}__{element}` after the section's own class. */
const partClass = (componentId: ComponentId, element: string) =>
  `${/^<[a-z]+\b[^>]*class="([^" ]+)/.exec(html(componentId).trim())![1]}__${element}`;

describe('stats.row', () => {
  it('puts each label (dt) before its figure (dd)', () => {
    const out = html('stats.row', {
      items: [
        { id: 'a', value: '15', label: 'Years in practice' },
        { id: 'b', value: '98%', label: 'Clients who return' }
      ]
    });
    const list = tags(out, 'dl');
    expect(list).toHaveLength(1);
    const groups = [
      ...list[0].matchAll(new RegExp(`<div class="[^"]*${partClass('stats.row', 'figure')}[^"]*">([\\s\\S]*?)<\\/div>`, 'g'))
    ].map((m) => m[1].replace(/\s+/g, '').replace(/<\/?span[^>]*>/g, ''));
    expect(groups).toEqual([
      expect.stringMatching(/^<dt[^>]*>Yearsinpractice<\/dt><dd[^>]*>15<\/dd>$/),
      expect.stringMatching(/^<dt[^>]*>Clientswhoreturn<\/dt><dd[^>]*>98%<\/dd>$/)
    ]);
  });
});

describe('pricing.menu (#2283)', () => {
  const ROWS = [
    { id: 'a', category: 'Starters', name: 'Soup', price: '$9', description: 'With bread', tags: 'Vegan, GF' },
    { id: 'b', category: 'Mains', name: 'Pie', price: '$18', description: '', tags: '' },
    { id: 'c', category: ' starters ', name: 'Olives', price: '', description: '', tags: '' },
    { id: 'd', category: '', name: 'Gift card', price: '$50', description: '', tags: '' },
    { id: 'e', category: 'mains', name: 'Roast', price: '$22', description: '', tags: '45 min، حلال' },
    { id: 'f', category: 'Desserts', name: ' ', price: '', description: '', tags: ' ،, ' }
  ];
  const text = (s: string) => s.replace(/<[^>]+>/g, '').trim();
  /** Each group as the page shows it: its heading, then its items' names. */
  const groups = (out: string) =>
    out
      .split(/<div class="menu__group\b[^>]*>/)
      .slice(1)
      .map((g) => ({
        label: text(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(g)?.[1] ?? ''),
        names: [...g.matchAll(/<p class="menu__name\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => text(m[1]))
      }));

  it('groups the items by category, those without one first, and shows each category once as it is first spelt', () => {
    const out = authoredHtml('pricing.menu', { heading: 'Menu', items: ROWS });
    expect(groups(out)).toEqual([
      { label: '', names: ['Gift card'] },
      { label: 'Starters', names: ['Soup', 'Olives'] },
      { label: 'Mains', names: ['Pie', 'Roast'] }
    ]);
    expect(out).toContain('>With bread</p>');
    // Each price shows as written, isolated from the text around it.
    expect([...out.matchAll(/<p class="menu__price\b[^>]*><bdi>([^<]*)<\/bdi>/g)].map((m) => m[1])).toEqual(['$50', '$9', '$18', '$22']);
    expect(authoredHtml('pricing.menu', { items: ROWS })).toMatch(/<span class="menu__leader\b[^>]*aria-hidden="true"/);
    // An item without a price shows neither it nor the dots leading to it.
    expect(out.match(/menu__leader/g)).toHaveLength(4);
    expect([...out.matchAll(/<li class="menu__badge\b[^>]*><bdi>([^<]*)<\/bdi><\/li>/g)].map((m) => m[1])).toEqual([
      'Vegan',
      'GF',
      '45 min',
      'حلال'
    ]);
  });

  it('puts the category headings one level below its own', () => {
    for (const [own, category] of [
      ['h1', 'h2'],
      ['h2', 'h3'],
      ['h3', 'h4'],
      ['h4', 'h5'],
      ['h5', 'h6'],
      ['h6', 'h6']
    ])
      expect(authoredHtml('pricing.menu', { headingLevel: own, items: ROWS }), own).toMatch(
        new RegExp(`<${own}[^>]*>[\\s\\S]*<${category}[^>]*>Starters</${category}>`)
      );
  });

  it('is read by the Markdown, search and checks exactly as its code groups it', () => {
    const def = bundle.defs['pricing.menu'];
    const node: InstanceNode = { id: 'n_test', kind: 'instance', definitionId: def.id, props: { items: ROWS } };
    const read = menuSection(def, { items: ROWS }, node);
    expect(read.groups.map((g) => ({ label: g.label, names: g.items.map((i) => i.name) }))).toEqual(
      groups(authoredHtml('pricing.menu', { items: ROWS }))
    );
    expect(read.groups.flatMap((g) => g.items.flatMap((i) => i.badges))).toEqual(['Vegan', 'GF', '45 min', 'حلال']);
    expect(read.groups.flatMap((g) => g.items.map((i) => [i.price, i.description]))).toEqual([
      ['$50', ''],
      ['$9', 'With bread'],
      ['', ''],
      ['$18', ''],
      ['$22', '']
    ]);
    expect(read.categoryLevel).toBe(3);
  });

  it('shows no list for a damaged or missing one', () => {
    for (const items of [null, [], [null, 'x', { id: 'a' }]])
      expect(() => html('pricing.menu', { items }), JSON.stringify(items)).not.toThrow();
    expect(html('pricing.menu', { items: [] })).not.toContain('<ul');
  });
});

describe('content.schedule (#4206)', () => {
  /** An author's order: an undated item between two days, and Saturday again after Sunday. */
  const ROWS = [
    { id: 'a', day: 'Saturday', time: '23:30', title: 'Last set', details: 'Bring a coat', place: 'Garden' },
    { id: 'b', day: 'Sunday', time: '00:15', title: 'Silent disco', details: '', place: '' },
    { id: 'c', day: '', time: 'After the talk', title: 'Questions', details: '', place: 'Bar' },
    { id: 'd', day: ' saturday ', time: '23:45', title: 'Encore', details: '', place: '' },
    { id: 'e', day: 'Saturday', time: '', title: 'Late bus', details: '', place: '' },
    { id: 'f', day: 'Sunday', time: ' ', title: ' ', details: '', place: '' }
  ];
  const text = (s: string) => s.replace(/<[^>]+>/g, '').trim();
  /** Each run as the page shows it: its day's heading, then each item's words in the order they are read. */
  const runs = (out: string) =>
    out
      .split(/<div class="schedule__day\b[^>]*>/)
      .slice(1)
      .map((g) => ({
        label: text(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(g)?.[1] ?? ''),
        items: [...g.matchAll(/<li class="schedule__item\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
          [...m[1].matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((p) => text(p[1]))
        )
      }));

  it('lists the items in the author’s order, a day’s heading over each run of it, each item’s time read before its title', () => {
    const out = authoredHtml('content.schedule', { heading: 'Late programme', items: ROWS });
    expect(runs(out)).toEqual([
      { label: 'Saturday', items: [['23:30', 'Last set', 'Bring a coat', 'Garden']] },
      { label: 'Sunday', items: [['00:15', 'Silent disco']] },
      { label: '', items: [['After the talk', 'Questions', 'Bar']] },
      { label: 'saturday', items: [['23:45', 'Encore'], ['Late bus']] }
    ]);
    // Each list is an ordered list a screen reader announces as one, and each time is isolated from the text around it.
    expect(out.match(/<ol class="schedule__items\b[^>]*role="list"/g)).toHaveLength(4);
    expect([...out.matchAll(/<p class="schedule__time\b[^>]*><bdi>([^<]*)<\/bdi>/g)].map((m) => m[1])).toEqual([
      '23:30',
      '00:15',
      'After the talk',
      '23:45'
    ]);
  });

  it('puts the day headings one level below its own', () => {
    for (const [own, day] of [
      ['h1', 'h2'],
      ['h2', 'h3'],
      ['h5', 'h6'],
      ['h6', 'h6']
    ])
      expect(authoredHtml('content.schedule', { headingLevel: own, items: ROWS }), own).toMatch(
        new RegExp(`<${own}[^>]*>[\\s\\S]*<${day}[^>]*>Saturday</${day}>`)
      );
  });

  it('is read by the Markdown, search and checks exactly as its code lists it', () => {
    const def = bundle.defs['content.schedule'];
    const node: InstanceNode = { id: 'n_test', kind: 'instance', definitionId: def.id, props: { items: ROWS } };
    const read = scheduleSection(def, { items: ROWS }, node);
    expect(
      read.days.map((d) => ({ label: d.label, items: d.items.map((i) => [i.time, i.title, i.details, i.place].filter(Boolean)) }))
    ).toEqual(runs(authoredHtml('content.schedule', { items: ROWS })));
    expect(read.dayLevel).toBe(3);
  });

  it('holds a two-day programme of 80 items, the most its list takes', () => {
    const def = bundle.defs['content.schedule'];
    const list = def.properties.items;
    expect(list).toMatchObject({ type: 'list', max: 80 });
    const items = Array.from({ length: 80 }, (_, i) => ({
      id: `i${i}`,
      day: i < 40 ? 'Saturday' : 'Sunday',
      time: `${i}`,
      title: `Item ${i}`
    }));
    const shown = runs(authoredHtml('content.schedule', { items }));
    expect(shown.map((r) => [r.label, r.items.length])).toEqual([
      ['Saturday', 40],
      ['Sunday', 40]
    ]);
  });

  it('shows no list for a damaged or missing one', () => {
    for (const items of [null, [], [null, 'x', { id: 'a' }]])
      expect(() => html('content.schedule', { items }), JSON.stringify(items)).not.toThrow();
    expect(html('content.schedule', { items: [] })).not.toContain('<ol');
  });
});

describe('the blocks (#664)', () => {
  it('render one card each, with no section around it and no page-width container', () => {
    for (const id of ['block.feature', 'block.stat', 'block.testimonial', 'block.callout', 'block.signup', 'block.video'] as const) {
      const out = authoredHtml(id, {});
      expect(out, id).not.toMatch(/<section\b/);
      // The signup card keeps the form's inner column, at the card's full width.
      if (id !== 'block.signup') expect(out, id).not.toContain('__inner');
    }
  });

  it('feature card: an icon, its title at the heading level chosen, a description and a link only with a label', () => {
    const out = html('block.feature');
    expect(tags(out, 'h3')).toEqual(['Two-hour site visit']);
    expect(out).toMatch(classed(partClass('block.feature', 'icon')));
    expect(out).not.toMatch(classed(partClass('block.feature', 'link')));
    // Somewhere to go is not enough: the link shows only with its label.
    expect(html('block.feature', { linkLabel: '', link: { href: '/services/' } })).not.toMatch(classed(partClass('block.feature', 'link')));
    const linked = html('block.feature', { headingLevel: 'h2', linkLabel: 'Read more', link: { href: '/services/' } });
    expect(tags(linked, 'h2')).toEqual(['Two-hour site visit']);
    expect(linked).toMatch(/<a href="\/services\/"[^>]*>Read more<\/a>/);
  });

  it('stat card: its label (dt) before its figure (dd), and a note only when it has one', () => {
    const out = html('block.stat');
    expect(
      tags(out, 'dl')[0]
        .replace(/\s+/g, '')
        .replace(/<\/?span[^>]*>/g, '')
    ).toMatch(/^<dt[^>]*>Firstmeetingtofinaldrawings<\/dt><dd[^>]*>6–10weeks<\/dd>$/);
    expect(html('block.stat', { footnote: '' })).not.toMatch(classed(partClass('block.stat', 'footnote')));
    expect(html('block.stat', { footnote: 'Since 2015' })).toContain('>Since 2015<');
  });

  it('callout box: its heading, text and button', () => {
    // The button shows only with its label, which the design leaves for the author to write beside its link.
    expect(html('block.callout', { actionLink: { href: '/contact/' } })).not.toMatch(/<a href="\/contact\/"/);
    const out = html('block.callout', { actionLabel: 'Book a call', actionLink: { href: '/contact/' } });
    expect(tags(out, 'h3')).toEqual(['Free first consultation']);
    expect(out).toContain('Tell us about the rooms you have in mind');
    expect(out).toMatch(/<a href="\/contact\/"[^>]*>Book a call<\/a>/);
  });

  it('testimonial card: a figure whose quote comes first and whose caption, last, names the client', () => {
    const out = html('block.testimonial');
    const figure = tags(out, 'figure')[0];
    expect(figure.trim()).toMatch(/^<blockquote\b[\s\S]*<\/figcaption>$/);
    expect(tags(figure, 'blockquote')[0]).toContain('We had a narrow terrace');
    expect(tags(figure, 'figcaption')[0]).toContain('>Amelia Hart<');
  });

  it('signup form: a compact form with one required email field, which cannot send until it is connected', () => {
    const out = authoredHtml('block.signup', {});
    expect(out).toMatch(/^\s*<div class="so-form so-form--tone-default[^"]*"/);
    expect(tags(out, 'h3')).toEqual(['Get our newsletter']);
    expect(out.match(/<input\b(?![^>]*name="_gotcha")[^>]*>/g)).toHaveLength(1);
    expect(out).toMatch(/<input[^>]*type="email"[^>]*name="email"[^>]*required/);
    expect(out).toMatch(/<button class="so-btn so-btn--primary[^"]*" type="submit" disabled[^>]*>\s*<span[^>]*>Sign up<\/span>/);
    expect(authoredHtml('block.signup', { endpoint: 'https://formspree.io/f/mknqwzrb' })).toMatch(
      /<form[^>]*action="https:\/\/formspree\.io\/f\/mknqwzrb"/
    );
  });

  it('compact video: a figure with the player, which loads nothing from the host before Play, and a caption only when set', () => {
    const out = authoredHtml('block.video', { url: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, title: 'Studio tour' });
    expect(out).toMatch(/^\s*<figure class="so-video-block so-video-block--tone-default/);
    expect(tags(out, 'a')[0]).toContain('Studio tour');
    // The watch link is the only address of the host: nothing is loaded from it.
    expect(out).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(out.replace(/ href="https:\/\/www\.youtube\.com\/[^"]*"/, '')).not.toMatch(
      /<iframe|<button|youtube\.com|youtube-nocookie|ytimg/
    );
    expect(out).not.toContain('<figcaption');
    expect(tags(authoredHtml('block.video', { caption: 'Our studio, filmed in spring' }), 'figcaption')).toEqual([
      'Our studio, filmed in spring'
    ]);
  });
});

describe('compact video, map and embed with nothing to load (#4676)', () => {
  it('marks the figure empty, so the page hides it with its caption and tone box, and leaves it unmarked once there is something', () => {
    const empty = /class="[^"]*--empty\b/;
    for (const id of ['block.video', 'block.map', 'block.embed'] as const) expect(authoredHtml(id, { caption: 'Visit us' })).toMatch(empty);
    expect(authoredHtml('block.map', { provider: 'openstreetmap', address: 'Main St' })).toMatch(empty);
    expect(authoredHtml('block.map', { provider: 'openstreetmap', latitude: '51.5', longitude: '-0.1' })).not.toMatch(empty);
    expect(authoredHtml('block.embed', { url: 'https://example.com/widget' })).not.toMatch(empty);
    expect(authoredHtml('block.video', { url: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } })).not.toMatch(empty);
  });
});

describe('the audio player (#1945)', () => {
  const recording = {
    id: 'a_rec',
    name: 'Interview',
    file: 'static/assets/interview-1a2b3c4d.m4a',
    mime: 'audio/mp4',
    bytes: 5729,
    hash: 'h',
    kind: 'audio' as const,
    duration: 1.5,
    originalName: 'Interview.m4a',
    createdAt: ''
  };
  /** As authoredHtml, in a project whose library holds the recording. */
  const played = (componentId: 'media.audio' | 'block.audio', props: Record<string, unknown>) => {
    const def = bundle.defs[componentId];
    const state = { ...bundle.state, assets: { ...bundle.state.assets, assets: { ...bundle.state.assets.assets, a_rec: recording } } };
    return html(componentId, resolveInstanceProps(def, { id: 'n_test', kind: 'instance', definitionId: def.id, props }, { state }));
  };

  it('plays a library recording in the browser’s own player, which loads only its length before Play, named by its title', () => {
    for (const id of ['media.audio', 'block.audio'] as const) {
      const out = played(id, { audio: { assetId: 'a_rec' }, title: 'Oral history: the mill', artist: 'Told by Ada Lee' });
      const player = /<audio\b[^>]*>/.exec(out)?.[0] ?? '';
      expect(player, id).toMatch(/\bcontrols\b/);
      expect(player, id).toContain('preload="metadata"');
      expect(player, id).toContain('src="/assets/interview-1a2b3c4d.m4a"');
      expect(player, id).toContain('aria-label="Oral history: the mill"');
      expect(tags(out, 'figcaption')[0], id).toMatch(/Oral history: the mill[\s\S]*Told by Ada Lee/);
      // No transcript and no download unless asked for.
      expect(out, id).not.toContain('<details');
      expect(out, id).not.toContain('download=');
    }
  });

  it('plays an https:// address as it is, and shows no player, in the site, for nothing to play or an address it cannot', () => {
    expect(played('block.audio', { audio: { url: 'https://cdn.example.org/ep-12.mp3?dl=0' } })).toContain(
      'src="https://cdn.example.org/ep-12.mp3?dl=0"'
    );
    for (const audio of [{ url: '' }, { url: 'http://cdn.example.org/ep.mp3' }, { assetId: 'a_gone' }]) {
      const out = played('media.audio', { audio });
      expect(out, JSON.stringify(audio)).not.toContain('<audio');
      // The note that says where the player goes is the editor's: the site says nothing.
      expect(out, JSON.stringify(audio)).not.toContain('Choose a recording');
    }
  });

  it('opens a transcript under the player, and offers a download of a library recording under its own file name', () => {
    const transcript = [{ type: 'p', spans: [{ text: 'We started at the mill in 1952.' }] }];
    const out = played('media.audio', { audio: { assetId: 'a_rec' }, transcript, showDownload: true, downloadLabel: 'Save the episode' });
    const details = tags(out, 'details')[0];
    expect(details).toMatch(/<summary\b[^>]*>[\s\S]*Transcript[\s\S]*<\/summary>/);
    expect(details).toContain('We started at the mill in 1952.');
    const link = /<a\b[^>]*>[\s\S]*?<\/a>/.exec(out)?.[0] ?? '';
    expect(link).toContain('href="/assets/interview-1a2b3c4d.m4a"');
    expect(link).toContain('download="Interview.m4a"');
    expect(link).toContain('Save the episode');
    // An address on the web has no file name of the site's to save it under: no download link.
    expect(played('media.audio', { audio: { url: 'https://cdn.example.org/ep.mp3' }, showDownload: true })).not.toContain('download=');
  });
});

describe('shell.footer', () => {
  const link = (label: string) => ({ id: label, label, link: { href: `/${label}/` } });
  /**
   * Each rendered group of links: the page links are the footer's navigation, named for screen readers by their heading,
   * and the contact links a group under a heading of their own.
   */
  const groups = (out: string) =>
    [...out.matchAll(/<(nav|div) class="[^"]*footer__group[^"]*"([^>]*)>([\s\S]*?)<\/\1>/g)].map(([, tag, attrs, inner]) => ({
      tag,
      label: attrs.match(/aria-label="([^"]+)"/)?.[1],
      heading: inner.match(/<h2\b[^>]*>([^<]*)<\/h2>/)?.[1],
      links: [...inner.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])
    }));

  it('gives its Links part to every page, contact and legal link, and Current page link to the page being shown (#1492)', () => {
    const social = [{ id: 's1', icon: 'instagram', label: 'Instagram', link: { href: 'https://instagram.com/studio' } }];
    const so_o = { link: 'p-link', linkCurrent: 'p-current', brand: 'p-brand' };
    const route = globalThis as { soTestRouteId?: string };
    const links = {
      links: [link('about'), link('team')],
      contact: [link('email'), link('call')],
      legal: [link('privacy'), link('terms')],
      social,
      so_o
    };
    const labels = ['about', 'team', 'email', 'call', 'privacy', 'terms'];
    try {
      // The page being shown, in each group in turn: its link alone is current.
      for (const shown of ['about', 'call', 'privacy']) {
        route.soTestRouteId = `/${shown}`;
        const anchors = [...html('shell.footer', links).matchAll(/<a\b([^>]*)>([^<]*)</g)].map(([, attrs, text]) => [
          text.trim() || 'icon',
          (attrs.match(/class="([^"]*)"/)?.[1] ?? '')
            .split(/\s+/)
            .filter((c) => c.startsWith('p-'))
            .join(' '),
          attrs.match(/aria-current="([^"]*)"/)?.[1] ?? null
        ]);
        expect(anchors, shown).toEqual([
          ['icon', '', null],
          ...labels.map((l) => (l === shown ? [l, 'p-link p-current', 'page'] : [l, 'p-link', null]))
        ]);
      }
    } finally {
      delete route.soTestRouteId;
    }
  });

  it('renders a link group only while its list has links', () => {
    expect(groups(html('shell.footer', { links: [], contact: [link('email')] }))).toEqual([
      { tag: 'div', label: undefined, heading: 'Contact', links: ['email'] }
    ]);
    expect(groups(html('shell.footer', { links: [link('about')], contact: [] }))).toEqual([
      { tag: 'nav', label: 'Explore', heading: 'Explore', links: ['about'] }
    ]);
    const neither = html('shell.footer', { links: [], contact: [] });
    expect(neither).not.toContain('<nav');
    expect(neither).not.toContain('<h2');
  });

  it('shows each column of links that has some under its own heading, as its own navigation, in column order (#3274)', () => {
    const at = (label: string, column?: string) => ({ ...link(label), ...(column ? { column } : {}) });
    // Stored in any order: each link goes to its column, in list order within it; one with no column is in the first.
    const links = [
      at('policies', '4'),
      at('about', '1'),
      at('ledger', '2'),
      at('home'),
      at('privacy', '4'),
      at('payroll', '2'),
      at('stray', '9')
    ];
    const headings = { linksHeading: 'Company', links2Heading: 'Products', links3Heading: 'Account', links4Heading: 'Policies' };
    const out = html('shell.footer', { links, contact: [link('email')], ...headings });
    expect(groups(out)).toEqual([
      { tag: 'nav', label: 'Company', heading: 'Company', links: ['about', 'home', 'stray'] },
      { tag: 'nav', label: 'Products', heading: 'Products', links: ['ledger', 'payroll'] },
      { tag: 'nav', label: 'Policies', heading: 'Policies', links: ['policies', 'privacy'] },
      { tag: 'div', label: undefined, heading: 'Contact', links: ['email'] }
    ]);
    // The column with no links (Account) shows nothing, not even its heading.
    expect(out).not.toContain('Account');
    expect(tags(out, 'h2')).toHaveLength(4);
    // Every column the links fill: the brand, four of links and the contact details, as one footer of several columns.
    const four = html('shell.footer', { links: ['1', '2', '3', '4'].map((c) => at(`l${c}`, c)), contact: [link('email')], ...headings });
    expect(groups(four).map((g) => [g.tag, g.label, g.links])).toEqual([
      ['nav', 'Company', ['l1']],
      ['nav', 'Products', ['l2']],
      ['nav', 'Account', ['l3']],
      ['nav', 'Policies', ['l4']],
      ['div', undefined, ['email']]
    ]);
    expect(four).toMatch(/class="[^"]*\bfooter--columns footer--groups-5\b/);
    // Two columns alone take two tracks on a tablet, four groups four.
    expect(html('shell.footer', { links: [at('a', '1'), at('b', '3')], contact: [] })).toMatch(/\bfooter--groups-2\b/);
    expect(html('shell.footer', { links: [at('a', '1'), at('b', '2'), at('c', '3')], contact: [link('email')] })).toMatch(
      /\bfooter--groups-4\b/
    );
    // The page being shown is marked in whichever column holds its link.
    const route = globalThis as { soTestRouteId?: string };
    try {
      route.soTestRouteId = '/privacy';
      expect(html('shell.footer', { links, contact: [] })).toMatch(/<a\b[^>]*aria-current="page"[^>]*>privacy</);
    } finally {
      delete route.soTestRouteId;
    }
    // One column stays the compact footer it always was.
    expect(html('shell.footer', { links: [at('about'), at('team', '1')], contact: [link('email')], ...headings })).not.toContain(
      'footer--columns'
    );
  });

  it('names a column of links without a heading by its number, apart from the others (#3274)', () => {
    const at = (label: string, column: string) => ({ ...link(label), column });
    const found = groups(
      html('shell.footer', {
        links: [at('about', '1'), at('ledger', '2'), at('help', '3')],
        contact: [],
        linksHeading: '',
        links2Heading: ' '
      })
    );
    expect(found.map((g) => [g.label, g.heading])).toEqual([
      ['Explore', undefined],
      ['Links, column 2', undefined],
      ['Links, column 3', undefined]
    ]);
    expect(groups(html('shell.footer', { links: [at('help', '4')], contact: [] }))[0].label).toBe('Links, column 4');
  });

  it('marks each column’s heading as its own property, so the editor can type into it and Make unique keeps the code valid (#3274)', async () => {
    const def = bundle.defs['shell.footer'];
    const problems = await checkSvelteSource(def.source!, { contract: { parts: def.parts, properties: def.properties } });
    expect(problems.filter((p) => p.severity === 'error').map((p) => p.message)).toEqual([]);
  });

  it('shows every link in one row, in list order, as one navigation in its one-row layout (#3274)', () => {
    const at = (label: string, column: string) => ({ ...link(label), column });
    const out = html('shell.footer', {
      links: [at('policies', '4'), at('about', '1'), at('ledger', '2')],
      contact: [],
      linksHeading: 'Company',
      links2Heading: 'Products',
      links4Heading: 'Policies',
      variant_layout: 'minimal'
    });
    expect(groups(out)).toEqual([{ tag: 'nav', label: 'Company', heading: 'Company', links: ['policies', 'about', 'ledger'] }]);
    expect(out).not.toContain('footer--columns');
  });

  it('shows the year it is built in, from its own default copyright line (#828)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2031, 5, 1));
      expect(html('shell.footer', { links: [], contact: [] })).toContain('© 2031 Studio. All rights reserved.');
      vi.setSystemTime(new Date(2032, 0, 1));
      expect(html('shell.footer', { links: [], contact: [] })).toContain('© 2032 Studio. All rights reserved.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names its navigation by the links’ heading and heads the contact links by theirs, when both have links', () => {
    const out = html('shell.footer', { links: [link('about')], contact: [link('email')], linksHeading: 'Pages' });
    expect(groups(out)).toEqual([
      { tag: 'nav', label: 'Pages', heading: 'Pages', links: ['about'] },
      { tag: 'div', label: undefined, heading: 'Contact', links: ['email'] }
    ]);
    // One navigation: the contact links are not another one.
    expect(out.match(/<nav\b/g)).toHaveLength(1);
  });

  it.each([
    ['linksHeading', 0, 'Explore'],
    ['contactHeading', 1, undefined]
  ] as const)('keeps a group whose %s is cleared or blank, with no empty heading', (prop, index, label) => {
    for (const cleared of ['', '   ']) {
      const out = html('shell.footer', { links: [link('about')], contact: [link('email')], [prop]: cleared });
      const found = groups(out);
      expect(found).toHaveLength(2);
      // The navigation is still named, by the heading's default.
      expect(found[index]).toMatchObject({ label, heading: undefined, links: [index ? 'email' : 'about'] });
      expect(found[1 - index].heading).toBe(index ? 'Explore' : 'Contact');
      expect(out).not.toMatch(EMPTY_HEADING);
      expect(tags(out, 'h2')).toHaveLength(1);
    }
    expect(groups(html('shell.footer', { links: [link('about')], linksHeading: '' }))[0].label).toBe('Explore');
  });
});

describe('optional headings', () => {
  const sections: Array<[ComponentId, string]> = [
    ['features.grid', 'h2'],
    ['team.grid', 'h2'],
    ['testimonials.grid', 'h2'],
    ['media.gallery', 'h2'],
    ['pricing.plans', 'h2'],
    ['pricing.toggle', 'h2'],
    ['tabs.showcase', 'h2'],
    ['faq.list', 'h2'],
    ['contact.details', 'h2'],
    ['hero.centered', 'h1'],
    ['hero.split', 'h1'],
    ['intro.page', 'h1'],
    ['content.media', 'h2'],
    ['cta.banner', 'h2'],
    ['data.table', 'h2'],
    ['media.video', 'h2']
  ];
  /** Sections whose heading level is their placement's choice: the ones above, and the forms and search (#1898). */
  const levelled: Array<[ComponentId, string]> = [...sections, ['contact.form', 'h2'], ['site.search', 'h2'], ['block.signup', 'h3']];

  it.each(sections)('%s renders its heading when set and no empty heading when cleared', (componentId, tag) => {
    const text = `Heading of ${componentId}`;
    expect(tags(html(componentId, { heading: text }), tag)).toEqual([text]);
    for (const cleared of ['', '  ']) {
      const out = html(componentId, { heading: cleared });
      expect(out).not.toMatch(EMPTY_HEADING);
      expect(out).not.toMatch(new RegExp(`<${tag}\\b`));
    }
  });

  it.each(levelled)('%s renders the heading level its placement chooses, with the same look', (componentId, tag) => {
    const text = `Heading of ${componentId}`;
    const classOf = (markup: string, level: string) => markup.match(new RegExp(`<${level}\\b[^>]*class="([^"]*)"`))?.[1];
    const usual = html(componentId, { heading: text });
    const other = tag === 'h1' ? 'h2' : 'h4';
    const chosen = html(componentId, { heading: text, headingLevel: other });
    expect(tags(chosen, other)).toEqual([text]);
    expect(chosen).not.toMatch(new RegExp(`<${tag}\\b`));
    expect(classOf(chosen, other)).toBe(classOf(usual, tag));
    expect(classOf(chosen, other)?.split(/\s+/)).toContain(partClass(componentId, 'heading'));
    // A form or search is still named by its heading at the chosen level.
    if (componentId === 'contact.form' || componentId === 'site.search' || componentId === 'block.signup') {
      const named = chosen.match(/aria-labelledby="([^"]*)"/)?.[1];
      expect(named).toBeTruthy();
      expect(chosen.match(new RegExp(`<${other}\\b[^>]*id="([^"]*)"`))?.[1]).toBe(named);
    }
  });

  it.each(levelled.filter(([id]) => ['contact.form', 'site.search', 'data.table', 'media.video', 'block.signup'].includes(id)))(
    '%s falls back to its own level for a value that names no heading',
    (componentId, tag) => {
      const text = `Heading of ${componentId}`;
      expect(tags(html(componentId, { heading: text, headingLevel: 'div' }), tag)).toEqual([text]);
    }
  );
});

describe('heading levels of the forms, search, table and video (#1898)', () => {
  const LEVELS: Array<[string, string]> = [
    ['contact.form', 'h2'],
    ['site.search', 'h2'],
    ['data.table', 'h2'],
    ['media.video', 'h2'],
    ['block.signup', 'h3']
  ];
  for (const pack of ['foundation', 'foundation-alt']) {
    it.each(LEVELS)(
      `${pack}'s %s offers Heading 1 to 6, defaulting to its own level, in code the assistant's check accepts`,
      async (componentId, tag) => {
        const def = getTheme(pack).components.find((c) => c.componentId === componentId)!;
        const schema = def.properties.headingLevel;
        expect(schema).toMatchObject({ type: 'enum', default: tag });
        expect(schema?.type === 'enum' && schema.options.map((o) => o.value)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
        for (const level of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
          expect(def.source).toMatch(new RegExp(`<${level} data-so-text=\\{so_text\\?\\.\\('heading'\\)\\}`));
        // A copy the assistant makes of it is held to the strict check, which refuses a computed tag.
        expect((await checkSvelteSource(def.source!, { strict: true })).filter((p) => /tag is computed/.test(p.message))).toEqual([]);
      }
    );
  }
});

describe('empty wrappers', () => {
  it('media.gallery leaves out its grid while it has no images (issue #60), and keeps it for one', () => {
    const grid = classed(partClass('media.gallery', 'grid'));
    const empty = html('media.gallery', {});
    expect(empty).not.toMatch(grid);
    expect(empty).not.toContain('<ul');
    expect(empty).toContain('>Recent projects<');
    // The same once the author has removed the last image.
    expect(html('media.gallery', { images: [] })).not.toMatch(grid);
    const one = html('media.gallery', { images: [{ id: 'a', image: { assetId: null, alt: '' }, caption: 'Kitchen' }] });
    expect(one).toMatch(grid);
    expect(one).toContain('>Kitchen</figcaption>');
  });

  it.each(['features.grid', 'team.grid', 'media.gallery'] as const)(
    '%s keeps the heading group for any one of its texts and drops it when all are cleared',
    (componentId) => {
      const intro = classed(partClass(componentId, 'intro'));
      const none = { eyebrow: '', heading: '', lead: '' };
      for (const [field, value] of [
        ['eyebrow', 'Eyebrow only'],
        ['heading', 'Heading only'],
        ['lead', 'Lead only']
      ]) {
        const out = html(componentId, { ...none, [field]: value });
        expect(out).toMatch(intro);
        expect(out).toContain(`>${value}<`);
      }
      expect(html(componentId, none)).not.toMatch(intro);
      expect(html(componentId, { ...none, heading: '   ' })).not.toMatch(intro);
    }
  );

  it('contact.details keeps its content column for the heading group or the action alone, and drops it when both are cleared', () => {
    const content = classed(partClass('contact.details', 'content'));
    const intro = classed(partClass('contact.details', 'intro'));
    const none = { eyebrow: '', heading: '', lead: '', actionLabel: '' };
    const actionOnly = html('contact.details', { ...none, actionLabel: 'Email us' });
    expect(actionOnly).toMatch(content);
    expect(actionOnly).not.toMatch(intro);
    expect(actionOnly).toContain('>Email us</a>');
    const leadOnly = html('contact.details', { ...none, lead: 'Write any time' });
    expect(leadOnly).toMatch(content);
    expect(leadOnly).toMatch(intro);
    expect(html('contact.details', none)).not.toMatch(content);
  });

  it.each(['hero.centered', 'hero.split'] as const)('%s drops its content column when every text and action is cleared', (componentId) => {
    const content = classed(partClass(componentId, 'content'));
    // Every text: the centered hero's note under its actions too.
    const none = { eyebrow: '', heading: '', lead: '', note: '', primaryLabel: '', secondaryLabel: '' };
    expect(html(componentId, { ...none, secondaryLabel: 'More' })).toMatch(content);
    expect(html(componentId, { ...none, lead: 'Only a lead' })).toMatch(content);
    expect(html(componentId, none)).not.toMatch(content);
  });
});

describe('empty action rows', () => {
  it.each(['hero.centered', 'hero.split', 'cta.banner'] as const)(
    '%s renders the actions row for either label and leaves it out when both are cleared',
    (componentId) => {
      const actions = classed(partClass(componentId, 'actions'));
      const buttons = (out: string) =>
        [...out.matchAll(/<(?:a|span)\b[^>]*class="[^"]*so-btn[^"]*"[^>]*>([^<]*)<\/(?:a|span)>/g)].map((m) => m[1]);
      // Resolved links, as the export passes them: a button shows only with a destination.
      const to = { href: '/contact/' };
      for (const [primaryLabel, secondaryLabel] of [
        ['Go', ''],
        ['', 'More'],
        ['Go', 'More']
      ]) {
        const out = html(componentId, { primaryLabel, secondaryLabel, primaryLink: to, secondaryLink: to });
        expect(out).toMatch(actions);
        expect(buttons(out)).toEqual([primaryLabel, secondaryLabel].filter(Boolean));
      }
      for (const blank of ['', '  '])
        expect(html(componentId, { primaryLabel: blank, secondaryLabel: '', primaryLink: to, secondaryLink: to })).not.toMatch(actions);
      // A label with nowhere to go leaves no button for visitors.
      expect(buttons(html(componentId, { primaryLabel: 'Go', secondaryLabel: 'More', primaryLink: null, secondaryLink: null }))).toEqual(
        []
      );
      expect(buttons(html(componentId, { primaryLabel: 'Go', secondaryLabel: 'More', primaryLink: to, secondaryLink: null }))).toEqual([
        'Go'
      ]);
    }
  );
});

describe('testimonials.grid', () => {
  it('renders client names in <cite> upright by default', () => {
    expect(tags(authoredHtml('testimonials.grid', {}), 'cite')).toContain('Amelia Hart');
    const theme = bundle.files.get(`${STYLES_DIR}/theme.css`)!;
    expect(theme).toMatch(/(^|[\s,}])cite\s*\{\s*font-style:\s*normal;\s*\}/);
    // A plain element selector, so a node's own fontStyle (a class rule) still wins.
    expect(theme).not.toMatch(/cite[^{]*\{[^}]*!important/);
  });
});

describe('team.grid', () => {
  const member = /<li class="[^"]*team__member[^"]*">([\s\S]*?)<\/li>/g;

  it('leaves out an empty role', () => {
    const out = html('team.grid', { people: [{ id: 'a', name: 'Hannah Wells', role: '', bio: '', portrait: { src: null, alt: '' } }] });
    expect(out).toContain('Hannah Wells');
    expect(out).not.toMatch(/<p\b[^>]*>\s*<\/p>/);
  });

  it('shows only the portraits people have, with no placeholder boxes, and no role an item leaves out', () => {
    bundle.state.assets.assets['as_hannah'] = {
      id: 'as_hannah',
      name: 'Hannah',
      file: 'static/media/hannah.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      width: 400,
      height: 500,
      hash: 'h',
      kind: 'image',
      createdAt: ''
    } as never;
    const out = authoredHtml('team.grid', {
      people: [
        { id: 'a', name: 'Hannah Wells', role: 'Founder', bio: '', portrait: { assetId: 'as_hannah', alt: 'Hannah Wells smiling' } },
        { id: 'b', name: 'Marcus Lee', role: 'Project manager', bio: '', portrait: { assetId: 'as_missing', alt: 'Marcus' } },
        { id: 'c', name: 'Sofia Alvarez', bio: '' }
      ]
    });
    const people = [...out.matchAll(member)].map((m) => m[1].replace(/\s+/g, ' ').trim());
    expect(people).toHaveLength(3);
    expect(out).not.toContain('so-img--placeholder');
    expect(out.match(/<img\b/g)).toHaveLength(1);
    expect(people[0]).toMatch(
      /^<img\b[^>]*src="\/media\/hannah\.jpg"[^>]*alt="Hannah Wells smiling"[^>]*\/?> <h3\b[^>]*><span\b[^>]*>Hannah Wells<\/span><\/h3> <p\b[^>]*>Founder<\/p>$/
    );
    expect(people[1]).toMatch(/^<h3\b[^>]*><span\b[^>]*>Marcus Lee<\/span><\/h3> <p\b[^>]*>Project manager<\/p>$/);
    expect(people[2]).toMatch(/^<h3\b[^>]*><span\b[^>]*>Sofia Alvarez<\/span><\/h3>$/);
  });
  it("links a name to the person's profile when they have a link, and leaves it as text when not", () => {
    const out = html('team.grid', {
      people: [
        { id: 'a', name: 'Hannah Wells', role: '', bio: '', link: { href: 'https://example.com/hannah' } },
        { id: 'b', name: 'Marcus Lee', role: '', bio: '', link: { href: 'mailto:marcus@example.com' } },
        { id: 'c', name: 'Sofia Alvarez', role: '', bio: '', link: { href: '' } }
      ]
    });
    const [hannah, marcus, sofia] = [...out.matchAll(member)].map((m) => m[1]);
    expect(hannah).toMatch(/<h3\b[^>]*>\s*<a\b[^>]*href="https:\/\/example\.com\/hannah"[^>]*>Hannah Wells<\/a>\s*<\/h3>/);
    expect(marcus).toMatch(/<a\b[^>]*href="mailto:marcus@example\.com"[^>]*>Marcus Lee<\/a>/);
    expect(sofia).not.toContain('<a');
  });
});

describe('features.grid (#3284)', () => {
  const cards = (out: string) => [...out.matchAll(/<li class="[^"]*features__card[^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  const mark = (card: string) => /<div class="features__mark[^"]*">([\s\S]*?)<\/div>/.exec(card)![1].trim();
  const card = (id: string, image?: unknown) => ({
    id,
    icon: 'compass',
    title: `Card ${id}`,
    description: 'Text.',
    linkLabel: '',
    link: { type: 'none', target: '' },
    ...(image === undefined ? {} : { image })
  });

  it('shows a card’s own picture in its colours where the icon was: one of a photo’s shape across the card, any other as a mark', () => {
    const asset = (id: string, file: string, mime: string, width: number, height: number) =>
      (bundle.state.assets.assets[id] = {
        id,
        name: id,
        file,
        mime,
        bytes: 1,
        width,
        height,
        hash: id,
        kind: 'image',
        createdAt: ''
      } as never);
    asset('as_app', 'static/media/app.svg', 'image/svg+xml', 64, 64);
    asset('as_shot', 'static/media/shot.jpg', 'image/jpeg', 1600, 900);
    asset('as_tall', 'static/media/tall.png', 'image/png', 300, 400);
    asset('as_almost', 'static/media/almost.png', 'image/png', 1250, 1000);
    asset('as_word', 'static/media/word.svg', 'image/svg+xml', 240, 60);
    asset('as_photo', 'static/media/photo.jpg', 'image/jpeg', 1400, 1000);
    asset('as_banner', 'static/media/banner.jpg', 'image/jpeg', 2400, 1000);
    const out = authoredHtml('features.grid', {
      items: [
        card('a', { assetId: 'as_app', alt: 'Acme Forms' }),
        card('b', { assetId: 'as_shot', alt: 'The dashboard' }),
        card('c', { assetId: 'as_tall', alt: 'A phone' }),
        card('d'),
        card('e', { assetId: 'as_almost', alt: 'Almost square' }),
        card('f', { assetId: 'as_word', alt: 'Acme wordmark' }),
        card('g', { assetId: 'as_photo', alt: 'A photo' }),
        card('h', { assetId: 'as_banner', alt: 'A banner' })
      ]
    });
    const [app, shot, tall, plain, almost, word, photo, banner] = cards(out).map(mark);
    const picture = (file: string, alt: string) =>
      new RegExp(`^<img\\b[^>]*src="/media/${file.replace('.', '\\.')}"[^>]*alt="${alt}"[^>]*/?>$`);
    expect(app).toMatch(picture('app.svg', 'Acme Forms'));
    expect(shot).toMatch(picture('shot.jpg', 'The dashboard'));
    expect(tall).toMatch(picture('tall.png', 'A phone'));
    expect(almost).toMatch(picture('almost.png', 'Almost square'));
    expect(word).toMatch(picture('word.svg', 'Acme wordmark'));
    // Only the photo's shape runs across the card; a square, a portrait, a nearly square picture and a wordmark are marks.
    for (const m of [shot, photo, banner]) expect(m).toMatch(classed('features__image--wide'));
    for (const m of [app, tall, almost, word]) {
      expect(m).toMatch(classed('features__image'));
      expect(m).not.toMatch(classed('features__image--wide'));
    }
    // No icon beside a picture, and the card without one keeps its icon.
    for (const m of [app, shot, tall, almost, word, photo, banner]) expect(m).not.toContain('<svg');
    expect(plain).toMatch(/^<svg\b[^>]*>[\s\S]*<\/svg>$/);
    expect(plain).toMatch(classed('features__icon'));
  });

  it('keeps the icon, and no picture or placeholder, for a card whose picture is unset or no longer in Assets', () => {
    const icon = mark(cards(authoredHtml('features.grid', { items: [card('a')] }))[0]);
    expect(icon).toMatch(/^<svg\b[^>]*>[\s\S]*<\/svg>$/);
    expect(icon).toMatch(classed('features__icon'));
    const out = authoredHtml('features.grid', {
      items: [card('a', { assetId: null, alt: '' }), card('b', { assetId: 'as_gone', alt: 'Gone' })]
    });
    expect(out).not.toContain('<img');
    expect(out).not.toContain('so-img--placeholder');
    expect(cards(out).map(mark)).toEqual([icon, icon]);
  });

  it('takes a picture of unknown size as a mark', () => {
    const out = html('features.grid', { items: [card('a', { src: '/media/logo.svg', alt: 'Logo' })] });
    const m = mark(cards(out)[0]);
    expect(m).toMatch(classed('features__image'));
    expect(m).not.toMatch(classed('features__image--wide'));
  });
});

describe('logos.strip', () => {
  const logo = (name: string, image: Record<string, unknown> | null) => ({ id: name, name, logo: image ?? { src: null, alt: '' } });
  const items = (out: string) => [...out.matchAll(/<li class="[^"]*logos__item[^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[1].trim());

  it('names every logo: its alt text, else the company name, and a decorative one by hidden text', () => {
    const out = html('logos.strip', {
      logos: [
        logo('Fernhill', { src: '/media/fernhill.png', alt: '' }),
        logo('Copperline', { src: '/media/copperline.png', alt: 'Copperline Café' }),
        logo('Marlow & Co', { src: '/media/marlow.png', alt: '', decorative: true }),
        logo('Bright Harbour', { src: '/media/harbour.png', alt: '   ' }),
        logo('Oakhurst', null)
      ]
    });
    const [fernhill, copperline, marlow, harbour, oakhurst] = items(out);
    expect(fernhill).toMatch(/^<img\b[^>]*alt="Fernhill"[^>]*\/?>$/);
    expect(copperline).toMatch(/^<img\b[^>]*alt="Copperline Café"[^>]*\/?>$/);
    expect(marlow).toMatch(/^<img\b[^>]*alt=""[^>]*\/?>\s*<span class="so-visually-hidden">Marlow &amp; Co<\/span>$/);
    expect(harbour).toMatch(/^<img\b[^>]*alt="Bright Harbour"[^>]*\/?>$/);
    expect(oakhurst).toMatch(/^<span\b[^>]*>Oakhurst<\/span>$/);
    expect(bundle.files.get(`${STYLES_DIR}/theme.css`)).toMatch(/\.so-visually-hidden\s*\{[^}]*position:\s*absolute[^}]*clip:/);
  });
});

describe('shell.footer’s logo (#4082)', () => {
  const brand = (out: string) =>
    out
      .match(/<div class="footer__brand[^"]*"[^>]*>[\s\S]*?(?=<p\b[^>]*footer__tagline|<ul\b|<\/div>\s*<\/div>)/)![0]
      .replace(/>\s+</g, '><');
  const logo = { src: '/media/logo.svg', alt: 'Studio wordmark' };

  it('shows only the name, as before, while Show logo is off or there is no picture', () => {
    for (const props of [
      { logo },
      { logo, showSiteName: false },
      { showLogo: true, logo: { src: null, alt: '' }, showSiteName: false },
      { showLogo: true, logo: null }
    ]) {
      const out = brand(html('shell.footer', { siteName: 'Test Studio', ...props }));
      expect(out).not.toContain('<img');
      expect(out).not.toContain('so-visually-hidden');
      expect(out).toMatch(/<p\b[^>]*class="footer__name[^"]*"[^>]*>Test Studio<\/p>/);
    }
  });

  it('shows the logo decorative beside the visible name, so the brand is read once', () => {
    const out = brand(html('shell.footer', { siteName: 'Test Studio', showLogo: true, logo }));
    expect(out).toMatch(/<div class="footer__lockup[^"]*"><img\b[^>]*alt=""[^>]*\/?><p\b[^>]*>Test Studio<\/p><\/div>/);
    expect(out).not.toContain('so-visually-hidden');
  });

  it('keeps the name for screen readers when the logo shows alone, and lets a logo with no name speak for itself', () => {
    const alone = brand(html('shell.footer', { siteName: 'Test Studio', showLogo: true, logo, showSiteName: false }));
    expect(alone).toMatch(/<img\b[^>]*alt=""/);
    expect(alone).toMatch(/<p\b[^>]*class="footer__name so-visually-hidden[^"]*"[^>]*>Test Studio<\/p>/);
    const nameless = brand(html('shell.footer', { siteName: '  ', showLogo: true, logo, showSiteName: false }));
    expect(nameless).toMatch(/<img\b[^>]*alt="Studio wordmark"/);
    expect(nameless).not.toContain('so-visually-hidden');
  });
});

describe('shell.header', () => {
  const brand = (out: string) => out.match(/<a class="so-header__brand[^"]*"[^>]*>[\s\S]*?<\/a>/)![0].replace(/>\s+</g, '><');
  const logo = { src: '/media/logo.svg', alt: 'Studio wordmark' };

  it('announces the brand once when a logo sits beside the visible name', () => {
    for (const image of [logo, { ...logo, decorative: true }]) {
      const link = brand(html('shell.header', { siteName: 'Test Studio', logo: image, showSiteName: true }));
      expect(link).toMatch(/^<a\b[^>]*><img\b[^>]*alt=""[^>]*\/?><span\b[^>]*>Test Studio<\/span><\/a>$/);
      expect(link).not.toMatch(/^<a\b[^>]*aria-label=/);
    }
  });

  it('names a logo shown alone by its own alt text, else by the site name', () => {
    const logoOnly = brand(html('shell.header', { siteName: 'Test Studio', logo, showSiteName: false }));
    expect(logoOnly).toMatch(/^<a\b[^>]*><img\b[^>]*alt="Studio wordmark"[^>]*\/?><\/a>$/);
    expect(logoOnly).not.toMatch(/^<a\b[^>]*aria-label=/);
    const decorative = brand(html('shell.header', { siteName: 'Test Studio', logo: { ...logo, decorative: true }, showSiteName: false }));
    expect(decorative).toMatch(/^<a\b[^>]*aria-label="Test Studio"[^>]*><img\b[^>]*alt=""/);
    const noAlt = brand(
      html('shell.header', { siteName: ' Test Studio ', logo: { src: '/media/logo.svg', alt: '' }, showSiteName: false })
    );
    expect(noAlt).toMatch(/^<a\b[^>]*aria-label="Test Studio"/);
    const blankName = brand(html('shell.header', { siteName: '  ', logo, showSiteName: true }));
    expect(blankName).toMatch(/^<a\b[^>]*><img\b[^>]*alt="Studio wordmark"[^>]*\/?><\/a>$/);
  });

  it('asks for a logo only as wide as its small slot, so a photo logo loads a small copy (#170)', () => {
    const photo = (width?: number, height?: number) => ({
      src: '/assets/dining.jpg',
      alt: 'Dining room',
      width,
      height,
      srcset: '/assets/dining-160w.jpg 160w, /assets/dining-480w.jpg 480w, /assets/dining.jpg 1536w'
    });
    const sizes = (image: Record<string, unknown>) =>
      brand(html('shell.header', { siteName: 'Test Studio', logo: image, showSiteName: false })).match(/<img\b[^>]*\bsizes="([^"]*)"/)?.[1];
    // 34px tall: a 3:2 photo shows 51px wide.
    expect(sizes(photo(1536, 1024))).toBe('51px');
    // A long wordmark stops at the slot's 160px, and so does a logo whose dimensions are unknown; a tall one is narrow.
    expect(sizes(photo(2400, 200))).toBe('160px');
    expect(sizes(photo())).toBe('160px');
    expect(sizes(photo(500, 1000))).toBe('17px');
    // Rounded up, never down: 34 × 10/7 is 48.6.
    expect(sizes(photo(1000, 700))).toBe('49px');
  });

  it('shows the logo at the chosen size, medium by default (#576)', () => {
    const wordmark = {
      src: '/assets/mark.png',
      alt: 'Studio wordmark',
      width: 2400,
      height: 400,
      srcset: '/assets/mark-480w.png 480w, /assets/mark.png 2400w'
    };
    const img = (props: Record<string, unknown>) =>
      brand(html('shell.header', { siteName: 'Test Studio', logo: wordmark, showSiteName: false, ...props })).match(/<img\b[^>]*>/)![0];
    const sizesOf = (tag: string) => tag.match(/\bsizes="([^"]*)"/)?.[1];
    // The default keeps the header every site already has.
    expect(img({})).toMatch(/class="[^"]*\bso-header__logo so-header__logo--medium\b/);
    expect(sizesOf(img({}))).toBe('160px');
    // A 6:1 wordmark would be 156px wide at 26px tall and 276px at 46px: each stops at its size's widest.
    expect(img({ logoSize: 'small' })).toMatch(/\bso-header__logo--small\b/);
    expect(sizesOf(img({ logoSize: 'small' }))).toBe('130px');
    expect(img({ logoSize: 'large' })).toMatch(/\bso-header__logo--large\b/);
    expect(sizesOf(img({ logoSize: 'large' }))).toBe('220px');
    const square = { ...wordmark, width: 400, height: 400 };
    const squareAt = (logoSize: string) =>
      sizesOf(
        brand(html('shell.header', { siteName: 'Test Studio', logo: square, showSiteName: false, logoSize })).match(/<img\b[^>]*>/)![0]
      );
    expect(squareAt('small')).toBe('26px');
    expect(squareAt('medium')).toBe('34px');
    expect(squareAt('large')).toBe('46px');
    // A value the header doesn't know shows as medium, a name inside a list as much as an unknown name.
    expect(img({ logoSize: 'huge' })).toMatch(/\bso-header__logo--medium\b/);
    expect(img({ logoSize: ['large'] })).toMatch(/\bso-header__logo--medium\b/);
  });

  describe('notice', () => {
    const contactId = () => Object.values(bundle.state.pages).find((p) => p.route === '/contact/')!.id;
    /**
     * The notice bar's words as visitors read them, and its links, or null while there is no bar: everything from the
     * bar to the brand row, its decoration (hidden from screen readers) left out.
     */
    const notice = (out: string) => {
      const at = out.indexOf('<div class="so-header__notice');
      if (at < 0) return null;
      const bar = out.slice(at, out.indexOf('<div class="so-header__inner', at));
      const text = (markup: string) =>
        markup
          .replace(/<span\b[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, '')
          .replace(/<[^>]+>/g, '')
          .replace(/\u2060/g, '')
          .replace(/\s+/g, ' ')
          .trim();
      const attr = (attrs: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
      const links = [...bar.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
        href: attr(attrs, 'href'),
        target: attr(attrs, 'target'),
        rel: attr(attrs, 'rel'),
        label: text(inner)
      }));
      return { words: text(bar.replace(/<a\b[\s\S]*?<\/a>/g, '')), links };
    };
    const closed = 'Studio closed on Friday for repairs';

    it('shows nothing above the header until it has words', () => {
      const out = authoredHtml('shell.header', { siteName: 'Test Studio' });
      expect(out).not.toContain('so-header__notice');
      for (const blank of ['', '   ']) expect(notice(authoredHtml('shell.header', { notice: blank }))).toBeNull();
      // Values the editor never stores still render no bar (and no error).
      for (const odd of [null, 42, { text: 'Closed' }]) expect(notice(html('shell.header', { notice: odd }))).toBeNull();
    });

    it('shows its words in a bar above the brand row, leaving the name, menu and action as they were', () => {
      const menu = [{ id: 'l1', label: 'Contact us', link: { type: 'page', target: contactId() } }];
      const props = {
        siteName: 'Test Studio',
        links: menu,
        notice: `  ${closed}  `,
        ctaLabel: 'Book a call',
        ctaLink: { type: 'page', target: contactId() }
      };
      const out = authoredHtml('shell.header', props);
      expect(notice(out)).toEqual({ words: closed, links: [] });
      // The bar sits inside the header, before the row holding the brand, the menu button and the menu.
      expect(out.indexOf('so-header__notice')).toBeGreaterThan(out.indexOf('<header'));
      expect(out.indexOf('so-header__notice')).toBeLessThan(out.indexOf('so-header__inner'));
      const without = authoredHtml('shell.header', { ...props, notice: '' });
      const rest = (markup: string) => markup.slice(markup.indexOf('<div class="so-header__inner'));
      expect(rest(out)).toBe(rest(without));
      expect(rest(out)).toMatch(/<span\b[^>]*>Test Studio<\/span>/);
      expect(rest(out)).toMatch(/<a\b[^>]*href="\/contact\/"[^>]*>(?:\s*<span\b[^>]*>)*Contact us</);
      expect(rest(out)).toMatch(/<a class="so-btn so-btn--primary so-header__cta[^"]*" href="\/contact\/"[^>]*>Book a call<\/a>/);
    });

    it('links its label once the label has words and somewhere to go, and goes with its words', () => {
      const link = { type: 'page', target: contactId() };
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: 'Opening hours', noticeLink: link }))).toEqual({
        words: closed,
        links: [{ href: '/contact/', target: undefined, rel: undefined, label: 'Opening hours' }]
      });
      expect(
        notice(authoredHtml('shell.header', { notice: closed, noticeLabel: 'Opening hours', noticeLink: { type: 'none', target: '' } }))
          ?.links
      ).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: '  ', noticeLink: link }))?.links).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLink: link }))?.links).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: ' Opening hours ', noticeLink: link }))?.links).toEqual([
        { href: '/contact/', target: undefined, rel: undefined, label: 'Opening hours' }
      ]);
      // Clearing the words removes the notice, link and all.
      for (const blank of ['', '  '])
        expect(notice(authoredHtml('shell.header', { notice: blank, noticeLabel: 'Opening hours', noticeLink: link }))).toBeNull();
      const away = notice(
        authoredHtml('shell.header', {
          notice: closed,
          noticeLabel: 'Map',
          noticeLink: { type: 'url', target: 'https://maps.example.com/studio', newTab: true }
        })
      );
      expect(away?.links).toEqual([
        { href: 'https://maps.example.com/studio', target: '_blank', rel: 'noopener noreferrer', label: 'Map' }
      ]);
    });

    it('says what its links to other sites are, after a new tab’s own tokens (#582)', () => {
      const shop = (rel: string[], newTab = false) => ({
        type: 'url',
        target: 'https://shop.example/',
        ...(newTab ? { newTab } : {}),
        rel
      });
      const out = authoredHtml('shell.header', {
        siteName: 'Test Studio',
        notice: closed,
        noticeLabel: 'Sale',
        noticeLink: shop(['sponsored'], true),
        links: [{ id: 'l1', label: 'Shop', link: shop(['ugc', 'nofollow']) }],
        ctaLabel: 'Buy',
        ctaLink: shop(['sponsored'])
      });
      expect(notice(out)?.links).toEqual([
        { href: 'https://shop.example/', target: '_blank', rel: 'noopener noreferrer sponsored', label: 'Sale' }
      ]);
      expect(out).toMatch(/<a\b[^>]*href="https:\/\/shop\.example\/" rel="nofollow ugc"[^>]*>(?:\s*<span\b[^>]*>)*Shop</);
      expect(out).toMatch(
        /<a class="so-btn so-btn--primary so-header__cta[^"]*" href="https:\/\/shop\.example\/" rel="sponsored"[^>]*>Buy<\/a>/
      );
    });
  });

  describe('parts (#1492)', () => {
    const pageAt = (route: string) => Object.values(bundle.state.pages).find((p) => p.route === route)!.id;
    const link = (route: string) => ({ type: 'page', target: pageAt(route) });
    const so_o = { brand: 'p-brand', link: 'p-link', linkCurrent: 'p-current', action: 'p-action' };
    /** The header with these authored properties, given the part classes a placement passes. */
    const parted = (props: Record<string, unknown>) => {
      const def = bundle.defs['shell.header'];
      const node: InstanceNode = { id: 'n_test', kind: 'instance', definitionId: def.id, props };
      return html('shell.header', { ...resolveInstanceProps(def, node, { state: bundle.state }), so_o });
    };
    const partsOf = (cls: string) =>
      cls
        .split(/\s+/)
        .filter((c) => c.startsWith('p-'))
        .join(' ');

    /** The part classes of every element of the header, in order, by the element's class it is recognised by. */
    const partClasses = (out: string) =>
      [...out.matchAll(/<([a-z]+)\b[^>]*\bclass="([^"]*)"[^>]*>/g)].flatMap(([, tag, cls]) => {
        const tokens = cls.split(/\s+/);
        const parts = tokens.filter((c) => c.startsWith('p-'));
        return parts.length ? [[`${tag}.${tokens.find((c) => c.startsWith('so-header__')) ?? tokens[0]}`, parts.join(' ')]] : [];
      });
    const at = (route: string, props: Record<string, unknown>) => {
      const g = globalThis as { soTestRouteId?: string };
      g.soTestRouteId = route;
      try {
        return parted(props);
      } finally {
        delete g.soTestRouteId;
      }
    };
    const menu = () => [
      { id: 'l1', label: 'About', link: link('/about/') },
      { id: 'l2', label: 'Team', link: link('/'), sub: true },
      { id: 'l3', label: 'Contact', link: link('/contact/') },
      { id: 'l4', label: 'Soon', link: { type: 'none', target: '' } }
    ];
    const labels = (out: string) =>
      [...out.matchAll(/<a\b[^>]*class="([^"]*so-header__link[^"]*)"[^>]*>[\s\S]*?so-header__label-text[^>]*>([^<]*)</g)].map(
        ([, cls, label]) => [label, partsOf(cls)]
      );

    it('gives each part to the elements it styles: the name, every menu link, the page being shown, and the action', () => {
      const notice = { notice: 'Closed Monday', noticeLabel: 'Hours', noticeLink: link('/contact/') };
      // A submenu's link to the page being shown is the current one; the section holding it keeps the theme's mark.
      const home = at('/', { siteName: 'Test Studio', links: menu(), ctaLabel: 'Book', ctaLink: link('/contact/'), ...notice });
      expect(labels(home)).toEqual([
        ['About', 'p-link'],
        ['Team', 'p-link p-current'],
        ['Contact', 'p-link'],
        ['Soon', 'p-link']
      ]);
      expect(home).toContain('so-header__group--current');
      expect(partClasses(home)).toEqual([
        ['span.so-header__name', 'p-brand'],
        ['a.so-header__link', 'p-link'],
        ['a.so-header__link', 'p-link p-current'],
        ['a.so-header__link', 'p-link'],
        ['a.so-header__link', 'p-link'],
        ['a.so-header__cta', 'p-action']
      ]);
      // The brand link passes its keyboard focus and press on to the name inside it.
      expect(home.match(/<a class="(so-header__brand[^"]*)"/)![1].split(/\s+/)).toContain('so-action');
      // A section's own link to the page being shown, with nothing current under it, and a top-level link.
      expect(labels(at('/about', { links: menu() }))).toEqual([
        ['About', 'p-link p-current'],
        ['Team', 'p-link'],
        ['Contact', 'p-link'],
        ['Soon', 'p-link']
      ]);
      expect(labels(at('/contact', { links: menu() }))).toEqual([
        ['About', 'p-link'],
        ['Team', 'p-link'],
        ['Contact', 'p-link p-current'],
        ['Soon', 'p-link']
      ]);
    });

    it('leaves the Site name part nowhere when only the logo shows', () => {
      const out = html('shell.header', {
        siteName: 'Test Studio',
        logo: { src: '/media/logo.svg', alt: 'Studio' },
        showSiteName: false,
        so_o
      });
      expect(out).toContain('<img');
      expect(out).not.toContain('p-brand');
    });
  });

  describe('submenus (#169)', () => {
    const pageAt = (route: string) => Object.values(bundle.state.pages).find((p) => p.route === route)!.id;
    const link = (route: string) => ({ type: 'page', target: pageAt(route) });
    /** The main menu's markup, without Svelte's scoping classes or the whitespace between tags. */
    /**
     * The main menu's structure: its lists, items, links and submenu buttons, without Svelte's scoping classes, the
     * whitespace between tags, the classes every item and link has, the icons, or the spans a link's label is set in.
     */
    const nav = (out: string) =>
      out
        .match(/<ul class="so-header__list[^"]*"[^>]*>[\s\S]*<\/ul>(?=\s*(<a class="so-btn|<\/nav>))/)![0]
        .replace(/ class="svelte-[a-z0-9]+"/g, '')
        .replace(/ svelte-[a-z0-9]+/g, '')
        .replace(/\s+/g, ' ')
        .replace(/> </g, '><')
        .replace(/<svg\b[\s\S]*?<\/svg>/g, '')
        .replace(/<span class="so-header__label"[^>]*><span class="so-header__label-text">([^<]*)<\/span><\/span>/g, '$1')
        .replace(/ class="so-header__link"/g, '')
        .replace(/<li class="so-header__item">/g, '<li>')
        .replace(/<li class="so-header__item /g, '<li class="');
    const toggle = (id: string, label: string) =>
      `<button type="button" class="so-header__sub-toggle" aria-controls="so-sub:${id}"><span class="so-visually-hidden">${label} submenu</span></button>`;

    it('nests links marked to show under the link above in a list its button controls, none hidden until the script starts (#2256)', () => {
      const links = [
        { id: 'l1', label: 'Home', link: link('/') },
        { id: 'l2', label: 'About', link: link('/about/') },
        { id: 'l3', label: 'Team', link: { type: 'url', target: 'https://example.com/team' }, sub: true },
        { id: 'l4', label: 'Contact', link: link('/contact/'), sub: true },
        { id: 'l5', label: 'Shop', link: { type: 'url', target: 'https://example.com/shop' } }
      ];
      expect(nav(authoredHtml('shell.header', { links }))).toBe(
        '<ul class="so-header__list">' +
          '<li class="so-header__item--current"><a href="/" aria-current="page">Home</a></li>' +
          `<li class="so-header__group"><a href="/about/">About</a>${toggle('1', 'About')}` +
          '<ul id="so-sub:1" class="so-header__sub"><li><a href="https://example.com/team">Team</a></li><li><a href="/contact/">Contact</a></li></ul></li>' +
          '<li><a href="https://example.com/shop">Shop</a></li>' +
          '</ul>'
      );
    });

    it('keeps a flat menu flat, and a marked link with no link above it at the top level', () => {
      const flat = nav(
        authoredHtml('shell.header', {
          links: [
            { id: 'l1', label: 'About', link: link('/about/') },
            { id: 'l2', label: 'Contact', link: link('/contact/'), sub: false }
          ]
        })
      );
      expect(flat).toBe('<ul class="so-header__list"><li><a href="/about/">About</a></li><li><a href="/contact/">Contact</a></li></ul>');
      const leading = nav(
        authoredHtml('shell.header', {
          links: [
            { id: 'l1', label: 'About', link: link('/about/'), sub: true },
            { id: 'l2', label: 'Contact', link: link('/contact/'), sub: true }
          ]
        })
      );
      expect(leading).toBe(
        `<ul class="so-header__list"><li class="so-header__group"><a href="/about/">About</a>${toggle('0', 'About')}<ul id="so-sub:0" class="so-header__sub"><li><a href="/contact/">Contact</a></li></ul></li></ul>`
      );
      // Items stored before submenus existed have no mark: they are top-level links.
      expect(nav(authoredHtml('shell.header', { links: [{ id: 'l1', label: 'About', link: link('/about/') }] }))).toBe(
        '<ul class="so-header__list"><li><a href="/about/">About</a></li></ul>'
      );
    });

    it('shows a link with nowhere to go as its words, which never jumps to the top (#208)', () => {
      const none = { type: 'none', target: '' };
      const links = [
        { id: 'l1', label: 'Services', link: none },
        { id: 'l2', label: 'Design', link: none, sub: true },
        { id: 'l3', label: 'Home', link: link('/'), sub: true },
        { id: 'l4', label: 'Soon', link: none }
      ];
      const out = authoredHtml('shell.header', { links });
      expect(out).not.toMatch(/href="#"/);
      // A heading with nowhere to go still opens its submenu from its button, and marks the page open under it.
      expect(nav(out)).toBe(
        '<ul class="so-header__list">' +
          `<li class="so-header__group so-header__group--current"><a>Services</a>${toggle('0', 'Services')}` +
          '<ul id="so-sub:0" class="so-header__sub"><li><a>Design</a></li><li><a href="/" aria-current="page">Home</a></li></ul></li>' +
          '<li><a>Soon</a></li>' +
          '</ul>'
      );
    });

    it('names each submenu by its place in the menu, whatever its link’s item ID holds', () => {
      const links = [
        { id: 'a b', label: 'About', link: link('/about/') },
        { id: 'l2', label: 'Contact', link: link('/contact/'), sub: true },
        { id: 'a-b', label: 'Shop', link: { type: 'url', target: 'https://example.com/shop' } },
        { id: 'x"y', label: 'Team', link: { type: 'url', target: 'https://example.com/team' }, sub: true }
      ];
      const out = nav(authoredHtml('shell.header', { links }));
      expect([...out.matchAll(/aria-controls="([^"]*)"/g)].map((m) => m[1])).toEqual(['so-sub:0', 'so-sub:1']);
      expect([...out.matchAll(/<ul id="([^"]*)" class="so-header__sub"/g)].map((m) => m[1])).toEqual(['so-sub:0', 'so-sub:1']);
    });

    it('marks only the open page, and its parent link as the section, on a page under it', () => {
      const links = [
        { id: 'l1', label: 'About', link: link('/about/') },
        { id: 'l2', label: 'Contact', link: link('/contact/'), sub: true }
      ];
      // The page being rendered is the one at /contact/.
      (globalThis as { soTestRouteId?: string }).soTestRouteId = '/contact';
      let out: string;
      try {
        out = nav(authoredHtml('shell.header', { links }));
      } finally {
        delete (globalThis as { soTestRouteId?: string }).soTestRouteId;
      }
      expect(out).toContain('<a href="/contact/" aria-current="page">Contact</a>');
      expect(out).toContain('<li class="so-header__group so-header__group--current"><a href="/about/">About</a>');
      expect(out.match(/aria-current/g)).toHaveLength(1);
    });

    it('declares the field that shows a link under the link above', () => {
      const field = bundle.defs['shell.header'].properties.links;
      expect(field.type === 'list' && field.fields.sub).toMatchObject({
        type: 'boolean',
        default: false,
        label: 'Show under the link above'
      });
    });
  });

  it('shows a text-only brand as is, and names an empty one Home', () => {
    const textOnly = brand(html('shell.header', { siteName: 'Test Studio', logo: null }));
    expect(textOnly).toMatch(/^<a\b[^>]*><span\b[^>]*>Test Studio<\/span><\/a>$/);
    expect(textOnly).not.toMatch(/^<a\b[^>]*aria-label=/);
    for (const siteName of ['', '   ', null]) {
      const empty = brand(html('shell.header', { siteName, logo: { src: null, alt: 'Old logo' } }));
      expect(empty).toMatch(/^<a\b[^>]*aria-label="Home"/);
      expect(empty).not.toContain('<span');
    }
  });

  describe('search link (#1935)', () => {
    const searchLink = (out: string) => /<a class="so-header__search\b[^"]*"[^>]*>[\s\S]*?<\/a>/.exec(out)?.[0];

    it('shows only when set to, leading to the page with the site’s search and named for screen readers', () => {
      expect(searchLink(html('shell.header'))).toBeUndefined();
      expect(searchLink(html('shell.header', { showSearch: false }))).toBeUndefined();
      // The Site search in this project is on Home.
      const link = searchLink(html('shell.header', { showSearch: true }))!;
      expect(link).toMatch(/^<a class="so-header__search\b[^"]*" href="\/"/);
      expect(link).toMatch(/<svg\b[^>]*aria-hidden="true"/);
      expect(link).toMatch(/<span class="so-visually-hidden[^"]*">Search this site<\/span>/);
      expect(bundle.defs['shell.header'].properties.showSearch).toMatchObject({ type: 'boolean', default: false, label: 'Show search' });
    });

    it('marks the link current on the search page itself', () => {
      const route = globalThis as { soTestRouteId?: string };
      try {
        route.soTestRouteId = '/';
        expect(searchLink(html('shell.header', { showSearch: true }))).toMatch(/aria-current="page"/);
        route.soTestRouteId = '/about';
        expect(searchLink(html('shell.header', { showSearch: true }))).not.toMatch(/aria-current/);
      } finally {
        delete route.soTestRouteId;
      }
    });
  });
});

describe('intro.page breadcrumb (#1935)', () => {
  /** A business site with Systems and Flight control under it, each opening with a Page introduction. */
  function nestedSite(showBreadcrumbs: boolean) {
    const s = createStarterState('business', 'Test Studio', false);
    return applyOperations(s, [
      { type: 'site.update', baseUrl: '' },
      { type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/' },
      { type: 'page.create', pageId: 'pg_flight', title: 'Flight control', route: '/systems/flight-control/' },
      {
        type: 'node.insert',
        owner: { kind: 'page', id: 'pg_flight' },
        componentId: 'intro.page',
        index: 0,
        props: { showBreadcrumbs, heading: 'Flight control' }
      },
      {
        type: 'node.insert',
        owner: { kind: 'page', id: s.site.homePageId },
        componentId: 'intro.page',
        index: 0,
        props: { showBreadcrumbs, heading: 'Welcome' }
      }
    ]).state;
  }
  const crumbs = (out: string) => /<nav class="intro__breadcrumb\b[^"]*"[^>]*>[\s\S]*?<\/nav>/.exec(out)?.[0];

  it('shows the trail from Home above the heading, every step but the page itself a link, with no public URL set', async () => {
    const s = nestedSite(true);
    const out = await renderRoute(s, 'pg_flight');
    const nav = crumbs(out)!;
    expect(nav).toBeTruthy();
    // Named by a hidden element, and before the page's heading.
    const named = /aria-labelledby="([^"]+)"/.exec(nav)![1];
    expect(nav).toContain(`<span id="${named}" hidden="">Breadcrumb</span>`);
    expect(out.indexOf('<nav class="intro__breadcrumb')).toBeLessThan(out.indexOf('<h1'));
    const items = [...tags(nav, 'li')].map((li) => li.replace(/\s+/g, ' ').trim());
    expect(items).toHaveLength(3);
    expect(items[0]).toMatch(
      /^<a class="intro__crumb-link[^"]*" href="\/">[^<]+<\/a><span class="intro__crumb-sep[^"]*" aria-hidden="true">\/<\/span>$/
    );
    expect(items[1]).toMatch(
      /^<a class="intro__crumb-link[^"]*" href="\/systems\/">Systems<\/a><span class="intro__crumb-sep[^"]*" aria-hidden="true">\/<\/span>$/
    );
    expect(items[2]).toBe('<span aria-current="page">Flight control</span>');
    expect(tags(nav, 'ol')).toHaveLength(1);
  }, 60_000);

  it('shows nothing while switched off, which it is by default, and nothing on Home', async () => {
    expect(crumbs(await renderRoute(nestedSite(false), 'pg_flight'))).toBeUndefined();
    const on = nestedSite(true);
    expect(crumbs(await renderRoute(on, on.site.homePageId))).toBeUndefined();
    // Without a page to hand it down (the component on its own), there is nothing to show either.
    expect(crumbs(html('intro.page', { showBreadcrumbs: true }))).toBeUndefined();
    expect(bundle.defs['intro.page'].properties.showBreadcrumbs).toMatchObject({
      type: 'boolean',
      default: false,
      label: 'Show breadcrumb'
    });
  }, 60_000);
});

describe('content.pages', () => {
  it('links every card to its page, named by the page title unless the card has its own, and leaves out a card whose page has gone', () => {
    const s = bundle.state;
    s.assets.assets.a_kitchen = {
      id: 'a_kitchen',
      name: 'kitchen.jpg',
      file: 'static/assets/kitchen.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      width: 1200,
      height: 800,
      hash: 'x',
      kind: 'image',
      altSuggestion: 'An oak kitchen',
      createdAt: ''
    };
    s.pages.pg_kitchens = {
      ...structuredClone(s.pages[s.site.homePageId]),
      id: 'pg_kitchens',
      title: 'Kitchen renovations',
      route: '/projects/kitchens/',
      seo: { description: 'Three kitchens.', socialImage: 'a_kitchen' },
      rootIds: [],
      nodes: {}
    };
    s.pages.pg_gardens = {
      ...structuredClone(s.pages[s.site.homePageId]),
      id: 'pg_gardens',
      title: 'Gardens',
      route: '/work/gardens/',
      seo: {},
      rootIds: [],
      nodes: {}
    };
    const out = authoredHtml('content.pages', {
      heading: 'Projects',
      items: [
        { id: 'i_1', pageLink: { type: 'page', target: 'pg_kitchens' }, title: '', description: '' },
        { id: 'i_2', pageLink: { type: 'page', target: 'pg_gardens' }, title: 'Garden rooms', description: 'Our own words.' },
        { id: 'i_3', pageLink: { type: 'page', target: 'pg_gone' }, title: 'Old project', description: 'Gone.' },
        // Outside the site and with no title of its own: nothing to click, so no card.
        { id: 'i_4', pageLink: { type: 'url', target: 'https://partner.example/' }, title: '', description: 'A partner with no name.' },
        { id: 'i_5', pageLink: { type: 'url', target: 'https://partner.example/' }, title: 'Our partner', description: '' }
      ]
    });
    const links = [...out.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
    expect(links).toEqual([
      ['/projects/kitchens/', 'Kitchen renovations'],
      ['/work/gardens/', 'Garden rooms'],
      ['https://partner.example/', 'Our partner']
    ]);
    expect(tags(out, 'li')).toHaveLength(3);
    expect(out).not.toContain('A partner with no name.');
    // The page's sharing image shows on its card, described by the library's suggestion; the others have none.
    expect([...out.matchAll(/<img\b[^>]*>/g)].map((m) => [/src="([^"]+)"/.exec(m[0])?.[1], /alt="([^"]*)"/.exec(m[0])?.[1]])).toEqual([
      ['/assets/kitchen.jpg', 'An oak kitchen']
    ]);
    expect(out).toContain('>Three kitchens.<');
    expect(out).toContain('>Our own words.<');
    expect(out).not.toContain('Old project');
    expect(out).not.toMatch(EMPTY_HEADING);
    // With no pages chosen yet the section is its heading alone: no empty list.
    expect(authoredHtml('content.pages', { heading: 'Projects', items: [] })).not.toContain('<ul');
  });
});

describe('dated posts in a list of them', () => {
  /** Each card of the list headed `heading`: its link, title and machine-readable date. */
  const cards = (out: string, heading: string) => {
    const at = out.indexOf(`>${heading}<`);
    expect(at).toBeGreaterThan(-1);
    return tags(out.slice(at, out.indexOf('</section>', at)), 'li').map((card) => {
      const a = /<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/.exec(card);
      const t = /<time datetime="([^"]+)">([^<]*)<\/time>/.exec(card);
      return [a?.[1], a?.[2], t?.[1], t?.[2]];
    });
  };

  it('renders the generated Home route newest first, and again after a redating, with each date as a time element', async () => {
    let s = createStarterState('business', 'Riverside Market', false);
    s.site.language = 'en-GB';
    // Foundation's own post sections are tested with the theme; a list of the test's own shows the feed alone.
    const list = addEntryList(s);
    // The blog holds these posts alone: the later one added first, and a newer draft the list leaves out.
    if (s.collections?.posts) s.collections.posts.entries = {};
    s = addPosts(s, [
      {
        entryId: 'en_spring',
        title: 'Spring makers announced',
        publishedAt: '2099-03-02',
        author: 'Market team',
        excerpt: 'Twenty new stallholders.'
      },
      { entryId: 'en_winter', title: 'Winter opening hours', publishedAt: '2098-11-14' },
      { entryId: 'en_plans', title: 'Summer plans', publishedAt: '2099-06-01', draft: true }
    ]);
    s = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: list, props: { heading: 'Market news' } }
    ]).state;
    const route = (id: string, st: ProjectState) => entryRoute(st.collections.posts, st.collections.posts.entries[id]);
    const home = await renderRoute(s, s.site.homePageId);
    expect(cards(home, 'Market news')).toEqual([
      [route('en_spring', s), 'Spring makers announced', '2099-03-02', '2 March 2099'],
      [route('en_winter', s), 'Winter opening hours', '2098-11-14', '14 November 2098']
    ]);
    expect(home).not.toContain('Summer plans');
    const cardOf = (out: string, title: string) =>
      tags(out.slice(out.indexOf('>Market news<')), 'li').find((card) => card.includes(title))!;
    expect(cardOf(home, 'Spring makers announced')).toContain('>Market team<');
    expect(cardOf(home, 'Spring makers announced')).toContain('>Twenty new stallholders.<');
    const later = applyOperations(s, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', publishedAt: '2099-04-01' }
    ]).state;
    expect(cards(await renderRoute(later, later.site.homePageId), 'Market news')).toEqual([
      [route('en_winter', later), 'Winter opening hours', '2099-04-01', '1 April 2099'],
      [route('en_spring', later), 'Spring makers announced', '2099-03-02', '2 March 2099']
    ]);
    // A post with no author or excerpt shows neither, nor an empty element for them.
    const winter = cardOf(home, 'Winter opening hours');
    expect(winter).not.toContain('Market team');
    expect(winter).not.toMatch(/<(p|span)\b[^>]*>\s*<\/\1>/);
  }, 60_000);
});

describe('data.table', () => {
  const table = {
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_workshop', label: 'Workshop' },
      { id: 'col_time', label: 'Start time' }
    ],
    rows: [
      { id: 'row_1', cells: { col_day: 'Monday', col_workshop: 'Wheel throwing', col_time: '10:00' } },
      { id: 'row_2', cells: { col_day: 'Wednesday', col_workshop: 'Hand building', col_time: '18:30' } },
      { id: 'row_4', cells: { col_day: 'Friday', col_workshop: 'Raku', col_time: '17:00' } }
    ]
  };
  /** Markup without Svelte's scoped-style classes or the classes of the table's cells and caption, which say nothing about the structure. */
  const bare = (out: string) =>
    out
      .replace(/ class="svelte-[a-z0-9]+"/g, '')
      .replace(/ svelte-[a-z0-9]+(?=")/g, '')
      .replace(/<(th|td|caption) class="[^"]*"/g, '<$1');
  const rendered = (props: Record<string, unknown>) => bare(authoredHtml('data.table', props));
  // A cell of figures alone (a time, a price) takes its own direction in a <bdi>, so it reads as written on any page (#2209).
  const rowsOf = (out: string) =>
    tags(tags(out, 'tbody')[0], 'tr').map((tr) =>
      [...tr.matchAll(/<(th|td)\b([^>]*)>((?:<bdi>[^<]*<\/bdi>)|[^<]*)<\/\1>/g)].map((m) => `${m[1]}${m[2]}:${m[3]}`)
    );

  it('puts every column name in a header cell over its cells, in column order (issue #179)', () => {
    const out = rendered({ table, caption: 'Weekly workshops' });
    expect(tags(tags(out, 'thead')[0], 'th')).toEqual(['Day', 'Workshop', 'Start time']);
    expect(out.match(/<th scope="col">/g)).toHaveLength(3);
    expect(rowsOf(out)).toEqual([
      ['td:Monday', 'td:Wheel throwing', 'td:<bdi>10:00</bdi>'],
      ['td:Wednesday', 'td:Hand building', 'td:<bdi>18:30</bdi>'],
      ['td:Friday', 'td:Raku', 'td:<bdi>17:00</bdi>']
    ]);
    // A moved column moves its cells with it.
    const moved = rendered({ table: { ...table, columns: [table.columns[2], table.columns[0], table.columns[1]] } });
    expect(rowsOf(moved)).toEqual([
      ['td:<bdi>10:00</bdi>', 'td:Monday', 'td:Wheel throwing'],
      ['td:<bdi>18:30</bdi>', 'td:Wednesday', 'td:Hand building'],
      ['td:<bdi>17:00</bdi>', 'td:Friday', 'td:Raku']
    ]);
  });

  it('names each row by its first cell when row headings are on', () => {
    const out = rendered({ table, rowHeaders: true });
    expect(rowsOf(out).map((r) => r[0])).toEqual(['th scope="row":Monday', 'th scope="row":Wednesday', 'th scope="row":Friday']);
    expect(rowsOf(out).map((r) => r.slice(1))).toEqual([
      ['td:Wheel throwing', 'td:<bdi>10:00</bdi>'],
      ['td:Hand building', 'td:<bdi>18:30</bdi>'],
      ['td:Raku', 'td:<bdi>17:00</bdi>']
    ]);
  });

  it('scrolls inside a focusable region named by the caption, or by the heading without one', () => {
    const out = rendered({ table, caption: 'Weekly workshops', heading: 'Timetable' });
    const region = out.match(/<div class="[^"]*so-table__scroll[^"]*"([^>]*)>/)![1];
    expect(region).toContain('role="region"');
    expect(region).toContain('tabindex="0"');
    const ref = region.match(/aria-labelledby="([^"]+)"/)![1];
    expect(out).toMatch(new RegExp(`<caption id="${ref}">Weekly workshops</caption>`));
    const uncaptioned = rendered({ table, caption: '', heading: 'Timetable' });
    expect(uncaptioned).not.toContain('<caption');
    expect(uncaptioned.match(/<div class="[^"]*so-table__scroll[^"]*"([^>]*)>/)![1]).toContain('aria-label="Timetable"');
    const blank = rendered({ table, caption: '   ', heading: 'Timetable' });
    expect(blank).not.toContain('<caption');
    expect(blank.match(/<div class="[^"]*so-table__scroll[^"]*"([^>]*)>/)![1]).toContain('aria-label="Timetable"');
    const spaces = rendered({ table, caption: '', heading: '   ' });
    expect(spaces).not.toMatch(EMPTY_HEADING);
    expect(spaces.match(/<div class="[^"]*so-table__scroll[^"]*"([^>]*)>/)![1]).toContain('aria-label="Table"');
    const nameless = rendered({ table, caption: '', heading: '' });
    expect(nameless.match(/<div class="[^"]*so-table__scroll[^"]*"([^>]*)>/)![1]).toContain('aria-label="Table"');
    expect(nameless).not.toMatch(EMPTY_HEADING);
  });

  it('keeps the page from scrolling sideways: only the table region scrolls', () => {
    const source = bundle.files.get(defFile(bundle.defs['data.table']))!;
    // The table is the site's runtime Table (#3454), whose region scrolls and never grows wider than its container.
    expect(source).toContain("import SoTable from '../runtime/Table.svelte';");
    expect(source).toMatch(/<SoTable\s[^>]*\{table\}/);
    expect(source).not.toMatch(/<(table|caption|thead|tbody|th|td)[\s>]/);
    expect(TABLE_SVELTE).toMatch(/\.so-table__scroll\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/);
    expect(TABLE_SVELTE).not.toMatch(/overflow-x:\s*(visible|hidden)/);
    expect(source).toMatch(/\.so-table__inner\s*\{[^}]*min-width:\s*0/);
    // In a row or grid the section itself may shrink, so its content never widens the page.
    expect(source).toMatch(/\.so-table\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/);
    expect(source).not.toMatch(/overflow-x:\s*(visible|hidden)/);
  });

  it('shows text as text, and a hand-edited odd table without failing', () => {
    const odd = rendered({
      table: { columns: [{ id: 'col_a', label: '<b>A & {B}</b>' }], rows: [{ id: 'row_1', cells: { col_a: '1 < 2 & {x}' } }] }
    });
    expect(odd).toContain('<th scope="col">&lt;b>A &amp; {B}&lt;/b></th>');
    expect(odd).toContain('<td>1 &lt; 2 &amp; {x}</td>');
    const damaged = bare(
      html('data.table', {
        table: {
          columns: [null, { id: 'col_a', label: 'A' }],
          rows: [{ id: 'row_1', cells: null }, null, { id: 'row_2', cells: { col_a: 'kept' } }]
        }
      })
    );
    expect(tags(tags(damaged, 'thead')[0], 'th')).toEqual(['A']);
    expect(rowsOf(damaged)).toEqual([['td:'], ['td:kept']]);
    // A label or cell that is not text renders empty instead of failing the page.
    const odder = bare(
      html('data.table', {
        table: { columns: [{ id: 'col_a', label: { toString: null } }], rows: [{ id: 'row_1', cells: { col_a: { toString: null } } }] }
      })
    );
    expect(rowsOf(odder)).toEqual([['td:']]);
    expect(() => html('data.table', { table: null })).not.toThrow();
  });

  it('lines up a column of figures at its end, centres another, and keeps a cell’s bold, italic and links (issue #1901)', () => {
    const about = Object.values(bundle.state.pages).find((p) => p.route === '/about/')!;
    const priced = {
      columns: [
        { id: 'col_class', label: 'Class' },
        { id: 'col_price', label: 'Price', align: 'end' },
        { id: 'col_book', label: 'Booking', align: 'center' }
      ],
      rows: [
        {
          id: 'row_1',
          cells: {
            col_class: [{ text: 'Raku', strong: true }, { text: ' firing, ' }, { text: 'outdoors', em: true }],
            col_price: [{ text: '$25.00' }],
            col_book: [
              { text: 'Book', link: { type: 'page', target: about.id } },
              { text: ' or ' },
              { text: 'call', link: { type: 'tel', target: '+1 555 0100' } }
            ]
          }
        }
      ]
    };
    const out = authoredHtml('data.table', { table: priced, rowHeaders: true })
      .replace(/ class="svelte-[a-z0-9]+"/g, '')
      .replace(/ svelte-[a-z0-9]+(?=")/g, '');
    // Each header sits over its column's cells, where they sit.
    const heads = [...tags(out, 'thead')[0].matchAll(/<th class="([^"]*)"/g)].map((m) =>
      m[1].split(' ').filter((c) => c.startsWith('so-table__cell--'))
    );
    expect(heads).toEqual([[], ['so-table__cell--end'], ['so-table__cell--center']]);
    const cells = [...tags(out, 'tbody')[0].matchAll(/<(th|td) class="([^"]*)"[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => ({
      tag: m[1],
      align: m[2].split(' ').filter((c) => c.startsWith('so-table__cell--')),
      html: m[3]
    }));
    expect(cells.map((c) => [c.tag, c.align])).toEqual([
      ['th', []],
      ['td', ['so-table__cell--end']],
      ['td', ['so-table__cell--center']]
    ]);
    expect(cells[0].html).toBe('<strong>Raku</strong> firing, <em>outdoors</em>');
    expect(cells[1].html).toBe('<bdi>$25.00</bdi>');
    // A page link goes to the page's current address; a telephone link dials.
    expect(cells[2].html).toMatch(/^<a [^>]*href="\/about\/"[^>]*>Book<\/a> or <a [^>]*href="tel:\+15550100"[^>]*>call<\/a>$/);
    // The figures' column gives every digit the same width: the runtime Table's rules, which Data table draws with.
    const source = TABLE_SVELTE;
    expect(source).toMatch(
      /\.so-table__cell:where\(\.so-table__cell--end\)\s*\{[^}]*text-align:\s*end;[^}]*font-variant-numeric:\s*tabular-nums/
    );
    expect(source).toMatch(/\.so-table__cell:where\(\.so-table__cell--center\)\s*\{[^}]*text-align:\s*center/);
    // Words in a cell are text, whatever they hold; a link that goes nowhere now leaves its words.
    const odd = authoredHtml('data.table', {
      table: {
        columns: [{ id: 'col_a', label: 'A' }],
        rows: [
          {
            id: 'row_1',
            cells: {
              col_a: [
                { text: '<b>x</b> ', strong: true },
                { text: 'gone', link: { type: 'page', target: 'pg_gone' } }
              ]
            }
          }
        ]
      }
    });
    expect(odd).toMatch(/<strong>&lt;b>x&lt;\/b><\/strong> gone<\/td>/);
    // A saved column whose ID is not text is left out, so the page still renders.
    const broken = authoredHtml('data.table', {
      table: {
        columns: [
          { id: { toString: null }, label: 'Odd' },
          { id: 'col_a', label: 'A' }
        ],
        rows: [{ id: 'row_1', cells: { col_a: [{ text: 'kept' }] } }]
      }
    });
    expect(tags(tags(broken, 'thead')[0], 'th')).toEqual(['A']);
  });
});

describe('block.table in a design (#3451)', () => {
  it('renders each placement’s own table through the block: its rows, links and row headings, its parts’ classes on their cells, and its density', async () => {
    const s0 = createStarterState('business', 'Tables', false);
    const about = Object.values(s0.pages).find((p) => p.route === '/about/')!;
    const home = s0.site.homePageId;
    const owner = { kind: 'page' as const, id: about.id };
    const created = applyOperations(s0, [{ type: 'component.create', name: 'Service rates' }]);
    const { definitionId: design, rootNodeId } = created.results[0] as { definitionId: string; rootNodeId: string };
    const comp = { kind: 'component' as const, id: design };
    // A design over Foundation's Table block: its heading, then the block showing the design's own `rates`, compact, with row headings.
    const built = applyOperations(created.state, [
      {
        type: 'component.setPropSchema',
        definitionId: design,
        prop: 'rates',
        schema: {
          type: 'table',
          label: 'Rates',
          default: {
            columns: [{ id: 'col_item', label: 'Item' }],
            rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Design default' }] } }]
          }
        }
      },
      { type: 'node.insert', owner: comp, parentId: rootNodeId, primitive: 'heading', text: 'Our rates' },
      {
        type: 'node.insert',
        owner: comp,
        parentId: rootNodeId,
        componentId: 'block.table',
        props: { rowHeaders: true },
        variants: { density: 'compact' }
      }
    ] as never);
    const tableNode = built.results[2].nodeId as string;
    const hours = (rows: Array<[string, Array<Record<string, unknown>>]>) => ({
      columns: [
        { id: 'col_day', label: 'Day' },
        { id: 'col_open', label: 'Opens', align: 'end' }
      ],
      rows: rows.map(([day, open], i) => ({
        id: `row_${i}`,
        cells: { col_day: [{ text: day, ...(i === 0 ? { strong: true } : {}) }], col_open: open }
      }))
    });
    // Placed twice, each with a table of its own: a block given one fixed table would show the same rows in both.
    const s = applyOperations(built.state, [
      { type: 'node.setBinding', owner: comp, nodeId: tableNode, field: 'prop', prop: 'table', binding: { $prop: 'rates' } },
      { type: 'node.setStyle', owner: comp, nodeId: tableNode, partId: 'rowHead', scope: 'base', property: 'color', value: '#1d4e89' },
      { type: 'node.setStyle', owner: comp, nodeId: tableNode, partId: 'cell', scope: 'base', property: 'paddingBlock', value: '6px' },
      {
        type: 'node.insert',
        owner,
        definitionId: design,
        props: {
          rates: hours([
            ['Monday', [{ text: '9am' }]],
            ['Saturday', [{ text: 'Book', link: { type: 'page', target: home } }]]
          ])
        }
      },
      { type: 'node.insert', owner, definitionId: design, props: { rates: hours([['Sunday', [{ text: 'Closed' }]]]) } }
    ] as never).state;
    const out = await renderRoute(s, about.id);
    const def = s.components[design];
    const [rowHead, cell] = [nestedOverrideClass(def, tableNode, 'rowHead'), nestedOverrideClass(def, tableNode, 'cell')];
    const text = (markup: string) => markup.replace(/<[^>]+>/g, '').trim();
    const rowHeads = (table: string) => [...table.matchAll(/<th\b[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]));
    const tables = tags(out, 'table');
    expect(tables).toHaveLength(2);
    expect(out.match(/>Our rates</g)).toHaveLength(2);
    expect(tables.map(rowHeads)).toEqual([['Monday', 'Saturday'], ['Sunday']]);
    expect(tables[0]).toContain('<strong>Monday</strong>');
    expect(tables[0]).toMatch(/<a\b[^>]*href="\/"[^>]*>[\s\S]*?Book[\s\S]*?<\/a>/);
    expect(tables[1]).toContain('Closed');
    // Neither the design's default nor the block's sample shows once each placement has a table of its own.
    expect(out).not.toContain('Design default');
    expect(out).not.toContain('Room plan');
    // The design's part styles reach the cells they name, and only those.
    const opening = (tag: string) => [...out.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'g'))].map((m) => m[0]);
    const [rowHeadTags, columnHeadTags] = [
      opening('th').filter((t) => t.includes('scope="row"')),
      opening('th').filter((t) => t.includes('scope="col"'))
    ];
    expect(rowHeadTags).toHaveLength(3);
    for (const t of rowHeadTags) expect(t).toMatch(classed(rowHead));
    expect(opening('td')).toHaveLength(3);
    for (const t of opening('td')) expect(t).toMatch(classed(cell));
    for (const t of [...columnHeadTags, ...rowHeadTags]) expect(t).not.toMatch(classed(cell));
    for (const t of [...columnHeadTags, ...opening('td')]) expect(t).not.toMatch(classed(rowHead));
    expect(out.match(new RegExp(classed('table-block--density-compact').source, 'g'))).toHaveLength(2);
  }, 60_000);
});

describe('media.video (issue #73)', () => {
  const bare = (out: string) => out.replace(/ class="svelte-[a-z0-9]+"/g, '').replace(/ svelte-[a-z0-9]+(?=")/g, '');
  const rendered = (props: Record<string, unknown>) => bare(authoredHtml('media.video', props));
  const YT = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  /** The page without its watch links: nothing else in it may name the host. */
  const unlinked = (out: string) => out.replace(/ href="https:\/\/(www\.youtube\.com|vimeo\.com)\/[^"]*"/g, '');

  it('serves a link to the video on its host, naming both, until the page runs, and loads nothing from the host (#2257)', () => {
    const out = rendered({ heading: 'Take a tour', title: 'Tour of our studio', url: { url: YT } });
    expect(tags(out, 'h2')).toEqual(['Take a tour']);
    const [link] = tags(out, 'a');
    expect(link).toContain('Play video');
    expect(link).toContain('Tour of our studio');
    expect(link).toContain('Loads the player from YouTube');
    expect(out).toContain(`class="so-video__play" href="${YT}"`);
    // A button would do nothing without the page's script.
    expect(out).not.toContain('<button');
    // No player, thumbnail or anything else from the host before the visitor asks for it.
    expect(unlinked(out)).not.toMatch(/<iframe|youtube\.com|youtube-nocookie|ytimg|vimeo\.com/);
    // The link keeps the start time and an unlisted video's key.
    expect(rendered({ url: { url: 'https://youtu.be/dQw4w9WgXcQ?t=90' } })).toContain(`href="${YT.replace('&', '&amp;')}&amp;t=90s"`);
    const vimeo = rendered({ title: 'Kiln firing', url: { url: 'https://player.vimeo.com/video/76979871?h=8272103f6e' } });
    expect(vimeo).toContain('Loads the player from Vimeo');
    expect(vimeo).toContain('href="https://vimeo.com/76979871/8272103f6e"');
  });

  it('names a video without a title by its host, so the control is never unnamed', () => {
    expect(tags(rendered({ title: '   ', url: { url: YT } }), 'a')[0]).toContain('Video from YouTube');
  });

  it('shows no player for an empty or unsupported address, and no editor note on the exported page', () => {
    for (const url of [
      { url: '' },
      { url: 'https://example.com/tour.html' },
      { url: 'http://example.com/tour.mp4' },
      { url: '/assets/tour-1a2b3c4d.mp4' },
      { url: 'javascript:alert(1)' },
      { assetId: 'gone' }
    ]) {
      const out = rendered({ heading: 'Take a tour', title: 'Tour', url });
      expect(tags(out, 'h2')).toEqual(['Take a tour']);
      expect(out).not.toMatch(/<button|<iframe|<video|so-video__|data-so-/);
    }
  });

  it('shows text as text', () => {
    const out = rendered({ heading: '<b>Tour</b> & {x}', title: '<img src=x onerror=alert(1)>', url: { url: YT } });
    expect(out).toContain('&lt;b>Tour&lt;/b> &amp; {x}');
    expect(out).toContain('&lt;img src=x onerror=alert(1)>');
    expect(out).not.toContain('<img');
  });

  it('keeps a 16:9 frame as wide as its column', () => {
    const helper = bundle.files.get('src/lib/siteorigin/runtime/VideoPlayer.svelte')!;
    expect(helper).toMatch(/aspect-ratio: 16 \/ 9/);
    expect(helper).toMatch(/\.so-video \{[^}]*width: 100%/);
  });

  describe('video files and posters (#1899)', () => {
    const clip: AssetRecord = {
      id: 'a_clip',
      name: 'Studio tour',
      file: 'static/assets/studio-tour-1a2b3c4d.mp4',
      mime: 'video/mp4',
      bytes: 1000,
      hash: 'h',
      kind: 'video',
      createdAt: '2026-11-29T00:00:00Z'
    };
    // A picture with web-sized copies in its own format and in WebP.
    const picture: AssetRecord = {
      id: 'a_still',
      name: 'Studio',
      file: 'static/assets/studio-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 900_000,
      width: 1920,
      height: 1080,
      hash: 'p',
      kind: 'image',
      createdAt: '2026-11-29T00:00:00Z',
      variants: [640, 1280]
        .map((width) => ({ width, file: `static/assets/studio-1a2b3c4d-${width}w.jpg` }))
        .concat([640, 1280, 1920].map((width) => ({ width, file: `static/assets/studio-1a2b3c4d-${width}w.webp` })))
    };
    /** The section's HTML for these stored values, against a library that holds the clip. */
    const withClip = (componentId: ComponentId, props: Record<string, unknown>) => {
      const def = bundle.defs[componentId];
      const state = {
        ...bundle.state,
        assets: { ...bundle.state.assets, assets: { ...bundle.state.assets.assets, [clip.id]: clip, [picture.id]: picture } }
      };
      return bare(html(componentId, resolveInstanceProps(def, { id: 'n_test', kind: 'instance', definitionId: def.id, props }, { state })));
    };
    const FILE = 'https://media.example.com/tour.mp4?sig=a%2Fb&exp=1';

    it('plays a video file in the browser’s own player, with its controls, named by its title', () => {
      const out = rendered({ heading: 'Take a tour', title: 'Tour of our studio', url: { url: FILE } });
      const [video] = out.match(/<video\b[^>]*>/) ?? [];
      expect(video).toBeDefined();
      expect(video).toContain(`src="${FILE.replace(/&/g, '&amp;')}"`);
      expect(video).toMatch(/\bcontrols\b/);
      expect(video).toMatch(/\bplaysinline\b/);
      expect(video).toContain('preload="metadata"');
      expect(video).toContain('aria-label="Tour of our studio"');
      // Nothing plays or is muted until a visitor asks: no autoplay at all.
      expect(video).not.toMatch(/\bautoplay\b|\bmuted\b|\bloop\b/);
      expect(out).not.toMatch(/<iframe|so-video__play|Loads the player/);
    });

    it('plays a library video from the site’s own folder, and a muted loop offers the browser’s controls until the page runs', () => {
      const out = withClip('block.video', { title: 'Tour', url: { assetId: clip.id }, playback: 'loop' });
      const [video] = out.match(/<video\b[^>]*>/) ?? [];
      expect(video).toContain('src="/assets/studio-tour-1a2b3c4d.mp4"');
      expect(video).toMatch(/\bmuted\b/);
      expect(video).toMatch(/\bloop\b/);
      // Before the page runs (or without it), a visitor can still play it: it never starts by itself from the markup.
      expect(video).toMatch(/\bcontrols\b/);
      expect(video).not.toMatch(/\bautoplay\b/);
      // Its own Pause and Play button comes with the page's script.
      expect(out).not.toContain('so-video__toggle');
    });

    it('shows the poster in a video file’s frame, as one of its web-sized copies', () => {
      const out = withClip('media.video', {
        title: 'Tour',
        url: { assetId: clip.id },
        poster: { assetId: picture.id, alt: '', decorative: true }
      });
      // The smallest WebP copy at least 1280 pixels wide, not the full-size original.
      expect(/<video\b[^>]*\bposter="([^"]+)"/.exec(out)?.[1]).toBe('/assets/studio-1a2b3c4d-1280w.webp');
    });

    it('puts the poster behind a YouTube or Vimeo video’s Play button, from the site itself, saying nothing of it to screen readers', () => {
      const out = withClip('block.video', {
        title: 'Tour',
        url: { url: YT },
        poster: { assetId: picture.id, alt: 'Ignored', decorative: false }
      });
      expect(out).toMatch(/<div class="so-video so-video--poster/);
      const [img] = out.match(/<img\b[^>]*>/) ?? [];
      expect(img).toContain('so-video__poster');
      expect(img).toContain('alt=""');
      expect(img).toMatch(/src="\/assets\//);
      expect(tags(out, 'a')[0]).toContain('Play video');
      // Still nothing from the host before Play: its address is only the link's.
      expect(unlinked(out)).not.toMatch(/<iframe|youtube\.com|youtube-nocookie|ytimg/);
      // No poster, no picture.
      expect(withClip('block.video', { title: 'Tour', url: { url: YT } })).not.toMatch(/<img|so-video--poster/);
    });
  });
});

describe('media.carousel (issue #381)', () => {
  const bare = (out: string) => out.replace(/ class="svelte-[a-z0-9]+"/g, '').replace(/ svelte-[a-z0-9]+(?=")/g, '');
  const slide = (id: string, caption: string, link = { type: 'none', target: '' }, alt = '') => ({
    id,
    image: { assetId: null as string | null, alt, decorative: false },
    caption,
    link
  });
  const SLIDES = [
    slide('a', 'Measuring the room'),
    slide('b', 'Choosing the finishes', { type: 'url', target: 'https://example.com/finishes' }),
    slide('c', '')
  ];
  const rendered = (props: Record<string, unknown>) => bare(authoredHtml('media.carousel', props));
  const list = (out: string) => out.match(/<ul\b([^>]*)>([\s\S]*)<\/ul>/);

  it('renders every slide as an item of one list that scrolls, named by the heading, and no tab stop until measured', () => {
    const out = rendered({ heading: 'Kitchens we have built', slides: SLIDES });
    expect(out.match(/<ul\b/g)).toHaveLength(1);
    const [, attrs, inner] = list(out)!;
    expect(attrs).toMatch(classed('so-carousel__list'));
    expect(attrs).toMatch(classed(partClass('media.carousel', 'track')));
    expect(attrs).toContain('aria-label="Kitchens we have built"');
    // The script makes the list a tab stop once it has measured that it scrolls (#2334); the server cannot know.
    expect(attrs).not.toContain('tabindex');
    // Each slide is a list item holding a figure: its image, and its caption while it has one.
    expect(inner.match(/<li\b/g)).toHaveLength(3);
    expect(tags(inner, 'figcaption')).toEqual(['Measuring the room', 'Choosing the finishes']);
    expect(inner.match(/<img\b/g) ?? inner.match(/so-img--placeholder/g)).toHaveLength(3);
  });

  it('makes a slide with a destination one link around its picture and caption, and leaves the others plain', () => {
    const out = rendered({ slides: SLIDES });
    const items = tags(list(out)![2], 'li');
    expect(items[1]).toMatch(/^\s*<a\b[^>]*href="https:\/\/example\.com\/finishes"[^>]*>\s*<figure\b[\s\S]*<\/figure>\s*<\/a>\s*$/);
    for (const i of [0, 2]) {
      expect(items[i]).not.toContain('<a');
      expect(items[i]).toMatch(/^\s*<div\b[^>]*>\s*<figure\b/);
    }
  });

  it('does not announce an unfilled split hero picture by its sample description', () => {
    const out = authoredHtml('hero.split', {});
    const slot = out.match(/<div class="[^"]*so-img--placeholder[^"]*"[^>]*>/);
    expect(slot).not.toBeNull();
    expect(slot![0]).toContain('aria-hidden="true"');
    expect(slot![0]).not.toMatch(/role="img"|aria-label=/);
    expect(out).not.toContain('A calm, light-filled studio workspace');
  });

  it('names a linked slide with no caption and a decorative or missing picture, so its link is never empty', () => {
    const named = (s: ReturnType<typeof slide>) => tags(tags(list(rendered({ slides: [s] }))![2], 'li')[0], 'a')[0];
    const away = { type: 'url', target: 'https://example.com/a' };
    bundle.state.assets.assets['as_room'] = {
      id: 'as_room',
      name: 'Room',
      file: 'static/media/room.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      width: 800,
      height: 600,
      hash: 'r',
      kind: 'image',
      createdAt: ''
    } as never;
    const decorative = { ...slide('d', '', away), image: { assetId: 'as_room', alt: '', decorative: true } };
    // No picture chosen: the placeholder is named.
    expect(named(slide('p', '', away))).toMatch(/role="img" aria-label="Slide"/);
    // A decorative picture keeps its empty description and says it as hidden text, chosen or not.
    expect(named(decorative)).toMatch(/<img\b[^>]*alt=""[\s\S]*<span class="so-visually-hidden">Slide<\/span>/);
    const decorativeMissing = { ...slide('m', '', away), image: { assetId: null, alt: '', decorative: true } };
    expect(named(decorativeMissing)).toMatch(/aria-hidden="true"[\s\S]*<span class="so-visually-hidden">Slide<\/span>/);
    // Its caption names it otherwise.
    expect(named(slide('c', 'Kitchen', away))).toContain('Kitchen</figcaption>');
    // A sample description on an unfilled picture is never announced as a photo; the link keeps its fallback name.
    const sample = named(slide('a', '', away, 'A calm kitchen'));
    expect(sample).not.toContain('A calm kitchen');
    expect(sample).toMatch(/role="img" aria-label="Slide"/);
    // Unlinked, it still carries only the slide's own fallback name.
    const bare1 = list(rendered({ slides: [slide('z', '', undefined, 'A calm kitchen')] }))![2];
    expect(bare1).not.toContain('A calm kitchen');
  });

  it('has no buttons or count until the page’s script runs, and nothing at all without slides', () => {
    const out = rendered({ slides: SLIDES });
    expect(out).not.toMatch(/<button|so-carousel__controls|role="status"/);
    for (const empty of [{}, { slides: [] }]) {
      const none = rendered(empty);
      expect(none).not.toMatch(/<ul|so-carousel/);
      expect(tags(none, 'h2')).toEqual(['Featured projects']);
    }
  });

  it('is still named when its heading is cleared', () => {
    expect(list(rendered({ heading: '', slides: SLIDES }))![1]).toContain('aria-label="Slides"');
  });

  it('names a list without a heading in the language of the site', async () => {
    const s = structuredClone(bundle.state);
    s.site.language = 'ar';
    const home = s.pages[s.site.homePageId];
    const placed = Object.values(home.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === bundle.defs['media.carousel'].id
    ) as InstanceNode;
    placed.props = { heading: '', slides: SLIDES };
    home.rootIds = [placed.id];
    expect(list(await renderRoute(s, s.site.homePageId))![1]).toContain('aria-label="الشرائح"');
  });
});

describe('styles of one repeated item (#81)', () => {
  /** The opening tag of each element carrying the node's class, in rendered order. */
  const opening = (out: string, componentId: ComponentId, nodeId: string) =>
    [...out.matchAll(/<(li|div)\b[^>]*>/g)].map((m) => m[0]).filter((t) => classed(partClass(componentId, nodeId)).test(t));

  const cases = [
    ['features.grid', 'card', 'items', 'card', { title: 'Reading group' }, { title: 'Poetry evening' }],
    ['pricing.plans', 'plan', 'plans', 'plan', { name: 'Consultation' }, { name: 'Design' }],
    ['testimonials.grid', 'card', 'items', 'card', { quote: 'One' }, { quote: 'Two' }],
    ['testimonials.grid', 'featuredCard', 'items', 'card--featured', { quote: 'One', featured: true }, { quote: 'Two', featured: true }]
  ] as const;
  type Case = (typeof cases)[number];
  const items = (c: Case) => [
    { id: 'i_reading', ...c[4] },
    { id: 'i_poetry', ...c[5] }
  ];
  /** The item's class for the second item's part, as a placement styling that one item hands it. */
  const so_oi = (c: Case) => ({ i_poetry: { [c[1]]: 'so-oi-test' } });
  /** The opening tags of the part's elements, the items in order or reordered, with that class handed over. */
  const shownIn = (c: Case, reordered: boolean) => {
    const [a, b] = items(c);
    return opening(html(c[0], { [c[2]]: reordered ? [b, a] : [a, b], so_oi: so_oi(c) }), c[0], c[3]);
  };
  const putsItemClass = (c: Case) => {
    expect(shownIn(c, false).map((t) => classed('so-oi-test').test(t))).toEqual([false, true]);
    // Reordered, the class stays with the item, not the position.
    expect(shownIn(c, true).map((t) => classed('so-oi-test').test(t))).toEqual([true, false]);
  };
  for (const c of cases) {
    it(`${c[0]} renders each item’s ${c[1]} with the part’s class`, () => {
      expect(shownIn(c, false)).toHaveLength(2);
      expect(shownIn(c, true)).toHaveLength(2);
    });
    const title = `${c[0]} puts the item class on that item’s ${c[1]} only, wherever it is in the list`;
    it(title, () => putsItemClass(c));
  }
});

describe('the buttons of a Call to action and the Heroes are parts (#2892)', () => {
  /** The opening tag of each link in the markup. */
  const links = (out: string) => [...out.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
  const cases = [
    ['cta.banner', 'action', 'link'],
    ['hero.centered', 'action', 'secondaryAction'],
    ['hero.split', 'action', 'secondaryAction'],
    ['hero.screenshot', 'action', 'secondaryAction']
  ] as const;
  for (const [componentId, primary, secondary] of cases) {
    it(`${componentId} puts the ${primary} and ${secondary} parts’ classes on the buttons themselves`, () => {
      const out = html(componentId, {
        primaryLabel: 'Book a visit',
        primaryLink: { href: '/book/' },
        secondaryLabel: 'See our work',
        secondaryLink: { href: '/work/' },
        so_o: { [primary]: 'so-o-test-first', [secondary]: 'so-o-test-second' }
      });
      // Each class is placed once, on the button itself.
      expect(out.match(/so-o-test-first/g)).toHaveLength(1);
      expect(out.match(/so-o-test-second/g)).toHaveLength(1);
      const first = links(out).filter((t) => classed('so-o-test-first').test(t));
      const second = links(out).filter((t) => classed('so-o-test-second').test(t));
      expect(first).toHaveLength(1);
      expect(first[0]).toContain('href="/book/"');
      expect(first[0]).toMatch(classed('so-btn'));
      expect(second).toHaveLength(1);
      expect(second[0]).toContain('href="/work/"');
      // Without a placement's classes, neither button carries one.
      expect(html(componentId, { primaryLink: { href: '/book/' }, secondaryLink: { href: '/work/' } })).not.toMatch(/so-o-test/);
      expect(bundle.defs[componentId].parts[primary]).toMatchObject({ nodeId: primary });
      expect(bundle.defs[componentId].parts[secondary]).toMatchObject({ nodeId: secondary });
    });
  }
});

describe('the Posts section and Featured post (#2626)', () => {
  /** A row as the generated page hands an entry feed's to the section, with a picture unless `image` says otherwise. */
  const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id,
    pageLink: { href: `/blog/${id}/` },
    title,
    date: '2026-04-01',
    dateLabel: 'April 1, 2026',
    byline: 'Ana Ruiz',
    excerpt: `All about ${title}.`,
    image: { src: `/assets/${id}.jpg`, alt: `${title} photo`, width: 1200, height: 800 },
    category: 'Studio news',
    ...extra
  });
  // The second has no picture.
  const ROWS = [
    row('kiln', 'New kiln', { date: '2026-04-04', dateLabel: 'April 4, 2026' }),
    row('glaze', 'Glaze night', { image: { src: '', alt: '' }, date: '2026-04-03', dateLabel: 'April 3, 2026' }),
    row('wheel', 'Wheel basics', { date: '2026-04-02', dateLabel: 'April 2, 2026' }),
    row('open', 'Open studio')
  ];
  const posts = (layout: string, props: Record<string, unknown> = {}) =>
    html('blog.posts', { items: ROWS, variant_layout: layout, ...props });
  /** Each card's classes, in order. */
  const cards = (out: string) => [...out.matchAll(/<article class="([^"]*)"/g)].map((m) => m[1].split(/\s+/));
  const items = (out: string) => [...out.matchAll(/<li class="([^"]*)"/g)].map((m) => m[1].split(/\s+/));

  it('offers the layouts the collection index offers but Full post, under the same names, Grid by default', () => {
    const axis = bundle.defs['blog.posts'].variantAxes!.layout;
    expect(axis).toMatchObject({ prop: 'variant_layout', default: 'grid' });
    expect(Object.keys(axis.options)).toEqual(ARCHIVE_LAYOUTS.filter((l) => l !== 'full'));
    for (const [id, option] of Object.entries(axis.options))
      expect(option.label, id).toBe(ARCHIVE_LAYOUT_OPTIONS[id as keyof typeof ARCHIVE_LAYOUT_OPTIONS].label);
    // Its one Layout: the option Post grid had beside it is gone.
    expect(Object.keys(bundle.defs['blog.posts'].variantAxes!)).toEqual(['tone', 'layout']);
    // Featured post names its two arrangements as the index does.
    const featured = bundle.defs['blog.featured'].variantAxes!.layout;
    expect(featured.default).toBe('image-left');
    expect(Object.fromEntries(Object.entries(featured.options).map(([id, o]) => [id, o.label]))).toEqual({
      'image-left': ARCHIVE_LAYOUT_OPTIONS['image-left'].label,
      standard: ARCHIVE_LAYOUT_OPTIONS.standard.label
    });
  });

  it('draws every layout with each entry in order, its title the card’s one link, and its date as a date', () => {
    for (const layout of Object.keys(bundle.defs['blog.posts'].variantAxes!.layout.options)) {
      const out = posts(layout);
      expect(out, layout).toMatch(classed(`posts--layout-${layout}`));
      const links = [...out.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
      expect(links, layout).toEqual(ROWS.map((r) => [r.pageLink.href, r.title]));
      // Each entry's own date, as a date.
      expect(
        [...out.matchAll(/<time datetime="([^"]+)"[^>]*>([^<]+)<\/time>/g)].map((m) => [m[1], m[2]]),
        layout
      ).toEqual(ROWS.map((r) => [r.date, r.dateLabel]));
      expect(EMPTY_HEADING.test(out), layout).toBe(false);
    }
  });

  it('puts each picture where its layout does, and none in Text only', () => {
    expect(posts('text')).not.toContain('<img');
    for (const layout of ['standard', 'image-left', 'image-right', 'alternating', 'grid', 'masonry', 'featured'])
      expect((posts(layout).match(/<img\b/g) ?? []).length, layout).toBe(3);
    // Each layout's own shape, another chosen, and none in Masonry, which keeps each picture's own.
    expect(posts('standard')).toMatch(classed('posts--shape-16-9'));
    expect(posts('grid')).toMatch(classed('posts--shape-3-2'));
    expect(posts('grid', { imageShape: '1/1' })).toMatch(classed('posts--shape-1-1'));
    expect(posts('masonry', { imageShape: '1/1' })).not.toContain('posts--shape-');
    expect(posts('text', { imageShape: '1/1' })).not.toContain('posts--shape-');
    // Beside the text only where there is a picture; Alternating turns every second entry, counting every entry.
    const alternating = cards(posts('alternating'));
    expect(alternating.map((c) => c.includes('posts__card--side'))).toEqual([true, false, true, true]);
    expect(alternating.map((c) => c.includes('posts__card--flip'))).toEqual([false, false, false, true]);
    for (const layout of ['image-left', 'image-right']) {
      expect(
        cards(posts(layout)).map((c) => c.includes('posts__card--side')),
        layout
      ).toEqual([true, false, true, true]);
      // Their side is the layout's own, whichever way the page's text runs (CSS), never a card's turn.
      expect(
        cards(posts(layout)).some((c) => c.includes('posts__card--flip')),
        layout
      ).toBe(false);
    }
    // Featured first: the newest entry leads across every column, beside its picture; the rest are cards.
    const featured = posts('featured');
    expect(items(featured).map((c) => c.includes('posts__item--lead'))).toEqual([true, false, false, false]);
    expect(cards(featured)[0]).toEqual(expect.arrayContaining(['posts__card--lead', 'posts__card--split']));
    expect(
      cards(featured)
        .slice(1)
        .some((c) => c.includes('posts__card--lead'))
    ).toBe(false);
    // A lead without a picture has its text across the card.
    const bare = cards(html('blog.posts', { items: [ROWS[1], ROWS[0]], variant_layout: 'featured' }));
    expect(bare[0]).toContain('posts__card--lead');
    expect(bare[0]).not.toContain('posts__card--split');
    // The columns chosen, which only the layouts in columns read.
    for (const layout of ['grid', 'masonry', 'featured'])
      for (const columns of ['2', '4'])
        expect(posts(layout, { columns }), `${layout} ${columns}`).toMatch(classed(`posts__list--columns-${columns}`));
    for (const layout of ['standard', 'image-left', 'text'])
      expect(posts(layout, { columns: '4' }), layout).toMatch(classed('posts__list--columns-3'));
  });

  it('shows of each entry only what it is set to, and a Read more cue only when asked', () => {
    const FIELDS = { showCategories: 'Studio news', showAuthor: 'Ana Ruiz', showDate: 'April 4, 2026', showExcerpt: 'All about New kiln.' };
    const shown = (out: string) => Object.fromEntries(Object.entries(FIELDS).map(([setting, words]) => [setting, out.includes(words)]));
    const all = posts('grid');
    expect(shown(all)).toEqual({ showCategories: true, showAuthor: true, showDate: true, showExcerpt: true });
    expect(all).not.toMatch(classed('posts__more'));
    // Each setting takes its own field out, and only that one.
    for (const setting of Object.keys(FIELDS))
      expect(shown(posts('grid', { [setting]: false })), setting).toEqual({ ...shown(all), [setting]: false });
    const bare = posts('grid', { showExcerpt: false, showDate: false, showAuthor: false, showCategories: false });
    expect(bare).not.toMatch(classed('posts__meta'));
    expect(bare).toContain('New kiln');
    // The date alone keeps its line.
    expect(posts('text', { showAuthor: false })).toMatch(
      /<p class="posts__meta[^"]*"><span[^>]*><time datetime="2026-04-04"[^>]*>April 4, 2026<\/time><\/span>\s*<\/p>/
    );
    // Read more: a cue hidden from screen readers under every entry; the title stays each card's one link.
    const more = posts('grid', { showReadMore: true, readMoreLabel: 'Keep reading' });
    expect(more.match(/<span class="posts__more[^"]*" aria-hidden="true">Keep reading<\/span>/g)).toHaveLength(4);
    expect(more.match(/<a\b/g)).toHaveLength(4);
    expect(cards(more).every((c) => c.includes('posts__card--more'))).toBe(true);
    expect(posts('grid', { showReadMore: true, readMoreLabel: '  ' })).not.toMatch(classed('posts__more'));
  });

  it('lists no entry without a page to go to, and draws no list without entries', () => {
    const none = html('blog.posts', { items: [] });
    expect(none).toContain('Latest articles');
    expect(none).not.toContain('<ul');
    const out = html('blog.posts', { items: [row('draft', 'Nowhere', { pageLink: { href: '' } }), ROWS[0]], variant_layout: 'featured' });
    expect(out).not.toContain('Nowhere');
    // The lead is the first entry that is listed.
    expect(cards(out)[0]).toContain('posts__card--lead');
  });

  it('lists a collection’s newest published entries in the layout a placement chose, as the website renders them', async () => {
    let s = createStarterState('business', 'Test Studio', false);
    s = addPosts(s, [
      { entryId: 'en_old', title: 'Older post', publishedAt: '2026-01-01' },
      { entryId: 'en_new', title: 'Newest post', publishedAt: '2026-03-01' },
      { entryId: 'en_draft', title: 'Unfinished draft', publishedAt: '2026-04-01', draft: true }
    ]);
    const home = s.site.homePageId;
    s = applyOperations(s, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: home },
        componentId: 'blog.posts',
        variants: { layout: 'featured' },
        props: { heading: 'From the studio' }
      } as never
    ]).state;
    const out = await renderRoute(s, home);
    const section = /<section class="posts\b[\s\S]*?<\/section>/.exec(out)![0];
    expect(section).toMatch(classed('posts--layout-featured'));
    expect(section).not.toContain('Unfinished draft');
    expect([...section.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Newest post', 'Older post']);
    expect(cards(section)[0]).toContain('posts__card--lead');
  }, 60_000);

  it('keeps Featured post’s picture beside its text in Image left, and above it in Standard', () => {
    const one = [{ ...ROWS[0], image: { ...ROWS[0].image, srcset: '/assets/kiln-480w.jpg 480w, /assets/kiln.jpg 1200w' } }];
    expect(html('blog.featured', { items: one })).toMatch(classed('featured-post--layout-image-left'));
    expect(html('blog.featured', { items: one, variant_layout: 'standard' })).toMatch(classed('featured-post--layout-standard'));
    // Shown half the card's width beside the text, and the whole width above it.
    expect(html('blog.featured', { items: one })).toContain('sizes="auto, (min-width: 1280px) 584px');
    expect(html('blog.featured', { items: one, variant_layout: 'standard' })).toContain('sizes="auto, (min-width: 1280px) 1200px');
  });
});
