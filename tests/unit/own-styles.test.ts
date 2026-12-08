/**
 * The elements that keep style values of their own (#4083): one list across the site's pages, its shared header and
 * footer, its collection layouts and its own component designs, with each value told apart as a site style or not,
 * and nothing for an element that only has the styles it started with.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, TextNode } from '@shared/types';
import { DEF, cards, project } from './fixtures/own-styles';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes } from '@catalogue/index';
import { hasOwnStyles, nodeOwnStyles, ownStyleChanges, ownStylesWords } from '@engine/own-styles';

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

  it('lists nothing in a new project: its starter content starts with the styles it arrives with', () => {
    for (const theme of listThemes().map((t) => t.id))
      for (const kind of ['business', 'blank'] as const) expect(ownStyleChanges(createStarterState(kind, 'New', false, theme))).toEqual([]);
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
    header.nodes.n_tag = { id: 'n_tag', kind: 'text', tag: 'p', text: 'Tagline', styles: { base: { opacity: 0.5 } } } as TextNode;
    header.rootIds.push('n_tag');
    // A theme's own design, as fixed data: what it sets is never a change of the project's.
    const theme = structuredClone(cards());
    Object.assign(theme, { id: 'theme.cards', componentId: 'theme.cards', owner: 'theme' });
    s.components['theme.cards'] = theme;
    const list = ownStyleChanges(s);
    expect(list.find((e) => e.owner.kind === 'shell' && e.owner.id === 'header')).toMatchObject({ nodeId: 'n_tag', ownerLabel: 'Header' });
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

describe('ownStylesWords', () => {
  it('says the custom values first, then the site styles, then what was taken away', () => {
    const r = (source: 'token' | 'prop' | 'custom' | 'removed') => ({ key: 'base' as const, prop: 'color', source });
    expect(ownStylesWords([r('token'), r('custom'), r('custom')])).toBe('2 custom values and 1 site style');
    expect(ownStylesWords([r('prop')])).toBe('1 site style');
    expect(ownStylesWords([r('custom'), r('token'), r('removed')])).toBe('1 custom value, 1 site style and 1 starting style taken away');
  });
});
