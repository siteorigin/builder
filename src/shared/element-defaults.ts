/**
 * The site's default styles for its elements (#5386), TokensDoc `elementDefaults`: the text style and colour of its
 * headings and paragraphs, the colour and underline of its text links, and how strongly its links and buttons show
 * keyboard focus. Each style and colour is a link to one of the site's styles, so both palettes and every later change
 * of the style reach it. They are base only: one look at every screen size.
 *
 * The generator writes them after the theme's own element styles and under every element's own styles
 * (generator/element-defaults.ts), so a heading given a text style of its own keeps it, and one without follows the
 * site's default for its tag. Buttons' colours, corners and label text are the theme's button styles (Site styles >
 * Buttons, shared/button-styles.ts), so a button's default here is its focus ring alone.
 */
import {
  ELEMENT_DEFAULT_TAGS,
  LINK_UNDERLINES,
  type ElementDefault,
  type ElementDefaultTag,
  type ElementDefaults,
  type GraphNode,
  type ResponsiveStyles,
  type TokenDef,
  type TokensDoc
} from './types';
import { TEXT_CONTRAST, type ContrastPair } from './contrast';

/** The fields of an element's default. */
export type ElementDefaultField = keyof ElementDefault;

/** Which fields each element takes. */
export const ELEMENT_DEFAULT_FIELDS: Record<ElementDefaultTag, readonly ElementDefaultField[]> = {
  h1: ['textStyle', 'color'],
  h2: ['textStyle', 'color'],
  h3: ['textStyle', 'color'],
  h4: ['textStyle', 'color'],
  h5: ['textStyle', 'color'],
  h6: ['textStyle', 'color'],
  p: ['textStyle', 'color'],
  a: ['color', 'underline', 'focus'],
  button: ['focus']
};

/** Each element as Site styles names it. */
export const ELEMENT_DEFAULT_LABELS: Record<ElementDefaultTag, string> = {
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
  p: 'Paragraphs',
  a: 'Links',
  button: 'Buttons'
};

/** Each field as Site styles and the change's report name it. */
export const ELEMENT_FIELD_LABELS: Record<ElementDefaultField, string> = {
  textStyle: 'text style',
  color: 'color',
  underline: 'underline',
  focus: 'focus ring'
};

/** The style group a field's link names. */
const FIELD_GROUPS: Partial<Record<ElementDefaultField, 'text' | 'color'>> = { textStyle: 'text', color: 'color' };

export const isElementDefaultTag = (v: unknown): v is ElementDefaultTag =>
  typeof v === 'string' && (ELEMENT_DEFAULT_TAGS as readonly string[]).includes(v);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A style's ID as a link may name it: dotted lowercase names, as a theme or the author writes them. */
const TOKEN_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;
const linkTo = (v: unknown): string | null =>
  isRecord(v) && Object.keys(v).length === 1 && typeof v.token === 'string' && v.token.length <= 120 && TOKEN_ID.test(v.token)
    ? v.token
    : null;

/**
 * Why a field's value is not one this element takes (null when it is): a field of another element, a link to a style
 * that is not one of the site's of the right kind, or a choice that is not one of its own. `tokens` are the site's
 * styles as it has them now.
 */
export function elementFieldProblem(tag: ElementDefaultTag, field: string, value: unknown, tokens: readonly TokenDef[]): string | null {
  const what = ELEMENT_DEFAULT_LABELS[tag];
  if (!(ELEMENT_DEFAULT_FIELDS[tag] as readonly string[]).includes(field))
    return `${what} take ${ELEMENT_DEFAULT_FIELDS[tag].map((f) => ELEMENT_FIELD_LABELS[f]).join(', ')} as a site default, not ${field}.`;
  const group = FIELD_GROUPS[field as ElementDefaultField];
  if (group) {
    const id = linkTo(value);
    const t = id ? tokens.find((x) => x.id === id) : undefined;
    if (!t || t.group !== group)
      return `${what} take one of the site's ${group === 'text' ? 'text styles' : 'colors'} as their ${ELEMENT_FIELD_LABELS[field as ElementDefaultField]}, as { "token": "${group}.…" }.`;
    return null;
  }
  if (field === 'underline' && !(LINK_UNDERLINES as readonly unknown[]).includes(value))
    return `Links are underlined ${LINK_UNDERLINES.map((u) => `"${u}"`).join(' or ')}.`;
  if (field === 'focus' && value !== 'strong') return `A focus ring is "strong", or the theme's own (null).`;
  return null;
}

