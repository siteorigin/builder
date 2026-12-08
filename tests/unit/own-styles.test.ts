/**
 * The elements that keep style values of their own (#4083): one list across the site's pages, its shared header and
 * footer, its collection layouts and its own component designs, with each value told apart as a site style or not,
 * and nothing for an element that only has the styles it started with.
 */
import { describe, expect, it } from 'vitest';
import { refLabel } from '@shared/model';
import type { InstanceNode, ProjectState, TextNode } from '@shared/types';
import { DEF, cards, project } from './fixtures/own-styles';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
import { changedFromDesign, hasOwnStyles, nodeOwnStyles, ownStyleChanges, ownStylesWords } from '@engine/own-styles';

describe('ownStyleChanges', () => {
  it('lists each element, part and single item that keeps its own values, telling site styles from custom values', () => {
    const { s, home } = project();
    const list = ownStyleChanges(s, refLabel).filter((e) => e.owner.kind === home.kind && e.owner.id === home.id);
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
      for (const kind of ['business', 'blank'] as const)
        expect(ownStyleChanges(createStarterState(kind, 'New', false, theme), refLabel)).toEqual([]);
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
    const list = ownStyleChanges(s, refLabel);
    expect(list.find((e) => e.owner.kind === 'shell' && e.owner.id === 'header')).toMatchObject({ nodeId: 'n_tag', ownerLabel: 'Header' });
    const design = list.filter((e) => e.owner.kind === 'component');
    expect(design.map((e) => [e.owner.id, e.nodeId])).toEqual([[DEF, 'heading']]);
    expect(design[0].rules).toEqual([{ key: 'base', prop: 'color', source: 'custom' }]);
  });

  it('compares a copy of a theme design with the theme’s own rules, as the Inspector does', () => {
    const original = { base: { padding: '16px', color: '#111111' }, 'base:hover': { color: '#222222' } };
    // As it came from the theme: none of its rules is its own.
    expect(changedFromDesign(structuredClone(original), original)).toEqual({});
    expect(
      changedFromDesign(
        { base: { padding: '16px', color: '#333333', letterSpacing: '0.1em' }, 'base:hover': { color: '#222222' } },
        original
      )
    ).toEqual({ base: { color: '#333333', letterSpacing: '0.1em' } });
  });

  it('lists a design rule that follows its component’s site style property apart from a custom one', () => {
    const { s } = project();
    s.components[DEF].tree!.nodes.heading.styles = { base: { color: { $prop: 'accent' } as never } };
    const entry = ownStyleChanges(s, refLabel).find((e) => e.owner.kind === 'component' && e.nodeId === 'heading');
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
    expect(ownStyleChanges(s, refLabel).find((e) => e.owner.kind === 'template')).toMatchObject({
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
    expect(ownStylesWords([r('token'), r('prop'), r('removed'), r('removed')])).toBe('2 site styles and 2 starting styles taken away');
  });
});

describe('what ownStyleChanges reads, and what it leaves out', () => {
  const at = (s: ProjectState, test: (e: ReturnType<typeof ownStyleChanges>[number]) => boolean) =>
    ownStyleChanges(s, refLabel).filter(test);

  it('marks a basic element with a changed or taken-away starting style, and reads the shared footer', () => {
    const { s, home } = project();
    expect(hasOwnStyles(s, home, s.pages[home.id].nodes.n_text)).toBe(true);
    const footer = s.site.shell.footer;
    footer.nodes.n_note = { id: 'n_note', kind: 'text', tag: 'p', text: 'Note', styles: { base: { color: '#020202' } } } as TextNode;
    footer.rootIds.push('n_note');
    expect(at(s, (e) => e.owner.kind === 'shell' && e.owner.id === 'footer')).toEqual([
      expect.objectContaining({ nodeId: 'n_note', ownerLabel: 'Footer' })
    ]);
  });

  it('calls a value that reads a site style by its variable a site style, in a literal, a background layer and a drop shadow', () => {
    const { s, home } = project();
    s.pages[home.id].nodes.n_text.styles = {
      base: {
        borderColor: 'var(--so-color-brand)',
        filter: { layers: [{ kind: 'drop-shadow', x: '0', y: '2px', blur: '4px', color: 'var(--so-color-text)' }] },
        outlineColor: 'var(--so-header-offset)',
        backgroundImage: {
          layers: [
            { type: 'color', color: 'VAR(--so-color-surface)' },
            { type: 'image', assetId: 'as_photo' }
          ]
        },
        fontFamily: 'var(--so-text-h1-family)'
      }
    } as never;
    s.pages[home.id].nodes.n_text.startStyles = undefined;
    expect(at(s, (e) => e.nodeId === 'n_text')[0].rules).toEqual([
      { key: 'base', prop: 'borderColor', source: 'token', token: 'color.brand' },
      { key: 'base', prop: 'filter', source: 'token', token: 'color.text' },
      // A variable that is no site style's is the element's own value.
      { key: 'base', prop: 'outlineColor', source: 'custom' },
      { key: 'base', prop: 'backgroundImage', source: 'token', token: 'color.surface' },
      // One of a text style's metrics.
      { key: 'base', prop: 'fontFamily', source: 'token', token: 'text.h1' }
    ]);
  });

  it('lists a project design’s look rules, with the look, and never a theme design’s', () => {
    const { s } = project();
    s.components[DEF].variantAxes = {
      tone: {
        label: 'Tone',
        default: 'light',
        options: {
          light: { label: 'Light' },
          dark: { label: 'Dark', styles: { heading: { 'phone:hover': { color: '#fefefe' } } } }
        }
      }
    } as never;
    expect(at(s, (e) => e.owner.kind === 'component' && !!e.look)).toEqual([
      expect.objectContaining({
        nodeId: 'heading',
        look: { axis: 'tone', variant: 'dark', label: 'Dark' },
        rules: [{ key: 'phone:hover', prop: 'color', source: 'custom' }]
      })
    ]);
    expect(hasOwnStyles(s, { kind: 'component', id: DEF }, s.components[DEF].tree!.nodes.root)).toBe(false);
    // A look can style a placement in the design too.
    const tree = s.components[DEF].tree!;
    tree.nodes.n_inner = { id: 'n_inner', kind: 'instance', definitionId: DEF, props: {} } as never;
    (tree.nodes.root as { children: string[] }).children.push('n_inner');
    const axes = s.components[DEF].variantAxes as Record<string, { options: Record<string, { styles?: Record<string, unknown> }> }>;
    axes.tone.options.dark.styles!.n_inner = { base: { opacity: 0.5 } };
    s.components = { ...s.components };
    expect(at(s, (e) => e.nodeId === 'n_inner')).toEqual([
      expect.objectContaining({
        look: { axis: 'tone', variant: 'dark', label: 'Dark' },
        rules: [{ key: 'base', prop: 'opacity', source: 'custom' }]
      })
    ]);
  });

  it('leaves out the items of a list connected to a collection, which show its entries instead', () => {
    const { s, home } = project();
    (s.pages[home.id].nodes.n_cards as InstanceNode).listSources = { items: { collection: 'posts' } } as never;
    expect(at(s, (e) => e.itemId !== undefined)).toEqual([]);
    expect(at(s, (e) => e.nodeId === 'n_cards').map((e) => e.partId)).toEqual(['root', 'heading']);
  });

  it('leaves out a node no root reaches, and a list’s loop and a slot’s outlet, which draw nothing', () => {
    const { s, home } = project();
    const page = s.pages[home.id];
    page.nodes.n_lost = { id: 'n_lost', kind: 'text', tag: 'p', text: 'Lost', styles: { base: { color: '#030303' } } } as TextNode;
    s.components[DEF].tree!.nodes.rep.styles = { base: { gap: '4px' } };
    const tree = s.components[DEF].tree!;
    tree.nodes.n_outlet = { id: 'n_outlet', kind: 'slot', slot: 'extra', styles: { base: { gap: '4px' } } } as never;
    (tree.nodes.root as { children: string[] }).children.push('n_outlet');
    expect(at(s, (e) => ['n_lost', 'rep', 'n_outlet'].includes(e.nodeId))).toEqual([]);
  });

  it('reads a collection’s index layout only while its index pages are on', () => {
    const { s } = project();
    const tpl = {
      rootIds: ['n_a'],
      nodes: { n_a: { id: 'n_a', kind: 'text', tag: 'p', text: 'A', styles: { base: { color: '#040404' } } } }
    };
    s.collections = {
      posts: { settings: { id: 'posts', name: 'Posts', archiveTemplate: tpl, pages: { detail: true, archive: true } }, entries: {} }
    } as unknown as ProjectState['collections'];
    expect(at(s, (e) => e.owner.kind === 'archive')).toEqual([
      expect.objectContaining({ nodeId: 'n_a', ownerLabel: 'Posts archive layout' })
    ]);
    (s.collections.posts.settings as { pages: unknown }).pages = { detail: true, archive: false };
    expect(at(s, (e) => e.owner.kind === 'archive')).toEqual([]);
  });
});
