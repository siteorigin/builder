/**
 * The Insert panel's basic elements, and how its search finds and orders what it offers.
 */
import type { ComponentDefinition, DividerShape, ListFieldSchema, ProjectState } from '@shared/types';

/** A basic element Insert adds. */
export type Primitive =
  | 'container'
  | 'stack'
  | 'row'
  | 'grid'
  | 'heading'
  | 'paragraph'
  | 'richtext'
  | 'image'
  | 'button'
  | 'icon'
  | 'divider'
  | 'badge'
  | 'figure'
  | 'carousel'
  | 'expandable'
  | 'slot';

/**
 * What Insert adds. An element can start with its own text: a list's first items, in the rich text form. A Grid can
 * start with `columns` empty columns (Stacks), each ready to take content on the canvas, or with the cells of one of
 * the layout starters (`starter`). A divider can start as one of the decorative shapes. A slot's placeholder, in the
 * design of the component being edited, names the declared slot it shows (`bind`).
 */
export type InsertSpec = {
  componentId?: string;
  /** The installed theme `componentId` comes from, when it is not the site's own (#3797): placed with node.insert's `packId`. */ packId?: string;
  definitionId?: string;
  primitive?: Primitive;
  bind?: string;
  text?: string;
  columns?: number;
  starter?: LayoutStarter;
  /** A Stack that starts as a ready-made group: a card holding a heading, a line of text and a button. */
  preset?: ContainerPreset;
  shape?: DividerShape;
  variants?: Record<string, string>;
  /** A collection list: a Stack holding a loop over this collection's entries, each showing its title. */ loop?: string;
  /** Another slide for a carousel's list, named this: a Stack made a list item, as wide as a content carousel's slides start. */
  slide?: string;
  /**
   * In a collection's layout, one of the entry's lists (a list field, `field.<name>`, or its credits): laid out as the
   * shared recipe first lays a list out (shared/entry-list-recipe.ts), from `list`, the field as the collection
   * declares it. `tokens`: the site styles the site declares, so the list starts with only those; `player`: the
   * theme's audio player that plays a recording cell, when it has one, and whether it has a title and an artist to
   * set as the record default layout sets them (the cell's name, and none).
   */
  rows?: {
    field: string;
    list: ListFieldSchema;
    tokens?: string[];
    player?: { componentId: string; packId?: string; title?: boolean; artist?: boolean };
  };
};

/**
 * A Grid that starts with uneven cells: a bento of a wide featured tile and a tall one, or a grid of twelve tracks with
 * its cells spanning them: one full width, a 5 / 7 or 7 / 5 split, a 4 / 8 sidebar pinned below the site header beside
 * the main column, or four even columns. See insert-at's LAYOUT_STARTERS.
 */
export type LayoutStarter = 'bento' | 'grid-12' | 'split-5-7' | 'split-7-5' | 'sidebar-4-8' | 'columns-4';

/** A Stack that starts as a ready-made group. See insert-at's CONTAINER_PRESETS. */
export type ContainerPreset = 'card';

export interface Basic {
  id: string;
  primitive: Primitive;
  /** The element's first text: a list's starting items, in the rich text form. */
  text?: string;
  /** A Grid's empty columns, made with it. */
  columns?: number;
  /** A Grid's uneven empty cells, made with it. */
  starter?: LayoutStarter;
  /** A Stack's ready-made content, made with it. */
  preset?: ContainerPreset;
  /** A divider's shape, when it is one of the decorative ones. */
  shape?: DividerShape;
  /** Offered with the column layouts, near the top of Insert, rather than with the other basic elements. */
  layout?: boolean;
  name: string;
  icon: string;
  tags: string;
}

/** The group a + lists the column layouts under (Basic.layout), drawn as a grid of their sketches while nothing is searched (#5670). */
export const COLUMN_LAYOUTS = 'Column layouts';

/**
 * Basic elements. A list is rich text that starts as a list, so its items are edited like any prose. The column
 * layouts lead, even columns before uneven ones (#5670): a Grid that starts with two, three or four empty columns, the
 * 5 / 7 and 7 / 5 splits and a sidebar beside the main column (twelve-track starters), a full-width cell on twelve
 * tracks, a bento grid, then the Row and Grid to arrange content by hand. A Card groups a heading, its text and a
 * button in one padded box.
 */
