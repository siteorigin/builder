/**
 * Site styles says which sections use each text style and where they show (#6934), worked out from the project and its
 * theme in the project worker, whichever theme is installed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { P } from '@catalogue/dsl';
import { createStarterState } from '@catalogue/starters';
import { defFile } from '@shared/component-paths';
import { applyOperations } from '@pipeline/apply';
import { libraryFiles } from '@generator/index';
import { tokenUsage } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import { HELPER_READS, textStyleReachSteps, textStyleReachText } from '../../src/renderer/src/lib/project-worker/queries/text-style-reach';

const page = (id: string): OwnerRef => ({ kind: 'page', id });
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const reach = (s: ProjectState) => tokenUsage(s).textReach;
/** What the open row says, its lines joined. */
const says = (s: ProjectState, id: string, direct = false) => {
  const { lead, list, base } = textStyleReachText(reach(s)[id], direct);
  return [lead, ...list, base].filter(Boolean).join('\n');
};
const insert = (owner: OwnerRef, componentId: string): EditOperation => ({ type: 'node.insert', owner, parentId: null, componentId });

/** A blank site with pages by these titles after Home, and their ids, Home's first. */
function site(...titles: string[]): { s: ProjectState; pages: OwnerRef[] } {
  const s0 = createStarterState('blank', 'Expo', false);
  const r = applyOperations(
    s0,
    titles.map((title) => ({ type: 'page.create' as const, title }))
  );
  return { s: r.state, pages: [s0.site.homePageId, ...r.results.map((x) => x.pageId as string)].map(page) };
}

/** A Services collection with its own entry and archive layouts, and `entries` published entries. */
const services = (entries: number): EditOperation[] => [
  {
    type: 'collection.create',
    collectionId: 'services',
    name: 'Services',
    singularName: 'Service',
    kind: 'editorial',
    route: '/services/',
    pages: { detail: true, archive: true }
  } as EditOperation,
  { type: 'collection.update', collectionId: 'services', archiveTemplate: 'start' },
  ...Array.from(
    { length: entries },
    (_, i) =>
      ({
        type: 'entry.create',
        collectionId: 'services',
        entryId: `en_s${i}`,
        title: `Service ${i}`,
        publishedAt: '2026-01-01',
        draft: false
      }) as EditOperation
  )
];
const ENTRY: OwnerRef = { kind: 'template', id: 'services' };
const ARCHIVE: OwnerRef = { kind: 'archive', id: 'services' };

/** The design a component was installed as. */
const defOf = (s: ProjectState, componentId: string) => Object.values(s.components).find((d) => d.componentId === componentId)!;
/** A code component of the project's own, added to its designs. */
function code(s: ProjectState, id: string, name: string, source: string, extra: Partial<ComponentDefinition> = {}): ComponentDefinition {
  const def: ComponentDefinition = {
    ...structuredClone(defOf(s, 'cta.banner')),
    id,
    componentId: id,
    name,
    owner: 'project',
    source,
    properties: {},
    ...extra
  };
  delete def.sourcePath;
  return (s.components[id] = Object.assign(def, extra));
}
/** Places a design on a tree, as stored data. */
function place(s: ProjectState, tree: { rootIds: string[]; nodes: Record<string, GraphNode> }, nodeId: string, definitionId: string) {
  tree.nodes[nodeId] = { id: nodeId, kind: 'instance', definitionId, props: {} } as unknown as GraphNode;
  tree.rootIds.push(nodeId);
  return tree.nodes[nodeId] as Extract<GraphNode, { kind: 'instance' }>;
}
const READS_H1 = '<h1>Hi</h1><style>h1 { font-size: var(--so-text-h1-size); }</style>';

