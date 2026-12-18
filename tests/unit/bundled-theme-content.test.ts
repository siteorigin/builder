import { describe, expect, it } from 'vitest';
import type { AssetRecord, ComponentDefinition, InstanceNode, ProjectState, TextShownWhen } from '@shared/types';
import { findTheme, listThemes } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { applyOperations } from '@pipeline/apply';
import { unmarkedSource } from '@engine/shipped-copy';
import { samplePlace } from '@pipeline/sample-content';
import { validateState } from '@pipeline/validate';
import { renderedContent, unlabelledButtonsAt, unlinkedButtons } from '@generator/checks';
import { pageText } from '@generator/search';
import { findContent, planReplace } from '@shared/find-content';
import { shownWhenProblems } from '@shared/shown-when';
import { unlinkedButtonWarnings } from '../../src/main/export';
import { item } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';
import { placedOn, secondTheme, withSecondTheme } from './fixtures/second-bundled-theme';
import { markedTextProblems } from './fixtures/svelte-marked-text';

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const node = (s: ProjectState, id: string) => home(s).nodes[id] as InstanceNode;
const FOUNDATION = ['foundation', 'foundation-alt'];

/** The parts a button sits in, outermost first, which hide it with them. */
const inParts = (...parts: string[]): TextShownWhen => ({ parts: [parts] });

/**
 * What a theme built from Foundation's markup declares (`shownWhen`): the conditions Foundation's sections show marked
 * text under that a declaration can say, and the parts each button sits in. Foundation's own sections are read by the
 * SiteOrigin Studio's tables instead (FOUNDATION_GATES, and the designs that stand for their buttons).
 */
const DECLARED: Record<string, Record<string, TextShownWhen | TextShownWhen[]>> = {
  'hero.centered': {
    primaryLabel: inParts('root', 'container', 'actions', 'action'),
    secondaryLabel: inParts('root', 'container', 'actions', 'secondaryAction')
  },
  'hero.split': {
    primaryLabel: inParts('root', 'container', 'content', 'actions', 'action'),
    secondaryLabel: inParts('root', 'container', 'content', 'actions', 'secondaryAction')
  },
  'hero.screenshot': {
    primaryLabel: inParts('root', 'container', 'content', 'actions', 'action'),
    secondaryLabel: inParts('root', 'container', 'content', 'actions', 'secondaryAction'),
    frameTitle: { variant: { frame: ['window'] } }
  },
  'logos.strip': { 'logos.name': { lacks: ['logos.logo'] } },
  'features.grid': { 'items.linkLabel': inParts('root', 'grid', 'card') },
  'features.bento': { 'items.linkLabel': inParts('root', 'grid', 'card') },
  'features.alternating': { 'items.linkLabel': inParts('root', 'rows') },
  'tabs.showcase': { 'tabs.actionLabel': inParts('root', 'panels') },
  'content.steps': { actionLabel: inParts('root', 'action') },
  'content.schedule': { actionLabel: inParts('root', 'action') },
  'team.grid': { 'people.name': [{ has: ['people.link'] }, { lacks: ['people.link'] }] },
  'pricing.plans': { 'plans.actionLabel': inParts('root', 'grid', 'plan') },
  'pricing.toggle': { 'plans.actionLabel': inParts('root', 'grid', 'plan') },
  'pricing.menu': {
    heading: inParts('heading'),
    'items.name': inParts('item', 'name'),
    'items.price': inParts('item', 'price'),
    'items.description': inParts('item')
  },
  'cta.banner': { primaryLabel: inParts('root', 'panel', 'action'), secondaryLabel: inParts('root', 'panel', 'link') },
  'block.feature': { linkLabel: { has: ['link'], parts: [['root', 'link']] } },
  'block.testimonial': { initials: { lacks: ['portrait'] }, sourceLabel: inParts('root', 'attribution', 'source') },
  'block.callout': { actionLabel: inParts('root', 'action') },
  'block.facts': { 'items.value': [{ has: ['items.link'] }, { lacks: ['items.link'] }] }
};
/** The sections Foundation's own gates read (FOUNDATION_GATES), and its Feature card, whose button shows only with a link. */
const GATED = ['hero.screenshot', 'block.testimonial', 'pricing.menu', 'block.feature'];

/** Acme with Foundation's sections of these IDs, each declaring when its text shows as DECLARED says (or `declared`). */
function declaring(componentIds: string[], declared = DECLARED): ThemePack {
  const pack = secondTheme(componentIds);
  return { ...pack, components: pack.components.map((c) => (declared[c.componentId] ? { ...c, shownWhen: declared[c.componentId] } : c)) };
}