export const BASICS: Basic[] = [
  {
    id: 'columns-2',
    primitive: 'grid',
    columns: 2,
    name: '2 columns',
    icon: 'columns-2',
    tags: 'two columns 2-column two-column 2 col layout grid split side by side',
    layout: true
  },
  {
    id: 'columns-3',
    primitive: 'grid',
    columns: 3,
    name: '3 columns',
    icon: 'columns-3',
    tags: 'three columns 3-column three-column 3 col layout grid side by side',
    layout: true
  },
  {
    id: 'columns-4',
    primitive: 'grid',
    starter: 'columns-4',
    name: '4 columns',
    icon: 'columns-4',
    tags: 'four columns 4-column four-column 4 col quarters twelve layout grid side by side',
    layout: true
  },
  {
    id: 'split-5-7',
    primitive: 'grid',
    starter: 'split-5-7',
    name: '5 / 7 split',
    icon: 'panel-left',
    tags: '5/7 5 7 five seven split asymmetric uneven narrow wide two columns 2-column twelve layout side by side',
    layout: true
  },
  {
    id: 'split-7-5',
    primitive: 'grid',
    starter: 'split-7-5',
    name: '7 / 5 split',
    icon: 'panel-right',
    tags: '7/5 7 5 seven five split asymmetric uneven wide narrow two columns 2-column twelve layout side by side',
    layout: true
  },
  {
    id: 'sidebar-4-8',
    primitive: 'grid',
    starter: 'sidebar-4-8',
    name: '4 / 8 sidebar',
    icon: 'layout-panel-left',
    tags: '4/8 4 8 four eight sidebar main content aside sticky pinned two columns 2-column twelve layout asymmetric',
    layout: true
  },
  {
    id: 'grid-12',
    primitive: 'grid',
    starter: 'grid-12',
    name: 'Twelve-column grid',
    icon: 'grid-3x3',
    tags: '12 twelve column 12-column twelve-column grid tracks layout spans',
    layout: true
  },
  {
    id: 'bento',
    primitive: 'grid',
    starter: 'bento',
    name: 'Bento grid',
    icon: 'layout-dashboard',
    tags: 'bento tiles featured tall feature grid asymmetric layout mosaic',
    layout: true
  },
  {
    id: 'row',
    primitive: 'row',
    name: 'Row',
    icon: 'align-horizontal-space-around',
    tags: 'horizontal container group side by side',
    layout: true
  },
  { id: 'grid', primitive: 'grid', name: 'Grid', icon: 'layout-grid', tags: 'columns container layout', layout: true },
  { id: 'heading', primitive: 'heading', name: 'Heading', icon: 'heading-1', tags: 'title text h1 h2' },
  { id: 'paragraph', primitive: 'paragraph', name: 'Paragraph', icon: 'pilcrow', tags: 'text copy body' },
  {
    id: 'bulleted-list',
    primitive: 'richtext',
    text: '- First item\n- Second item\n- Third item',
    name: 'Bulleted list',
    icon: 'list',
    tags: 'list bullets bullet points unordered ul items text'
  },
  {
    id: 'numbered-list',
    primitive: 'richtext',
    text: '1. First step\n2. Second step\n3. Third step',
    name: 'Numbered list',
    icon: 'list-ordered',
    tags: 'list numbers numbered ordered ol steps items text'
  },
  { id: 'button', primitive: 'button', name: 'Button', icon: 'rectangle-horizontal', tags: 'link action cta' },
  { id: 'image', primitive: 'image', name: 'Image', icon: 'image', tags: 'photo picture' },
  { id: 'stack', primitive: 'stack', name: 'Stack', icon: 'rows-3', tags: 'vertical container group' },
  { id: 'container', primitive: 'container', name: 'Container', icon: 'square-dashed', tags: 'box group' },
  {
    id: 'card',
    primitive: 'stack',
    preset: 'card',
    name: 'Card',
    icon: 'id-card',
    tags: 'card box panel tile group container bordered padded'
  },
  { id: 'icon', primitive: 'icon', name: 'Icon', icon: 'star', tags: 'symbol' },
  { id: 'divider', primitive: 'divider', name: 'Divider', icon: 'separator-horizontal', tags: 'line rule separator' },
  { id: 'badge', primitive: 'badge', name: 'Badge', icon: 'tag', tags: 'pill label eyebrow tag chip kicker' },
  { id: 'figure', primitive: 'figure', name: 'Figure', icon: 'book-image', tags: 'image photo picture caption figcaption captioned' },
  {
    id: 'carousel',
    primitive: 'carousel',
    name: 'Content carousel',
    icon: 'gallery-horizontal-end',
    tags: 'carousel slider slides slideshow scroll sideways testimonials cards quotes swipe list'
  },
  {
    id: 'expandable',
    primitive: 'expandable',
    name: 'Expandable section',
    icon: 'layout-panel-top',
    tags: 'accordion expandable collapsible disclosure toggle details summary show more faq question'
  },
  {
    id: 'divider-angle',
    primitive: 'divider',
    shape: 'angle',
    name: 'Angled divider',
    icon: 'activity',
    tags: 'divider zigzag zig-zag chevron angle angular line rule separator decorative'
  },
  {
    id: 'divider-wave',
    primitive: 'divider',
    shape: 'wave',
    name: 'Wave divider',
    icon: 'waves-horizontal',
    tags: 'divider wave wavy squiggle curve curvy line rule separator decorative'
  },
  {
    id: 'divider-icon',
    primitive: 'divider',
    shape: 'icon',
    name: 'Divider with icon',
    icon: 'diamond',
    tags: 'divider line rule separator ornament hairline decorative'
  }
];

