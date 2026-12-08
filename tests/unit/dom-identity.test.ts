/**
 * The fiber-safe DOM identity assertions (#4569). A rendered React element carries its whole fiber tree as enumerable
 * `__reactFiber$…` and `__reactProps$…` properties; `toBe` on two different ones hands both to the diff, which walks
 * that tree. `expectSameElement` must fail in one short line, at once and without allocating, however large the tree.
 */
import { describe, expect, it } from 'vitest';
import { calibratedMs } from './helpers/calibrated-ms';
import { describeElement, expectDifferentElement, expectSameElement } from './helpers/dom-identity';

const KEY = 'k7x2q9';

type FakeElement = {
  nodeType: number;
  nodeName: string;
  tagName: string;
  id: string;
  getAttribute(name: string): string | null;
  [key: string]: unknown;
};

function element(tag: string, id = '', className = ''): FakeElement {
  return {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    id,
    getAttribute: (name) => (name === 'class' && className ? className : null)
  };
}

/**
 * A rendered tree shaped as React leaves it: every element holds its fiber and props, each fiber points at its parent,
 * child, sibling, alternate and element, and memoized state and props carry their own data. Everything is enumerable
 * and cyclic, so a diff that walks one element reaches every other.
 */
function renderedTree(count: number): FakeElement[] {
  const elements: FakeElement[] = [];
  const fibers: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const el = element(i % 3 ? 'div' : 'button', `node-${i}`, `item item-${i % 7} ${i % 2 ? 'odd' : 'even'}`);
    const props = { className: `item-${i}`, children: Array.from({ length: 8 }, (_, n) => `text ${i}.${n}`), onClick() {} };
    const fiber: Record<string, unknown> = {
      tag: 5,
      type: el.tagName.toLowerCase(),
      key: null,
      stateNode: el,
      memoizedProps: props,
      pendingProps: props,
      memoizedState: { queue: Array.from({ length: 4 }, (_, n) => ({ n, payload: { index: i } })) },
      return: fibers[Math.floor((i - 1) / 4)] ?? null,
      child: null,
      sibling: null
    };
    fiber.alternate = { ...fiber, alternate: fiber };
    if (i > 0) {
      const previous = fibers[i - 1];
      previous.sibling = fiber;
      const parent = fiber.return as Record<string, unknown> | null;
      if (parent && !parent.child) parent.child = fiber;
    }
    el[`__reactFiber$${KEY}`] = fiber;
    el[`__reactProps$${KEY}`] = props;
    elements.push(el);
    fibers.push(fiber);
  }
  return elements;
}

function thrown(run: () => void): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the assertion to fail');
}

describe('expectSameElement', () => {
  it('passes for the same node and fails in one line naming both', () => {
    const save = element('button', 'save', 'primary wide');
    const cancel = element('button', '', 'secondary');
    expect(() => expectSameElement(save, save)).not.toThrow();
    expect(thrown(() => expectSameElement(cancel, save, 'focused button')).message).toBe(
      'Expected the focused button to be <button#save.primary.wide>, but it was <button.secondary>'
    );
    expect(() => expectDifferentElement(save, cancel)).not.toThrow();
    expect(thrown(() => expectDifferentElement(save, save)).message).toBe('Expected the element not to be <button#save.primary.wide>');
  });

  it('compares by reference, not by description', () => {
    // Two nodes that describe alike are still two nodes.
    const [a, b] = [element('li', 'row', 'item'), element('li', 'row', 'item')];
    expect(thrown(() => expectSameElement(a, b, 'row')).message).toBe('Expected the row to be <li#row.item>, but it was <li#row.item>');
    expect(() => expectDifferentElement(a, b)).not.toThrow();
  });

  it('throws a bare Error with nothing on it for Vitest to diff or serialize', () => {
    const bare = Object.getOwnPropertyNames(new Error('x')).sort();
    for (const error of [thrown(() => expectSameElement(element('a'), element('b'))), thrown(() => expectDifferentElement(1, 1))]) {
      expect(Object.getPrototypeOf(error)).toBe(Error.prototype);
      // No `actual`, `expected` or `cause`, enumerable or not: Vitest diffs and serializes a failure through those.
      expect(Object.getOwnPropertyNames(error).sort()).toEqual(bare);
      expect(Object.getOwnPropertySymbols(error)).toEqual([]);
    }
  });

  it('describes text, documents, empty values and plain objects without reading anything else', () => {
    expect(describeElement({ nodeType: 3, nodeName: '#text', textContent: 'Hello there' })).toBe('#text "Hello there"');
    expect(describeElement({ nodeType: 9, nodeName: '#document' })).toBe('#document');
    expect(describeElement(null)).toBe('null');
    expect(describeElement(undefined)).toBe('undefined');
    expect(describeElement({ a: 1 })).toBe('object Object');
    expect(describeElement(element('div', '', 'a b c d e f'))).toBe('<div.a.b.c.d> (+2 classes)');
    // A property that throws when read is never touched: only the named ones are.
    const trap = element('span', 'x');
    Object.defineProperty(trap, '__reactFiber$trap', {
      enumerable: true,
      get: () => {
        throw new Error('walked');
      }
    });
    expect(describeElement(trap)).toBe('<span#x>');
    // Nor is the node ever enumerated: listing its keys throws.
    const unlistable = new Proxy(element('em', 'y'), {
      ownKeys: () => {
        throw new Error('enumerated');
      }
    });
    expect(describeElement(unlistable)).toBe('<em#y>');
    // A named property that throws is passed over, never thrown on.
    const broken = element('b', 'z');
    Object.defineProperty(broken, 'id', {
      get: () => {
        throw new Error('id');
      }
    });
    expect(describeElement(broken)).toBe('<b>');
  });

  it('keeps an SVG name’s case and every description on one line', () => {
    expect(describeElement({ ...element('linearGradient', 'g'), localName: 'linearGradient' })).toBe('<linearGradient#g>');
    expect(describeElement(element('div', 'a\nb', 'x'))).toBe('<div#a b.x>');
    expect(describeElement(element('div', 'x'.repeat(100)))).toBe(`<div#${'x'.repeat(40)}…>`);
  });

  it('fails quickly, with flat memory, on two elements of a large rendered tree', () => {
    const tree = renderedTree(20_000);
    const [first, last] = [tree[0], tree[tree.length - 1]];
    // Both carry fibers that reach each other through the tree, as a rendered app's elements do.
    type Fiber = { stateNode: unknown; sibling: Fiber | null };
    const fiberOf = (el: FakeElement) => el[`__reactFiber$${KEY}`] as Fiber;
    expect(fiberOf(first).stateNode).toBe(first);
    let reach: Fiber | null = fiberOf(first);
    let hops = 0;
    while (reach && reach.stateNode !== last) {
      reach = reach.sibling;
      hops++;
    }
    expect(hops).toBe(19_999);
    globalThis.gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();

    const error = thrown(() => expectSameElement(first, last, 'focused element'));

    const elapsed = performance.now() - started;
    const grown = process.memoryUsage().heapUsed - heapBefore;
    expect(error.message).toBe(
      'Expected the focused element to be <div#node-19999.item.item-0.odd>, but it was <button#node-0.item.item-0.even>'
    );
    expect(Object.getOwnPropertyNames(error).sort()).toEqual(Object.getOwnPropertyNames(new Error('x')).sort());
    expect(elapsed).toBeLessThan(calibratedMs(50));
    expect(grown).toBeLessThan(8 * 1024 * 1024);
  });
});
