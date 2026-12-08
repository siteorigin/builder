/**
 * DOM identity assertions that stay cheap when they fail (#4569). `expect(a).toBe(b)` on two different elements hands
 * both to Vitest's diff, which walks every enumerable property: React keeps its whole fiber tree on each rendered
 * element (`__reactFiber$…`, `__reactProps$…`), and that walk can allocate gigabytes in seconds. These helpers compare
 * by reference and describe an element by its tag, id and classes alone, reading only those named properties and never
 * enumerating the node. The failure is a plain `Error` with neither `actual` nor `expected` on it, so the reporter has
 * nothing to diff.
 *
 * The module imports nothing, so a browser test can bundle it into its page as well as call it in Node.
 */

/** How many classes a description lists before it says how many more there are. */
const MAX_CLASSES = 4;
/** How much of a text node's content a description quotes. */
const MAX_TEXT = 40;

type NodeLike = {
  nodeType?: unknown;
  nodeName?: unknown;
  tagName?: unknown;
  id?: unknown;
  textContent?: unknown;
  getAttribute?: unknown;
};

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The element's class attribute, read as the attribute so an SVG element's animated `className` isn't walked. */
function classesOf(node: NodeLike): string[] {
  let value: unknown;
  if (typeof node.getAttribute === 'function') {
    try {
      value = (node.getAttribute as (name: string) => unknown).call(node, 'class');
    } catch {
      value = undefined;
    }
  }
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
}

/**
 * A short description of a DOM node or any other value: `<button#save.primary.wide>`, `#text "Hello"`, `#document`,
 * `null`, `object Object`. Reads only `nodeType`, `nodeName`, `tagName`, `id`, `textContent` and the class attribute.
 */
export function describeElement(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value !== 'object' && typeof value !== 'function') return `${typeof value} ${clip(String(value), MAX_TEXT)}`;
  const node = value as NodeLike;
  if (typeof node.tagName === 'string') {
    const id = typeof node.id === 'string' && node.id ? `#${node.id}` : '';
    const classes = classesOf(node);
    const shown = classes
      .slice(0, MAX_CLASSES)
      .map((name) => `.${name}`)
      .join('');
    const more = classes.length > MAX_CLASSES ? ` (+${classes.length - MAX_CLASSES} classes)` : '';
    return `<${node.tagName.toLowerCase()}${clip(id, MAX_TEXT)}${shown}>${more}`;
  }
  if (node.nodeType === 3) {
    const text = typeof node.textContent === 'string' ? node.textContent : '';
    return `#text ${JSON.stringify(clip(text, MAX_TEXT))}`;
  }
  if (typeof node.nodeName === 'string') return node.nodeName.toLowerCase();
  const name = Object.getPrototypeOf(value)?.constructor?.name;
  return `${typeof value} ${typeof name === 'string' && name ? name : 'Object'}`;
}

/**
 * Asserts `actual` is the very node `expected` is, as `toBe` would, and fails with one short line naming both. `what`
 * says which element the test expected, for the message: `expectSameElement(document.activeElement, input, 'focus')`.
 */
export function expectSameElement(actual: unknown, expected: unknown, what = 'element'): void {
  if (Object.is(actual, expected)) return;
  throw new Error(`Expected the ${what} to be ${describeElement(expected)}, but it was ${describeElement(actual)}`);
}

/** Asserts `actual` is not the node `other` is. */
export function expectDifferentElement(actual: unknown, other: unknown, what = 'element'): void {
  if (!Object.is(actual, other)) return;
  throw new Error(`Expected the ${what} not to be ${describeElement(other)}`);
}
