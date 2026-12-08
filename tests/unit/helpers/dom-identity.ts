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

/** One named property of a value, or undefined when reading it throws (a getter a test or a library planted). */
function read(value: object, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** Text clipped to `max` characters and kept on one line. */
function clip(text: string, max: number): string {
  const line = text.slice(0, max + 1).replace(/\s+/g, ' ');
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** The element's classes, read as the attribute so an SVG element's animated `className` isn't walked. */
function classesOf(node: object): { shown: string[]; total: number } {
  let value: unknown;
  const getAttribute = read(node, 'getAttribute');
  if (typeof getAttribute === 'function') {
    try {
      value = (getAttribute as (name: string) => unknown).call(node, 'class');
    } catch {
      value = undefined;
    }
  }
  if (typeof value !== 'string') return { shown: [], total: 0 };
  const names = value.trim().split(/\s+/).filter(Boolean);
  return { shown: names.slice(0, MAX_CLASSES).map((name) => clip(name, MAX_TEXT)), total: names.length };
}

/**
 * A short description of a DOM node or any other value, on one line: `<button#save.primary.wide>`, `#text "Hello"`,
 * `#document`, `null`, `object Object`. Reads only `localName`, `tagName`, `nodeType`, `nodeName`, `id`, `textContent`
 * and the class attribute, each guarded, so a getter that throws never replaces the assertion's own failure.
 */
export function describeElement(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value !== 'object' && typeof value !== 'function') return `${typeof value} ${clip(String(value), MAX_TEXT)}`;
  const tagName = read(value, 'tagName');
  if (typeof tagName === 'string') {
    // `localName` keeps an SVG element's case (`linearGradient`); `tagName` is upper case in HTML.
    const localName = read(value, 'localName');
    const name = typeof localName === 'string' && localName ? localName : tagName.toLowerCase();
    const id = read(value, 'id');
    const { shown, total } = classesOf(value);
    const more = total > shown.length ? ` (+${total - shown.length} classes)` : '';
    return `<${clip(name, MAX_TEXT)}${typeof id === 'string' && id ? `#${clip(id, MAX_TEXT)}` : ''}${shown.map((c) => `.${c}`).join('')}>${more}`;
  }
  if (read(value, 'nodeType') === 3) {
    const text = read(value, 'textContent');
    return `#text ${JSON.stringify(clip(typeof text === 'string' ? text : '', MAX_TEXT))}`;
  }
  const nodeName = read(value, 'nodeName');
  if (typeof nodeName === 'string') return clip(nodeName.toLowerCase(), MAX_TEXT);
  let name: unknown;
  try {
    name = Object.getPrototypeOf(value)?.constructor?.name;
  } catch {
    name = undefined;
  }
  return `${typeof value} ${typeof name === 'string' && name ? clip(name, MAX_TEXT) : 'Object'}`;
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
