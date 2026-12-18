/**
 * Clicking in a collection's layout (#6945): a click goes from a band of the layout straight to the text, picture or
 * button in it, past the theme's own wrappers, which stay reachable on their own space and by Escape.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { descOf, selectionFromChain } from '@shared/model';
import { layoutStepOut } from '@shared/breadcrumb';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';

type Shape = [id: string, node: string | Record<string, unknown>, children?: Shape[]];

/** A tree from its outline: a string is an element's tag, an object a node of its own kind. */
function treeOf(roots: Shape[]): NodeTree {
  const nodes: Record<string, GraphNode> = {};
  const add = ([id, node, children = []]: Shape): string => {
    const own = typeof node === 'string' ? { kind: 'element', tag: node } : node;
    const ids = children.map(add);
    const holds = own.kind === 'element' || own.kind === 'repeat';
    nodes[id] = { id, name: id, ...own, ...(holds ? { children: ids } : {}) } as unknown as GraphNode;
    return id;
  };
  return { rootIds: roots.map(add), nodes };
}

const text = { kind: 'text', tag: 'p', text: 'Words' };
const image = { kind: 'image', image: { assetId: '', alt: '' } };
const button = { kind: 'link', label: 'Start', link: { type: 'none' } };
const loop = { kind: 'repeat', list: { $query: { collectionId: 'posts' } } };

/** A service page as a theme lays it out: one article around its bands, each band's words several wrappers deep. */
const SERVICE: Shape[] = [
  [
    'service',
    'article',
    [
      ['opening', 'div', [['title', text]]],
      [
        'sample',
        'section',
        [
          [
            'content',
            'div',
            [
              [
                'sheet',
                'div',
                [
                  [
                    'words',
                    'div',
                    [
                      ['headline', text],
                      ['passage', 'div', [['rich', text]]]
                    ]
                  ],
                  ['frame', 'div', [['picture', image]]]
                ]
              ],
              ['credit', text],
              ['action', button]
            ]
          ]
        ]
      ],
      ['more', 'div', [['list', 'ul', [['rows', loop, [['card', 'li', [['body', 'div', [['name', text]]]]]]]]]]]
    ]
  ],
  ['related', 'section', [['inner', 'div', [['heading', text]]]]]
];

/** The same bands as a collection's index has them, at the top of its layout. */
const INDEX: Shape[] = [...SERVICE[0][2]!, SERVICE[1]];

function layout(kind: OwnerRef['kind'], roots: Shape[] = kind === 'archive' ? INDEX : SERVICE) {
  const tree = treeOf(roots);
  const s: ProjectState = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'posts' }
  ]).state;
  const pageId = s.site.homePageId;
  if (kind === 'page') Object.assign(s.pages[pageId], tree);
  else s.collections.posts.settings[kind === 'archive' ? 'archiveTemplate' : 'template'] = tree;
  const owner = { kind, id: kind === 'page' ? pageId : 'posts' } as OwnerRef;
  const at = (nodeId: string, row?: string): ElementRef => ({ owner, instancePath: [], nodeId, ...(row ? { itemPath: [row] } : {}) });
  /** Click what `ids` name, innermost first, as the bridge reports it; `row` is the loop's row those in `rowed` are in. */
  const click = (ids: string[], current: ElementRef | null, row?: string, deep = false) => {
    const rowed = new Set(['card', 'body', 'name']);
    const chain = ids.filter((id) => Object.hasOwn(tree.nodes, id)).map((id) => descOf(s, at(id, rowed.has(id) ? row : undefined)));
    return selectionFromChain(s, chain, current, deep);
  };
  return { s, at, click };
}

const HEADLINE = ['headline', 'words', 'sheet', 'content', 'sample', 'service'];

