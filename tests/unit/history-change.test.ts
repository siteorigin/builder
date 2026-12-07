import { describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import { historyChangeRefs } from '../../src/renderer/src/lib/history-change';

// What an Undo or Redo changed on the page shown (#4060), read off the page as it stood before and after the step: the
// elements the canvas brings into view when none of them shows.
type Node = Record<string, unknown> & { id: string };
const el = (id: string, children: string[] = [], extra: Record<string, unknown> = {}): Node => ({
  id,
  kind: 'element',
  tag: 'div',
  children,
  ...extra
});
const text = (id: string, value: string): Node => ({ id, kind: 'text', tag: 'p', text: value });
const tree = (rootIds: string[], nodes: Node[]) => ({ rootIds, nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) });

interface Shape {
  page: ReturnType<typeof tree>;
  header?: ReturnType<typeof tree>;
  footer?: ReturnType<typeof tree>;
  showFooter?: boolean;
  title?: string;
  other?: ReturnType<typeof tree>;
}
function state(s: Shape): ProjectState {
  const empty = tree([], []);
  return {
    site: { language: 'en', shell: { header: s.header ?? empty, footer: s.footer ?? empty } },
    pages: {
      p: { id: 'p', title: s.title ?? 'Home', route: '/', seo: {}, showHeader: true, showFooter: s.showFooter ?? true, ...s.page },
      q: { id: 'q', title: 'About', route: '/about', seo: {}, showHeader: true, showFooter: true, ...(s.other ?? empty) }
    }
  } as unknown as ProjectState;
}
const on = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: 'p' }, instancePath: [], nodeId });
const inShell = (part: 'header' | 'footer', nodeId: string): ElementRef => ({
  owner: { kind: 'shell', id: part },
  instancePath: [],
  nodeId
});
/** What a step that wrote the page's document and the site's (`docs`) changed on the page. */
const changed = (before: Shape, after: Shape, docs = ['siteorigin/pages/p.json', 'siteorigin/site.json', 'siteorigin/pages/q.json']) =>
  historyChangeRefs(state(before), state(after), 'p', docs);

/** Four sections, the second holding a heading and a paragraph. */
const SECTIONS = () => [el('a'), el('b', ['h', 't']), text('h', 'Heading'), text('t', 'Text'), el('c'), el('d')];
const page = (rootIds = ['a', 'b', 'c', 'd'], nodes = SECTIONS()) => tree(rootIds, nodes);

