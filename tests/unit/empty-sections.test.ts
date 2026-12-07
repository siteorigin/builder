import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { validateState } from '@pipeline/validate';
import { emptySections } from '@generator/checks';
import { emptySectionWarnings } from '../../src/main/export';
import { withManagedLists } from './fixtures/empty-sections-designs';
import { projectDesign } from './fixtures/packs';
import { addEntryList, addPosts } from './fixtures/entry-list-design';
import { P, item, prop } from '@catalogue/dsl';

/** The tests' list of a collection's posts, which fills itself. */
const ENTRY_LIST = 'test.entry-list';

const home = (s: ProjectState) => s.pages[s.site.homePageId];

/** A blank site with each of the given catalogue components (or the tests' entry list) placed on Home with its defaults. */
function blankWith(...componentIds: string[]) {
  const s = createStarterState('blank', 'Test Studio', false);
  const placed: InstanceNode[] = [];
  for (const componentId of componentIds) {
    const id = componentId === ENTRY_LIST ? addEntryList(s) : installComponent(s, componentId);
    const node = makeInstance(s.components[id], {}) as InstanceNode;
    home(s).nodes[node.id] = node;
    home(s).rootIds.push(node.id);
    placed.push(node);
  }
  return { s, placed };
}

/**
 * blankWith, with the Gallery, Carousel and Page list drawn as managed designs (fixtures/empty-sections-
 * designs.ts), whose lists emptySections finds by their collapsing container; the release's are read through their
 * shipped outlines (the #1780 tests below). The Video stays the release's, which emptySections reads by its contract.
 */
function managedWith(...componentIds: string[]) {
  const made = blankWith(...componentIds);
  withManagedLists(made.s);
  return made;
}

/** A published page added to the site after Home, with nothing on it. */
function addPage(s: ProjectState, title: string) {
  const id = `p_${title.toLowerCase().replace(/\W+/g, '_')}`;
  const page = { ...structuredClone(home(s)), id, title, route: `/${id}/`, nodes: {}, rootIds: [] };
  s.pages[id] = page;
  s.site.pageOrder.push(id);
  return page;
}

const health = (s: ProjectState) => validateState(s).filter((d) => d.code === 'SECTION_EMPTY');

const FIVE = ['media.gallery', 'media.carousel', 'media.video', ENTRY_LIST, 'content.pages'];

