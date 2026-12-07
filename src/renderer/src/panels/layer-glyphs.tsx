import type { GraphNode } from '@shared/types';
import { Box, Columns3, Component, Image, LayoutGrid, Link2, Minus, Repeat, Rows3, Shapes, Square, SquareDashed, Type } from 'lucide-react';

/**
 * The glyph each kind of layer is drawn with, in Layers' rows and in the menus that name layers (Move within…), made
 * once: a row drawn again gives React the same element, which it leaves as it is rather than drawing the icon again.
 */
export const KIND_GLYPH = {
  instance: <Component />,
  text: <Type />,
  image: <Image />,
  link: <Link2 />,
  icon: <Shapes />,
  divider: <Minus />,
  repeat: <Repeat />,
  slot: <SquareDashed />,
  grid: <LayoutGrid />,
  row: <Columns3 />,
  stack: <Rows3 />,
  element: <Square />,
  other: <Box />
};

/** A layer's glyph: its kind's, and for a container, its layout's. */
export function kindIcon(n: GraphNode) {
  switch (n.kind) {
    case 'instance':
    case 'text':
    case 'image':
    case 'link':
    case 'icon':
    case 'divider':
    case 'repeat':
    case 'slot':
      return KIND_GLYPH[n.kind];
    case 'element': {
      const layout = n.styles?.base?.layout;
      if (layout === 'grid') return KIND_GLYPH.grid;
      if (layout === 'row') return KIND_GLYPH.row;
      if (layout === 'stack') return KIND_GLYPH.stack;
      return KIND_GLYPH.element;
    }
    default:
      return KIND_GLYPH.other;
  }
}
