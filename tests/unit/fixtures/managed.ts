/**
 * A managed stand-in for a code component, for tests that need a release which brings data only: an unsigned release
 * may not bring code of its own (pack-loader.test.ts), and the e2e scripts install one into an app with no theme (#5060,
 * tests/e2e/fixtures/data-theme.ts). No test runner is imported, so a plain script can use it.
 */
import type { ComponentDefinition } from '@shared/types';

type Nodes = NonNullable<ComponentDefinition['tree']>['nodes'];

/**
 * A managed stand-in for a code component: the same contract, drawn from data, with an element for each of its parts,
 * a place for each of its slots, and a line of text and a button for the refusals below to change. The carousel's
 * slides are a list marked as a carousel, each with its picture and caption, as a managed carousel draws them.
 */
export const asManaged = (c: ComponentDefinition): ComponentDefinition => {
  // What its code declared (`copyFields`, `outline`, `paint`, `clippedPictures`) is code's alone: a design marks its
  // properties instead, shows the rest in its tree, and is read as it is.
  const { source: _source, copyFields: _copy, outline: _outline, paint: _paint, clippedPictures: _clipped, ...rest } = c;
  void [_source, _copy, _outline, _paint, _clipped];
  const own: Nodes =
    c.componentId === 'media.carousel'
      ? {
          track: { id: 'track', kind: 'element', tag: 'ul', carousel: true, children: ['slides'] },
          slides: { id: 'slides', kind: 'repeat', list: { $prop: 'slides' }, children: ['slide'] },
          slide: { id: 'slide', kind: 'element', tag: 'li', children: ['image', 'caption'] },
          image: { id: 'image', kind: 'image', image: { $item: 'image' } },
          caption: { id: 'caption', kind: 'text', tag: 'figcaption', text: { $item: 'caption' } }
        }
      : {};
  const inner = [...new Set(Object.values(c.parts).map((p) => p.nodeId))].filter((id) => id !== 'root' && !(id in own));
  const slots = Object.keys(c.slots ?? {});
  const nodes: Nodes = {
    root: {
      id: 'root',
      kind: 'element',
      tag: 'div',
      children: [...inner, ...slots.map((s) => `slot-${s}`), ...(c.componentId === 'media.carousel' ? ['track'] : []), 'say', 'go']
    },
    ...Object.fromEntries(inner.map((id) => [id, { id, kind: 'element', tag: 'div', children: [] }])),
    ...Object.fromEntries(slots.map((s) => [`slot-${s}`, { id: `slot-${s}`, kind: 'slot', slot: s }])),
    ...own,
    say: { id: 'say', kind: 'text', tag: 'p', text: 'Hello' },
    go: { id: 'go', kind: 'link', link: { type: 'none', target: '' }, label: 'Go', appearance: 'primary' }
  };
  return { ...rest, kind: 'managed', tree: { rootIds: ['root'], nodes } };
};
