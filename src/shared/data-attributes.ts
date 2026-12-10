/**
 * Custom `data-*` attributes on a native element (#5390): literal names and values an author attaches for a third-party
 * script, an analytics hook, an animation player's embed or a testing hook, written onto the element exactly as given in
 * the preview and in every export. A name is lower case, as HTML keeps it; one the editor or the generated site uses
 * itself is reserved, since the author's would override or confuse it. A value is one line of any text, an empty one
 * written as a bare attribute (`data-flag=""`), which scripts read as a switch that is on.
 */

/** The node kinds that render an element of their own, the only ones that can carry data attributes. */
export const DATA_ATTRIBUTE_KINDS: ReadonlySet<string> = new Set(['element', 'text', 'image', 'link', 'icon', 'divider']);

/** The most data attributes one element keeps. */
export const DATA_ATTRIBUTE_MAX = 32;
/** The longest name kept, `data-` included. */
export const DATA_ATTRIBUTE_NAME_MAX = 64;
/** The longest value kept. */
export const DATA_ATTRIBUTE_VALUE_MAX = 2000;
/** All of an element's values together, so one element's attributes stay a small part of what the AI reads of it. */
export const DATA_ATTRIBUTE_TOTAL_MAX = 4000;

/** `data-`, then a lower-case letter, then lower-case letters, digits, `-`, `_` and `.`. */
const NAME = /^data-[a-z][a-z0-9_.-]*$/;

/**
 * Names the editor or the generated site writes or reads, by prefix: the editor's own marks and the site's helpers
 * (`data-so-`), link events and storefront samples (`data-siteorigin-`), entrances (`data-appear-`) and SvelteKit's
 * link options, which reach everything inside the element (`data-sveltekit-`).
 */
export const RESERVED_DATA_PREFIXES: readonly string[] = ['data-so-', 'data-siteorigin-', 'data-appear-', 'data-sveltekit-'];

/** Names the generated site, its runtime helpers or the editor's preview use whole. */
export const RESERVED_DATA_NAMES: ReadonlySet<string> = new Set([
  'data-appear',
  'data-search-ignore',
  'data-search-noindex',
  'data-tab-label',
  'data-matching',
  'data-viewer-group',
  'data-alt',
  'data-width',
  'data-height',
  'data-keep-draft',
  'data-draft-field',
  'data-draft-choice',
  'data-project-endpoint',
  'data-netlify',
  'data-field',
  'data-vite-dev-id'
]);

/** Whether the editor or the generated site uses the name itself. */
export function reservedDataName(name: string): boolean {
  return RESERVED_DATA_NAMES.has(name) || RESERVED_DATA_PREFIXES.some((p) => name.startsWith(p));
}

/** Why a name can't be a data attribute's, or null when it can. */
export function dataNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name) return 'A data attribute needs a name, such as data-track.';
  if (name.length > DATA_ATTRIBUTE_NAME_MAX) return `A data attribute’s name is at most ${DATA_ATTRIBUTE_NAME_MAX} characters.`;
  if (!NAME.test(name))
    return name.toLowerCase() !== name && NAME.test(name.toLowerCase())
      ? `Data attribute names are lower case: ${name.toLowerCase()}.`
      : `“${name.slice(0, 40)}” isn’t a data attribute’s name: it starts with data- and a letter, then uses lower-case letters, numbers, -, _ and dots.`;
  if (reservedDataName(name)) return `${name} is used by the site itself. Choose another name.`;
  return null;
}

/** Why a value can't be a data attribute's, or null when it can. */
export function dataValueProblem(name: string, value: unknown): string | null {
  if (typeof value !== 'string') return `The value of ${name} is text (empty for an attribute that is simply there).`;
  if (value.length > DATA_ATTRIBUTE_VALUE_MAX) return `The value of ${name} is at most ${DATA_ATTRIBUTE_VALUE_MAX} characters.`;
  // A line break would not survive the page's markup as written (a server render folds CR into LF), a NUL is read as a
  // replacement character, and no control character is text a script looks for (a tab is kept).
  // eslint-disable-next-line no-control-regex
  // A half of a surrogate pair on its own is no character at all.
  if (/[\0-\x08\n-\x1f\x7f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value))
    return `The value of ${name} is one line of plain text.`;
  return null;
}

