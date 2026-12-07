/**
 * The context an image placement's description is written with (#4268): the page or collection it is placed in, which
 * sets the language, and the words a visitor reads near it, nearest first.
 */
import { describe, expect, it, vi } from 'vitest';
import type { EntryDoc, GraphNode, NodeTree, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { renderedContent, type RenderedContent } from '@generator/checks';
import { NEARBY_TEXT_LIMIT } from '@shared/api';
import { describeTarget } from '../../src/main/image-describer';
import { entryNearbyText, entryRequest, placementNearbyText, placementRequest } from '../../src/renderer/src/lib/image-placement';

vi.mock('@generator/checks', async (original) => {
  const real = await original<typeof import('@generator/checks')>();
  return { ...real, renderedContent: vi.fn(real.renderedContent) };
});

const text = (id: string, words: string): GraphNode => ({ id, kind: 'text', tag: 'p', text: words }) as GraphNode;
const box = (id: string, children: string[]): GraphNode => ({ id, kind: 'element', tag: 'section', children }) as GraphNode;
const picture = (id: string): GraphNode => ({ id, kind: 'image', image: { assetId: 'team', alt: '' } }) as GraphNode;

/** A page of three sections, the team photo in the middle one beside its own words. */
function page(id: string, title: string, words: { before: string; beside: string; inside: string; after: string }, language?: string) {
  const nodes: Record<string, GraphNode> = {};
  const add = (...ns: GraphNode[]) => ns.forEach((n) => (nodes[n.id] = n));
  add(box('s1', ['t1']), text('t1', words.before));
  add(box('s2', ['t2', 'card']), text('t2', words.beside), box('card', ['photo', 't3']), picture('photo'), text('t3', words.inside));
  add(box('s3', ['t4']), text('t4', words.after));
  return { id, title, route: `/${id}/`, language, rootIds: ['s1', 's2', 's3'], nodes, seo: {} };
}

function project(): ProjectState {
  const s = createStarterState('blank', 'Mill Bakery', false);
  s.site.language = 'en';
  s.pages = {
    ...s.pages,
    about: page('about', 'About us', {
      before: 'Our story began in 1998.',
      beside: 'Meet the people who bake your bread.',
      inside: 'The whole team, spring 2026.',
      after: 'Visit us on Mill Lane.'
    }),
    move: page(
      'move',
      'Nous déménageons',
      {
        before: 'Le moulin ferme ses portes.',
        beside: 'Toute l’équipe a aidé au déménagement.',
        inside: 'Le dernier jour au vieux moulin.',
        after: 'Rendez-vous rue Neuve.'
      },
      'fr'
    )
  } as unknown as ProjectState['pages'];
  s.assets.assets.team = {
    id: 'team',
    kind: 'image',
    name: 'Team',
    file: 'static/assets/team.jpg',
    mime: 'image/jpeg',
    bytes: 10,
    hash: 'h'
  } as ProjectState['assets']['assets'][string];
  return s;
}

describe('the words near an image placement', () => {
  it('takes the placement’s own words first, then its section’s, then the sections either side', () => {
    const s = project();
    expect(placementNearbyText(s, s.pages.about, 'photo').split('\n')).toEqual([
      'The whole team, spring 2026.',
      'Meet the people who bake your bread.',
      'Our story began in 1998.',
      'Visit us on Mill Lane.'
    ]);
  });

  it('gives the same picture different context on each page, written in that page’s language', () => {
    const s = project();
    const about = placementRequest(s, { kind: 'page', id: 'about' }, 'photo', undefined, null);
    const move = placementRequest(s, { kind: 'page', id: 'move' }, 'photo', undefined, null);
    expect(about).toMatchObject({ pageId: 'about' });
    expect(move).toMatchObject({ pageId: 'move' });
    expect(about.context?.nearbyText).toContain('Meet the people who bake your bread.');
    expect(move.context?.nearbyText).toContain('Toute l’équipe a aidé au déménagement.');
    expect(move.context?.nearbyText).not.toContain('bread');
    // What main makes of each: the page's title, and the page's language (the site's for About).
    expect(describeTarget(s, '/p', { assetId: 'team', ...about })).toMatchObject({ language: 'en', pageTitle: 'About us' });
    expect(describeTarget(s, '/p', { assetId: 'team', ...move })).toMatchObject({
      language: 'fr',
      pageTitle: 'Nous déménageons',
      nearbyText: expect.stringContaining('Le dernier jour au vieux moulin.')
    });
  });

  it('describes a shared header’s picture on the page shown, a layout’s in its collection, a design’s on no page', () => {
    const s = project();
    s.site.shell.header = page('h', '', { before: 'a', beside: 'b', inside: 'Header words', after: 'c' }) as unknown as NodeTree;
    expect(placementRequest(s, { kind: 'shell', id: 'header' }, 'photo', undefined, 'move')).toMatchObject({
      pageId: 'move',
      context: { nearbyText: 'Header words\nb\na\nc' }
    });
    expect(placementRequest(s, { kind: 'shell', id: 'header' }, 'photo', undefined, null).pageId).toBeUndefined();
    s.collections = {
      blog: {
        settings: { id: 'blog', route: '/blog', template: page('t', '', { before: '', beside: '', inside: 'Post', after: '' }) },
        entries: {}
      }
    } as unknown as ProjectState['collections'];
    expect(placementRequest(s, { kind: 'template', id: 'blog' }, 'photo', undefined, 'about')).toEqual({
      collectionId: 'blog',
      context: { nearbyText: 'Post' }
    });
    expect(placementRequest(s, { kind: 'component', id: 'nothing' }, 'photo', undefined, 'about')).toEqual({});
    // A collection's index is titled by the collection's name.
    (s.collections.blog.settings as unknown as { name: string; archiveTemplate: unknown }).name = 'Spring Exhibitions';
    (s.collections.blog.settings as unknown as { archiveTemplate: unknown }).archiveTemplate = page('a', '', {
      before: '',
      beside: '',
      inside: 'Index words',
      after: ''
    });
    expect(placementRequest(s, { kind: 'archive', id: 'blog' }, 'photo', undefined, 'about')).toEqual({
      collectionId: 'blog',
      context: { pageTitle: 'Spring Exhibitions', nearbyText: 'Index words' }
    });
    // A page's own picture is on that page, whichever page is previewed.
    expect(placementRequest(s, { kind: 'page', id: 'about' }, 'photo', undefined, 'move').pageId).toBe('about');
  });

  it('puts a list row’s own words (a Gallery caption) before the rest of what the placement shows', () => {
    const s = project();
    const tree = s.pages.about;
    const row = (itemId: string, value: string): RenderedContent => ({
      nodeId: 'photo',
      kind: 'text',
      value,
      source: { kind: 'prop', prop: 'images', itemId, field: 'caption' }
    });
    vi.mocked(renderedContent).mockReturnValueOnce([
      { nodeId: 't2', kind: 'text', value: 'Our gallery', source: { kind: 'node', field: 'text' } },
      row('i1', 'Kneading at dawn'),
      row('i2', 'The new oven'),
      { nodeId: 'photo', kind: 'text', value: 'https://example.com', source: { kind: 'node', field: 'link' } },
      { nodeId: 'photo', kind: 'link', value: { kind: 'url', url: 'https://example.com' } }
    ]);
    expect(placementNearbyText(s, tree, 'photo', 'i2').split('\n')).toEqual([
      'The new oven',
      'Kneading at dawn',
      'https://example.com',
      'Our gallery'
    ]);
  });

  it('leaves out what no visitor sees: a layer hidden at every size, with everything inside it', () => {
    const s = project();
    s.pages.about.nodes.card = { ...s.pages.about.nodes.card, styles: { base: { hidden: true } } } as GraphNode;
    const out = placementNearbyText(s, s.pages.about, 'photo');
    expect(out).not.toContain('The whole team');
    expect(out.split('\n')[0]).toBe('Meet the people who bake your bread.');
  });

  it('leaves out a layer hidden at every size inside the design of a component placed beside the picture', () => {
    const s = project();
    const words = (id: string, text: string, styles?: unknown) => ({ id, kind: 'text', tag: 'p', text, ...(styles ? { styles } : {}) });
    s.components.note = {
      id: 'note',
      kind: 'tree',
      name: 'Note',
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['shown', 'gone'] },
          shown: words('shown', 'Shown in the note'),
          gone: words('gone', 'Old caption nobody sees', { base: { hidden: true } })
        }
      }
    } as unknown as ProjectState['components'][string];
    vi.mocked(renderedContent).mockReturnValueOnce([
      { nodeId: 'inst', kind: 'text', value: 'Shown in the note', defNodeId: 'shown', source: { kind: 'node', field: 'text' } },
      { nodeId: 'inst', kind: 'text', value: 'Old caption nobody sees', defNodeId: 'gone', source: { kind: 'node', field: 'text' } }
    ]);
    const tree = {
      ...s.pages.about,
      nodes: { ...s.pages.about.nodes, inst: { id: 'inst', kind: 'instance', definitionId: 'note', props: {} } as unknown as GraphNode }
    };
    (tree.nodes.s2 as unknown as { children: string[] }).children = ['t2', 'card', 'inst'];
    expect(placementNearbyText(s, tree, 'photo')).toBe('Shown in the note');
  });

  it('keeps to the describer’s limit with whole lines, and says nothing for a node the tree doesn’t hold', () => {
    const s = project();
    const long = 'word '.repeat(150).trim();
    s.pages.about.nodes.t1 = text('t1', long);
    s.pages.about.nodes.t4 = text('t4', 'more '.repeat(150).trim());
    const out = placementNearbyText(s, s.pages.about, 'photo');
    expect(out.length).toBeLessThanOrEqual(NEARBY_TEXT_LIMIT);
    expect(out.split('\n')).toEqual(['The whole team, spring 2026.', 'Meet the people who bake your bread.', long]);
    expect(placementNearbyText(s, s.pages.about, 'gone')).toBe('');
  });
});