describe('which sections use a text style, and where (#6934)', () => {
  it('names a theme section on each page it is on, and a collection’s layout once for all its entries', () => {
    const { s, pages } = site('About');
    const placed = run(s, ...services(3), ...[...pages, ENTRY].map((o) => insert(o, 'hero.centered')));
    expect(says(placed, 'text.display')).toBe('Used by Centered hero on Home and About, and on every service.');
    // Twice on one page is still that page once.
    expect(says(run(placed, insert(pages[0], 'hero.centered')), 'text.display')).toBe(
      'Used by Centered hero on Home and About, and on every service.'
    );
    expect(says(run(s, ...services(1), insert(ARCHIVE, 'hero.centered')), 'text.display')).toBe(
      'Used by Centered hero on the Services archive.'
    );
    expect(says(run(s, insert({ kind: 'shell', id: 'footer' }, 'hero.centered')), 'text.display')).toBe(
      'Used by Centered hero on every page.'
    );
  });

  it('says so of a style no section on the site uses, in a layout that shows on no page too', () => {
    const { s } = site();
    expect(says(s, 'text.display')).toBe('No section on this site uses this style.');
    // An element of a page uses it itself, which the list under it names.
    expect(says(s, 'text.display', true)).toBe('');
    expect(says(run(s, ...services(0), insert(ENTRY, 'hero.centered')), 'text.display')).toBe('No section on this site uses this style.');
  });

  it('names the sections Foundation’s hand-kept list missed', () => {
    const { s, pages } = site();
    const placed = run(s, ...['hero.screenshot', 'features.alternating', 'cta.banner'].map((c) => insert(pages[0], c)));
    expect(says(placed, 'text.h1')).toBe(
      ['Used by 3 sections:', 'Screenshot hero on Home', 'Alternating features on Home', 'Call to action on Home'].join('\n')
    );
  });

  it('names the first few places and sections, and counts the rest', () => {
    const { s, pages } = site('A', 'B', 'C', 'D', 'E');
    expect(says(run(s, ...pages.map((o) => insert(o, 'hero.centered'))), 'text.display')).toBe(
      'Used by Centered hero on Home, A, B and 3 more.'
    );
    const many = run(s, insert(pages[0], 'cta.banner'));
    for (let i = 0; i < 7; i++) {
      code(many, `project.s${i}`, `Section ${i}`, READS_H1);
      place(many, many.pages[pages[i % 2].id], `n_s${i}`, `project.s${i}`);
    }
    const lines = says(many, 'text.h1').split('\n');
    expect(lines[0]).toBe('Used by 8 sections:');
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toBe('3 more sections on A');
  });

  it('follows a design into those it places or imports, and a fallback and a style that takes another’s metric', () => {
    const { s, pages } = site();
    let r = run(s, insert(pages[0], 'cta.banner'), {
      type: 'token.create',
      group: 'text',
      label: 'Title',
      value: { family: 'serif', size: 'var(--so-text-display-size)', lineHeight: '1.1', weight: 700, tracking: '0' } as never
    });
    const title = r.tokens.custom[0].id;
    r = structuredClone(r);
    const heading = code(
      r,
      'project.heading',
      'Heading',
      `<h1>Hi</h1><style>h1 { font-size: var(/* title */ --so-${title.replace('.', '-')}-size, var(--so-text-stat-size)); }</style>`
    );
    const file = defFile(heading).split('/').pop();
    code(r, 'project.hero', 'Service hero', `<script>import Heading from './${file}';</script><Heading />`);
    place(r, r.pages[pages[0].id], 'n_hero', 'project.hero');
    for (const id of [title, 'text.stat', 'text.display']) expect(says(r, id), id).toBe('Used by Service hero on Home.');

    // Inside a managed design: the section on the page is the one named. One that holds itself is read once.
    const wrapper = code(r, 'project.wrap', 'Wrapper', '', { kind: 'managed' });
    delete wrapper.source;
    wrapper.tree = { rootIds: [], nodes: {} };
    place(r, wrapper.tree, 'n_in', 'project.hero');
    place(r, wrapper.tree, 'n_self', 'project.wrap');
    place(r, r.pages[pages[0].id], 'n_wrap', 'project.wrap');
    expect(reach(r)['text.stat'].sections).toEqual([
      { name: 'Service hero', where: 'on Home' },
      { name: 'Wrapper', where: 'on Home' }
    ]);
  });

  it('reads a managed design’s links, bare text styles, CSS text and options, and a placement’s own changes', () => {
    const { s: s0, pages } = site();
    const s = structuredClone(run(s0, insert(pages[0], 'cta.banner')));
    const def = code(s, 'project.card', 'Card', '', { kind: 'managed' });
    delete def.source;
    const text = (id: string, styles: unknown) => ({ id, kind: 'text', tag: 'p', text: 'x', styles: { base: styles } }) as never;
    def.tree = {
      rootIds: ['a', 'b', 'c'],
      nodes: {
        a: text('a', { textStyle: { token: 'text.display' } }),
        b: text('b', { textStyle: 'text.stat' }),
        c: text('c', { fontSize: 'var(--so-text-h4-size)' })
      }
    };
    def.variantAxes = {
      tone: {
        label: 'Tone',
        default: 'plain',
        options: { plain: { label: 'Plain' }, big: { label: 'Big', styles: { a: { base: { textStyle: { token: 'text.h3' } } } } } }
      }
    } as never;
    def.properties = { look: P.token('Look', 'text', 'text.h4') };
    const node = place(s, s.pages[pages[0].id], 'n_card', 'project.card');
    const names = (id: string) => reach(s)[id].sections.map((x) => x.name);
    for (const id of ['text.display', 'text.stat', 'text.h4', 'text.h3']) expect(names(id), id).toContain('Card');
    expect(names('text.h1')).not.toContain('Card');
    node.overrides = { root: { base: { textStyle: { token: 'text.h1' } } } } as never;
    node.props.look = { token: 'text.eyebrow' };
    for (const id of ['text.h1', 'text.eyebrow']) expect(names(id), id).toContain('Card');
  });

  it('counts a style the theme’s base stylesheet gives to rich text for the sections that show rich text', () => {
    const { s, pages } = site();
    expect(says(s, 'text.h4')).toBe('No section on this site uses this style.');
    expect(says(run(s, insert(pages[0], 'content.text')), 'text.h4')).toBe('Used by Text section on Home.');
    expect(says(s, 'text.body').split('\n').at(-1)).toBe("The theme's base styles also use it, on any page.");
  });

  it('names the pages a shared footer shows on once one hides it, and a store’s own pages', () => {
    const { s: s0, pages } = site('About', 'Contact');
    const s = structuredClone(run(s0, ...services(1), insert({ kind: 'shell', id: 'footer' }, 'hero.centered')));
    s.pages[pages[2].id].showFooter = false;
    expect(says(s, 'text.display')).toBe('Used by Centered hero on Home, About and the Services archive, and on every service.');
    expect(reach(s)['text.h1'].sections.map((x) => x.name)).not.toContain('Collection template');
    s.site.shopify = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
    expect(reach(s)['text.h1'].sections).toContainEqual({ name: 'Collection template', where: 'on every collection page' });
  });

  it('is worked out a design and a tree at a time', () => {
    const { s, pages } = site('A', 'B');
    const steps = [...textStyleReachSteps(run(s, insert(pages[0], 'hero.centered')))].length;
    expect(steps).toBeGreaterThan(pages.length + 1);
  });
});