/** Why a stored or sent map can't be an element's data attributes, or null when it can. */
export function dataAttributesProblem(map: unknown): string | null {
  if (!map || typeof map !== 'object' || Array.isArray(map))
    return 'Data attributes are an object of names and values, such as {"data-track": "hero"}.';
  const entries = Object.entries(map);
  if (entries.length > DATA_ATTRIBUTE_MAX) return `An element has at most ${DATA_ATTRIBUTE_MAX} data attributes.`;
  let total = 0;
  for (const [name, value] of entries) {
    const problem = dataNameProblem(name) ?? dataValueProblem(name, value);
    if (problem) return problem;
    total += (value as string).length;
  }
  return dataTotalProblem(total);
}

/** Why values coming to `total` characters are too long for one element, or null. */
export function dataTotalProblem(total: number): string | null {
  return total > DATA_ATTRIBUTE_TOTAL_MAX
    ? `An element’s data attribute values come to at most ${DATA_ATTRIBUTE_TOTAL_MAX} characters in all.`
    : null;
}

/** Why a node in a stored tree can't hold the data attributes it has (null when it has none, or they are fine). */
export function dataAttributesTreeProblem(n: { kind: string }): string | null {
  if (!Object.hasOwn(n, 'dataAttributes')) return null;
  return DATA_ATTRIBUTE_KINDS.has(n.kind)
    ? dataAttributesProblem((n as { dataAttributes?: unknown }).dataAttributes)
    : 'Only containers, text, images, buttons, icons and dividers render data attributes.';
}

/**
 * The data attributes the element renders, by name in code-point order so its markup is the same however the map was
 * built. Entries a hand-edited document left invalid are left out (validation reports them).
 */
export function renderedDataAttributes(map: unknown): Array<[string, string]> {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.entries(map as Record<string, unknown>)
    .filter((e): e is [string, string] => !dataNameProblem(e[0]) && !dataValueProblem(e[0], e[1]))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, DATA_ATTRIBUTE_MAX);
}

/**
 * Whether `key` of `o` is a node's own data attributes (#5390): literal text a script reads, which no placeholder
 * (`{pageTitle}`, `@media:…`) walk of theme content resolves.
 */
export function opaqueDataAttributes(o: object, key: string): boolean {
  if (key !== 'dataAttributes') return false;
  // A node of a kind that renders them, holding a map of data- names to text: a list item with fields that happen to
  // share these names is ordinary content (its values are never keyed by data- names).
  const n = o as { kind?: unknown; id?: unknown; dataAttributes?: unknown };
  return (
    typeof n.id === 'string' &&
    typeof n.kind === 'string' &&
    DATA_ATTRIBUTE_KINDS.has(n.kind) &&
    !!n.dataAttributes &&
    typeof n.dataAttributes === 'object' &&
    !Array.isArray(n.dataAttributes) &&
    Object.entries(n.dataAttributes).every(([k, v]) => k.startsWith('data-') && typeof v === 'string')
  );
}

/** A data attribute as the AI's tools send it: strict tool schemas hold no open map, so a list of pairs stands for one. */
export interface DataAttributePair {
  name: string;
  value: string;
}

/** The map a list of pairs stands for, or why it can't be one (a name sent twice). The engine checks the rest. */
export function dataAttributesFromList(list: readonly DataAttributePair[]): { map: Record<string, string> } | { problem: string } {
  const map: Record<string, string> = {};
  for (const { name, value } of list) {
    if (Object.hasOwn(map, name)) return { problem: `${name} is listed twice` };
    // Defined, not assigned, so a name such as __proto__ is an entry the engine refuses rather than nothing at all.
    Object.defineProperty(map, name, { value, enumerable: true, writable: true, configurable: true });
  }
  return { map };
}
