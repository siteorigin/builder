/** A project whose Home holds elements and a placement with style values of their own, for the #4083 tests. */
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';

export const DEF = 'project.cards';

/** A design with a heading part and a card part repeated once for each item of its list. */
export function cards(): ComponentDefinition {
  const n = (id: string, rest: Record<string, unknown>) => [id, { id, ...rest }];
  return {
    id: DEF,
    componentId: DEF,
    owner: 'project',
    kind: 'managed',
    name: 'Cards',
    category: 'content',
    properties: {
      items: {
        type: 'list',
        label: 'Items',
        itemLabel: 'Card',
        fields: { title: { type: 'string', label: 'Title', default: '' } },
        default: []
      }
    },
    parts: {
      root: { nodeId: 'root', label: 'Root' },
      heading: { nodeId: 'heading', label: 'Heading' },
      card: { nodeId: 'card', label: 'Card' }
    },
    tree: {
      rootIds: ['root'],
      nodes: Object.fromEntries([
        n('root', { kind: 'element', tag: 'section', children: ['heading', 'rep'] }),
        // Its own design's value, set when it was made: no start kept, so it is the design's own.
        n('heading', { kind: 'text', tag: 'h2', text: 'Cards', styles: { base: { color: '#123456' } } }),
        n('rep', { kind: 'repeat', list: { $prop: 'items' }, children: ['card'] }),
        n('card', {
          kind: 'element',
          tag: 'article',
          children: ['title'],
          styles: { base: { padding: '16px' } },
          startStyles: { base: { padding: '16px' } }
        }),
        n('title', { kind: 'text', tag: 'h3', text: { $item: 'title' } })
      ])
    },
    provenance: { createdBy: 'user' },
    license: 'Project'
  } as unknown as ComponentDefinition;
}

export function project() {
  const s = createStarterState('blank', 'Own styles', false, 'foundation');
  const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const page = s.pages[s.site.homePageId];
  page.rootIds = [];
  page.nodes = {};
  s.components[DEF] = cards();
  const add = (node: GraphNode) => {
    page.nodes[node.id] = node;
    page.rootIds.push(node.id);
    return node;
  };
  // Only its starting styles: nothing to list.
  add({
    id: 'n_plain',
    kind: 'text',
    tag: 'p',
    text: 'Plain',
    styles: { base: { color: { token: 'color.text' } } },
    startStyles: { base: { color: { token: 'color.text' } } }
  } as TextNode);
  // A custom background, a site colour on hover at phone size, and a starting margin taken away.
  add({
    id: 'n_text',
    kind: 'text',
    tag: 'p',
    name: 'Intro',
    text: 'Hello',
    styles: { base: { background: '#e8f0ec' }, 'phone:hover': { color: { token: 'color.primary' } } },
    startStyles: { base: { marginBlock: '8px' } }
  } as TextNode);
  add({
    id: 'n_cards',
    kind: 'instance',
    definitionId: DEF,
    name: 'Pricing',
    props: {
      items: [
        { id: 'i1', title: 'One' },
        { id: 'i2', title: 'Two' }
      ]
    },
    overrides: {
      root: { base: { background: '#e8f0ec' } },
      heading: { tablet: { textStyle: 'text.h3' } },
      // Empty, and a part the design no longer has: neither styles anything.
      card: { base: {} },
      gone: { base: { color: '#ff0000' } }
    },
    itemOverrides: {
      card: { list: 'items', items: { i2: { base: { radius: { token: 'radius.lg' } } }, departed: { base: { radius: '2px' } } } }
    }
  } as unknown as InstanceNode);
  return { s, home };
}

