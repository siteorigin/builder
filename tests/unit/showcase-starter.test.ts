import { afterEach, describe, expect, it } from 'vitest';
import type { AssetRecord, InstanceNode, NodeTree, ProjectState } from '@shared/types';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState, starterProblem, startersFor, starterTakesSamples, themeSamples } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
import { showcaseHome, showcaseKind, showcasePages } from '@catalogue/showcase-pages';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { P, prop } from '@catalogue/dsl';
import { foundationDesign, registerBeside, restorePacks, testPack } from './fixtures/packs';

const shipped = listThemes().filter((t) => !t.devOnly);
/** Foundation as the app loads it. */
const FOUNDATION = getTheme('foundation');
afterEach(() => restorePacks());

/** Every placement a tree shows from its roots, through elements' children and placements' slots, with repeats. */
function placed(tree: NodeTree): InstanceNode[] {
  const out: InstanceNode[] = [];
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n) throw new Error(`Node ${id} is not in its tree.`);
    if (n.kind === 'instance') {
      out.push(n);
      for (const ids of Object.values(n.slots ?? {})) ids.forEach(walk);
    } else if ('children' in n && Array.isArray(n.children)) n.children.forEach(walk);
  };
  tree.rootIds.forEach(walk);
  return out;
}

const componentIds = (s: ProjectState, nodes: InstanceNode[]) => nodes.map((n) => s.components[n.definitionId].componentId);

/** Foundation's sample photos, as the assets a project gets for them. */
const SAMPLES = themeSamples('foundation');

/** The sample photos as the app records them once imported, so a site with them validates as it opens. */
function withSampleRecords(s: ProjectState): ProjectState {
  for (const a of SAMPLES)
    s.assets.assets[a.id] = {
      id: a.id,
      name: a.name,
      kind: 'image',
      file: `static/assets/${a.id}.webp`,
      mime: 'image/webp',
      width: 1600,
      height: 1067,
      size: 1000,
      alt: a.alt
    } as unknown as AssetRecord;
  return s;
}