describe('what an Undo or Redo changed on the page shown', () => {
  it('names the element whose text changed, and nothing around it', () => {
    const after = SECTIONS().map((n) => (n.id === 'h' ? text('h', 'Heading, reworded') : n));
    expect(changed({ page: page() }, { page: page(undefined, after) })).toEqual([on('h')]);
  });

  it('names a placement whose settings changed', () => {
    const hero = (heading: string): Node => ({ id: 'hero', kind: 'instance', definitionId: 'foundation.hero.split', props: { heading } });
    const before = tree(['hero', 'a'], [hero('Calm spaces'), el('a')]);
    const after = tree(['hero', 'a'], [hero('Considered spaces'), el('a')]);
    expect(changed({ page: before }, { page: after })).toEqual([on('hero')]);
  });

  it('reads a node’s fields in any order, and the items of its lists in theirs', () => {
    const before = tree(['a'], [{ id: 'a', kind: 'element', tag: 'div', children: [], styles: { base: { color: 'red', gap: '1rem' } } }]);
    const after = tree(['a'], [{ styles: { base: { gap: '1rem', color: 'red' } }, children: [], tag: 'div', kind: 'element', id: 'a' }]);
    expect(changed({ page: before }, { page: after })).toEqual([]);
    const cards = (order: string[]): Node => ({
      id: 'grid',
      kind: 'instance',
      definitionId: 'foundation.features.grid',
      props: { items: order.map((id) => ({ id })) }
    });
    expect(changed({ page: tree(['grid'], [cards(['x', 'y'])]) }, { page: tree(['grid'], [cards(['y', 'x'])]) })).toEqual([on('grid')]);
  });

  it('names a section brought back, and not the sections it pushed down', () => {
    expect(changed({ page: page(['a', 'c', 'd']) }, { page: page() })).toEqual([on('b')]);
  });

  it('names a container brought back once, and not what it holds', () => {
    const before = tree(['a'], [el('a')]);
    const after = tree(['a', 'w'], [el('a'), el('w', ['x']), text('x', 'Inside')]);
    expect(changed({ page: before }, { page: after })).toEqual([on('w')]);
  });

  it('names only the section moved past others, either way, and an element moved within its container', () => {
    expect(changed({ page: page() }, { page: page(['b', 'c', 'a', 'd']) })).toEqual([on('a')]);
    expect(changed({ page: page() }, { page: page(['d', 'a', 'b', 'c']) })).toEqual([on('d')]);
    const items = (order: string[]) => tree(['list'], [el('list', order), ...['i', 'j', 'k', 'l'].map((id) => text(id, id))]);
    expect(changed({ page: items(['i', 'j', 'k', 'l']) }, { page: items(['j', 'k', 'l', 'i']) })).toEqual([on('i')]);
  });

  it('names both of two sections that changed places, as either may be the one moved', () => {
    // Moved down one place, and that taken back: the step cannot tell which of the two the author moved.
    expect(changed({ page: page(['a', 'c', 'b', 'd']) }, { page: page() })).toEqual([on('b'), on('c')]);
    expect(changed({ page: page() }, { page: page(['a', 'c', 'b', 'd']) })).toEqual([on('c'), on('b')]);
  });

  it('names an element moved into another container, and not the containers', () => {
    const after = [el('a', ['h']), el('b', ['t']), text('h', 'Heading'), text('t', 'Text'), el('c'), el('d')];
    expect(changed({ page: page() }, { page: page(undefined, after) })).toEqual([on('h')]);
  });

  it('names the container an element was taken from', () => {
    const after = [el('a'), el('b', ['t']), text('t', 'Text'), el('c'), el('d')];
    expect(changed({ page: page() }, { page: page(undefined, after) })).toEqual([on('b')]);
    // Two levels down: the container it was in, not the section that holds that.
    const deep = (kids: string[]) => tree(['s'], [el('s', ['box']), el('box', kids), text('x', 'x'), text('y', 'y')]);
    expect(changed({ page: deep(['x', 'y']) }, { page: deep(['y']) })).toEqual([on('box')]);
  });

  it('names what a wrapper’s Undo put back, not the container it went back into', () => {
    const wrapped = tree(['s'], [el('s', ['w']), el('w', ['x', 'y']), text('x', 'x'), text('y', 'y')]);
    const unwrapped = tree(['s'], [el('s', ['x', 'y']), text('x', 'x'), text('y', 'y')]);
    expect(changed({ page: wrapped }, { page: unwrapped })).toEqual([on('x'), on('y')]);
  });

  it('names what the step changed before what stands for what it took away', () => {
    const before = tree(['a', 'b', 'promo', 'c'], [el('a', ['h']), text('h', 'Old'), el('b'), el('promo'), el('c')]);
    const after = tree(['a', 'b', 'c'], [el('a', ['h']), text('h', 'New'), el('b'), el('c')]);
    expect(changed({ page: before }, { page: after })).toEqual([on('h'), on('c')]);
  });

  it('names the section after one taken away, or the one before the last', () => {
    expect(changed({ page: page() }, { page: page(['a', 'c', 'd']) })).toEqual([on('c')]);
    expect(changed({ page: page() }, { page: page(['a', 'b', 'c']) })).toEqual([on('c')]);
    // The section after it went too: the next one still there.
    expect(changed({ page: page() }, { page: page(['a', 'd']) })).toEqual([on('d')]);
    expect(changed({ page: page(['a']) }, { page: tree([], []) })).toEqual([]);
  });

  it('names a container and not what changed inside it, in the order the page shows them', () => {
    const after = SECTIONS().map((n) =>
      n.id === 'b'
        ? el('b', ['h', 't'], { styles: { base: { gap: '2rem' } } })
        : n.id === 't'
          ? text('t', 'New')
          : n.id === 'd'
            ? el('d', [], { anchor: 'end' })
            : n
    );
    expect(changed({ page: page() }, { page: page(undefined, after) })).toEqual([on('b'), on('d')]);
  });

  it('names nothing for the page’s title, or for another page', () => {
    expect(changed({ page: page() }, { page: page(), title: 'Welcome' })).toEqual([]);
    expect(changed({ page: page(), other: tree(['x'], [el('x')]) }, { page: page(), other: tree([], []) })).toEqual([]);
  });

  it('names the shared header’s element first and the shared footer’s last', () => {
    const header = (name: string) =>
      tree(['nav'], [{ id: 'nav', kind: 'instance', definitionId: 'foundation.shell.header', props: { siteName: name } }]);
    const footer = (note: string) => tree(['foot'], [el('foot', ['note']), text('note', note)]);
    const before = { page: page(), header: header('Studio'), footer: footer('© Studio') };
    const after = SECTIONS().map((n) => (n.id === 'h' ? text('h', 'Reworded') : n));
    expect(changed(before, { page: page(undefined, after), header: header('The Studio'), footer: footer('© The Studio') })).toEqual([
      inShell('header', 'nav'),
      on('h'),
      inShell('footer', 'note')
    ]);
  });

  it('reads only the documents the step wrote', () => {
    const footer = (note: string) => tree(['note'], [text('note', note)]);
    const after = SECTIONS().map((n) => (n.id === 'h' ? text('h', 'Reworded') : n));
    expect(
      changed({ page: page(), footer: footer('Old') }, { page: page(undefined, after), footer: footer('New') }, ['siteorigin/site.json'])
    ).toEqual([inShell('footer', 'note')]);
    expect(
      changed({ page: page(), footer: footer('Old') }, { page: page(undefined, after), footer: footer('New') }, ['siteorigin/pages/p.json'])
    ).toEqual([on('h')]);
    expect(changed({ page: page() }, { page: page(undefined, after) }, [])).toEqual([]);
  });

  it('names the shared footer a page shows again', () => {
    const footer = tree(['foot'], [el('foot', ['note']), text('note', '© Studio')]);
    expect(changed({ page: page(), footer, showFooter: false }, { page: page(), footer }, ['siteorigin/pages/p.json'])).toEqual([
      inShell('footer', 'foot')
    ]);
  });

  it('leaves out the shared footer of a page that does not show it', () => {
    const footer = (note: string) => tree(['note'], [text('note', note)]);
    expect(
      changed({ page: page(), footer: footer('Old'), showFooter: false }, { page: page(), footer: footer('New'), showFooter: false })
    ).toEqual([]);
  });

  it('names the sections an assistant’s turn rewrote, at most twenty', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `s${i}`);
    const before = tree(
      ids,
      ids.map((id) => el(id))
    );
    const after = tree(
      ids,
      ids.map((id) => el(id, [], { anchor: id }))
    );
    expect(changed({ page: before }, { page: after })).toEqual(ids.slice(0, 20).map(on));
  });
});
