/**
 * The root layout loads the draft keeper (runtime/drafts.js) and the search keeper (runtime/search-history.js) only
 * while the site places something that hands it anything (#5314): a form that keeps its unsent message, or a search,
 * collection browsing or a row of category pills that Back brings back. Both files are written for every site.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'svelte/compiler';
import type { ComponentDefinition, InstanceNode, NodeTree, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { RUNTIME_DIR, STYLES_DIR, generateProject } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { DRAFT_NOTE_CSS, DRAFTS_JS, SEARCH_HISTORY_JS } from '@generator/runtime-files';
import { keepsDrafts, keepsSearches } from '@generator/kept-history';
import { defFile } from '@shared/component-paths';
import { P } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';

const LAYOUT = 'src/routes/+layout.svelte';
const DRAFTS = '../lib/siteorigin/runtime/drafts.js';
const SEARCHES = '../lib/siteorigin/runtime/search-history.js';

/** A site with no form and no search: the business kit places neither. */
const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];

function placeIn(tree: NodeTree, def: ComponentDefinition, props: Record<string, unknown> = {}): InstanceNode {
  const node = makeInstance(def, props) as InstanceNode;
  tree.nodes[node.id] = node;
  tree.rootIds.push(node.id);
  return node;
}

type Statement = {
  type: string;
  source?: { value: string };
  specifiers?: Array<{ imported?: { name: string }; local: { name: string } }>;
  expression?: { type: string; callee?: { type: string; name?: string }; arguments?: Array<{ type: string; name?: string }> };
};

/** The layout's own script, statement by statement. */
function layoutScript(files: Map<string, string>): Statement[] {
  return (parse(files.get(LAYOUT)!, { modern: true }).instance?.content.body ?? []) as unknown as Statement[];
}

/** The names the layout imports from `from`. */
const imported = (body: Statement[], from: string) =>
  body
    .filter((n) => n.type === 'ImportDeclaration' && n.source?.value === from)
    .flatMap((n) => n.specifiers?.map((sp) => sp.imported?.name) ?? []);

/** The arguments of each top-level call of `name` in the layout's script. */
const calls = (body: Statement[], name: string) =>
  body
    .filter((n) => n.type === 'ExpressionStatement' && n.expression?.type === 'CallExpression' && n.expression.callee?.name === name)
    .map((n) => n.expression?.arguments?.map((a) => a.name));

/** The export and the editor's preview of a site. */
const both = (s: ProjectState) => [generateProject(s), generateProject(s, { instrument: true })];

/** A design of the project's own whose list shows a row of category pills (#382). */
function filteredList(s: ProjectState): ComponentDefinition {
  return projectDesign(s, {
    componentId: 'project.filtered-list',
    name: 'Filtered list',
    properties: {
      items: P.list('Items', 'Item', { title: P.str('Title', ''), group: P.str('Category', '') }, [], { titleField: 'title', min: 0 })
    },
    parts: {},
    build: (b) =>
      b.el('root', 'section', {}, [
        b.el('grid', 'ul', {}, [
          b.repeat('cards', 'items', [b.el('card', 'li', {}, [b.text('title', 'p', { $item: 'title' })])], { filter: { field: 'group' } })
        ])
      ])
  });
}

describe('the draft keeper (#5314)', () => {
  it('is written for every site but loaded, with its note, only on one that places a form', () => {
    const s = fresh();
    // Installed and never placed is not on the site.
    installComponent(s, 'contact.form');
    expect(keepsDrafts(s)).toBe(false);
    for (const files of both(s)) {
      expect(files.get(`${RUNTIME_DIR}/drafts.js`)).toBe(DRAFTS_JS);
      const body = layoutScript(files);
      expect(imported(body, DRAFTS)).toEqual([]);
      expect(calls(body, 'keepDrafts')).toEqual([]);
      expect(files.get(LAYOUT)).not.toContain('drafts.js');
      expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain(DRAFT_NOTE_CSS);
    }
    placeIn(home(s), s.components[installComponent(s, 'contact.form')], { provider: 'netlify' });
    expect(keepsDrafts(s)).toBe(true);
    for (const files of both(s)) {
      const body = layoutScript(files);
      expect(imported(body, DRAFTS)).toEqual(['keepDrafts']);
      // Once, with the wording of the page, which its note after a form it gave a message back to is in.
      expect(calls(body, 'keepDrafts')).toEqual([['text']]);
      expect(files.get(`${STYLES_DIR}/site.css`)).toContain(DRAFT_NOTE_CSS);
    }
  });

  it('counts a form in the shared footer, in a collection layout an entry shows, and one placed by code', () => {
    const footer = fresh();
    placeIn(footer.site.shell.footer, footer.components[installComponent(footer, 'block.signup')]);
    expect(keepsDrafts(footer)).toBe(true);

    // A collection's entry layout counts once one of its entries has a page.
    let collection = applyOperations(fresh(), [
      { type: 'collection.create', collectionId: 'posts', name: 'Posts', kind: 'editorial', route: '/posts/' } as EditOperation
    ]).state;
    placeIn(collection.collections.posts.settings.template!, collection.components[installComponent(collection, 'contact.form')]);
    expect(keepsDrafts(collection)).toBe(false);
    collection = applyOperations(collection, [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_first',
        title: 'First',
        publishedAt: '2026-01-02',
        draft: false
      } as EditOperation
    ]).state;
    expect(keepsDrafts(collection)).toBe(true);
    expect(imported(layoutScript(generateProject(collection)), DRAFTS)).toEqual(['keepDrafts']);

    // Code of the author's own that imports the form's file renders it.
    const code = fresh();
    const form = code.components[installComponent(code, 'contact.form')];
    const wrapper: ComponentDefinition = {
      ...structuredClone(form),
      id: 'cmp_wrapper',
      componentId: 'project.wrapper',
      name: 'Wrapper',
      provenance: undefined,
      source: `<script>\n\timport Form from './${defFile(form).split('/').pop()}';\n</script>\n\n<Form />\n`
    };
    code.components[wrapper.id] = wrapper;
    expect(keepsDrafts(code)).toBe(false);
    placeIn(home(code), wrapper);
    expect(keepsDrafts(code)).toBe(true);
  });

  it("counts a form in the storefront template a connected shop's product pages render", () => {
    const s = fresh();
    const form = s.components[installComponent(s, 'contact.form')];
    const product = projectDesign(s, {
      componentId: 'project.product',
      name: 'Product',
      properties: {},
      parts: {},
      build: (b) => b.el('root', 'section', {}, [])
    });
    const node = makeInstance(form, {}) as InstanceNode;
    product.tree!.nodes[node.id] = node;
    (product.tree!.nodes[product.tree!.rootIds[0]] as { children: string[] }).children.push(node.id);
    s.site.storefront = { productTemplate: product.id };
    // Nothing renders the template until a shop is connected.
    expect(keepsDrafts(s)).toBe(false);
    s.site.shopify = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
    expect(keepsDrafts(s)).toBe(true);
    expect(imported(layoutScript(generateProject(s)), DRAFTS)).toEqual(['keepDrafts']);
  });

  it('follows the first form an author places in the editor, and the last one they remove', () => {
    const cache = new GenerationCache();
    const s = fresh();
    const before = generateProject(s, { instrument: true }, cache).get(LAYOUT)!;
    expect(before).not.toContain('keepDrafts');
    const placed = structuredClone(s);
    const node = placeIn(home(placed), placed.components[installComponent(placed, 'contact.form')]);
    const withForm = generateProject(placed, { instrument: true }, cache);
    expect(withForm.get(LAYOUT)).toContain('keepDrafts(text);');
    expect(withForm.get(`${STYLES_DIR}/site.css`)).toContain(DRAFT_NOTE_CSS);
    const removed = structuredClone(placed);
    delete home(removed).nodes[node.id];
    home(removed).rootIds = home(removed).rootIds.filter((id) => id !== node.id);
    expect(generateProject(removed, { instrument: true }, cache).get(LAYOUT)).toBe(before);
  });
});

