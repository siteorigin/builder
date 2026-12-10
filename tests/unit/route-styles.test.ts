/**
 * The website loads each page's own rules, and each collection layout's, in a stylesheet its route imports, beside a
 * site.css every page shares (#5314): the shared header's and footer's rules, any rule of a class two trees share, and
 * the site-wide rules. The editor's preview, and a site with Custom CSS, keep every rule in site.css.
 */
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ROUTE_CSS_PREFIX, STYLES_DIR, generateProject, generateSiteCss, pageFile, routeCssFile } from '@generator/index';
import { GenerationCache } from '@generator/cache';

const SITE_CSS = `${STYLES_DIR}/site.css`;
const ABOUT = 'pg_about';
const page = (id: string): OwnerRef => ({ kind: 'page', id });
const HEADER: OwnerRef = { kind: 'shell', id: 'header' };
const TEMPLATE: OwnerRef = { kind: 'template', id: 'posts' };

const insert = (owner: OwnerRef, newNodeId: string): EditOperation =>
  ({ type: 'node.insert', owner, parentId: null, primitive: 'container', newNodeId }) as EditOperation;
const style = (owner: OwnerRef, nodeId: string, property: string, value: unknown): EditOperation =>
  ({ type: 'node.setStyle', owner, nodeId, scope: 'base', property, value }) as EditOperation;

/** A blank site whose Home and About each hold a container with a padding of its own, and a styled shared header. */
function site(): ProjectState {
  const s = createStarterState('blank', 'Plain', false);
  const home = s.site.homePageId;
  return applyOperations(s, [
    { type: 'page.create', pageId: ABOUT, title: 'About', route: '/about/' },
    insert(page(home), 'n_homebox'),
    style(page(home), 'n_homebox', 'paddingBlock', '48px'),
    insert(page(ABOUT), 'n_aboutbox'),
    style(page(ABOUT), 'n_aboutbox', 'paddingBlock', '72px'),
    insert(HEADER, 'n_headbox'),
    style(HEADER, 'n_headbox', 'paddingBlock', '12px')
  ] as EditOperation[]).state;
}

/** The same site with a Posts collection of two entries, whose layout's container has a padding of its own. */
function withPosts(s: ProjectState): ProjectState {
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', kind: 'editorial', route: '/posts/' },
    insert(TEMPLATE, 'n_postbox'),
    style(TEMPLATE, 'n_postbox', 'paddingBlock', '24px'),
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'First', publishedAt: '2026-01-02', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_second', title: 'Second', publishedAt: '2026-01-03', draft: false }
  ] as EditOperation[]).state;
}

const routeSheets = (files: Map<string, string>) => [...files.keys()].filter((p) => p.startsWith(ROUTE_CSS_PREFIX)).sort();