/**
 * The site's element defaults as the site shows them: only its elements, only the fields each takes, and only values
 * that are still good: a link to a style the site no longer has (a switch of theme, a hand edit) is left out, so the
 * element keeps the theme's look for it. Elements with nothing left are left out. `tokens` are the site's styles.
 */
export function elementDefaults(doc: Pick<TokensDoc, 'elementDefaults'>, tokens: readonly TokenDef[]): ElementDefaults {
  const stored = doc.elementDefaults;
  if (!isRecord(stored)) return {};
  const out: ElementDefaults = {};
  for (const tag of ELEMENT_DEFAULT_TAGS) {
    const row = stored[tag];
    if (!isRecord(row)) continue;
    const kept: Record<string, unknown> = {};
    for (const field of ELEMENT_DEFAULT_FIELDS[tag])
      if (Object.hasOwn(row, field) && !elementFieldProblem(tag, field, row[field], tokens))
        kept[field] = FIELD_GROUPS[field] ? { token: linkTo(row[field]) } : row[field];
    if (Object.keys(kept).length) out[tag] = kept as ElementDefault;
  }
  return out;
}

/** The text style a heading or paragraph of `tag` takes from the site's defaults, or null for the theme's own. */
export function elementTextStyle(doc: Pick<TokensDoc, 'elementDefaults'>, tokens: readonly TokenDef[], tag: unknown): string | null {
  return isElementDefaultTag(tag) ? (elementDefaults(doc, tokens)[tag]?.textStyle?.token ?? null) : null;
}

const hasTextStyle = (styles: ResponsiveStyles | undefined) => !!styles?.base && Object.hasOwn(styles.base, 'textStyle');

/**
 * The text style a heading that follows its tag's default (TextNode.followsDefault) and has none of its own takes where
 * the site gives its tag none: the theme's for its level, or the nearest level above it the theme has one for. Such a
 * heading starts without one (engine/apply-nodes.ts followsSiteTextStyle), so the site's shows, and a theme's own
 * headings take the size and weight around them: without this, once the site's style went (or the heading, or the
 * paragraph it was, moved to a level the site gives none), it would shrink to the text around it. The stylesheet writes
 * it under the element's presets and own styles, so either wins over it, and works it out afresh from the site as it
 * is, whatever edit got it there. `always`: the theme's style for its level even where the site gives its tag one, for
 * code that reads the site's first (siteTypeVar). Undefined for anything else: a heading that doesn't follow its default
 * (a bare heading keeps the theme's bare look, as on develop), one with a text style of its own, or (without `always`)
 * one the site's style reaches.
 */
export function fallbackTextStyle(
  doc: Pick<TokensDoc, 'elementDefaults'>,
  tokens: readonly TokenDef[],
  node: GraphNode,
  always = false
): string | undefined {
  if (node.kind !== 'text' || node.rich || node.followsDefault !== true) return undefined;
  if (typeof node.tag !== 'string' || !/^h[1-6]$/.test(node.tag) || hasTextStyle(node.styles)) return undefined;
  if (!always && elementTextStyle(doc, tokens, node.tag)) return undefined;
  for (let level = Number(node.tag[1]); level >= 1; level--) if (tokens.some((t) => t.id === `text.h${level}`)) return `text.h${level}`;
  return undefined;
}

/**
 * The custom property the site's text style for a heading's tag also sets each of its declarations in, on the heading
 * itself (generator/element-defaults.ts): code converted from a design reads it before the theme's style for its
 * heading's level (generator/style-rules.ts definitionRules), so the site's style reaches the headings that followed it
 * there live, as the site's colour does.
 */
export const siteTypeVar = (tag: string, property: string): string => `--so-el-${tag}-${property}`;

/** What a colour of the site's element defaults is checked as, on each ground (shared/contrast.ts). */
const CONTRAST_USE: Partial<Record<ElementDefaultTag, string>> = {
  h1: 'Heading 1 text',
  h2: 'Heading 2 text',
  h3: 'Heading 3 text',
  h4: 'Heading 4 text',
  h5: 'Heading 5 text',
  h6: 'Heading 6 text',
  p: 'Paragraph text',
  a: 'Link text'
};

/** The prefix of a contrast pair the site's element defaults make, beside the theme's own pairs. */
export const ELEMENT_PAIR_PREFIX = 'element-';