describe('the words around an entry’s pictures', () => {
  const entry = {
    id: 'e1',
    title: 'Moving day',
    excerpt: 'After 28 years, we have moved.',
    body: [
      { type: 'p', spans: [{ text: 'The new bakery is on Mill Lane.' }] },
      { type: 'p', spans: [{ text: 'Everyone helped.' }] }
    ]
  } as unknown as EntryDoc;

  it('reads the excerpt, then the opening of the text, and names the entry for its title and language', () => {
    expect(entryNearbyText(entry).split('\n')).toEqual([
      'After 28 years, we have moved.',
      'The new bakery is on Mill Lane.',
      'Everyone helped.'
    ]);
    // A Gallery photo's caption comes before the entry's own words.
    expect(entryRequest('blog', entry, 'The new oven\nhttps://example.com').context?.nearbyText?.split('\n').slice(0, 2)).toEqual([
      'The new oven',
      'https://example.com'
    ]);
    // An entry with no excerpt still sends its text.
    expect(entryNearbyText({ ...entry, excerpt: undefined })).toBe('The new bakery is on Mill Lane.\nEveryone helped.');
    expect(entryRequest('blog', entry)).toEqual({
      collectionId: 'blog',
      entryId: 'e1',
      context: { nearbyText: entryNearbyText(entry) }
    });
    const s = project();
    s.collections = {
      journal: { settings: { id: 'journal', route: '/journal', language: 'fr' }, entries: { e1: entry } }
    } as unknown as ProjectState['collections'];
    expect(describeTarget(s, '/p', { assetId: 'team', ...entryRequest('journal', entry) })).toMatchObject({
      language: 'fr',
      pageTitle: 'Moving day',
      nearbyText: expect.stringContaining('Mill Lane')
    });
  });
});