it('knows every class and text style SiteOrigin Studio’s helpers read', () => {
  const files = new Map<string, string>();
  for (const [path, make] of libraryFiles(site().s, {} as never, (_key, make) => make(site().s)))
    if (/\/runtime\/\w+\.svelte$/.test(path)) files.set(path.split('/').pop()!, make() ?? '');
  const shop = resolve('src/generator/commerce');
  for (const f of readdirSync(shop)) if (f.endsWith('.svelte')) files.set(f, readFileSync(resolve(shop, f), 'utf8'));
  expect(files.size).toBeGreaterThan(10);
  const found: Record<string, { classes?: string[]; styles?: string[] }> = {};
  for (const [name, source] of files) {
    const classes = new Set<string>();
    const styles = new Set<string>();
    const inside = new Set([name]);
    for (const f of inside) {
      const text = f === name ? source : (files.get(f) ?? '');
      for (const m of text.matchAll(/(?<![\w-])so-(?:btn|rich|link|plain-link|carousel__status|filter__pill)(?![\w-])/g)) classes.add(m[0]);
      for (const m of text.matchAll(
        /var\(\s*--so-text-([\w-]+?)-(?:family|size|line-height|weight|tracking|transform|features|variations)\b/g
      ))
        styles.add(`text.${m[1]}`);
      for (const m of text.matchAll(/from '\.\/(\w+\.svelte)'/g)) inside.add(m[1]);
    }
    if (classes.size || styles.size)
      found[name] = { ...(classes.size ? { classes: [...classes].sort() } : {}), ...(styles.size ? { styles: [...styles].sort() } : {}) };
  }
  expect(HELPER_READS).toEqual(found);
});