/** A picture in the library. */
const picture = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `${id}.png`,
  mime: 'image/png',
  bytes: 1,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** The position of a list's item on a placement, which two placements of the same section share where their item IDs differ. */
const itemAt = (s: ProjectState, id: string, prop: string, itemId: string | undefined) =>
  itemId === undefined ? null : (node(s, id).props[prop] as Array<{ id?: unknown }>).findIndex((it) => it.id === itemId);

/** What renderedContent reads on a placement, as the placement's fields (a list's items by position) and values. */
const read = (s: ProjectState, id: string) =>
  renderedContent(s, home(s))
    .filter((c) => c.nodeId === id)
    .map((c) => [
      c.kind,
      c.source?.kind === 'prop' ? [c.source.prop, itemAt(s, id, c.source.prop, c.source.itemId), c.source.field ?? null] : null,
      c.value,
      !!c.custom
    ])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

describe('another bundled theme’s sections (#3808)', () => {
  it('finds and replaces the words a bundled theme’s hero shows, as it does Foundation’s', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, placed } = placedOn(pack, { 'hero.split': { heading: 'Bright rooms for busy families' } });
      const found = findContent(state, 'Bright rooms');
      expect(found.map((m) => [m.field.label, m.blocked])).toEqual([['Heading', undefined]]);
      const plan = planReplace(state, found, 'Calm');
      expect(plan.error).toBeUndefined();
      const after = applyOperations(state, plan.operations).state;
      expect(node(after, placed['hero.split']).props.heading).toBe('Calm for busy families');
      expect(pageText(after, home(after))).toContain('Calm for busy families');
    });
  });

  it('indexes a published copy for the site’s search, its editor markers taken out', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, placed } = placedOn(pack, { 'hero.split': { heading: 'Bright rooms for busy families' } });
      const def = state.components[node(state, placed['hero.split']).definitionId];
      const published = { ...state, components: { ...state.components, [def.id]: { ...def, source: unmarkedSource(def.source!) } } };
      expect(published.components[def.id].source).not.toMatch(/data-so-text/);
      expect(pageText(published, home(published))).toContain('Bright rooms for busy families');
    });
  });

  it('leaves to their own code a theme the app does not bundle, a copy made unique, and a section changed from the release', async () => {
    const installed = secondTheme(['hero.split'], 'unsigned');
    await withSecondTheme(installed, () => {
      const { state, placed } = placedOn(installed, { 'hero.split': { heading: 'Bright rooms for busy families' } });
      expect(findContent(state, 'Bright rooms').map((m) => m.blocked)).toEqual([expect.stringMatching(/custom code component/)]);
      expect(read(state, placed['hero.split']).filter((c) => !c[3])).toEqual([]);
    });
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack, { 'hero.split': { heading: 'Bright rooms for busy families' } });
      const unique = applyOperations(state, [
        { type: 'component.makeUnique', owner, nodeId: placed['hero.split'], name: 'Studio hero' }
      ]).state;
      expect(findContent(unique, 'Bright rooms').map((m) => m.blocked)).toEqual([expect.stringMatching(/custom code component/)]);
      const def = state.components[node(state, placed['hero.split']).definitionId];
      const changed = {
        ...state,
        components: { ...state.components, [def.id]: { ...def, source: def.source!.replace('hero__eyebrow', 'hero__kicker') } }
      };
      expect(findContent(changed, 'Bright rooms').map((m) => m.blocked)).toEqual([expect.stringMatching(/custom code component/)]);
    });
  });

  it('names the sample copy a bundled theme’s hero still shows in Project health, until it is written', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack);
      const named = (s: ProjectState) =>
        validateState(s)
          .filter((d) => d.code === 'SAMPLE_DEFAULT' && d.nodeId === placed['hero.split'])
          .map((d) => (samplePlace(d) as { prop?: string }).prop)
          .sort();
      expect(named(state)).toEqual(['eyebrow', 'heading', 'lead']);
      const written = applyOperations(state, [
        { type: 'instance.setProp', owner, nodeId: placed['hero.split'], prop: 'heading', value: 'Bright rooms for busy families' }
      ]).state;
      expect(named(written)).toEqual(['eyebrow', 'lead']);
    });
  });

  it('reports a bundled theme’s button with words and nowhere to go, in Project health and on export', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack, {
        'hero.split': {
          primaryLabel: 'Book a visit',
          primaryLink: { type: 'none', target: '' },
          secondaryLabel: '',
          secondaryLink: { type: 'none', target: '' }
        }
      });
      const id = placed['hero.split'];
      expect(unlinkedButtons(state, home(state))).toEqual([{ nodeId: id, label: 'Book a visit', link: { prop: 'primaryLink' } }]);
      expect(
        validateState(state)
          .filter((d) => d.code === 'BUTTON_UNLINKED' && d.nodeId === id)
          .map((d) => d.message)
      ).toEqual([expect.stringContaining('Book a visit')]);
      expect(unlinkedButtonWarnings(state)).toEqual([expect.stringMatching(/has no link/), 'Split hero on Home: “Book a visit”']);
      // Its words are not on the page until it goes somewhere: then they are, and the warning goes.
      expect(findContent(state, 'Book a visit')).toEqual([]);
      const linked = applyOperations(state, [
        { type: 'instance.setProp', owner, nodeId: id, prop: 'primaryLink', value: { type: 'url', target: 'https://example.org/visit' } }
      ]).state;
      expect(unlinkedButtons(linked, home(linked))).toEqual([]);
      expect(findContent(linked, 'Book a visit').map((m) => [m.field.label, m.blocked])).toEqual([['Primary button label', undefined]]);
    });
  });

  it('asks for the label of a bundled theme’s button that has somewhere to go', async () => {
    const pack = secondTheme(['hero.split', 'features.grid']);
    await withSecondTheme(pack, () => {
      const { state, placed } = placedOn(pack, {
        'hero.split': { secondaryLabel: '', secondaryLink: { type: 'url', target: 'https://example.org' } }
      });
      const hero = placed['hero.split'];
      expect(unlabelledButtonsAt(state, home(state), hero)).toEqual([{ nodeId: hero, label: { prop: 'secondaryLabel' } }]);
      const grid = placed['features.grid'];
      const items = node(state, grid).props.items as Array<Record<string, unknown>>;
      items[0] = { ...items[0], linkLabel: '', link: { type: 'url', target: 'https://example.org/guide' } };
      expect(unlabelledButtonsAt(state, home(state), grid)).toEqual([
        { nodeId: grid, label: { prop: 'items', itemId: items[0].id, field: 'linkLabel' } }
      ]);
    });
  });

  it('asks for the label a design waits on around a bundled theme’s section, its markup naming the link first', async () => {
    const pack = secondTheme(['hero.split']);
    const [hero] = pack.components;
    const guarded = hero.source!.replace('{#if has(secondaryLabel)}', '{#if has(secondaryLink) && has(secondaryLabel)}');
    expect(guarded).not.toBe(hero.source);
    hero.source = guarded;
    await withSecondTheme(pack, () => {
      const { state } = placedOn(pack);
      const design = projectDesign(state, {
        componentId: 'project.offer',
        name: 'Offer',
        properties: {
          words: { type: 'string', label: 'Words', default: '' },
          to: { type: 'link', label: 'Destination', default: { type: 'none', target: '' } }
        },
        parts: { root: { nodeId: 'root', label: 'Offer' } },
        build: (b) => b.el('root', 'section', { name: 'Offer' }, [])
      });
      design.tree!.nodes.hero = {
        id: 'hero',
        kind: 'instance',
        definitionId: 'acme.hero.split',
        when: { $prop: 'words' },
        props: { secondaryLabel: { $prop: 'words' }, secondaryLink: { $prop: 'to' } }
      } as unknown as InstanceNode;
      (design.tree!.nodes.root as { children: string[] }).children.push('hero');
      const r = applyOperations(state, [
        {
          type: 'node.insert',
          owner: { kind: 'page', id: state.site.homePageId },
          parentId: null,
          definitionId: design.id,
          props: { to: { type: 'url', target: 'https://example.org' } }
        }
      ]);
      const id = r.results[0].nodeId as string;
      expect(unlabelledButtonsAt(r.state, home(r.state), id)).toEqual([{ nodeId: id, label: { prop: 'words' } }]);
    });
  });

  it('asks for no label where a bundled theme’s markup draws the button for its link alone', async () => {
    const pack = secondTheme(['hero.split']);
    const [hero] = pack.components;
    const drawn = hero.source!.replace('{#if has(secondaryLabel)}', '{#if has(secondaryLabel) || secondaryLink}');
    expect(drawn).not.toBe(hero.source);
    hero.source = drawn;
    await withSecondTheme(pack, () => {
      const { state, placed } = placedOn(pack, {
        'hero.split': { secondaryLabel: '', secondaryLink: { type: 'url', target: 'https://example.org' } }
      });
      expect(unlabelledButtonsAt(state, home(state), placed['hero.split'])).toEqual([]);
    });
  });

  it('reports a button in a list’s item by that item’s link', async () => {
    const pack = secondTheme(['features.grid']);
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack);
      const id = placed['features.grid'];
      const items = structuredClone(node(state, id).props.items as Array<Record<string, unknown>>);
      items[0] = { ...items[0], linkLabel: 'Read the guide', link: { type: 'none', target: '' } };
      const s = applyOperations(state, [{ type: 'instance.setProp', owner, nodeId: id, prop: 'items', value: items }]).state;
      expect(unlinkedButtons(s, home(s))).toEqual([
        { nodeId: id, label: 'Read the guide', link: { prop: 'items', itemId: items[0].id, field: 'link' } }
      ]);
    });
  });

  it('reports a button a design hands its destination to from a field of its own', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state } = placedOn(pack);
      const design = projectDesign(state, {
        componentId: 'project.offer',
        name: 'Offer',
        properties: {
          cta: {
            type: 'object',
            label: 'Call to action',
            fields: { destination: { type: 'link', label: 'Destination', default: { type: 'none', target: '' } } },
            default: { destination: { type: 'none', target: '' } }
          }
        },
        parts: { root: { nodeId: 'root', label: 'Offer' } },
        build: (b) => b.el('root', 'section', { name: 'Offer' }, [])
      });
      design.tree!.nodes.hero = {
        id: 'hero',
        kind: 'instance',
        definitionId: `acme.hero.split`,
        props: { primaryLabel: 'Book a visit', primaryLink: { $prop: 'cta', field: 'destination' }, secondaryLabel: '' }
      } as InstanceNode;
      (design.tree!.nodes.root as { children: string[] }).children.push('hero');
      const r = applyOperations(state, [
        { type: 'node.insert', owner: { kind: 'page', id: state.site.homePageId }, parentId: null, definitionId: design.id }
      ]);
      const offer = r.results[0].nodeId as string;
      expect(unlinkedButtons(r.state, home(r.state)).filter((b) => b.nodeId === offer)).toEqual([
        { nodeId: offer, label: 'Book a visit', link: { prop: 'cta', field: 'destination' } }
      ]);
    });
  });

  it('reports a button whose destination a collection’s entry gives without pointing at the placement’s list', async () => {
    const pack = secondTheme(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, owner } = placedOn(pack);
      const s = applyOperations(state, [
        {
          type: 'collection.create',
          collectionId: 'places',
          kind: 'structured',
          singularName: 'Place',
          hasBody: false,
          pages: { detail: false, archive: false },
          fields: { website: { type: 'link', label: 'Website' } }
        },
        { type: 'entry.create', collectionId: 'places', entryId: 'en_mill', title: 'The Mill', draft: false, values: {} }
      ]).state;
      const design = projectDesign(s, {
        componentId: 'project.places',
        name: 'Places',
        properties: {
          rows: {
            type: 'list',
            label: 'Rows',
            itemLabel: 'Row',
            fields: {
              label: { type: 'string', label: 'Label', default: '' },
              link: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
            },
            default: []
          }
        },
        parts: { root: { nodeId: 'root', label: 'Places' } },
        build: (b) => b.el('root', 'section', { name: 'Places' }, [b.repeat('loop', 'rows', [])])
      });
      design.tree!.nodes.hero = {
        id: 'hero',
        kind: 'instance',
        definitionId: 'acme.hero.split',
        props: { primaryLabel: item('label'), primaryLink: item('link'), secondaryLabel: '' }
      } as InstanceNode;
      (design.tree!.nodes.loop as { children: string[] }).children.push('hero');
      const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: design.id }]);
      const places = r.results[0].nodeId as string;
      const connected = r.state;
      node(connected, places).listSources = {
        rows: { query: { collectionId: 'places' }, fields: { label: 'title', link: 'field.website' } }
      };
      // The entry is where its link is chosen, not an item of the placement's list.
      expect(unlinkedButtons(connected, home(connected)).filter((b) => b.nodeId === places)).toEqual([
        { nodeId: places, label: 'The Mill' }
      ]);
    });
  });

  it('reads a condition on an item’s field as the code is given it: the field’s default, unless a design hands the list on whole', async () => {
    const pack = declaring(['features.grid'], { 'features.grid': { 'items.description': { has: ['items.title'] } } });
    await withSecondTheme(pack, () => {
      const { state, owner, placed } = placedOn(pack);
      const row = { id: 'r1', description: 'Bright rooms for busy families' };
      // Its own item without a title is given the title's default, so its description shows.
      const own = applyOperations(state, [
        { type: 'instance.setProp', owner, nodeId: placed['features.grid'], prop: 'items', value: [row] }
      ]).state;
      expect(pageText(own, home(own))).toContain('Bright rooms for busy families');
      // A design's list handed on as it is holds no title, so the code shows no description.
      const design = projectDesign(own, {
        componentId: 'project.rooms',
        name: 'Rooms',
        properties: {
          rows: {
            type: 'list',
            label: 'Rows',
            itemLabel: 'Row',
            fields: { description: { type: 'string', label: 'Description', default: '' } },
            default: [row]
          }
        },
        parts: { root: { nodeId: 'root', label: 'Rooms' } },
        build: (b) => b.el('root', 'section', { name: 'Rooms' }, [])
      });
      design.tree!.nodes.grid = {
        id: 'grid',
        kind: 'instance',
        definitionId: 'acme.features.grid',
        props: { items: { $prop: 'rows' } }
      } as InstanceNode;
      (design.tree!.nodes.root as { children: string[] }).children.push('grid');
      const handed = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId: design.id }]).state;
      handed.components[design.id] = design;
      expect(pageText(handed, home(handed))).not.toContain('Bright rooms for busy families');
    });
  });

  it('reports no button inside a part the placement hides at every size', async () => {
    const pack = declaring(['hero.split']);
    await withSecondTheme(pack, () => {
      const { state, placed } = placedOn(pack, {
        'hero.split': { primaryLabel: 'Book a visit', primaryLink: { type: 'none', target: '' }, secondaryLabel: '' }
      });
      expect(unlinkedButtons(state, home(state)).map((b) => b.label)).toEqual(['Book a visit']);
      node(state, placed['hero.split']).overrides = { action: { base: { hidden: true } } };
      expect(unlinkedButtons(state, home(state))).toEqual([]);
    });
  });

  it('reads a bundled theme’s sections as it reads Foundation’s, with the gates its release declares', async () => {
    const pack = declaring(GATED);
    const foundation = {
      ...findTheme('foundation')!,
      components: findTheme('foundation')!.components.filter((c) => GATED.includes(c.componentId))
    };
    await withSecondTheme(pack, () => {
      const plain = Object.keys(
        findTheme('foundation')!.components.find((c) => c.componentId === 'hero.screenshot')!.variantAxes!.frame.options
      ).find((f) => f !== 'window')!;
      const props = {
        'hero.screenshot': { frameTitle: 'Quarterly report' },
        'block.testimonial': { initials: 'JB' },
        'block.feature': { linkLabel: 'Read more', link: { type: 'none', target: '' } }
      };
      /** Each section's reading under one arrangement of its placements, Foundation's and Acme's side by side. */
      const both = (arrange: (s: ProjectState, id: (componentId: string) => string) => void) => {
        const out: Array<{ read: Record<string, unknown[]>; buttons: unknown[] }> = [];
        for (const theme of [foundation, pack]) {
          const { state, placed } = placedOn(theme, props);
          state.assets.assets.portrait = picture('portrait');
          arrange(state, (componentId) => placed[componentId]);
          out.push({
            read: Object.fromEntries(GATED.map((c) => [c, read(state, placed[c])])),
            buttons: unlinkedButtons(state, home(state)).map((b) => [
              b.label,
              b.link && { ...b.link, itemId: itemAt(state, b.nodeId, b.link.prop, b.link.itemId) }
            ])
          });
        }
        return out;
      };
      const values = (r: Record<string, unknown[]>, section: string) => r[section].map((c) => (c as unknown[])[2]);
      const cases: Array<[string, (s: ProjectState, id: (componentId: string) => string) => void, (r: Record<string, unknown[]>) => void]> =
        [
          [
            'as placed',
            () => {},
            (r) => {
              expect(values(r, 'hero.screenshot')).toContain('Quarterly report');
              expect(values(r, 'block.testimonial')).toContain('JB');
              expect(values(r, 'block.feature')).not.toContain('Read more');
            }
          ],
          [
            'a plain frame',
            (s, id) => void (node(s, id('hero.screenshot')).variants = { frame: plain }),
            (r) => expect(values(r, 'hero.screenshot')).not.toContain('Quarterly report')
          ],
          [
            'a portrait',
            (s, id) => void (node(s, id('block.testimonial')).props.portrait = { assetId: 'portrait', alt: 'Jo Bloggs' }),
            (r) => expect(values(r, 'block.testimonial')).not.toContain('JB')
          ],
          [
            'the menu’s heading and names hidden',
            (s, id) =>
              void (node(s, id('pricing.menu')).overrides = { heading: { base: { hidden: true } }, name: { base: { hidden: true } } }),
            (r) => {
              const menu = r['pricing.menu'] as Array<[string, [string, number | null, string | null] | null]>;
              expect(menu.some((c) => c[1]?.[0] === 'heading' || c[1]?.[2] === 'name')).toBe(false);
              expect(menu.some((c) => c[1]?.[2] === 'price')).toBe(true);
            }
          ],
          [
            'a feature card that goes somewhere',
            (s, id) => void (node(s, id('block.feature')).props.link = { type: 'url', target: 'https://example.org/more' }),
            (r) => expect(values(r, 'block.feature')).toContain('Read more')
          ]
        ];
      for (const [name, arrange, expected] of cases) {
        const [foundationReads, acmeReads] = both(arrange);
        expected(acmeReads.read);
        expect(acmeReads.read, name).toEqual(foundationReads.read);
        expect(acmeReads.buttons, name).toEqual(foundationReads.buttons);
        expect(acmeReads.buttons, name).toEqual([]);
      }
    });
    // The gates are the release's: the same theme with no declarations reads a plain frame's title and a card's link
    // label as shown.
    const undeclared = declaring(GATED, {});
    await withSecondTheme(undeclared, () => {
      const { state, placed } = placedOn(undeclared, {
        'hero.screenshot': { frameTitle: 'Quarterly report' },
        'block.feature': { linkLabel: 'Read more', link: { type: 'none', target: '' } }
      });
      const plain = Object.keys(state.components[node(state, placed['hero.screenshot']).definitionId].variantAxes!.frame.options).find(
        (f) => f !== 'window'
      )!;
      node(state, placed['hero.screenshot']).variants = { frame: plain };
      expect(findContent(state, 'Quarterly report').map((m) => m.field.label)).toEqual(['Window title']);
      expect(unlinkedButtons(state, home(state)).map((b) => b.label)).toEqual(['Read more']);
    });
  });
});