describe('Component showcase starter', () => {
  it('is offered beside the other starters and takes the sample photos', () => {
    expect(startersFor().map((s) => s.id)).toContain('showcase');
    expect(startersFor().find((s) => s.id === 'showcase')?.name).toBe('Component showcase');
    expect(starterTakesSamples('showcase')).toBe(true);
    expect(starterTakesSamples('blank')).toBe(false);
  });

  for (const theme of shipped)
    it(`places every component ${theme.name} ships exactly once outside Home`, () => {
      const s = createStarterState('showcase', 'Showcase', false, theme.id);
      const home = s.site.homePageId;
      const outside = [
        ...Object.values(s.pages)
          .filter((p) => p.id !== home)
          .flatMap((p) => componentIds(s, placed(p))),
        ...componentIds(s, placed(s.site.shell.header)),
        ...componentIds(s, placed(s.site.shell.footer))
      ];
      expect(outside.sort()).toEqual(theme.components.map((c) => c.componentId).sort());
      // Home has a few of the strongest sections of its own.
      expect(placed(s.pages[home]).length).toBeGreaterThanOrEqual(3);
      expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    });

  /** The Blocks page of Foundation's showcase, its top-level nodes, and Foundation's blocks by component ID. */
  const blocksPage = () => {
    const s = createStarterState('showcase', 'Showcase', false, 'foundation');
    const blocks = Object.values(s.pages).find((p) => p.title === 'Blocks')!;
    const blockIds = FOUNDATION.components.filter((c) => c.insertAs === 'element' && c.category !== 'commerce').map((c) => c.componentId);
    return { s, blocks, roots: blocks.rootIds.map((id) => blocks.nodes[id]), blockIds };
  };

  it('places the layouts first on the Blocks page, and every block once on it', () => {
    const { s, blocks, roots, blockIds } = blocksPage();
    expect(roots.slice(0, 2).map((n) => n.kind === 'instance' && s.components[n.definitionId].componentId)).toEqual([
      'layout.section',
      'layout.split'
    ]);
    // Every block is on the page once: in a layout's slot, or in the section that holds what no layout takes.
    const held = roots.flatMap((n) =>
      n.kind === 'instance' ? Object.values(n.slots ?? {}).flat() : n.kind === 'element' ? n.children : []
    );
    expect(held.map((id) => s.components[(blocks.nodes[id] as InstanceNode).definitionId].componentId).sort()).toEqual(
      [...blockIds].sort()
    );
  });

  it('puts each block inside a layout', () => {
    const { s, blocks, roots, blockIds } = blocksPage();
    // Only the layouts are sections; every block sits in one of their slots.
    expect(roots.map((n) => n.kind === 'instance' && s.components[n.definitionId].componentId)).toEqual(['layout.section', 'layout.split']);
    const inSlots = roots.flatMap((n) => (n.kind === 'instance' ? Object.values(n.slots ?? {}).flat() : []));
    expect(inSlots.map((id) => s.components[(blocks.nodes[id] as InstanceNode).definitionId].componentId).sort()).toEqual(
      [...blockIds].sort()
    );
  });

  it('puts the shop’s blocks inside the shop sections they work in', () => {
    const s = createStarterState('showcase', 'Showcase', false, 'foundation');
    const shop = Object.values(s.pages).find((p) => p.title === 'Pricing')!;
    const inside = (id: string) => {
      const node = shop.rootIds.map((r) => shop.nodes[r] as InstanceNode).find((n) => s.components[n.definitionId].componentId === id)!;
      return {
        variants: node.variants,
        slots: Object.fromEntries(
          Object.entries(node.slots ?? {}).map(([k, ids]) => [
            k,
            ids.map((n) => s.components[(shop.nodes[n] as InstanceNode).definitionId].componentId)
          ])
        )
      };
    };
    expect(inside('shop.product-grid').slots).toEqual({ filters: ['shop.collection-filters'] });
    expect(inside('shop.product-details')).toEqual({
      variants: { content: 'blocks' },
      slots: { gallery: ['shop.product-gallery'], details: ['shop.variant-selector', 'shop.price', 'shop.purchase'] }
    });
    // No block stands outside a section.
    expect(shop.rootIds.every((r) => s.components[(shop.nodes[r] as InstanceNode).definitionId].insertAs !== 'element')).toBe(true);
  });

  it('classifies each component once for the pages and their Home selection', () => {
    let reads = 0;
    const components = FOUNDATION.components.map((def) => ({
      ...def,
      get tags() {
        reads++;
        return def.tags;
      }
    }));
    registerPacks([{ ...FOUNDATION, components }]);
    reads = 0;
    const pages = showcasePages(FOUNDATION.id);
    expect(showcaseHome(pages)).toContain('hero.split');
    expect(reads).toBe(components.length);
    for (const page of pages) expect(page.components).toEqual(components.filter((d) => showcaseKind(d) === page.kind));
  });

  it('links every page from the header and footer, and gives the post lists something to show', () => {
    const s = createStarterState('showcase', 'Showcase', false, 'foundation');
    for (const shell of [s.site.shell.header, s.site.shell.footer]) {
      const links = (shell.nodes[shell.rootIds[0]] as InstanceNode).props.links as Array<{ link: { target: string } }>;
      expect(links.map((l) => l.link.target)).toEqual(s.site.pageOrder);
    }
    expect(Object.values(s.collections.posts.entries).filter((e) => !e.draft)).toHaveLength(3);
  });

  // News is posts (#2318): the showcase's sample news is its sample posts.
  for (const theme of shipped)
    it(`shows Posts sections alone on the Blog page for ${theme.name}`, () => {
      const s = createStarterState('showcase', 'Showcase', false, theme.id);
      expect(
        showcasePages(theme.id)
          .find((p) => p.kind === 'blog')!
          .components.map((c) => c.componentId)
      ).toEqual(['blog.featured', 'blog.posts']);
      const blog = Object.values(s.pages).find((p) => p.route === '/blog/')!;
      expect(componentIds(s, placed(blog))).toEqual(['blog.featured', 'blog.posts']);
    });

  it('fills empty images, galleries and carousels with the sample photos when asked, and generates', () => {
    const s = withSampleRecords(createStarterState('showcase', 'Showcase', true, 'foundation'));
    const all = Object.values(s.pages).flatMap((p) => placed(p));
    const of = (id: string) => all.find((n) => s.components[n.definitionId].componentId === id)!;
    const ids = new Set(SAMPLES.map((a) => a.id));
    expect(ids.has((of('hero.split').props.image as { assetId: string }).assetId)).toBe(true);
    for (const [id, list] of [
      ['media.gallery', 'images'],
      ['media.carousel', 'slides']
    ] as const) {
      const rows = of(id).props[list] as Array<{ image: { assetId: string } }>;
      expect(rows.length, id).toBe(3);
      for (const r of rows) expect(ids.has(r.image.assetId), id).toBe(true);
    }
    // Team portraits are the portrait photos.
    const people = of('team.grid').props.people as Array<{ portrait: { assetId: string } }>;
    const portraits = new Set(['person-1', 'person-2', 'person-3'].map((m) => sampleAssetId('foundation', m)));
    for (const p of people) expect(portraits.has(p.portrait.assetId), p.portrait.assetId).toBe(true);
    // Tabs keep a picture inside each tab.
    const tabs = JSON.stringify(of('tabs.showcase').props);
    expect(tabs).toMatch(/"assetId":"a_/);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    expect(() => generateProject(s)).not.toThrow();
    // Without the photos nothing points at one.
    expect(JSON.stringify(createStarterState('showcase', 'Showcase', false, 'foundation').pages)).not.toMatch(/"assetId":"a_/);
  });

  it('places a component a theme adds on a page of its kind, and is made by a theme missing a section', () => {
    const { components } = FOUNDATION;
    const author = testPack('sparse', { name: 'Sparse', license: 'MIT' });
    const defs = components.filter((c) => c.componentId !== 'hero.split').map((c) => author.adopt(c));
    const quote = author.adopt(components.find((c) => c.componentId === 'content.text')!);
    quote.componentId = 'content.quote';
    quote.id = quote.id.replace('content.text', 'content.quote');
    quote.name = 'Quote';
    registerBeside(author.define([...defs, quote]));
    expect(starterProblem('showcase', 'sparse')).toBeNull();
    // The Business starter still needs the split hero this theme lacks.
    expect(starterProblem('business', 'sparse')).not.toBeNull();
    const s = createStarterState('showcase', 'Sparse', false, 'sparse');
    const content = Object.values(s.pages).find((p) => p.title === 'Content')!;
    expect(componentIds(s, placed(content))).toContain('content.quote');
    expect(showcasePages('sparse').flatMap((p) => p.components.map((c) => c.componentId))).not.toContain('hero.split');
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('leaves a button that works its own component without a destination, and links the design’s others', () => {
    const author = testPack('controls', { name: 'Controls', license: 'MIT' });
    const none = { type: 'none' as const, target: '' };
    const disclosure = foundationDesign({
      componentId: 'content.disclosure',
      name: 'Disclosure',
      properties: {
        actionLabel: P.str('Toggle label', 'Show details'),
        actionLink: P.link('Toggle link'),
        linkLabel: P.str('Link label', 'Read more'),
        link: P.link('Link')
      },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      state: { open: { type: 'boolean', label: 'Open', initial: false } },
      build: (b) =>
        b.el('root', 'section', { name: 'Section' }, [
          b.link('toggle', prop('actionLink'), prop('actionLabel'), 'primary', { stateAction: { state: 'open', op: 'toggle' } }),
          b.link('more', prop('link'), prop('linkLabel'), 'text'),
          b.el('panel', 'div', { when: { $state: 'open' } }, [b.text('details', 'p', 'The details.')])
        ])
    });
    registerBeside(author.define([...FOUNDATION.components, disclosure].map((c) => author.adopt(c))));
    const s = createStarterState('showcase', 'Controls', false, 'controls');
    const placement = Object.values(s.pages)
      .flatMap((p) => placed(p))
      .find((n) => s.components[n.definitionId].componentId === 'content.disclosure')!;
    expect(placement.props.actionLink).toEqual(none);
    expect(placement.props.link).toMatchObject({ type: 'page' });
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('is refused by a theme whose menu cannot link every page', () => {
    const { components } = FOUNDATION;
    const author = testPack('narrow', { name: 'Narrow', license: 'MIT' });
    const defs = components.map((c) => {
      const d = author.adopt(c);
      const links = d.componentId === 'shell.header' ? d.properties.links : undefined;
      if (links?.type === 'list') {
        links.max = 3;
        delete links.maxTopLevel;
      }
      return d;
    });
    registerBeside(author.define(defs));
    expect(starterProblem('showcase', 'narrow')).toMatch(
      /^The Narrow theme cannot make the Component showcase: its Header menu holds 3 links, and the showcase has 10 pages\./
    );
    expect(starterProblem('blank', 'narrow')).toBeNull();
    // Every showcase link is at the top level, so a top level holding fewer than the whole menu is what counts.
    const shallow = testPack('shallow', { name: 'Shallow', license: 'MIT' });
    registerBeside(
      shallow.define(
        components.map((c) => {
          const d = shallow.adopt(c);
          const links = d.componentId === 'shell.header' ? d.properties.links : undefined;
          if (links?.type === 'list') links.maxTopLevel = 4;
          return d;
        })
      )
    );
    expect(starterProblem('showcase', 'shallow')).toMatch(/its Header menu holds 4 links, and the showcase has 10 pages\./);
  });

  it('lists kind pages in a page list, each card taking its title from its page', () => {
    const s = createStarterState('showcase', 'Showcase', false, 'foundation');
    const list = Object.values(s.pages)
      .flatMap((p) => placed(p))
      .find((n) => s.components[n.definitionId].componentId === 'content.pages')!;
    const rows = list.props.items as Array<{ pageLink: { type: string; target: string }; title: string }>;
    expect(rows.map((r) => s.pages[r.pageLink.target]?.title)).toEqual(['Heroes', 'Features', 'Content']);
    for (const r of rows) expect(r.title).toBe('');
  });

  it('sorts components into kinds by what they are', () => {
    const kind = (id: string) => showcaseKind(FOUNDATION.components.find((c) => c.componentId === id)!);
    expect(kind('shell.header')).toBeNull();
    expect(kind('block.stat')).toBe('blocks');
    expect(kind('layout.split')).toBe('blocks');
    expect(kind('blog.posts')).toBe('blog');
    expect(kind('pricing.toggle')).toBe('pricing');
    expect(kind('tabs.showcase')).toBe('features');
    expect(kind('content.media')).toBe('content');
    expect(kind('intro.page')).toBe('heroes');
    expect(kind('logos.strip')).toBe('proof');
    expect(kind('contact.form')).toBe('contact');
    expect(kind('media.gallery')).toBe('media');
    expect(kind('shop.product-grid')).toBe('pricing');
    expect(kind('shop.price')).toBe('pricing');
  });
});
