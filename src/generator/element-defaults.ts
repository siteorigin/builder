/**
 * The site's element defaults (#5386, shared/element-defaults.ts) as CSS: written into theme.css after the theme's own
 * base styles, so they win over its element rules (a heading's `font-size: inherit`, a text link's colour), and before
 * components.css and site.css, so every element's own styles win over them. Each rule is no more specific than the
 * theme's rule it takes over from, and no more specific than an element's own class:
 *
 * - Headings and paragraphs: the bare tag (0,0,1). Rich text keeps its own look, as its element's styles say: its
 *   paragraphs follow the paragraph default through the rich text itself, at no weight, so a text style or colour
 *   given to the rich text wins; its own headings take a heading's text style where the theme sets one for them (the
 *   theme's `.so-rich h3`), and their colour at a bare tag's weight. An element of the page placed in rich text keeps
 *   its own styles.
 * - Links: Builder's text links (`.so-link`) and the links in rich text (`.so-rich a`), each at the weight of the
 *   theme's own rule for it. Never a bare anchor: the header's navigation, a logo or a card keeps the theme's look.
 *   A rich text's links keep the colour of the words around them, as the theme draws them (`.so-rich a { color:
 *   inherit }`), so a colour given to the rich text still reaches its links. A link in running text (rich text, a
 *   paragraph, or beside words of their own) keeps its underline whatever Links says, since its colour may be all else
 *   that tells it apart (WCAG 1.4.1): only a link standing on its own may be underlined on hover and focus alone.
 * - Buttons and links' focus: the ring's width only, so its colour and offset stay the theme's and no ring is ever
 *   taken away.
 *
 * Colours are written as the theme's own text links are, `var(--so-surface-ink, <colour>)`: on a dark or brand
 * section the colour drawn on it stays the section's, so the default never puts dark text on a dark ground. That is the
 * theme's contract for any ground it paints (its tone sections, a dark footer): what is drawn straight on it takes
 * --so-surface-ink, links, focus rings and these defaults alike. A heading's or a paragraph's inherits instead inside
 * an element of the site given a text colour of its own (OWN_INK), so text in a box its author coloured keeps the
 * box's colour, as it would without the default.
 */
import type { ElementDefault, ProjectState } from '@shared/types';
import { getTheme } from '@catalogue/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { elementDefaults, OWN_INK, PLACED_LINK_CLASS, siteTypeVar } from '@shared/element-defaults';
import { styleToCss, tokenVar } from '@shared/styles';
import { safeDecl } from './tokens';

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
/** The width of a strong focus ring: half as thick again as the 2px ring themes draw. */
const STRONG_FOCUS = '3px';
/**
 * A text link standing on its own: one the site places itself (PLACED_LINK_CLASS), whose words around it are elements
 * a stylesheet can see, and not in running text, which keeps its underline (see the module's comment): rich text, a
 * paragraph or span container (the containers that hold inline content), or beside inline words (a text written as a
 * span, small, strong or cite) right before or after it, in a list item or any other container. A code component's
 * link may sit among words of its markup's own, which no selector sees: it keeps its underline. So does a placed link
 * in a code component's slot with words the component writes around it. A browser without `:has()` reads none as
 * standing alone.
 */
const INLINE_WORDS = ':is(span, small, strong, cite)';
const PLACED_LINK = `.so-link:where(.${PLACED_LINK_CLASS})`;
const STANDALONE_LINK = `${PLACED_LINK}:where(:not(.so-rich *, p *, span *, ${INLINE_WORDS} + *, :has(+ ${INLINE_WORDS})))`;
/**
 * A heading rich text writes itself has no class (generator/article-html.ts); one with a class is an element placed in
 * it (a page's heading in a code component's rich text slot, or a component's own), whose own class wins.
 */
const richHeading = (tag: string) => `.so-rich ${tag}:where(:not([class]))`;

/** A colour drawn as a theme's text link is: the colour a dark or brand section draws on it there, this one elsewhere. */
const linkInk = (token: string) => `color: var(--so-surface-ink, var(${tokenVar(token)}))`;
/** A heading's or paragraph's colour: inherited inside an element given one of its own (OWN_INK), else as a link's. */
const textInk = (token: string) => `color: var(${OWN_INK}, var(--so-surface-ink, var(${tokenVar(token)})))`;
/**
 * The shell header's notice band (`.so-header__notice`, as generator/static-pages.ts knows it) paints its own ground
 * and sets the colour drawn on it without declaring it as the theme's ink: the words on it inherit that colour.
 */
