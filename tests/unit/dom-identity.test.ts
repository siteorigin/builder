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
  });

  it('fails quickly, with flat memory, on two elements of a large rendered tree', () => {
    const tree = renderedTree(20_000);
    const [first, last] = [tree[0], tree[tree.length - 1]];
    globalThis.gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();

    const error = thrown(() => expectSameElement(first, last, 'focused element'));

    const elapsed = performance.now() - started;
    const grown = process.memoryUsage().heapUsed - heapBefore;
    expect(error.message).toBe(
      'Expected the focused element to be <div#node-19999.item.item-0.odd>, but it was <button#node-0.item.item-0.even>'
    );
    // Nothing for the reporter to diff or serialize: Vitest diffs a failure only through its `actual` and `expected`.
    expect(Object.keys(error)).toEqual([]);
    expect('actual' in error || 'expected' in error).toBe(false);
    expect(elapsed).toBeLessThan(calibratedMs(50));
    expect(grown).toBeLessThan(8 * 1024 * 1024);
  });
});