describe('the search keeper (#1436, #5314)', () => {
  it('is written for every site but loaded only on one that places a search', () => {
    const s = fresh();
    installComponent(s, 'site.search');
    expect(keepsSearches(s)).toBe(false);
    for (const [i, files] of both(s).entries()) {
      expect(files.get(`${RUNTIME_DIR}/search-history.js`)).toBe(SEARCH_HISTORY_JS);
      const body = layoutScript(files);
      expect(imported(body, SEARCHES)).toEqual([]);
      expect(calls(body, 'snapshot')).toEqual([]);
      // The preview still hears of each page it moves to; a site in one language imports nothing else from the router.
      expect(imported(body, '$app/navigation')).toEqual(i === 0 ? [] : ['afterNavigate']);
    }
    placeIn(home(s), s.components[installComponent(s, 'site.search')]);
    expect(keepsSearches(s)).toBe(true);
    for (const [i, files] of both(s).entries()) {
      const body = layoutScript(files);
      expect(imported(body, SEARCHES)).toEqual(['keptSearches']);
      expect(imported(body, '$app/navigation')).toEqual(i === 0 ? ['snapshot'] : ['snapshot', 'afterNavigate']);
      expect(calls(body, 'snapshot')).toEqual([['keptSearches']]);
    }
  });

  it('counts category pills on a design of the project’s own, and a collection that browses', () => {
    const pills = fresh();
    const list = filteredList(pills);
    expect(keepsSearches(pills)).toBe(false);
    placeIn(home(pills), list, {
      items: [
        { title: 'One', group: 'A' },
        { title: 'Two', group: 'B' }
      ]
    });
    expect(keepsSearches(pills)).toBe(true);
    expect(imported(layoutScript(generateProject(pills)), SEARCHES)).toEqual(['keptSearches']);

    const browse = applyOperations(fresh(), [
      {
        type: 'collection.create',
        collectionId: 'homes',
        name: 'Homes',
        kind: 'structured',
        route: '/homes/',
        fields: { price: { type: 'number', label: 'Price' } },
        browse: { search: true, filters: ['field.price'], sort: ['title'] }
      } as EditOperation
    ]).state;
    expect(keepsSearches(browse)).toBe(true);
    expect(imported(layoutScript(generateProject(browse)), SEARCHES)).toEqual(['keptSearches']);
  });

  it('counts code that places collection browsing only once the code is placed', () => {
    const s = fresh();
    const wrapper: ComponentDefinition = {
      ...structuredClone(s.components[installComponent(s, 'cta.banner')]),
      id: 'cmp_browse',
      componentId: 'project.browse',
      name: 'Browse',
      provenance: undefined,
      source: `<script>\n\timport CollectionBrowse from '$lib/siteorigin/runtime/CollectionBrowse.svelte';\n</script>\n\n<CollectionBrowse />\n`
    };
    s.components[wrapper.id] = wrapper;
    expect(keepsSearches(s)).toBe(false);
    placeIn(home(s), wrapper);
    expect(keepsSearches(s)).toBe(true);
  });

  it('loads neither keeper on an empty site', () => {
    const files = generateProject(createStarterState('blank', 'Blank', false));
    expect(files.get(LAYOUT)).not.toMatch(/drafts\.js|search-history\.js|keepDrafts|keptSearches|\$app\/navigation/);
  });
});