/**
 * The colour pairs the site's element defaults make (#5386), checked as the theme's own pairs are, in each palette, at
 * the text minimum: each element's colour on the page and on every other ground the theme checks its text on (its own
 * pairs for Text: cards, alternate sections), since that is where the element's colour now draws in place of the
 * theme's Text. A dark or brand section draws its own colour on its text instead
 * (generator/element-defaults.ts), so it is not one of them. A link in running text keeps its underline whatever Links
 * says, so its colour is never all that tells it apart. The fix is another choice in Elements, so none offers to
 * change the colour itself.
 */
export function elementContrastPairs(
  doc: Pick<TokensDoc, 'elementDefaults'>,
  tokens: readonly TokenDef[],
  themePairs: readonly ContrastPair[] = []
): ContrastPair[] {
  const d = elementDefaults(doc, tokens);
  // The theme's pairs for its Text, each as the theme measures it there (an opacity, a ground that varies), and the
  // page always, where text is drawn whether or not the theme checks it.
  const text = themePairs.filter((p) => p.fg === 'color.text' && !p.id.startsWith(ELEMENT_PAIR_PREFIX));
  const page: ContrastPair = {
    id: 'page',
    use: 'Text on the page',
    fg: 'color.text',
    bg: 'color.background',
    state: 'rest',
    group: 'text'
  };
  const grounds = text.some((p) => p.bg === 'color.background') ? text : [page, ...text];
  const out: ContrastPair[] = [];
  for (const tag of ELEMENT_DEFAULT_TAGS) {
    const fg = d[tag]?.color?.token;
    const use = CONTRAST_USE[tag];
    if (!fg || !use) continue;
    const group = `${ELEMENT_PAIR_PREFIX}${tag}`;
    // A link is drawn on a flat ground: a mixed one is a tinted box (a callout) that draws its actions as buttons.
    for (const g of tag === 'a' ? grounds.filter((g) => typeof g.bg === 'string') : grounds)
      out.push({
        ...g,
        id: `${group}-${g.id}`,
        use: `${use} ${groundOf(g.use)}`,
        fg,
        state: 'rest',
        group,
        fixable: false,
        // An element's colour shows on its text at any size, whatever the theme's pair needed there.
        min: TEXT_CONTRAST
      });
  }
  return out;
}

/** Where a theme's pair for Text is drawn, as its use says it ("Text on the page" is "on the page"). */
const groundOf = (use: string) => {
  const where = use.replace(/^text\s+/i, '');
  return where === use ? `where the theme checks ${use.charAt(0).toLowerCase()}${use.slice(1)}` : where;
};

/** Which element a contrast pair of the site's element defaults is for (`element-h2-…` is h2), or null for a theme's. */
export function elementOfPair(
  pairId: string,
  doc: Pick<TokensDoc, 'elementDefaults'>,
  tokens: readonly TokenDef[]
): ElementDefaultTag | null {
  if (!pairId.startsWith(ELEMENT_PAIR_PREFIX)) return null;
  const tag = pairId.slice(ELEMENT_PAIR_PREFIX.length).split('-')[0];
  return isElementDefaultTag(tag) && !!elementDefaults(doc, tokens)[tag]?.color ? tag : null;
}

/**
 * The mark an element given a text colour of its own sets on what it holds (as `currentColor`), while the site gives
 * its headings or paragraphs a colour: their defaults read it first, so text anywhere inside such an element inherits
 * the colour around it, whatever set it, as it would without the defaults, rather than taking the site's
 * (generator/style-rules.ts RuleOpts.ink). Nearest wins: a dark section inside it draws its own colours on its text.
 */
export const OWN_INK = '--so-own-ink';

/**
 * The class of a text link the site places itself, on a page or in a design, whose words around it are elements it
 * places too (generator/markup.ts): the one kind of link Links may leave without its underline at rest. A code
 * component's own links never carry it.
 */
export const PLACED_LINK_CLASS = 'so-placed-link';

/**
 * Whether the site gives a heading or its paragraphs a colour it can draw (so elements' own colours are handed down:
 * OWN_INK). A link to a style the site no longer has draws nothing, so it hands nothing down either.
 */
export function colorsHandedDown(doc: Pick<TokensDoc, 'elementDefaults'>, tokens: readonly TokenDef[]): boolean {
  const d = elementDefaults(doc, tokens);
  return ELEMENT_DEFAULT_TAGS.some((tag) => tag !== 'a' && tag !== 'button' && !!d[tag]?.color);
}

/** A change to one element's default: each field given its new value, or null to go back to the theme's own. */
export type ElementDefaultPatch = { [F in ElementDefaultField]?: ElementDefault[F] | null };