describe('what a bundled release declares about its marked text, against its source (#3808)', () => {
  const foundationSections = () => findTheme('foundation')!.components.filter((c) => c.kind === 'code');
  const as = (componentId: string, over: Partial<ComponentDefinition>) => ({
    ...foundationSections().find((c) => c.componentId === componentId)!,
    ...over
  });
  /** A section's own declaration (DECLARED), with its source changed by `edit`. */
  const edited = (componentId: string, edit: (source: string) => string, shownWhen = DECLARED[componentId]) => {
    const def = as(componentId, { shownWhen });
    const source = edit(def.source!);
    expect(source, 'the edit changed the source').not.toBe(def.source);
    return { ...def, source };
  };

  it('holds every bundled theme but Foundation to its markup', () => {
    // Foundation's sections are read by SiteOrigin Studio's own tables (FOUNDATION_GATES, and its buttons' outlines).
    for (const pack of listThemes().filter((p) => p.source === 'bundled' && !FOUNDATION.includes(p.id)))
      for (const def of pack.components) expect(markedTextProblems(def), `${pack.id} ${def.componentId}`).toEqual([]);
    // Foundation's markup, declaring what a theme built from it must, holds; and declaring nothing, it does not.
    expect(
      foundationSections().flatMap((c) => markedTextProblems(DECLARED[c.componentId] ? { ...c, shownWhen: DECLARED[c.componentId] } : c))
    ).toEqual([]);
    const undeclared = foundationSections().flatMap((c) => markedTextProblems(c));
    // Every declaration is needed but the menu's, whose parts hide plain text the checks may read as shown anyway.
    expect(Object.keys(DECLARED).filter((componentId) => !undeclared.some((p) => p.startsWith(`${componentId} `)))).toEqual([
      'pricing.menu'
    ]);
  });

  it('fails on a condition the markup shows text or a button under that the release leaves out', () => {
    expect(markedTextProblems(as('block.feature', { shownWhen: { linkLabel: inParts('root', 'link') } }))).toEqual([
      expect.stringMatching(/^block\.feature linkLabel: shownWhen does not declare the conditions/)
    ]);
    const { frameTitle: _frame, ...buttons } = DECLARED['hero.screenshot'];
    void _frame;
    expect(markedTextProblems(as('hero.screenshot', { shownWhen: buttons }))).toEqual([
      expect.stringMatching(/^hero\.screenshot frameTitle: shownWhen does not declare the conditions/)
    ]);
    // A condition that the text must lack.
    const { initials: _initials, ...testimonial } = DECLARED['block.testimonial'];
    void _initials;
    expect(markedTextProblems(as('block.testimonial', { shownWhen: testimonial }))).toEqual([
      expect.stringMatching(/^block\.testimonial initials: shownWhen does not declare the conditions/)
    ]);
    // A button declares every part it sits in, which hide it with them.
    expect(markedTextProblems(as('hero.split', { shownWhen: { secondaryLabel: DECLARED['hero.split'].secondaryLabel } }))).toEqual([
      'hero.split primaryLabel: shownWhen does not declare the parts its button sits in: root › container › content › actions › action.'
    ]);
  });

  it('fails on a declaration the markup does not bear out', () => {
    const screenshot = (frameTitle: TextShownWhen | TextShownWhen[]) =>
      as('hero.screenshot', { shownWhen: { ...DECLARED['hero.screenshot'], frameTitle } });
    // A condition it does not test, and the options of one it does turned round.
    expect(markedTextProblems(screenshot({ variant: { frame: ['window'] }, lacks: ['heading'] }))).toEqual([
      expect.stringMatching(/^hero\.screenshot frameTitle: shownWhen does not declare the conditions/)
    ]);
    expect(markedTextProblems(screenshot({ variant: { frame: [plainFrame()] } }))).toEqual([
      expect.stringMatching(/^hero\.screenshot frameTitle: shownWhen does not declare the conditions/)
    ]);
    // Each place it shows is one set of conditions, all of which hold there: not each one somewhere.
    expect(markedTextProblems(screenshot([{ variant: { frame: ['window'] } }, { has: ['heading'] }]))).toEqual([
      expect.stringMatching(/^hero\.screenshot frameTitle: shownWhen does not declare the conditions/)
    ]);
    expect(markedTextProblems(as('pricing.menu', { shownWhen: { ...DECLARED['pricing.menu'], heading: inParts('item') } }))).toEqual([
      'pricing.menu heading: it is not inside the parts item.'
    ]);
    // A set's parts are the ones the text sits in where the markup shows it under that set: a fact's value is in the
    // value part only where it has no link.
    expect(
      markedTextProblems(
        as('block.facts', { shownWhen: { 'items.value': [{ has: ['items.link'], parts: [['row', 'value']] }, { lacks: ['items.link'] }] } })
      )
    ).toEqual(['block.facts items.value: it is not inside the parts row › value.']);
    expect(
      markedTextProblems(
        as('block.facts', { shownWhen: { 'items.value': [{ has: ['items.link'] }, { lacks: ['items.link'], parts: [['row', 'value']] }] } })
      )
    ).toEqual([]);
    expect(markedTextProblems(as('hero.split', { shownWhen: { ...DECLARED['hero.split'], tagline: { has: ['heading'] } } }))).toEqual([
      'hero.split tagline: shownWhen names text the markup does not mark.'
    ]);
  });

  it('reads a condition as the markup has it where the text is: an option on the other branch, a name the block binds, a list read some other way', () => {
    // The button moved to the other branch of the window frame's test shows on every other frame.
    const moved = edited('hero.screenshot', (src) => src.replace("{#if variant_frame === 'window'}", "{#if variant_frame !== 'window'}"));
    expect(markedTextProblems(moved)).toEqual([
      expect.stringMatching(/^hero\.screenshot frameTitle: shownWhen does not declare the conditions/)
    ]);
    // A name an `{@const}` binds in the block is what it says there, whatever the script calls the same name.
    const shadowed = edited('hero.split', (src) => src.replace(/\{#if hasActions\}/, '{@const hasActions = has(lead)}\n{#if hasActions}'));
    expect(markedTextProblems(shadowed)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^hero\.split primaryLabel: shownWhen does not declare the conditions/)])
    );
    // An item of a list filtered in the code is no item of the placement's list.
    const filtered = edited('features.grid', (src) =>
      src.replace(/\{#each items as (\w+)/, '{#each items.filter((row) => has(row.link)) as $1')
    );
    expect(markedTextProblems(filtered)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^features\.grid items\.linkLabel: its button's destination is not the placement's own link\./)
      ])
    );
    // ...while one read as nothing when it is not set is.
    const nullish = edited('features.grid', (src) => src.replace(/\{#each items as (\w+)/, '{#each items ?? [] as $1'));
    expect(markedTextProblems(nullish)).toEqual([]);
    // A marker written as a template string is a marker.
    const template = edited('block.feature', (src) => src.replace("so_text?.('linkLabel')", 'so_text?.(`linkLabel`)'), {
      linkLabel: inParts('root', 'link')
    });
    expect(markedTextProblems(template)).toEqual([
      expect.stringMatching(/^block\.feature linkLabel: shownWhen does not declare the conditions/)
    ]);
  });

  it('fails on a button whose words are not the label beside the placement’s own link', () => {
    const hero = as('hero.split', { shownWhen: DECLARED['hero.split'] });
    // Its link read under another name, or worked out again in the code.
    const renamed = {
      ...hero,
      source: hero
        .source!.replace(/(\n\s*)primaryLink(\s*=)/, '$1primaryLink: chosenLink$2')
        .replace('const hasActions', 'const primaryLink = $derived(chosenLink ?? { href: "/contact" });\n\tconst hasActions')
    };
    expect(markedTextProblems(renamed)).toEqual([
      "hero.split primaryLabel: its button's destination is not the placement's own primaryLink."
    ]);
    // A button showing a link its label does not name.
    const other = { ...hero, source: hero.source!.replace('link={primaryLink}', 'link={secondaryLink}') };
    expect(markedTextProblems(other)).toEqual([
      "hero.split primaryLabel: its button's destination is not the placement's own primaryLink."
    ]);
    // A button's words that are no label beside its link.
    const heading = {
      ...hero,
      shownWhen: { secondaryLabel: DECLARED['hero.split'].secondaryLabel },
      source: hero.source!.replace("so_text?.('primaryLabel')", "so_text?.('heading')")
    };
    expect(markedTextProblems(heading)).toEqual([
      'hero.split heading: marks the words of a button whose destination is not the property its label names (labelKeyFor).'
    ]);
    // Two links naming the same label.
    const twice = {
      ...hero,
      properties: { ...hero.properties, primary: { type: 'link', label: 'Primary', default: { type: 'none', target: '' } } }
    } as ComponentDefinition;
    expect(markedTextProblems(twice)).toEqual(
      expect.arrayContaining(['hero.split primaryLabel: the links primaryLink and primary both name it as their label.'])
    );
  });

  it('refuses a declaration that names what the section does not have', () => {
    const screenshot = as('hero.screenshot', {});
    const problems = (shownWhen: unknown) => shownWhenProblems({ ...screenshot, shownWhen });
    expect(
      problems({ frameTitle: { variant: { frame: ['window'] } }, heading: [{ has: ['lead'] }, { lacks: ['eyebrow'], parts: [['frame']] }] })
    ).toEqual([]);
    expect(problems({ nothing: { has: ['heading'] } })).toEqual([expect.stringMatching(/“nothing” names no text/)]);
    expect(problems({ frameTitle: { variant: { shape: ['window'] } } })).toEqual([expect.stringMatching(/the variant “shape”/)]);
    expect(problems({ frameTitle: { variant: { frame: ['round'] } } })).toEqual([
      expect.stringMatching(/options the frame variant does not have/)
    ]);
    expect(problems({ frameTitle: { has: ['nothing'] } })).toEqual([
      expect.stringMatching(/“nothing” is not one of the component’s properties/)
    ]);
    expect(problems({ frameTitle: { parts: [['nowhere']] } })).toEqual([expect.stringMatching(/the part “nowhere”/)]);
    expect(problems({ frameTitle: { when: ['heading'] } })).toEqual([expect.stringMatching(/not variant, has, lacks and parts/)]);
    expect(problems({ frameTitle: {} })).toEqual([expect.stringMatching(/not variant, has, lacks and parts/)]);
    expect(problems({ frameTitle: [] })).toEqual([expect.stringMatching(/gives no sets of conditions/)]);
    expect(problems({ frameTitle: Array.from({ length: 11 }, () => ({ has: ['heading'] })) })).toEqual([
      expect.stringMatching(/more than 10/)
    ]);
    expect(problems(['frameTitle'])).toEqual([expect.stringMatching(/must map marked text paths/)]);
    // A list's field only in the marked text's own list.
    const menu = as('pricing.menu', {});
    expect(shownWhenProblems({ ...menu, shownWhen: { 'items.name': { has: ['items.price'] } } })).toEqual([]);
    expect(shownWhenProblems({ ...menu, shownWhen: { heading: { has: ['items.price'] } } })).toEqual([
      expect.stringMatching(/a list the text is not shown in/)
    ]);
    // Only code declares it.
    expect(shownWhenProblems({ ...menu, kind: 'managed', shownWhen: { heading: { has: ['lead'] } } })).toEqual([
      expect.stringMatching(/only a code component/)
    ]);
  });
});

/** A frame of the screenshot hero's other than its window. */
const plainFrame = () =>
  Object.keys(findTheme('foundation')!.components.find((c) => c.componentId === 'hero.screenshot')!.variantAxes!.frame.options).find(
    (f) => f !== 'window'
  )!;