/** What Insert adds for a basic element. */
export const basicSpec = (b: Basic): InsertSpec => ({
  primitive: b.primitive,
  ...(b.text ? { text: b.text } : {}),
  ...(b.columns ? { columns: b.columns } : {}),
  ...(b.starter ? { starter: b.starter } : {}),
  ...(b.preset ? { preset: b.preset } : {}),
  ...(b.shape ? { shape: b.shape } : {})
});

/** How search reads a basic element: its name, its tags, and what it is. */
export const basicHay = (b: Basic) => `${b.name} ${b.tags} element`.toLowerCase();

/**
 * The project's own components that can be inserted, by name: the Insert panel, a + on the canvas and the command menu
 * all offer these. Not the shared header and footer, and code components only in Developer mode, as its setting says.
 */
export function projectInsertDefinitions(state: ProjectState, developerMode: boolean): ComponentDefinition[] {
  return Object.values(state.components)
    .filter((d) => d.owner === 'project' && d.category !== 'shell' && (developerMode || d.kind !== 'code'))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Other words a typed word also finds, each only as a whole word: a pricing section says "pricing" where its visitor
 * types "price", and a shop's "map" is under its location. A short list on purpose: stripping any plural or ending
 * would bring in strays ("forms" would find "There is no form").
 */
const WORD_FORMS = new Map([
  ['price', ['pricing']],
  ['prices', ['price', 'pricing']],
  ['map', ['location']]
]);

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const hasWord = (text: string, word: string) => new RegExp(`\\b${escape(word)}\\b`).test(text);

const EDGE = '[^\\p{L}\\p{N}]';

/** Whether a typed word starts a word of the text ("sho" in "shop", not "shop" in "workshop"), or is another of its forms. */
const startsWord = (text: string, word: string) =>
  new RegExp(`(^|${EDGE})${escape(word)}`, 'u').test(text) || (WORD_FORMS.get(word)?.some((form) => hasWord(text, form)) ?? false);

/** Whether a typed word is a whole word of the text ("shop" in "shop", not in "shopping"), or is another of its forms. */
const wholeWord = (text: string, word: string) =>
  new RegExp(`(^|${EDGE})${escape(word)}($|${EDGE})`, 'u').test(text) ||
  (WORD_FORMS.get(word)?.some((form) => hasWord(text, form)) ?? false);

/** Whether a name is the typed words and no others, each as typed or as another form: "Pricing" for "price". */
const isNamed = (name: string, words: string[]) => {
  const named = name.split(/\s+/);
  return named.length === words.length && words.every((w, i) => named[i] === w || (WORD_FORMS.get(w)?.includes(named[i]) ?? false));
};

/** Whether a name starts with the typed words in order, each as typed or as another form: "Product Pricing Grid" for "product price". */
const startsNamed = (name: string, words: string[]) => {
  const named = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.every((w, i) => named[i] === w || (WORD_FORMS.get(w)?.includes(named[i]) ?? false));
};

/** Whether a typed word is in the text: as typed, anywhere in it, or as one of its other forms. */
const finds = (text: string, word: string) => text.includes(word) || (WORD_FORMS.get(word)?.some((form) => hasWord(text, form)) ?? false);

/**
 * Longer ways of asking for what a tag already says (#6850), read only while the query holds one, so "number" or
 * "business" alone finds no more than it did. An item is asked for by the phrase when its tags have every word of one
 * of `tags`: a phone mockup is not a phone number.
 */
const HOURS_TAGS = [['opening hours'], ['contact', 'hours']];
const PHRASES = [
  { phrase: 'phone number', tags: [['contact', 'phone']] },
  { phrase: 'business hours', tags: HOURS_TAGS },
  { phrase: 'opening times', tags: HOURS_TAGS },
  { phrase: 'opening hours', tags: HOURS_TAGS }
];

/** Whether the typed words hold a two-word phrase. Its second word may be half typed at the end of the query. */
const asksFor = (words: string[], phrase: string) => {
  const [first, second] = phrase.split(' ');
  return words.some((w, i) => w === first && (words[i + 1] === second || (i + 2 === words.length && second.startsWith(words[i + 1]))));
};

/** The item as search reads it for this query: also saying each asked-for phrase its tags answer to. */
const asAsked = <T extends Searched>(it: T, asked: typeof PHRASES): Searched => {
  const said = asked.filter((p) => p.tags.some((all) => all.every((tag) => hasWord(it.keys ?? '', tag)))).map((p) => p.phrase);
  if (!said.length) return it;
  return { name: it.name, category: it.category, hay: [it.hay, ...said].join(' '), keys: [it.keys, ...said].join(' ') };
};

/** What search reads of an item: its name, all its text (`hay`), and the parts of it that say what it is. */
export interface Searched {
  name: string;
  hay: string;
  /** Its tags, which outrank the rest of its text. */
  keys?: string;
  /** The name of the group it is listed under ("Shop"), which outranks its tags. */
  category?: string;
}

/**
 * The `keys` and `category` of a theme's component, a pattern or a basic element, for search (see searchItems). A
 * category that is not a string (a theme's unknown category looked up on an object) is left out.
 */
export const searchedAs = (tags: readonly string[] | string, category?: unknown): Pick<Searched, 'keys' | 'category'> => ({
  keys: (typeof tags === 'string' ? tags : tags.join(' ')).toLowerCase(),
  ...(typeof category === 'string' && category ? { category: category.toLowerCase() } : {})
});

/**
 * How well a word says what an item is, when the item's name does not hold every word: lower is better. A whole word
 * of the name it shows, or of its category ("Shop"), says most; then one that starts a word of the name or the category
 * ("Shopping"), or is a whole word of its tags; then one that starts a tag; then one that starts a
 * word anywhere in its text ("a shop's location"); and last one only inside another word ("workshop").
 */
const weight = (it: Searched, word: string, shown: string) => {
  if (wholeWord(shown, word) || (it.category && wholeWord(it.category, word))) return 0;
  if (startsWord(shown, word) || (it.category && startsWord(it.category, word)) || (it.keys && wholeWord(it.keys, word))) return 1;
  if (it.keys && startsWord(it.keys, word)) return 2;
  return startsWord(it.hay, word) ? 3 : 4;
};

/**
 * Search: every word must match, as typed or as another of its forms (WORD_FORMS). Exact names first, then names that
 * start with the query, then names that are or start with another form of it ("Pricing" for "price"), then names that
 * hold every word as typed ("Product price"), then those that hold another form. Then what is found only by the rest of
 * its text, by how well its words say what it is, added up (see weight): a section in the Shop category comes first
 * for "shop", ahead of one that only mentions a shop or a workshop. Ties keep the panel's own order. Nothing for an
 * empty query.
 * A few longer phrases also find what an item's tags say in one word (PHRASES).
 * `shown` is the name an item shows (a section in Variants adds its option's name); its own name ranks it too.
 */
export function searchItems<T extends Searched>(items: T[], q: string, shown: (it: T) => string = (it) => it.name): T[] {
  const query = q.toLowerCase().trim();
  if (!query) return [];
  const words = query.split(/\s+/).filter(Boolean);
  const asked = PHRASES.filter((p) => asksFor(words, p.phrase));
  const rank = (it: Searched, full: string) => {
    const n = it.name.toLowerCase();
    if (n === query || full === query) return 0;
    if (n.startsWith(query) || full.startsWith(query)) return 1;
    if (isNamed(n, words) || isNamed(full, words)) return 2;
    if (!words.every((w) => finds(full, w))) return 6 + words.reduce((sum, w) => sum + weight(it, w, full), 0);
    if (startsNamed(n, words) || startsNamed(full, words)) return 3;
    return words.every((w) => full.includes(w)) ? 4 : 5;
  };
  return items
    .map((it) => ({ it, read: asAsked(it, asked) }))
    .filter(({ read }) => words.every((w) => finds(read.hay, w)))
    .map(({ it, read }, i) => ({ it, r: rank(read, shown(it).toLowerCase()), i }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.it);
}
