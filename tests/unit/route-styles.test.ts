/**
 * The website loads each page's own rules, and each collection layout's, in a stylesheet its route imports, beside a
 * site.css every page shares (#5314): the shared header's and footer's rules, any rule of a class two trees share, and
 * the site-wide rules. The editor's preview, and a site with Custom CSS, keep every rule in site.css.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import {
  ROUTE_CSS_PREFIX,
  STYLES_DIR,
  generateProject,
  generateSiteCss,
  nestedOverrideClass,
  pageFile,
  routeCssFile
} from '@generator/index';
import { overrideClass } from '@shared/component-names';
import { defKey } from '@shared/component-paths';
import { projectDesign } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';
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

/** Every route stylesheet written has a module importing it, and every one a module imports is written. */
function expectPaired(files: Map<string, string>): void {
  const imported = new Set(
    [...files.keys()]
      .filter((f) => f.startsWith('src/routes/'))
      .flatMap((f) => cssImports(files, f).filter((p) => p.startsWith(ROUTE_CSS_PREFIX)))
  );
  expect([...imported].sort()).toEqual(routeSheets(files));
}

/** A code component of the project's with a part, Label, that a placement can style. */
function labelled(s: ProjectState): ComponentDefinition {
  const def = {
    id: 'project.label',
    componentId: 'project.label',
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: 'Label',
    description: '',
    category: 'custom',
    tags: [],
    icon: 'component',
    properties: {},
    parts: { root: { nodeId: 'root', label: 'Root' }, label: { nodeId: 'label', label: 'Label' } },
    source: '<script>\n\tlet { so_o } = $props();\n</script>\n\n<p class={so_o?.label}>Hi</p>\n',
    sourcePath: 'src/lib/siteorigin/custom/Label.svelte',
    provenance: { createdBy: 'user' },
    license: 'Project'
  } as unknown as ComponentDefinition;
  s.components[def.id] = def;
  return def;
}

const placement = (id: string, def: ComponentDefinition, color: string): InstanceNode =>
  ({ id, kind: 'instance', definitionId: def.id, props: {}, overrides: { label: { base: { color } } } }) as unknown as InstanceNode;

/** The site with About's box unstyled, which leaves About no rule of its own. */
function withoutAboutStyles(s: ProjectState): ProjectState {
  const out = structuredClone(s);
  delete (out.pages[ABOUT].nodes.n_aboutbox as { styles?: unknown }).styles;
  return out;
}

/**
 * Each rule as written, its declarations and the conditions around it (@media, @container, @supports) included, in the
 * order the stylesheet writes them.
 */
function rules(css: string): string[] {
  const out: string[] = [];
  const walk = (text: string, at: string[]) => {
    for (let i = 0; i < text.length;) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      let depth = 1;
      let end = open + 1;
      for (; end < text.length && depth; end++) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
      const head = text.slice(i, open).replace(/\s+/g, ' ').trim();
      const body = text.slice(open + 1, end - 1);
      if (/^@(media|container|supports)\b/.test(head)) walk(body, [...at, head]);
      else out.push(`${[...at, head].join(' > ')} { ${body.replace(/\s+/g, ' ').trim()} }`);
      i = end;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), []);
  return out;
}