describe('sections with no content (#881)', () => {
  it('reports every section inserted with its defaults in Project health, leading to it, and in the export notes', () => {
    const { s, placed } = managedWith(...FIVE);
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual(placed.map((n) => n.id));
    const found = health(s);
    expect(found.map((d) => [d.severity, d.nodeId, d.owner])).toEqual(
      placed.map((n) => ['warning', n.id, { kind: 'page', id: s.site.homePageId }])
    );
    expect(found.map((d) => d.message)).toEqual([
      'Home: the Gallery “Recent projects” has no images to show visitors. Choose its images from Assets, or remove the section.',
      'Home: the Carousel “Featured projects” has no slides to show visitors. Choose its slides from Assets, or remove the section.',
      'Home: the Video “Take a look around” has no video to show visitors. Choose a video from Assets, or paste the address of one, or remove the section.',
      'Home: the Entry list “Latest news” has no posts to show visitors. It fills itself from the site’s posts: add some, or remove the section.',
      'Home: the Page list “Selected work” has no pages to show visitors. Choose the pages it links to, or remove the section.'
    ]);
    expect(emptySectionWarnings(s)).toEqual([
      '5 sections have nothing to show visitors. Give each one content, or remove it (Project health leads to each):',
      'Gallery on Home: “Recent projects” has no images',
      'Carousel on Home: “Featured projects” has no slides',
      'Video on Home: “Take a look around” has no video',
      'Entry list on Home: “Latest news” has no posts',
      'Page list on Home: “Selected work” has no pages'
    ]);
  });

  it('sums up the sections past the sixth', () => {
    const { s } = managedWith(...FIVE, ...FIVE);
    const notes = emptySectionWarnings(s);
    expect(notes[0]).toMatch(/^10 sections have nothing to show visitors\./);
    expect(notes.slice(1)).toHaveLength(7);
    expect(notes.at(-1)).toBe('…and 4 more.');
  });

  it('says nothing of a section once it has content', () => {
    const { s, placed } = managedWith('media.gallery', 'media.video');
    const [gallery, video] = placed;
    gallery.props.images = [
      { id: 'i1', image: { src: 'https://example.com/a.jpg', alt: 'A' }, caption: '', action: 'none', link: { type: 'none', target: '' } }
    ];
    video.props.url = { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
    expect(emptySections(s, home(s))).toEqual([]);
    expect(health(s)).toEqual([]);
    expect(emptySectionWarnings(s)).toEqual([]);
  });

  it('reports a Video whose address is not one its player can play', () => {
    const { s, placed } = managedWith('media.video');
    placed[0].props.url = { url: 'https://example.com/our-tour.html' };
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.what])).toEqual([[placed[0].id, 'video']]);
    // Nor a library video that is no longer in Assets (#1899).
    placed[0].props.url = { assetId: 'a_gone' };
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.what])).toEqual([[placed[0].id, 'video']]);
  });

  it('says nothing of a Video playing a video file, from the web or from Assets (#1899)', () => {
    const { s, placed } = managedWith('media.video');
    placed[0].props.url = { url: 'https://media.example.com/our-tour.mp4' };
    expect(emptySections(s, home(s))).toEqual([]);
    s.assets.assets.a_tour = {
      id: 'a_tour',
      name: 'Our tour',
      file: 'static/assets/our-tour-1a2b3c4d.webm',
      mime: 'video/webm',
      bytes: 1000,
      hash: 'h',
      kind: 'video',
      createdAt: '2026-11-29T00:00:00Z'
    };
    placed[0].props.url = { assetId: 'a_tour' };
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('reports a page list whose cards all lead nowhere, and not one with a card for a page of the site', () => {
    const { s, placed } = managedWith('content.pages');
    const [list] = placed;
    // Titled, so only its missing page hides the card.
    list.props.items = [{ id: 'c1', pageLink: { type: 'page', target: 'p_gone' }, title: 'Old project', description: '', group: '' }];
    expect(emptySections(s, home(s)).map((e) => e.fix)).toEqual(['Choose the pages it links to']);
    list.props.items = [{ id: 'c1', pageLink: { type: 'page', target: addPage(s, 'About').id }, title: '', description: '', group: '' }];
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('reports a list of posts while every post is a draft, and not once one is published', () => {
    const { s: blank } = managedWith(ENTRY_LIST);
    const s = addPosts(blank, [{ entryId: 'en_studio', title: 'Our new studio', publishedAt: '2026-11-01', draft: true }]);
    expect(emptySections(s, home(s)).map((e) => e.what)).toEqual(['posts']);
    s.collections.posts.entries.en_studio.draft = false;
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('leaves out a section visitors never see, and still reports the one beside it', () => {
    const { s, placed } = managedWith('media.gallery', 'media.carousel', 'media.video');
    placed[0].styles = { base: { hidden: true } };
    placed[2].styles = { base: { hidden: true } };
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([placed[1].id]);
  });

  it('names an empty section with no heading by what it is', () => {
    const { s, placed } = managedWith('media.carousel');
    placed[0].props.heading = '';
    expect(health(s).map((d) => d.message)).toEqual([
      'Home: the Carousel has no slides to show visitors. Choose its slides from Assets, or remove the section.'
    ]);
    expect(emptySectionWarnings(s)).toEqual([
      'A section has nothing to show visitors. Give it content, or remove it (Project health leads to it):',
      'Carousel on Home has no slides'
    ]);
  });

  it('finds nothing to report in the Business starter', () => {
    for (const s of [
      createStarterState('business', 'Test Studio', false),
      withManagedLists(createStarterState('business', 'Test Studio', false))
    ]) {
      expect(health(s)).toEqual([]);
      expect(emptySectionWarnings(s)).toEqual([]);
    }
  });

  it('reports the shipped theme’s Video inserted with its defaults', () => {
    const { s, placed } = blankWith('media.video');
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.what])).toEqual([[placed[0].id, 'video']]);
  });

  it.each(['media.gallery', 'media.carousel', 'content.pages'])(
    'reports the shipped theme’s %s inserted with its defaults',
    (componentId) => {
      const { s, placed } = blankWith(componentId);
      expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([placed[0].id]);
    }
  );
});

describe('shipped Foundation sections with an empty list (#1780)', () => {
  /** The shipped section `componentId` placed on Home with its defaults, its list emptied. */
  function emptied(componentId: string, list: string) {
    const made = blankWith(componentId);
    made.placed[0].props[list] = [];
    return made;
  }

  it.each([
    [
      'media.gallery',
      'images',
      'Home: the Gallery “Recent projects” has no images to show visitors. Choose its images from Assets, or remove the section.'
    ],
    [
      'media.carousel',
      'slides',
      'Home: the Carousel “Featured projects” has no slides to show visitors. Choose its slides from Assets, or remove the section.'
    ],
    [
      'logos.strip',
      'logos',
      'Home: the Logo strip “Cafés, clinics and homes we have designed for” has no logos to show visitors. Add its logos, or remove the section.'
    ],
    [
      'content.pages',
      'items',
      'Home: the Page list “Selected work” has no pages to show visitors. Choose the pages it links to, or remove the section.'
    ],
    [
      'blog.featured',
      'items',
      'Home: the Featured post has no featured entry to show visitors. It fills itself from the site’s featured entry: add some, or remove the section.'
    ],
    [
      'blog.posts',
      'items',
      'Home: the Posts “Latest articles” has no entries to show visitors. It fills itself from the site’s entries: add some, or remove the section.'
    ],
    [
      'features.grid',
      'items',
      'Home: the Services grid “Services shaped around your project” has no cards to show visitors. Add its cards, or remove the section.'
    ],
    [
      'features.alternating',
      'items',
      'Home: the Alternating features “From the first visit to the last cushion” has no rows to show visitors. Add its rows, or remove the section.'
    ],
    [
      'tabs.showcase',
      'tabs',
      'Home: the Tabbed showcase “From first sketch to finished room” has no tabs to show visitors. Add its tabs, or remove the section.'
    ],
    [
      'content.steps',
      'steps',
      'Home: the Process steps “What happens after you get in touch” has no steps to show visitors. Add its steps, or remove the section.'
    ],
    [
      'content.steps-media',
      'steps',
      'Home: the Steps with pictures “From first call to finished project” has no steps to show visitors. Add its steps, or remove the section.'
    ],
    [
      'testimonials.grid',
      'items',
      'Home: the Testimonials “What clients say once the builders have gone” has no testimonials to show visitors. Add its testimonials, or remove the section.'
    ],
    [
      'team.grid',
      'people',
      'Home: the Team “The people you will work with” has no people to show visitors. Add its people, or remove the section.'
    ],
    [
      'pricing.plans',
      'plans',
      'Home: the Pricing “Clear packages, fixed fees” has no plans to show visitors. Add its plans, or remove the section.'
    ],
    [
      'pricing.menu',
      'items',
      'Home: the Menu / price list “What each service costs” has no items to show visitors. Add its items, or remove the section.'
    ],
    [
      'faq.list',
      'items',
      'Home: the FAQ “What clients ask before we start” has no items to show visitors. Add its items, or remove the section.'
    ]
  ])('reports %s with no %s in Project health and the export notes', (componentId, list, message) => {
    const { s, placed } = emptied(componentId, list);
    expect(health(s).map((d) => [d.nodeId, d.message])).toEqual([[placed[0].id, message]]);
    const name = s.components[placed[0].definitionId].name;
    const heading = typeof placed[0].props.heading === 'string' && placed[0].props.heading ? `: “${placed[0].props.heading}”` : '';
    const what = emptySections(s, home(s))[0].what;
    expect(emptySectionWarnings(s)).toEqual([
      'A section has nothing to show visitors. Give it content, or remove it (Project health leads to it):',
      `${name} on Home${heading} has no ${what}`
    ]);
  });

  it('says nothing of a shipped list section inserted with its items', () => {
    const { s } = blankWith(
      'logos.strip',
      'features.grid',
      'features.alternating',
      'tabs.showcase',
      'content.steps-media',
      'testimonials.grid',
      'team.grid',
      'pricing.plans',
      'faq.list',
      'contact.details'
    );
    expect(health(s)).toEqual([]);
  });

  it('counts a photo with no caption, and a logo with no name', () => {
    const { s, placed } = blankWith('media.gallery', 'logos.strip');
    const [gallery, logos] = placed;
    for (const id of ['as_photo', 'as_logo'])
      s.assets.assets[id] = {
        id,
        name: id,
        file: `static/assets/${id}.png`,
        mime: 'image/png',
        bytes: 1,
        width: 10,
        height: 10,
        hash: 'x',
        kind: 'image',
        createdAt: ''
      };
    gallery.props.images = [
      { id: 'i1', image: { assetId: 'as_photo', alt: 'A' }, caption: '', action: 'none', link: { type: 'none', target: '' } }
    ];
    logos.props.logos = [{ id: 'l1', name: '', logo: { assetId: 'as_logo', alt: 'Acme' } }];
    expect(health(s)).toEqual([]);
  });

  it('reports an empty shipped section placed inside a design, and in the slot of a section with an empty list, without the section around it', () => {
    const s = createStarterState('blank', 'Test Studio', false);
    const gallery = s.components[installComponent(s, 'media.gallery')];
    const holder = projectDesign(s, {
      componentId: 'project.holder',
      name: 'Holder',
      properties: { heading: P.str('Heading', 'Our work'), notes: P.list('Notes', 'Note', { text: P.str('Text', '') }, []) },
      parts: {},
      slots: { content: { label: 'Content' } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.text('heading', 'h2', prop('heading')),
          b.el('list', 'ul', { collapseEmpty: true }, [
            b.repeat('rows', 'notes', [b.el('row', 'li', {}, [b.text('rowText', 'span', item('text'))])])
          ]),
          b.slot('slot', 'content')
        ])
    });
    const holderNode = makeInstance(holder, {}) as InstanceNode;
    const inner = makeInstance(gallery, {}) as InstanceNode;
    holderNode.slots = { content: [inner.id] };
    Object.assign(home(s).nodes, { [holderNode.id]: holderNode, [inner.id]: inner });
    home(s).rootIds.push(holderNode.id);
    // The Gallery's own heading, shown through the Holder's slot, is the Holder's content.
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.placementId, e.name])).toEqual([[inner.id, inner.id, 'Gallery']]);
    // A Gallery inside the design itself is reported at the Holder's placement, as Project health leads to it.
    const nested = projectDesign(s, {
      componentId: 'project.nested',
      name: 'Nested',
      properties: {},
      parts: {},
      build: (b) => b.el('root', 'section', {}, [])
    });
    const placedInside = { ...(makeInstance(gallery, {}) as InstanceNode), id: 'gallery' };
    nested.tree!.nodes.gallery = placedInside;
    (nested.tree!.nodes.root as { children: string[] }).children.push('gallery');
    const nestedNode = makeInstance(nested, {}) as InstanceNode;
    home(s).nodes[nestedNode.id] = nestedNode;
    home(s).rootIds.push(nestedNode.id);
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.name])).toEqual([
      [inner.id, 'Gallery'],
      [nestedNode.id, 'Gallery']
    ]);
  });

  it('counts a call to action beside an empty list once it has words and somewhere to go', () => {
    const { s, placed } = emptied('content.steps', 'steps');
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([placed[0].id]);
    // Foundation ships the button without words (a kit sets them with its link): somewhere to go alone is no call to action.
    placed[0].props.actionLink = { type: 'url', target: 'https://example.com/book' };
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([placed[0].id]);
    placed[0].props.actionLabel = 'Book a home visit';
    expect(emptySections(s, home(s))).toEqual([]);
    placed[0].props.actionLabel = '';
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([placed[0].id]);
  });

  it('reports a shipped Contact details with no methods and no button, and not one with its button', () => {
    const { s, placed } = emptied('contact.details', 'items');
    expect(emptySections(s, home(s))).toEqual([]);
    placed[0].props.actionLink = { type: 'none', target: '' };
    expect(emptySections(s, home(s)).map((e) => [e.nodeId, e.what])).toEqual([[placed[0].id, 'contact methods']]);
  });

  it('reports a shipped Page list whose card leads nowhere, and not one with a card for a page of the site', () => {
    const { s, placed } = blankWith('content.pages');
    const [list] = placed;
    list.props.items = [{ id: 'c1', pageLink: { type: 'page', target: 'p_gone' }, title: 'Old project', description: '', group: '' }];
    expect(emptySections(s, home(s)).map((e) => e.nodeId)).toEqual([list.id]);
    list.props.items = [{ id: 'c1', pageLink: { type: 'page', target: addPage(s, 'About').id }, title: '', description: '', group: '' }];
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('does not count a caption as content for a Compact video, map or embed with nothing to load, and counts one that loads (#4676)', () => {
    const s = createStarterState('blank', 'Test Studio', false);
    const holder = projectDesign(s, {
      componentId: 'project.holder',
      name: 'Holder',
      properties: { notes: P.list('Notes', 'Note', { text: P.str('Text', '') }, []) },
      parts: {},
      slots: { content: { label: 'Content' } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.el('list', 'ul', { collapseEmpty: true }, [
            b.repeat('rows', 'notes', [b.el('row', 'li', {}, [b.text('rowText', 'span', item('text'))])])
          ]),
          b.slot('slot', 'content')
        ])
    });
    const held = (componentId: string, props: Record<string, unknown>) => {
      const def = s.components[installComponent(s, componentId)];
      const holderNode = makeInstance(holder, {}) as InstanceNode;
      const inner = makeInstance(def, props) as InstanceNode;
      holderNode.slots = { content: [inner.id] };
      s.pages[s.site.homePageId] = {
        ...home(s),
        nodes: { ...home(s).nodes, [holderNode.id]: holderNode, [inner.id]: inner },
        rootIds: [holderNode.id]
      };
      return holderNode.id;
    };
    for (const id of ['block.video', 'block.map', 'block.embed']) {
      const holderId = held(id, { caption: 'Visit us' });
      expect(
        emptySections(s, home(s)).map((e) => e.nodeId),
        id
      ).toEqual([holderId]);
    }
    held('block.map', { caption: 'Visit us', provider: 'openstreetmap', latitude: '51.5', longitude: '-0.1' });
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('leaves out a shipped section visitors never see', () => {
    const { s, placed } = emptied('team.grid', 'people');
    placed[0].styles = { base: { hidden: true } };
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('reads a shipped section changed from the release as its own code, which shows what it likes', () => {
    const { s, placed } = emptied('media.gallery', 'images');
    const def = s.components[placed[0].definitionId];
    s.components[def.id] = { ...def, source: `${def.source ?? ''}\n<!-- changed -->` };
    expect(emptySections(s, home(s))).toEqual([]);
  });

  it('leaves alone a shipped section with content of its own beside its list', () => {
    const { s, placed } = blankWith('content.media', 'features.bento', 'pricing.toggle', 'stats.row');
    for (const n of placed)
      for (const [k, p] of Object.entries(s.components[n.definitionId].properties)) if (p.type === 'list') n.props[k] = [];
    expect(emptySections(s, home(s))).toEqual([]);
  });
});
