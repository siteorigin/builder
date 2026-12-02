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
import { STYLES_DIR, defFile, generateProject, pageFile, resolveInstanceProps } from '@generator/index';
import { applyOperations } from '@engine/apply';
import { getTheme } from '@catalogue/index';
import { checkSvelteSource } from '../../src/main/codecheck';
import { addEntryList, addPosts } from './fixtures/entry-list-design';
import { entryRoute } from '@shared/collections';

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
  'block.audio',
  'contact.form',
  'site.search'
] as const;
type ComponentId = (typeof COMPONENTS)[number];

interface Rendered {
  render: (component: unknown, options: { props: Record<string, unknown> }) => { body: string };
  components: Record<string, unknown>;
}

const GEN = '\0gen:';

/** Every listed component, generated into one project and bundled for the server. */
async function bundleComponents(): Promise<{ module: Rendered; files: Map<string, string>; defs: Record<string, ComponentDefinition>; state: ProjectState; dir: string }> {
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
          if (id === '\0$app/state') return "export const page = { get route() { return { id: globalThis.soTestRouteId ?? '/' }; }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation') return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, ssr: true, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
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
          if (id === '\0$app/state') return "export const page = { get route() { return { id: globalThis.soTestRouteId ?? '/' }; }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation') return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, ssr: true, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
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


const tags = (markup: string, tag: string) => [...markup.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
const EMPTY_HEADING = /<h[1-6]\b[^>]*>\s*<\/h[1-6]>/;
/** Matches an element carrying this exact class (not just a class that starts with it). */
const classed = (cls: string) => new RegExp(`class="(?:[^"]*\\s)?${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s[^"]*)?"`);
/** The class the release gives an element of a section, `{block}__{element}` after the section's own class. */
const partClass = (componentId: ComponentId, element: string) => `${/^<[a-z]+\b[^>]*class="([^" ]+)/.exec(html(componentId).trim())![1]}__${element}`;

describe('stats.row', () => {
  it('puts each label (dt) before its figure (dd)', () => {
    const out = html('stats.row', { items: [{ id: 'a', value: '15', label: 'Years in practice' }, { id: 'b', value: '98%', label: 'Clients who return' }] });
    const list = tags(out, 'dl');
    expect(list).toHaveLength(1);
    const groups = [...list[0].matchAll(new RegExp(`<div class="[^"]*${partClass('stats.row', 'figure')}[^"]*">([\\s\\S]*?)<\\/div>`, 'g'))].map((m) => m[1].replace(/\s+/g, '').replace(/<\/?span[^>]*>/g, ''));
    expect(groups).toEqual([
      expect.stringMatching(/^<dt[^>]*>Yearsinpractice<\/dt><dd[^>]*>15<\/dd>$/),
      expect.stringMatching(/^<dt[^>]*>Clientswhoreturn<\/dt><dd[^>]*>98%<\/dd>$/)
    ]);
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
    expect(tags(out, 'dl')[0].replace(/\s+/g, '').replace(/<\/?span[^>]*>/g, '')).toMatch(/^<dt[^>]*>Firstmeetingtofinaldrawings<\/dt><dd[^>]*>6–10weeks<\/dd>$/);
    expect(html('block.stat', { footnote: '' })).not.toMatch(classed(partClass('block.stat', 'footnote')));
    expect(html('block.stat', { footnote: 'Since 2015' })).toContain('>Since 2015<');
  });

  it('callout box: its heading, text and button', () => {
    const out = html('block.callout', { actionLink: { href: '/contact/' } });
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
    expect(authoredHtml('block.signup', { endpoint: 'https://formspree.io/f/abc123' })).toMatch(/<form[^>]*action="https:\/\/formspree\.io\/f\/abc123"/);
  });

  it('compact video: a figure with the player, which loads nothing from the host before Play, and a caption only when set', () => {
    const out = authoredHtml('block.video', { url: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, title: 'Studio tour' });
    expect(out).toMatch(/^\s*<figure class="so-video-block so-video-block--tone-default/);
    expect(tags(out, 'a')[0]).toContain('Studio tour');
    // The watch link is the only address of the host: nothing is loaded from it.
    expect(out).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(out.replace(/ href="https:\/\/www\.youtube\.com\/[^"]*"/, '')).not.toMatch(/<iframe|<button|youtube\.com|youtube-nocookie|ytimg/);
    expect(out).not.toContain('<figcaption');
    expect(tags(authoredHtml('block.video', { caption: 'Our studio, filmed in spring' }), 'figcaption')).toEqual(['Our studio, filmed in spring']);
  });
});

describe('the audio player (#1945)', () => {
  const recording = { id: 'a_rec', name: 'Interview', file: 'static/assets/interview-1a2b3c4d.m4a', mime: 'audio/mp4', bytes: 5729, hash: 'h', kind: 'audio' as const, duration: 1.5, originalName: 'Interview.m4a', createdAt: '' };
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
    expect(played('block.audio', { audio: { url: 'https://cdn.example.org/ep-12.mp3?dl=0' } })).toContain('src="https://cdn.example.org/ep-12.mp3?dl=0"');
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
    const links = { links: [link('about'), link('team')], contact: [link('email'), link('call')], legal: [link('privacy'), link('terms')], social, so_o };
    const labels = ['about', 'team', 'email', 'call', 'privacy', 'terms'];
    try {
      // The page being shown, in each group in turn: its link alone is current.
      for (const shown of ['about', 'call', 'privacy']) {
        route.soTestRouteId = `/${shown}`;
        const anchors = [...html('shell.footer', links).matchAll(/<a\b([^>]*)>([^<]*)</g)].map(([, attrs, text]) => [
          text.trim() || 'icon',
          (attrs.match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter((c) => c.startsWith('p-')).join(' '),
          attrs.match(/aria-current="([^"]*)"/)?.[1] ?? null
        ]);
        expect(anchors, shown).toEqual([['icon', '', null], ...labels.map((l) => (l === shown ? [l, 'p-link p-current', 'page'] : [l, 'p-link', null]))]);
      }
    } finally {
      delete route.soTestRouteId;
    }
  });

  it('renders a link group only while its list has links', () => {
    expect(groups(html('shell.footer', { links: [], contact: [link('email')] }))).toEqual([{ tag: 'div', label: undefined, heading: 'Contact', links: ['email'] }]);
    expect(groups(html('shell.footer', { links: [link('about')], contact: [] }))).toEqual([{ tag: 'nav', label: 'Explore', heading: 'Explore', links: ['about'] }]);
    const neither = html('shell.footer', { links: [], contact: [] });
    expect(neither).not.toContain('<nav');
    expect(neither).not.toContain('<h2');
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

  it.each(levelled.filter(([id]) => ['contact.form', 'site.search', 'data.table', 'media.video', 'block.signup'].includes(id)))('%s falls back to its own level for a value that names no heading', (componentId, tag) => {
    const text = `Heading of ${componentId}`;
    expect(tags(html(componentId, { heading: text, headingLevel: 'div' }), tag)).toEqual([text]);
  });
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
    it.each(LEVELS)(`${pack}'s %s offers Heading 1 to 6, defaulting to its own level, in code the assistant's check accepts`, async (componentId, tag) => {
      const def = getTheme(pack).components.find((c) => c.componentId === componentId)!;
      const schema = def.properties.headingLevel;
      expect(schema).toMatchObject({ type: 'enum', default: tag });
      expect(schema?.type === 'enum' && schema.options.map((o) => o.value)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
      for (const level of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) expect(def.source).toMatch(new RegExp(`<${level} data-so-text=\\{so_text\\?\\.\\('heading'\\)\\}`));
      // A copy the assistant makes of it is held to the strict check, which refuses a computed tag.
      expect((await checkSvelteSource(def.source!, { strict: true })).filter((p) => /tag is computed/.test(p.message))).toEqual([]);
    });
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

  it.each(['features.grid', 'team.grid', 'media.gallery'] as const)('%s keeps the heading group for any one of its texts and drops it when all are cleared', (componentId) => {
    const intro = classed(partClass(componentId, 'intro'));
    const none = { eyebrow: '', heading: '', lead: '' };
    for (const [field, value] of [['eyebrow', 'Eyebrow only'], ['heading', 'Heading only'], ['lead', 'Lead only']]) {
      const out = html(componentId, { ...none, [field]: value });
      expect(out).toMatch(intro);
      expect(out).toContain(`>${value}<`);
    }
    expect(html(componentId, none)).not.toMatch(intro);
    expect(html(componentId, { ...none, heading: '   ' })).not.toMatch(intro);
  });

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
  it.each(['hero.centered', 'hero.split', 'cta.banner'] as const)('%s renders the actions row for either label and leaves it out when both are cleared', (componentId) => {
    const actions = classed(partClass(componentId, 'actions'));
    const buttons = (out: string) => [...out.matchAll(/<(?:a|span)\b[^>]*class="[^"]*so-btn[^"]*"[^>]*>([^<]*)<\/(?:a|span)>/g)].map((m) => m[1]);
    // Resolved links, as the export passes them: a button shows only with a destination.
    const to = { href: '/contact/' };
    for (const [primaryLabel, secondaryLabel] of [['Go', ''], ['', 'More'], ['Go', 'More']]) {
      const out = html(componentId, { primaryLabel, secondaryLabel, primaryLink: to, secondaryLink: to });
      expect(out).toMatch(actions);
      expect(buttons(out)).toEqual([primaryLabel, secondaryLabel].filter(Boolean));
    }
    for (const blank of ['', '  ']) expect(html(componentId, { primaryLabel: blank, secondaryLabel: '', primaryLink: to, secondaryLink: to })).not.toMatch(actions);
    // A label with nowhere to go leaves no button for visitors.
    expect(buttons(html(componentId, { primaryLabel: 'Go', secondaryLabel: 'More', primaryLink: null, secondaryLink: null }))).toEqual([]);
    expect(buttons(html(componentId, { primaryLabel: 'Go', secondaryLabel: 'More', primaryLink: to, secondaryLink: null }))).toEqual(['Go']);
  });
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
    bundle.state.assets.assets['as_hannah'] = { id: 'as_hannah', name: 'Hannah', file: 'static/media/hannah.jpg', mime: 'image/jpeg', bytes: 1, width: 400, height: 500, hash: 'h', kind: 'image', createdAt: '' } as never;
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
    expect(people[0]).toMatch(/^<img\b[^>]*src="\/media\/hannah\.jpg"[^>]*alt="Hannah Wells smiling"[^>]*\/?> <h3\b[^>]*><span\b[^>]*>Hannah Wells<\/span><\/h3> <p\b[^>]*>Founder<\/p>$/);
    expect(people[1]).toMatch(/^<h3\b[^>]*><span\b[^>]*>Marcus Lee<\/span><\/h3> <p\b[^>]*>Project manager<\/p>$/);
    expect(people[2]).toMatch(/^<h3\b[^>]*><span\b[^>]*>Sofia Alvarez<\/span><\/h3>$/);
  });
  it('links a name to the person\'s profile when they have a link, and leaves it as text when not', () => {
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
    const noAlt = brand(html('shell.header', { siteName: ' Test Studio ', logo: { src: '/media/logo.svg', alt: '' }, showSiteName: false }));
    expect(noAlt).toMatch(/^<a\b[^>]*aria-label="Test Studio"/);
    const blankName = brand(html('shell.header', { siteName: '  ', logo, showSiteName: true }));
    expect(blankName).toMatch(/^<a\b[^>]*><img\b[^>]*alt="Studio wordmark"[^>]*\/?><\/a>$/);
  });

  it('asks for a logo only as wide as its small slot, so a photo logo loads a small copy (#170)', () => {
    const photo = (width?: number, height?: number) => ({ src: '/assets/dining.jpg', alt: 'Dining room', width, height, srcset: '/assets/dining-160w.jpg 160w, /assets/dining-480w.jpg 480w, /assets/dining.jpg 1536w' });
    const sizes = (image: Record<string, unknown>) => brand(html('shell.header', { siteName: 'Test Studio', logo: image, showSiteName: false })).match(/<img\b[^>]*\bsizes="([^"]*)"/)?.[1];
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
    const wordmark = { src: '/assets/mark.png', alt: 'Studio wordmark', width: 2400, height: 400, srcset: '/assets/mark-480w.png 480w, /assets/mark.png 2400w' };
    const img = (props: Record<string, unknown>) => brand(html('shell.header', { siteName: 'Test Studio', logo: wordmark, showSiteName: false, ...props })).match(/<img\b[^>]*>/)![0];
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
    const squareAt = (logoSize: string) => sizesOf(brand(html('shell.header', { siteName: 'Test Studio', logo: square, showSiteName: false, logoSize })).match(/<img\b[^>]*>/)![0]);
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
      const text = (markup: string) => markup.replace(/<span\b[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '').replace(/\u2060/g, '').replace(/\s+/g, ' ').trim();
      const attr = (attrs: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
      const links = [...bar.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({ href: attr(attrs, 'href'), target: attr(attrs, 'target'), rel: attr(attrs, 'rel'), label: text(inner) }));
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
      const props = { siteName: 'Test Studio', links: menu, notice: `  ${closed}  `, ctaLabel: 'Book a call', ctaLink: { type: 'page', target: contactId() } };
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
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: 'Opening hours', noticeLink: { type: 'none', target: '' } }))?.links).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: '  ', noticeLink: link }))?.links).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLink: link }))?.links).toEqual([]);
      expect(notice(authoredHtml('shell.header', { notice: closed, noticeLabel: ' Opening hours ', noticeLink: link }))?.links).toEqual([{ href: '/contact/', target: undefined, rel: undefined, label: 'Opening hours' }]);
      // Clearing the words removes the notice, link and all.
      for (const blank of ['', '  ']) expect(notice(authoredHtml('shell.header', { notice: blank, noticeLabel: 'Opening hours', noticeLink: link }))).toBeNull();
      const away = notice(authoredHtml('shell.header', { notice: closed, noticeLabel: 'Map', noticeLink: { type: 'url', target: 'https://maps.example.com/studio', newTab: true } }));
      expect(away?.links).toEqual([{ href: 'https://maps.example.com/studio', target: '_blank', rel: 'noopener noreferrer', label: 'Map' }]);
    });

    it('says what its links to other sites are, after a new tab’s own tokens (#582)', () => {
      const shop = (rel: string[], newTab = false) => ({ type: 'url', target: 'https://shop.example/', ...(newTab ? { newTab } : {}), rel });
      const out = authoredHtml('shell.header', {
        siteName: 'Test Studio',
        notice: closed,
        noticeLabel: 'Sale',
        noticeLink: shop(['sponsored'], true),
        links: [{ id: 'l1', label: 'Shop', link: shop(['ugc', 'nofollow']) }],
        ctaLabel: 'Buy',
        ctaLink: shop(['sponsored'])
      });
      expect(notice(out)?.links).toEqual([{ href: 'https://shop.example/', target: '_blank', rel: 'noopener noreferrer sponsored', label: 'Sale' }]);
      expect(out).toMatch(/<a\b[^>]*href="https:\/\/shop\.example\/" rel="nofollow ugc"[^>]*>(?:\s*<span\b[^>]*>)*Shop</);
      expect(out).toMatch(/<a class="so-btn so-btn--primary so-header__cta[^"]*" href="https:\/\/shop\.example\/" rel="sponsored"[^>]*>Buy<\/a>/);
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
    const partsOf = (cls: string) => cls.split(/\s+/).filter((c) => c.startsWith('p-')).join(' ');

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
    const labels = (out: string) => [...out.matchAll(/<a\b[^>]*class="([^"]*so-header__link[^"]*)"[^>]*>[\s\S]*?so-header__label-text[^>]*>([^<]*)</g)].map(([, cls, label]) => [label, partsOf(cls)]);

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
      const out = html('shell.header', { siteName: 'Test Studio', logo: { src: '/media/logo.svg', alt: 'Studio' }, showSiteName: false, so_o });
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
      const flat = nav(authoredHtml('shell.header', { links: [{ id: 'l1', label: 'About', link: link('/about/') }, { id: 'l2', label: 'Contact', link: link('/contact/'), sub: false }] }));
      expect(flat).toBe('<ul class="so-header__list"><li><a href="/about/">About</a></li><li><a href="/contact/">Contact</a></li></ul>');
      const leading = nav(authoredHtml('shell.header', { links: [{ id: 'l1', label: 'About', link: link('/about/'), sub: true }, { id: 'l2', label: 'Contact', link: link('/contact/'), sub: true }] }));
      expect(leading).toBe(`<ul class="so-header__list"><li class="so-header__group"><a href="/about/">About</a>${toggle('0', 'About')}<ul id="so-sub:0" class="so-header__sub"><li><a href="/contact/">Contact</a></li></ul></li></ul>`);
      // Items stored before submenus existed have no mark: they are top-level links.
      expect(nav(authoredHtml('shell.header', { links: [{ id: 'l1', label: 'About', link: link('/about/') }] }))).toBe('<ul class="so-header__list"><li><a href="/about/">About</a></li></ul>');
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
      expect(field.type === 'list' && field.fields.sub).toMatchObject({ type: 'boolean', default: false, label: 'Show under the link above' });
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
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_flight' }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs, heading: 'Flight control' } },
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs, heading: 'Welcome' } }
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
    expect(items[0]).toMatch(/^<a class="intro__crumb-link[^"]*" href="\/">[^<]+<\/a><span class="intro__crumb-sep[^"]*" aria-hidden="true">\/<\/span>$/);
    expect(items[1]).toMatch(/^<a class="intro__crumb-link[^"]*" href="\/systems\/">Systems<\/a><span class="intro__crumb-sep[^"]*" aria-hidden="true">\/<\/span>$/);
    expect(items[2]).toBe('<span aria-current="page">Flight control</span>');
    expect(tags(nav, 'ol')).toHaveLength(1);
  }, 60_000);

  it('shows nothing while switched off, which it is by default, and nothing on Home', async () => {
    expect(crumbs(await renderRoute(nestedSite(false), 'pg_flight'))).toBeUndefined();
    const on = nestedSite(true);
    expect(crumbs(await renderRoute(on, on.site.homePageId))).toBeUndefined();
    // Without a page to hand it down (the component on its own), there is nothing to show either.
    expect(crumbs(html('intro.page', { showBreadcrumbs: true }))).toBeUndefined();
    expect(bundle.defs['intro.page'].properties.showBreadcrumbs).toMatchObject({ type: 'boolean', default: false, label: 'Show breadcrumb' });
  }, 60_000);
});