describe.each(['template', 'archive'] as const)('a click in a collection’s %s layout (#6945)', (kind) => {
  it('selects the band, then the text in it, past every wrapper between', () => {
    const { at, click } = layout(kind);
    const first = click(HEADLINE, null);
    expect(first).toEqual(at('sample'));
    expect(click(HEADLINE, first)).toEqual(at('headline'));
    expect(click(HEADLINE, at('headline'))).toEqual(at('headline'));
  });

  it('goes straight to other text, a picture or a button in the same band, and to another band first', () => {
    const { at, click } = layout(kind);
    const from = at('headline');
    expect(click(['rich', 'passage', ...HEADLINE.slice(1)], from)).toEqual(at('rich'));
    expect(click(['credit', 'content', 'sample', 'service'], from)).toEqual(at('credit'));
    expect(click(['picture', 'frame', 'sheet', 'content', 'sample', 'service'], from)).toEqual(at('picture'));
    expect(click(['action', 'content', 'sample', 'service'], from)).toEqual(at('action'));
    expect(click(['title', 'opening', 'service'], from)).toEqual(at('opening'));
  });

  it('selects a wrapper on its own space, and the content in it from there', () => {
    const { at, click } = layout(kind);
    const space = HEADLINE.slice(1);
    expect(click(space, null)).toEqual(at('sample'));
    expect(click(space, at('sample'))).toEqual(at('words'));
    expect(click(HEADLINE, at('words'))).toEqual(at('headline'));
    // From the text back out to the wrapper around it.
    expect(click(space, at('headline'))).toEqual(at('words'));
  });

  it('keeps every band at the top a step of its own', () => {
    const { at, click } = layout(kind);
    const chain = ['heading', 'inner', 'related'];
    expect(click(chain, null)).toEqual(at('related'));
    expect(click(chain, at('related'))).toEqual(at('heading'));
  });

  it('keeps a loop’s rows a step', () => {
    const { at, click } = layout(kind);
    const chain = ['name', 'body', 'card', 'list', 'more', 'service'];
    expect(click(chain, null, 'a')).toEqual(at('more'));
    expect(click(chain, at('more'), 'a')).toEqual(at('card', 'a'));
    expect(click(chain, at('card', 'a'), 'a')).toEqual(at('name', 'a'));
    // Another row is selected before what is in it.
    expect(click(chain, at('name', 'a'), 'b')).toEqual(at('card', 'b'));
  });

  it('steps out with Escape through every wrapper, in the same row', () => {
    const { s, at } = layout(kind);
    const path: string[] = [];
    for (let ref: ElementRef | null = at('headline'); ref; ref = layoutStepOut(s, ref)) path.push(ref.nodeId);
    expect(path).toEqual(HEADLINE.filter((id) => kind === 'template' || id !== 'service'));
    expect(layoutStepOut(s, at('name', 'a'))).toEqual(at('body', 'a'));
    expect(layoutStepOut(s, at('card', 'a'))).toEqual(at('rows'));
  });
});

describe('an article at the top of a layout (#6945)', () => {
  it('holds the whole entry on an entry’s page: selected between its bands, and passed over inside them', () => {
    const { at, click } = layout('template');
    expect(click(['service'], null)).toEqual(at('service'));
    expect(click(HEADLINE, at('service'))).toEqual(at('sample'));
    // The same with nothing beside it.
    const alone = layout('template', [SERVICE[0]]);
    expect(alone.click(HEADLINE, null)).toEqual(alone.at('sample'));
  });

  it('is a band like any other on a collection’s index', () => {
    const { at, click } = layout('archive', [['featured', 'article', [['copy', 'div', [['headline', text]]]]], SERVICE[1]]);
    const chain = ['headline', 'copy', 'featured'];
    expect(click(chain, null)).toEqual(at('featured'));
    expect(click(chain, at('featured'))).toEqual(at('headline'));
  });
});

describe('a click on a page (#6945)', () => {
  it('still counts every container the page holds as a step', () => {
    const { s, at, click } = layout('page');
    const steps: string[] = [];
    let ref: ElementRef | null = null;
    for (let i = 0; i < HEADLINE.length; i++) steps.push((ref = click(HEADLINE, ref))!.nodeId);
    expect(steps).toEqual([...HEADLINE].reverse());
    expect(layoutStepOut(s, at('headline'))).toBeNull();
  });
});

describe('Escape with a selection in a collection’s layout (#6945)', () => {
  let press: () => void;
  let getState: () => { selection: ElementRef | null; templateMode: unknown };
  let setState: (patch: Record<string, unknown>) => void;
  beforeAll(async () => {
    // The renderer modules read the preload bridge at import time.
    vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
    const { handleShortcut } = await import(/* @vite-ignore */ EDITOR);
    ({ getState, setState } = await import(/* @vite-ignore */ STORE));
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => []
    });
    press = () => handleShortcut('Escape', false, false);
  });

  it('selects the layer around it, and nothing once at the top, still in the layout', () => {
    const { s, at } = layout('template');
    const templateMode = { collectionId: 'posts', entryId: null };
    setState({ snapshot: { state: s }, mode: 'edit', templateMode, selection: at('title') });
    press();
    expect(getState().selection).toEqual(at('opening'));
    press();
    expect(getState().selection).toEqual(at('service'));
    press();
    expect(getState().selection).toBeNull();
    expect(getState().templateMode).toEqual(templateMode);
    press();
    expect(getState().templateMode).toBeNull();
  });

  it('still lets go of an element on a page', () => {
    const { s, at } = layout('page');
    setState({ snapshot: { state: s }, mode: 'edit', templateMode: null, selection: at('title') });
    press();
    expect(getState().selection).toBeNull();
  });
});