/** Whether `part`'s rules come in `whole` in the same order. */
function inOrder(part: string[], whole: string[]): boolean {
  let at = 0;
  for (const rule of part) {
    at = whole.indexOf(rule, at);
    if (at < 0) return false;
    at++;
  }
  return true;
}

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

  it('holds between them every rule the whole site.css holds, each once and in its order', () => {
    // A responsive rule on About, and a class About and Home share, whose two rules keep their order in site.css.
    const s = applyOperations(withPosts(site()), [
      { type: 'node.setStyle', owner: page(ABOUT), nodeId: 'n_aboutbox', scope: 'phone', property: 'paddingBlock', value: '20px' },
      insert(page(ABOUT), 'n_homebox'),
      style(page(ABOUT), 'n_homebox', 'paddingBlock', '80px')
    ] as EditOperation[]).state;
    const files = generateProject(s);
    const whole = rules(generateSiteCss(s));
    const sheets = [files.get(SITE_CSS)!, ...routeSheets(files).map((p) => files.get(p)!)].map(rules);
    expect(sheets.flat().sort()).toEqual([...whole].sort());
    for (const sheet of sheets) expect(inOrder(sheet, whole)).toBe(true);
    expect(sheets.flat().some((r) => r.startsWith('@media') && r.includes('n_aboutbox') && r.includes('20px'))).toBe(true);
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
    // One entry a page, so the index runs to two pages, and each imports the layout's stylesheet.
    s.collections.posts.settings.pageSize = 1;
    const files = generateProject(s);
    const sheet = routeCssFile({ kind: 'archive', id: 'posts' });
    expect(files.get(sheet)).toContain('.so-n-n_archbox {');
    expect(files.get(SITE_CSS)).not.toContain('n_archbox');
    expect(importers(files, sheet)).toEqual(['src/routes/posts/+page.svelte', 'src/routes/posts/page/2/+page.svelte']);
    expectPaired(files);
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

  it('writes no stylesheet for a page whose address an archive page takes over', () => {
    let s = applyOperations(withPosts(site()), [
      { type: 'page.create', pageId: 'pg_old', title: 'Old', route: '/old/' },
      insert(page('pg_old'), 'n_oldbox'),
      style(page('pg_old'), 'n_oldbox', 'paddingBlock', '64px')
    ] as EditOperation[]).state;
    expect(routeSheets(generateProject(s))).toContain(routeCssFile({ kind: 'page', id: 'pg_old' }));
    // A draft at the address the Posts index's second page takes: the website has the archive page there.
    s = structuredClone(s);
    s.pages.pg_old.route = '/posts/page/2/';
    s.pages.pg_old.draft = true;
    s.collections.posts.settings.pageSize = 1;
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages.pg_old))).not.toContain('n_oldbox');
    expect(routeSheets(files)).not.toContain(routeCssFile({ kind: 'page', id: 'pg_old' }));
    expectPaired(files);
    const cache = new GenerationCache();
    generateProject(withPosts(site()), {}, cache);
    expect([...generateProject(s, {}, cache)]).toEqual([...files]);
  });

  it('keeps in site.css the rules of a page placement whose class a design hands a part of code it places', () => {
    const s = site();
    const label = labelled(s);
    const card = projectDesign(s, {
      componentId: 'project.card',
      name: 'Card',
      properties: {},
      parts: {},
      build: (b) => b.el('root', 'div', {}, [])
    });
    card.tree!.nodes.n_inner = placement('n_inner', label, '#123456');
    (card.tree!.nodes[card.tree!.rootIds[0]] as { children: string[] }).children.push('n_inner');
    const header = s.site.shell.header;
    header.nodes.n_card = { id: 'n_card', kind: 'instance', definitionId: card.id, props: {} } as unknown as InstanceNode;
    header.rootIds.push('n_card');
    // A placement on About whose ID spells out the class the design gives its Label's part.
    const id = `${defKey(card.id)}--n_inner`;
    s.pages[ABOUT].nodes[id] = placement(id, label, '#654321');
    s.pages[ABOUT].rootIds.push(id);
    const cls = overrideClass(id, 'label');
    expect(cls).toBe(nestedOverrideClass(card, 'n_inner', 'label'));
    const files = generateProject(s);
    expect(files.get(SITE_CSS)).toMatch(new RegExp(`\\.${cls}[^{]*\\{[^}]*#654321`));
    expect(files.get(routeCssFile({ kind: 'page', id: ABOUT }))).not.toContain(cls);
    expect(files.get(routeCssFile({ kind: 'page', id: ABOUT }))).toContain('n_aboutbox');
    expectPaired(files);
  });

  it("keeps in site.css the rules of a page's element whose class a code component's own source writes out", () => {
    const s = site();
    const badge = labelled(s);
    badge.source = '<p class="so-n-n_aboutbox">Badge</p>\n';
    s.site.shell.header.nodes.n_badge = { id: 'n_badge', kind: 'instance', definitionId: badge.id, props: {} } as unknown as InstanceNode;
    s.site.shell.header.rootIds.push('n_badge');
    const files = generateProject(s);
    expect(files.get(SITE_CSS)).toContain('.so-n-n_aboutbox {');
    // About has no rule of its own left, so no stylesheet, and Home keeps its own.
    expect(routeSheets(files)).toEqual([routeCssFile({ kind: 'page', id: s.site.homePageId })]);
    expectPaired(files);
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

  it('pairs each stylesheet with its importers through every change a cached run follows', () => {
    const cache = new GenerationCache();
    const steps: Array<[string, (s: ProjectState) => ProjectState]> = [
      ['start', (s) => s],
      ["About's only rules removed", (s) => withoutAboutStyles(s)],
      [
        'a rule on About again',
        (s) => applyOperations(s, [style(page(ABOUT), 'n_aboutbox', 'paddingBlock', '8px')] as EditOperation[]).state
      ],
      ['Custom CSS', (s) => applyOperations(s, [{ type: 'site.update', globalCss: 'p { color: red }' }] as EditOperation[]).state],
      ['no Custom CSS', (s) => applyOperations(s, [{ type: 'site.update', globalCss: '' }] as EditOperation[]).state]
    ];
    let s = site();
    for (const [name, step] of steps) {
      s = step(s);
      for (const opts of [{}, { instrument: true }]) {
        const files = generateProject(s, opts, cache);
        expect([...files], name).toEqual([...generateProject(s, opts)]);
        expectPaired(files);
      }
    }
    const about = routeCssFile({ kind: 'page', id: ABOUT });
    const at = (st: ProjectState) => routeSheets(generateProject(st)).includes(about);
    expect(at(steps[1][1](site()))).toBe(false);
    expect(at(steps[2][1](steps[1][1](site())))).toBe(true);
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

describe('route stylesheets in a project session (#5314)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** A session of the site, after About's box, its only styled element, is removed: About has no stylesheet any more. */
  async function removeAboutBox(edit: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'so-route-css-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, site());
    const rel = pageFile(session.state.pages[ABOUT]);
    const sheet = join(dir, routeCssFile({ kind: 'page', id: ABOUT }));
    expect(existsSync(sheet)).toBe(true);
    if (edit) writeFileSync(join(dir, rel), `${readFileSync(join(dir, rel), 'utf8')}\n<p>Edited by hand</p>\n`);
    const r = await session.apply(
      { operations: [{ type: 'node.remove', owner: page(ABOUT), nodeId: 'n_aboutbox' } as EditOperation] },
      { label: 'Remove' }
    );
    expect(r.ok).toBe(true);
    const out = { rel, kept: existsSync(sheet), conflicts: session.conflicts.map((c) => c.path) };
    await session.close();
    return out;
  }

  it("keeps a page's stylesheet while its page module, edited outside the app, still imports it", async () => {
    const edited = await removeAboutBox(true);
    expect(edited.conflicts).toEqual([edited.rel]);
    expect(edited.kept).toBe(true);
    const plain = await removeAboutBox(false);
    expect(plain.conflicts).toEqual([]);
    expect(plain.kept).toBe(false);
  });
});