/** The stylesheets a route's module imports, as project paths. */
function cssImports(files: Map<string, string>, file: string): string[] {
  return [...(files.get(file) ?? '').matchAll(/^\timport (['"])([^'"]+\.css)\1;$/gm)].map((m) => posix.join(posix.dirname(file), m[2]));
}

/** Every route module that imports `sheet`. */
const importers = (files: Map<string, string>, sheet: string) =>
  [...files.keys()].filter((f) => f.startsWith('src/routes/') && cssImports(files, f).includes(sheet)).sort();

/** Each rule's selector line, as many times as a stylesheet writes it. */
const selectors = (css: string) =>
  css
    .split('\n')
    .filter((line) => /\{$/.test(line) && !/^\s*@/.test(line))
    .map((line) => line.trim())
    .sort();

describe('route stylesheets on the website (#5314)', () => {
  it("writes each page's own rules to a stylesheet its page imports first, and keeps the shell's in site.css", () => {
    const s = site();
    const files = generateProject(s);
    const home = routeCssFile({ kind: 'page', id: s.site.homePageId });
    const about = routeCssFile({ kind: 'page', id: ABOUT });
    expect(routeSheets(files)).toEqual([about, home].sort());
    expect(files.get(home)).toContain('.so-n-n_homebox {');
    expect(files.get(home)).not.toContain('n_aboutbox');
    expect(files.get(about)).toContain('.so-n-n_aboutbox {');
    expect(files.get(about)).not.toContain('n_homebox');
    const shared = files.get(SITE_CSS)!;
    expect(shared).toContain('.so-n-n_headbox {');
    expect(shared).not.toContain('n_homebox');
    expect(shared).not.toContain('n_aboutbox');
    // The page's module imports its own and no other, before anything else of its script.
    const homeFile = pageFile(s.pages[s.site.homePageId]);
    expect(cssImports(files, homeFile)).toEqual([home]);
    expect(importers(files, about)).toEqual([pageFile(s.pages[ABOUT])]);
    expect(files.get(homeFile)!.split('<script>\n')[1].startsWith('\timport ')).toBe(true);
    expect(files.get(homeFile)!.split('<script>\n')[1].split('\n')[0]).toBe(
      `\timport "../lib/siteorigin/styles/route-page-${s.site.homePageId}.css";`
    );
  });

  it('names each stylesheet by its owner, plain IDs as they read and any other spelled out', () => {
    expect(routeCssFile({ kind: 'page', id: 'pg_abc123' })).toBe(`${ROUTE_CSS_PREFIX}page-pg_abc123.css`);
    expect(routeCssFile({ kind: 'template', id: 'case-studies' })).toBe(`${ROUTE_CSS_PREFIX}entry-case-studies.css`);
    expect(routeCssFile({ kind: 'archive', id: 'posts' })).toBe(`${ROUTE_CSS_PREFIX}archive-posts.css`);
    const odd = ['Posts', 'posts.', 'a--b', 'x--1', 'é', '../up'].map((id) => routeCssFile({ kind: 'page', id }));
    for (const file of odd) expect(file).toMatch(/^src\/lib\/siteorigin\/styles\/route-page-x--[0-9a-z]+\.css$/);
    expect(new Set([...odd, routeCssFile({ kind: 'page', id: 'posts' })]).size).toBe(odd.length + 1);
  });

  it('holds between them every rule the whole site.css holds, each once', () => {
    const s = withPosts(site());
    const files = generateProject(s);
    const split = [files.get(SITE_CSS)!, ...routeSheets(files).map((p) => files.get(p)!)].join('\n');
    expect(selectors(split)).toEqual(selectors(generateSiteCss(s)));
  });

  it('gives a collection one stylesheet that each of its entry pages imports', () => {
    const s = withPosts(site());
    const files = generateProject(s);
    const sheet = routeCssFile({ kind: 'template', id: 'posts' });
    expect(files.get(sheet)).toContain('.so-n-n_postbox {');
    expect(files.get(SITE_CSS)).not.toContain('n_postbox');
    const entries = importers(files, sheet);
    expect(entries).toHaveLength(2);
    expect(entries.every((f) => f.endsWith('/+page.svelte'))).toBe(true);
  });

  it("gives a collection's archive layout a stylesheet its archive pages import", () => {
    let s = withPosts(site());
    s = structuredClone(s);
    s.collections.posts.settings.archiveTemplate = {
      rootIds: ['n_archbox'],
      nodes: { n_archbox: { id: 'n_archbox', kind: 'element', tag: 'div', children: [], styles: { base: { paddingBlock: '36px' } } } }
    } as never;
    const files = generateProject(s);
    const sheet = routeCssFile({ kind: 'archive', id: 'posts' });
    expect(files.get(sheet)).toContain('.so-n-n_archbox {');
    expect(files.get(SITE_CSS)).not.toContain('n_archbox');
    expect(importers(files, sheet).length).toBeGreaterThan(0);
    // Without a layout of its own the archive shows the ready-made cards, and imports none.
    const plain = generateProject(withPosts(site()));
    expect(routeSheets(plain)).not.toContain(sheet);
  });

  it('keeps in site.css the rules of a class another tree shares, and writes no stylesheet for a page with none left', () => {
    const s = applyOperations(site(), [
      insert(page(ABOUT), 'n_homebox'),
      style(page(ABOUT), 'n_homebox', 'paddingBlock', '80px')
    ] as EditOperation[]).state;
    const files = generateProject(s);
    const shared = files.get(SITE_CSS)!;
    // Both pages' rules for the class, in the order the whole site.css has them.
    expect(shared.match(/\.so-n-n_homebox \{/g)).toHaveLength(2);
    expect(files.get(routeCssFile({ kind: 'page', id: ABOUT }))).toContain('n_aboutbox');
    expect(routeSheets(files)).not.toContain(routeCssFile({ kind: 'page', id: s.site.homePageId }));
    expect(cssImports(files, pageFile(s.pages[s.site.homePageId]))).toEqual([]);
    // Two IDs that read as the same class are one class.
    const alike = structuredClone(site());
    const box = alike.pages[ABOUT].nodes.n_aboutbox;
    delete alike.pages[ABOUT].nodes.n_aboutbox;
    alike.pages[ABOUT].nodes['n_home.box'] = { ...box, id: 'n_home.box' } as never;
    alike.pages[ABOUT].rootIds = alike.pages[ABOUT].rootIds.map((id) => (id === 'n_aboutbox' ? 'n_home.box' : id));
    const home = structuredClone(alike.pages[alike.site.homePageId]);
    home.nodes['n_home-box'] = { ...home.nodes.n_homebox, id: 'n_home-box' } as never;
    delete home.nodes.n_homebox;
    home.rootIds = home.rootIds.map((id) => (id === 'n_homebox' ? 'n_home-box' : id));
    alike.pages[alike.site.homePageId] = home;
    const both = generateProject(alike);
    expect(both.get(SITE_CSS)!.match(/\.so-n-n_home-box \{/g)).toHaveLength(2);
    expect(routeSheets(both)).toEqual([]);
  });

  it("registers in site.css the paint variables a page's own stylesheet sets", () => {
    const s = applyOperations(site(), [
      style(page(ABOUT), 'n_aboutbox', 'backgroundImage', {
        layers: [
          { type: 'gradient', gradient: 'linear-gradient(red, blue)' },
          { type: 'color', color: '#336699' }
        ]
      })
    ] as EditOperation[]).state;
    const files = generateProject(s);
    const about = files.get(routeCssFile({ kind: 'page', id: ABOUT }))!;
    const registered = [...about.matchAll(/(--so-bg-paint-\d+):/g)].map((m) => m[1]);
    expect(registered.length).toBeGreaterThan(0);
    for (const name of registered) expect(files.get(SITE_CSS)).toContain(`@property ${name} {`);
    expect(about).not.toContain('@property');
  });

  it("moves a page's scroll motion to its own stylesheet, after its rules", () => {
    const s = applyOperations(site(), [
      {
        type: 'node.setScrollMotion',
        owner: page(ABOUT),
        nodeId: 'n_aboutbox',
        motion: { preset: 'rise', distance: 32, start: 10, end: 70 }
      }
    ] as EditOperation[]).state;
    const files = generateProject(s);
    const about = files.get(routeCssFile({ kind: 'page', id: ABOUT }))!;
    expect(about).toContain('@keyframes so-scroll-rise');
    expect(about.indexOf('animation-timeline: view()')).toBeGreaterThan(about.indexOf('.so-n-n_aboutbox {'));
    expect(files.get(SITE_CSS)).not.toContain('so-scroll-rise');
    expect(generateSiteCss(s)).toContain('so-scroll-rise');
  });

  it("keeps every rule in site.css in the editor's preview, and for a site with Custom CSS", () => {
    const s = withPosts(site());
    const dev = generateProject(s, { instrument: true });
    expect(routeSheets(dev)).toEqual([]);
    expect(dev.get(SITE_CSS)).toBe(generateSiteCss(s, true));
    expect(cssImports(dev, pageFile(s.pages[s.site.homePageId]))).toEqual([]);
    expect(importers(dev, routeCssFile({ kind: 'template', id: 'posts' }))).toEqual([]);
    const custom = structuredClone(s);
    custom.site.globalCss = '.so-n-n_homebox { color: red; }';
    const files = generateProject(custom);
    expect(routeSheets(files)).toEqual([]);
    expect(files.get(SITE_CSS)).toBe(generateSiteCss(custom));
    const imported = [...files.keys()].filter((f) => f.startsWith('src/routes/')).flatMap((f) => cssImports(files, f));
    expect(imported.filter((f) => f.startsWith(ROUTE_CSS_PREFIX))).toEqual([]);
  });

  it('makes again only the stylesheet of the page whose styles change, with the same bytes as a full run', () => {
    const cache = new GenerationCache();
    let s = site();
    generateProject(s, {}, cache);
    s = applyOperations(s, [style(page(ABOUT), 'n_aboutbox', 'paddingBlock', '96px')] as EditOperation[]).state;
    const files = generateProject(s, {}, cache);
    expect([...files]).toEqual([...generateProject(s)]);
    expect(cache.made).toContain(`route-css:page:${ABOUT}#clean`);
    expect(cache.made).not.toContain(`route-css:page:${s.site.homePageId}#clean`);
    expect(cache.made).not.toContain('site.css#clean');
  });
});