describe('content.pages', () => {
  it('links every card to its page, named by the page title unless the card has its own, and leaves out a card whose page has gone', () => {
    const s = bundle.state;
    s.assets.assets.a_kitchen = { id: 'a_kitchen', name: 'kitchen.jpg', file: 'static/assets/kitchen.jpg', mime: 'image/jpeg', bytes: 1, width: 1200, height: 800, hash: 'x', kind: 'image', altSuggestion: 'An oak kitchen', createdAt: '' };
    s.pages.pg_kitchens = { ...structuredClone(s.pages[s.site.homePageId]), id: 'pg_kitchens', title: 'Kitchen renovations', route: '/projects/kitchens/', seo: { description: 'Three kitchens.', socialImage: 'a_kitchen' }, rootIds: [], nodes: {} };
    s.pages.pg_gardens = { ...structuredClone(s.pages[s.site.homePageId]), id: 'pg_gardens', title: 'Gardens', route: '/work/gardens/', seo: {}, rootIds: [], nodes: {} };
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
    expect([...out.matchAll(/<img\b[^>]*>/g)].map((m) => [/src="([^"]+)"/.exec(m[0])?.[1], /alt="([^"]*)"/.exec(m[0])?.[1]])).toEqual([['/assets/kitchen.jpg', 'An oak kitchen']]);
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
    s = addPosts(s, [
      { entryId: 'en_spring', title: 'Spring makers announced', publishedAt: '2099-03-02', author: 'Market team', excerpt: 'Twenty new stallholders.' },
      { entryId: 'en_winter', title: 'Winter opening hours', publishedAt: '2098-11-14' }
    ]);
    s = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: list, props: { heading: 'Market news' } }]).state;
    const route = (id: string, st: ProjectState) => entryRoute(st.collections.posts, st.collections.posts.entries[id]);
    const home = await renderRoute(s, s.site.homePageId);
    expect(cards(home, 'Market news').slice(0, 2)).toEqual([
      [route('en_spring', s), 'Spring makers announced', '2099-03-02', '2 March 2099'],
      [route('en_winter', s), 'Winter opening hours', '2098-11-14', '14 November 2098']
    ]);
    expect(home).toContain('>Market team<');
    expect(home).toContain('>Twenty new stallholders.<');
    const later = applyOperations(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', publishedAt: '2099-04-01' }]).state;
    expect(cards(await renderRoute(later, later.site.homePageId), 'Market news').slice(0, 2)).toEqual([
      [route('en_winter', later), 'Winter opening hours', '2099-04-01', '1 April 2099'],
      [route('en_spring', later), 'Spring makers announced', '2099-03-02', '2 March 2099']
    ]);
    // A post with no author or excerpt shows neither, nor an empty element for them.
    const winter = tags(home.slice(home.indexOf('>Market news<')), 'li').find((card) => card.includes('Winter opening hours'))!;
    expect(winter).not.toMatch(/<(p|span)\b[^>]*>\s*<\/\1>/);
  }, 60_000);
});