const NOTICE_INK = `:where(.so-header__notice) {\n\t${OWN_INK}: currentColor;\n}`;
const typography = (d: ElementDefault | undefined) => (d?.textStyle ? styleToCss('textStyle', d.textStyle) : []);
const colored = (d: ElementDefault | undefined) => (d?.color ? [textInk(d.color.token)] : []);

/** The element defaults' rules, or '' when the site has none (so theme.css is the theme's own, byte for byte). */
function elementDefaultsCss(state: ProjectState): string {
  const d = elementDefaults(state.tokens, effectiveTokens(state));
  const rules: string[] = [];
  const rule = (selector: string, decls: string[]) => {
    const safe = decls.filter((x) => safeDecl(x));
    if (safe.length) rules.push(`${selector} {\n${safe.map((x) => `\t${x};`).join('\n')}\n}`);
  };
  for (const tag of HEADINGS) {
    const row = d[tag];
    if (!row) continue;
    // Outside rich text, or an element of the page placed in it (a code component's rich text slot), which takes the
    // default as anywhere else. Its text style again as custom properties, which code converted from a design reads
    // first where it keeps the theme's style for its heading's level (siteTypeVar). A metric the style takes from the
    // text around it (a theme's token set to inherit) is handed down as nothing rather than as no style, so the
    // converted heading takes it from the text around it too.
    const type = typography(row);
    const handed = type.map((x) => {
      const value = x.slice(x.indexOf(':') + 1).trim();
      return `${siteTypeVar(tag, x.slice(0, x.indexOf(':')).trim())}: ${value.replace(/^var\((--[\w-]+)\)$/, 'var($1,)')}`;
    });
    rule(`${tag}:where(:not(.so-rich *), [class])`, [...type, ...colored(row), ...handed]);
    // A rich text's heading is drawn as a heading, not in its rich text's own text style (the theme's `.so-rich h3`);
    // its colour at no more than a bare tag's weight, so an element's own colour inside rich text still wins.
    rule(richHeading(tag), typography(row));
    rule(`:where(.so-rich) ${tag}`, colored(row));
  }
  const p = d.p;
  if (p) {
    const decls = [...typography(p), ...colored(p)];
    rule('p:where(:not(.so-rich *))', decls);
    // Rich text is paragraphs: its own text style and colour, when it has them, win over this.
    rule(':where(.so-rich)', decls);
  }
  if ([...HEADINGS, 'p' as const].some((tag) => d[tag]?.color)) rules.push(NOTICE_INK);
  const a = d.a;
  if (a) {
    // At the weight of the theme's own rule (`.so-link`), and after it.
    rule('.so-link', [
      ...(a.color ? [linkInk(a.color.token)] : []),
      ...(a.underline === 'always' ? ['text-decoration-line: underline'] : [])
    ]);
    if (a.underline === 'always') rule('.so-rich a', ['text-decoration-line: underline']);
    // Under the pointer or focus only, for a link standing on its own; an element's own underline still wins, and so
    // does the theme's underline marking a selected tab or a pressed toggle, which this rule would tie and come after.
    if (a.underline === 'hover') {
      rule(`${STANDALONE_LINK}:where(:not([aria-selected='true'], [aria-pressed='true']))`, ['text-decoration-line: none']);
      rule(`${STANDALONE_LINK}:where(:hover, :focus-visible)`, ['text-decoration-line: underline']);
    }
  }
  const focused = [
    ...(a?.focus === 'strong' ? ['.so-link', '.so-rich a'] : []),
    ...(d.button?.focus === 'strong' ? ['.so-btn', 'button'] : [])
  ];
  if (focused.length) rule(`:where(${focused.join(', ')}):focus-visible`, [`outline-width: ${STRONG_FOCUS}`]);
  if (!rules.length) return '';
  return `/* The site's defaults for its headings, paragraphs, links and buttons, from siteorigin/tokens.json. */\n${rules.join('\n')}\n`;
}

/**
 * theme.css as the site has it: the theme's base styles, then the site's element defaults. The site's preview, its
 * export and the component pictures (which compare it with the preview's) all read this one.
 */
export function themeCss(state: ProjectState): string {
  const theme = getTheme(state.site.themeId);
  const base = theme.baseCss ?? '';
  const own = elementDefaultsCss(state);
  if (!own) return base;
  return `${base}${base && !base.endsWith('\n') ? '\n' : ''}${base ? '\n' : ''}${own}`;
}
