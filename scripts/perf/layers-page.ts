/**
 * The long page the `layers` scenario (scenarios.ts) and the render benchmark (render-bench.ts) work in: generated, so
 * the same size is the same page every time.
 */

/** The nodes in one of a layers page's sections (see layersPage), and the cards in its row. */
export const LAYERS_SECTION = 25;
export const LAYERS_CARDS = 4;

export interface LayersPage {
  size: number;
  pageId: string;
  title: string;
  /** Each node's parent; null for a section. */
  parents: Map<string, string | null>;
  /** The nodes in outline order: the order Layers lists them in with every branch open. */
  order: string[];
  /** The rows Layers shows hidden in the desktop preview: a section's inner container, hidden at every size, and what it holds. */
  hidden: string[];
  /** What the clicks select, in turn: rows of sections across the page, at every depth. The arrow keys start from the last. */
  clicks: string[];
  /** The section whose row's eye hides it, and then shows it again. */
  hides: string;
  /** The change that makes the page. */
  operations: Array<Record<string, unknown>>;
}

/**
 * A page of `size` nodes as a site's long pages are made: sections, each a container holding a container with a heading,
 * a paragraph and a row of four cards, each card a heading, a paragraph and a button in a stack of its own (25 nodes, 6
 * deep). The second section's inner container is hidden at every size, and the fourth section's first card on phones.
 */
export function layersPage(size: number): LayersPage {
  const sections = size / LAYERS_SECTION;
  if (!Number.isInteger(sections)) throw new Error(`A layers page holds whole sections of ${LAYERS_SECTION} nodes, not ${size}.`);
  const pageId = `pg_layers${size}`;
  const title = `Layers ${size}`;
  const owner = { kind: 'page', id: pageId };
  const operations: Array<Record<string, unknown>> = [{ type: 'page.create', pageId, title, route: `/layers-${size}/` }];
  const parents = new Map<string, string | null>();
  const order: string[] = [];
  const id = (s: number, part: string) => `n_l${size}s${String(s).padStart(2, '0')}${part}`;
  const add = (nodeId: string, parentId: string | null, primitive: string, text?: string) => {
    parents.set(nodeId, parentId);
    order.push(nodeId);
    operations.push({ type: 'node.insert', newNodeId: nodeId, owner, parentId, primitive, ...(text === undefined ? {} : { text }) });
  };
  for (let s = 0; s < sections; s++) {
    add(id(s, 'o'), null, 'container');
    add(id(s, 'i'), id(s, 'o'), 'container');
    add(id(s, 'h'), id(s, 'i'), 'heading', `Section ${s + 1}: what we make for the people we work with`);
    add(
      id(s, 'p'),
      id(s, 'i'),
      'paragraph',
      `Every project in section ${s + 1} starts with a conversation about what you need, and ends with something you can use every day.`
    );
    add(id(s, 'r'), id(s, 'i'), 'row');
    for (let c = 1; c <= LAYERS_CARDS; c++) {
      add(id(s, `c${c}`), id(s, 'r'), 'stack');
      add(id(s, `c${c}h`), id(s, `c${c}`), 'heading', `Card ${c} of section ${s + 1}`);
      add(
        id(s, `c${c}p`),
        id(s, `c${c}`),
        'paragraph',
        `A short description of what card ${c} offers, long enough to be cut short in Layers.`
      );
      add(id(s, `c${c}s`), id(s, `c${c}`), 'stack');
      add(id(s, `c${c}b`), id(s, `c${c}s`), 'button', `Read more about card ${c}`);
    }
  }
  const hide = (nodeId: string, scope: string) =>
    operations.push({ type: 'node.setStyle', owner, nodeId, scope, property: 'hidden', value: true });
  hide(id(1, 'i'), 'base');
  hide(id(3, 'c1'), 'phone');
  const at = (f: number) => Math.min(sections - 1, Math.round(f * sections));
  const from = order.indexOf(id(1, 'i'));
  return {
    size,
    pageId,
    title,
    parents,
    order,
    hidden: order.slice(from, from + LAYERS_SECTION - 1),
    clicks: [
      id(at(0.15), 'c2b'),
      id(at(0.9), 'o'),
      id(at(0.35), 'c3p'),
      id(at(0.7), 'r'),
      id(at(0.5), 'c4'),
      id(at(0.25), 'i'),
      id(at(0.6), 'o')
    ],
    hides: id(at(0.45), 'o'),
    operations
  };
}
