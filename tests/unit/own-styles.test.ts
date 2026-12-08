/**
 * The elements that keep style values of their own (#4083): one list across the site's pages, its shared header and
 * footer, its collection layouts and its own component designs, with each value told apart as a site style or not,
 * and nothing for an element that only has the styles it started with.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { hasOwnStyles, nodeOwnStyles, ownStyleChanges } from '@engine/own-styles';

const DEF = 'project.cards';

/** A design with a heading part and a card part repeated once for each item of its list. */
function cards(): ComponentDefinition {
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

function project() {
  const s = createStarterState('blank', 'Own styles', false);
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

describe('ownStyleChanges', () => {
  it('lists each element, part and single item that keeps its own values, telling site styles from custom values', () => {
    const { s, home } = project();
    const list = ownStyleChanges(s).filter((e) => e.owner.kind === home.kind && e.owner.id === home.id);
    expect(list).toEqual([
      expect.objectContaining({
        nodeId: 'n_text',
        label: 'Intro',
        rules: [
          { key: 'base', prop: 'background', source: 'custom' },
          { key: 'base', prop: 'marginBlock', source: 'removed' },
          { key: 'phone:hover', prop: 'color', source: 'token', token: 'color.primary' }
        ]
      }),
      expect.objectContaining({
        nodeId: 'n_cards',
        label: 'Pricing',
        partId: 'root',
        rules: [{ key: 'base', prop: 'background', source: 'custom' }]
      }),
      expect.objectContaining({
        nodeId: 'n_cards',
        partId: 'heading',
        partLabel: 'Heading',
        rules: [{ key: 'tablet', prop: 'textStyle', source: 'token', token: 'text.h3' }]
      }),
      expect.objectContaining({
        nodeId: 'n_cards',
        partId: 'card',
        partLabel: 'Card',
        itemId: 'i2',
        itemNumber: 2,
        rules: [{ key: 'base', prop: 'radius', source: 'token', token: 'radius.lg' }]
      })
    ]);
  });

  it('shows nothing new for an element with only the styles it started with', () => {
    const { s, home } = project();
    expect(hasOwnStyles(s, home, s.pages[home.id].nodes.n_plain)).toBe(false);
    expect(nodeOwnStyles(s, home, s.pages[home.id].nodes.n_plain)).toEqual([]);
    expect(hasOwnStyles(s, home, s.pages[home.id].nodes.n_cards)).toBe(true);
  });

  it('reads the shared header and footer, and the project’s own designs, but never a theme’s', () => {
    const { s } = project();
    const header = s.site.shell.header;
    const logoId = header.rootIds[0];
    header.nodes[logoId] = { ...header.nodes[logoId], styles: { ...header.nodes[logoId].styles, base: { opacity: 0.5 } } };
    delete (header.nodes[logoId] as { startStyles?: unknown }).startStyles;
    // A theme's own design, as fixed data: what it sets is never a change of the project's.
    const theme = structuredClone(cards());
    Object.assign(theme, { id: 'theme.cards', componentId: 'theme.cards', owner: 'theme' });
    s.components['theme.cards'] = theme;
    const list = ownStyleChanges(s);
    expect(list.find((e) => e.owner.kind === 'shell' && e.owner.id === 'header')).toMatchObject({ nodeId: logoId, ownerLabel: 'Header' });
    const design = list.filter((e) => e.owner.kind === 'component');
    expect(design.map((e) => [e.owner.id, e.nodeId])).toEqual([[DEF, 'heading']]);
    expect(design[0].rules).toEqual([{ key: 'base', prop: 'color', source: 'custom' }]);
  });

  it('compares a copy of a theme design with the theme’s own rules, as the Inspector does', () => {
    const { s } = project();
    const original = getTheme(s.site.themeId).components.find(
      (c) => c.tree && Object.values(c.tree.nodes).some((n) => n.kind !== 'instance' && Object.keys(n.styles?.base ?? {}).length)
    )!;
    const copy = structuredClone(original);
    Object.assign(copy, { id: 'project.copy', owner: 'project' });
    s.components['project.copy'] = copy;
    const styled = Object.values(copy.tree!.nodes).find((n) => n.kind !== 'instance' && Object.keys(n.styles?.base ?? {}).length)!;
    // As it came from the theme: none of its rules is its own.
    expect(ownStyleChanges(s).filter((e) => e.owner.id === 'project.copy')).toEqual([]);
    styled.styles = { ...styled.styles, base: { ...styled.styles!.base, letterSpacing: '0.1em' } };
    expect(ownStyleChanges(s).filter((e) => e.owner.id === 'project.copy')).toEqual([
      expect.objectContaining({ nodeId: styled.id, rules: [{ key: 'base', prop: 'letterSpacing', source: 'custom' }] })
    ]);
  });

  it('lists a design rule that follows its component’s site style property apart from a custom one', () => {
    const { s } = project();
    s.components[DEF].tree!.nodes.heading.styles = { base: { color: { $prop: 'accent' } as never } };
    const entry = ownStyleChanges(s).find((e) => e.owner.kind === 'component' && e.nodeId === 'heading');
    expect(entry?.rules).toEqual([{ key: 'base', prop: 'color', source: 'prop' }]);
  });

  it('reads collection layouts', () => {
    const { s } = project();
    const tpl = {
      rootIds: ['n_t'],
      nodes: { n_t: { id: 'n_t', kind: 'text', tag: 'p', text: 'T', styles: { base: { color: '#010101' } } } }
    };
    s.collections = {
      posts: { settings: { id: 'posts', name: 'Posts', template: tpl }, entries: {} }
    } as unknown as ProjectState['collections'];
    expect(ownStyleChanges(s).find((e) => e.owner.kind === 'template')).toMatchObject({
      owner: { kind: 'template', id: 'posts' },
      ownerLabel: 'Posts layout',
      nodeId: 'n_t'
    });
  });
});
