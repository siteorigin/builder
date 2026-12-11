/** Design tokens: the theme's token stylesheet, its dark palette, and the font files and faces the site uses. */
import type { ProjectState, TextStyleValue, TokenDef, TokenValue } from '@shared/types';
import {
  isSafeCssValue,
  GRID_CAP_PROPERTY,
  MEDIA_QUERIES,
  linkOf,
  TEXT_VAR_SUFFIXES,
  followedText,
  textLinkLeadsToText,
  textMetrics,
  textStyleValue,
  tokenVar,
  validateStyleValue
} from '@shared/styles';
import { siteTheme, packFileDigest } from '@catalogue/index';
import { normalSettings } from '@shared/font-features';
import { fontFamilies, usedPackFonts } from '@catalogue/fonts';
import { fontDisplayFor, fontFaceCss, fontLicenseNotice, fontsInUse, fontUnicodeRange, projectFontFamilies } from '@shared/fonts';
import { colorSchemeMode, darkValue } from '@shared/color-scheme';
import { derived, type GenerationCache } from './cache';
import { websiteState, FONTS_DIR } from './primitives';
import { effectiveTokens } from '@engine/effective-tokens';
import { GRID_COLUMNS, GRID_COLUMNS_AT_WIDTH, gridColumnsValue, siteGridColumnsAt } from '@shared/site-grid';

function tokenCssValue(v: TokenValue | unknown): string {
  if (v && typeof v === 'object' && 'token' in (v as object)) return `var(${tokenVar((v as { token: string }).token)})`;
  return String(v);
}

/** Text placed inside a CSS comment, which must not be able to end it. */
export const inComment = (text: string) => text.replace(/\*\//g, '* /');

/** The theme's font tokens, which name the families a site's text is set in without being called font.*. */
const themeFontTokens = (state: ProjectState) =>
  new Set(
    siteTheme(state)
      .tokens.filter((t) => t.group === 'font')
      .map((t) => t.id)
  );

const USED_FONTS = 'fonts';
/** The theme fonts this site uses, which the editor copies into the project from the theme's pack. */
function usedFonts(state: ProjectState) {
  // Any string in any document may name a font: a file that depends on the answer, not on every document. Its reads
  // are every document whole, so it is searched for every state (each frozen document once, usedPackFonts).
  return derived(
    state,
    USED_FONTS,
    (s) =>
      usedPackFonts(
        s,
        effectiveTokens(s).map((t) => t.value)
      ),
    { opaque: true }
  );
}

/** The pack files a site needs beside its generated source: project path → the file inside the theme's pack. */
export interface PackFileCopy {
  path: string;
  pack: string;
  file: string;
  /** The release the file is read from, when the project adopted one by its digest (#5351): never a newer release's file. */
  digest?: string;
}

/**
 * Binary files the generated source refers to: the faces of every theme font the site uses. They come byte for
 * byte from the theme's pack, so the editor copies them rather than generating them. With the `cache` a run over this
 * very state used, the fonts it worked out for the state are taken as they are, rather than worked out again.
 */
export function packFileCopies(state: ProjectState, cache?: GenerationCache): PackFileCopy[] {
  const theme = siteTheme(state);
  const pack = theme.id;
  const digest = packFileDigest(theme);
  const fonts = cache?.derivedFor<ReturnType<typeof usedFonts>>(websiteState(state), USED_FONTS) ?? usedFonts(state);
  return fonts.flatMap((f) =>
    f.faces.map((face) => ({
      path: `${FONTS_DIR}/${face.file.slice('fonts/'.length)}`,
      pack,
      file: face.file,
      ...(digest ? { digest } : {})
    }))
  );
}

/** @font-face rules for the theme fonts the site uses, served from the copies under FONTS_DIR. */
function packFontFaceCss(state: ProjectState): string {
  const fonts = usedFonts(state);
  if (!fonts.length) return '';
  const rules = fonts.flatMap((f) => {
    const display = fontDisplayFor(state.tokens, f.family);
    return f.faces.map(
      (face) =>
        `@font-face {\n\tfont-family: '${f.family}';\n\tfont-style: ${face.style};\n\tfont-display: ${display};\n\tfont-weight: ${face.weight};\n\tsrc: url('../fonts/${face.file.slice('fonts/'.length)}') format('${face.format}');${face.unicodeRange ? `\n\tunicode-range: ${face.unicodeRange};` : ''}\n}`
    );
  });
  return `/* Fonts from the ${inComment(siteTheme(state).name)} theme. Licences: ../fonts/NOTICE.txt */\n${rules.join('\n')}\n\n`;
}

/**
 * The @font-face rules the token stylesheet starts with: the theme fonts the site uses, then the project's own. A face
 * the page has is one of these: the editor shows a change of font early only where it names no face missing from them.
 */
export function tokenFontFaces(state: ProjectState): string {
  return packFontFaceCss(state) + fontFaceCss(state, themeFontTokens(state));
}

/** The text style a site's body text is set in. */
const BODY_TEXT = 'text.body';

/** The range of a face that covers basic Latin, the space among it: a page showing the family loads that file whatever its language. */
const BASIC_LATIN_RANGE = /(^|,)\s*U\+0000-00FF\s*(,|$)/i;
/** The heading styles whose fonts a page's first view shows: the hero's display heading, and the main heading. */
const HEADING_STYLES = ['text.display', 'text.h1'];

/** Whether a face's weight (`400`, or a variable range such as `100 900`) draws `weight`. */
function faceDraws(face: { weight: string }, weight: number): boolean {
  const [low, high = low] = face.weight.trim().split(/\s+/).map(Number);
  return weight >= low && weight <= high;
}

/**
 * The project files of the theme font faces every page loads first (#1487), which the server hook asks the browser
 * to fetch from <head> rather than once the stylesheet that names them has arrived. One file serves every page, so
 * each is a face every page shows: the body font's, which the page's body, its navigation and buttons are set in,
 * at the normal weight; and the headings', while the display heading and the main heading are set in the same face,
 * so a page with only one of them never fetches a face it does not show. Each is the upright .woff2 face covering
 * basic Latin of the family the stack leads with, the one drawing the weight where the family has several (otherwise
 * the browser draws the nearest weight from the one it has). None for a stack that leads with a system font, or with a
 * family a project font of the same name may stand in for.
 */
export function preloadFontFiles(state: ProjectState): string[] {
  const fonts = usedFonts(state);
  if (!fonts.length) return [];
  // The project's own fonts are read only for a stack that leads with a theme font, so most edits to the media
  // library leave the server hook as it is.
  let own: Set<string> | undefined;
  return firstViewFaces(state, (stack, weight) => {
    const lead = fontFamilies(stack)[0];
    const font = lead && fonts.find((f) => familyKey(f.family) === familyKey(lead));
    if (!font || (own ??= new Set(projectFontFamilies(state).map((f) => familyKey(f.family)))).has(familyKey(lead))) return undefined;
    const latin = font.faces.filter(
      (f) => f.style === 'normal' && f.file.endsWith('.woff2') && (!f.unicodeRange || BASIC_LATIN_RANGE.test(f.unicodeRange))
    );
    const face = latin.find((f) => faceDraws(f, weight)) ?? (latin.length === 1 ? latin[0] : undefined);
    return face && `${FONTS_DIR}/${face.file.slice('fonts/'.length)}`;
  });
}

/** CSS reads family names without regard to case, as the font token's validation does (resolveFontStack). */
const familyKey = (family: string) => family.replace(/\s+/g, ' ').toLowerCase();

/**
 * The files `faceFor` picks for the faces every page shows first: the body font's at the normal weight, and the
 * headings' when the display heading and the main heading are set in the same face.
 */
function firstViewFaces(state: ProjectState, faceFor: (stack: string, weight: number) => string | undefined): string[] {
  const tokens = effectiveTokens(state);
  const theme = siteTheme(state);
  const headings = HEADING_STYLES.map((id) => {
    const metrics = textMetrics(tokens, id, theme.tokens.find((t) => t.id === id)?.value);
    if (!metrics) return undefined;
    const link = linkOf(metrics.family);
    return faceFor(link ? followedText(tokens, link) : typeof metrics.family === 'string' ? metrics.family : '', metrics.weight);
  });
  const files = new Set([
    faceFor(followedText(tokens, 'font.body'), 400),
    headings.every((f) => f === headings[0]) ? headings[0] : undefined
  ]);
  return [...files].filter((f): f is string => !!f);
}

/**
 * The project files (`static/assets/...`) of the uploaded fonts every page loads first (#2203), which app.html asks
 * the browser to fetch from <head>: the upright .woff2 file covering basic Latin of the family the body font and the
 * headings lead with, by the rules of preloadFontFiles. Only a family the site's @font-face rules carry (fontFaceCss),
 * and only when the file the browser would draw the weight with is that .woff2.
 */
export function preloadUploadedFontFiles(state: ProjectState): string[] {
  const families = projectFontFamilies(state);
  if (!families.length) return [];
  const used = fontsInUse(state, themeFontTokens(state));
  return firstViewFaces(state, (stack, weight) => {
    const lead = fontFamilies(stack)[0];
    const own = lead && families.find((f) => familyKey(f.family) === familyKey(lead));
    if (!own || !own.faces.some((a) => used[a.id])) return undefined;
    const latin = own.faces
      .filter((a) => a.font!.style === 'normal' && (!fontUnicodeRange(a) || BASIC_LATIN_RANGE.test(fontUnicodeRange(a)!)))
      .sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));
    const face = latin.find((a) => faceDraws(a.font!, weight)) ?? (latin.length === 1 ? latin[0] : undefined);
    return face?.file.endsWith('.woff2') ? face.file : undefined;
  });
}

/** The licence notice of each theme font the site ships, one section per font; null when it ships none. */
function themeFontSections(state: ProjectState): string | null {
  const fonts = usedFonts(state);
  if (!fonts.length) return null;
  return fonts
    .map((f) => `${f.name} (${f.license})\n${'-'.repeat(f.name.length + f.license.length + 3)}\n\n${f.notice.trim()}\n`)
    .join('\n');
}

/** The licence notices of the theme fonts the site ships, beside their files in the source. */
export function generateFontNotice(state: ProjectState): string | null {
  const sections = themeFontSections(state);
  return sections && `Fonts in this folder come with the ${siteTheme(state).name} theme.\n\n${sections}`;
}

/**
 * The licence notices of every font file the website serves (#2258), for FONT_LICENSES_FILE, which the build publishes
 * with the site: the theme's fonts, whose files the build bundles without their NOTICE.txt, then those the project
 * added from the font library. Null when it serves none.
 */
export function generateFontLicenses(state: ProjectState): string | null {
  const theme = themeFontSections(state);
  const library = fontLicenseNotice(state, themeFontTokens(state));
  const parts = [
    theme && `Fonts this site serves that come with the ${siteTheme(state).name} theme, with the license each comes with.\n\n${theme}`,
    library
  ];
  return parts.filter((p): p is string => !!p).join('\n') || null;
}

/** A custom property and its value, as the token stylesheet declares it ("--so-color-brand", "#2255ee"). */
export type TokenDecl = [name: string, value: string];

/**
 * What the token stylesheet declares, without its font faces: each token's custom properties on :root, and the dark
 * palette's (null for a site with one palette), in the order the stylesheet writes them. Only declarations that are
 * safe to write (safeDecl). The editor's live token preview reads it too, so what it shows before a save is what the
 * save writes.
 */
export function tokenDeclarations(state: ProjectState): {
  mode: 'single' | 'system' | 'toggle';
  root: TokenDecl[];
  dark: TokenDecl[] | null;
} {
  const root: TokenDecl[] = [];
  const push = (name: string, value: string) => {
    if (safeDecl(`${name}: ${value}`)) root.push([name, value]);
  };
  const tokens = effectiveTokens(state);
  const theme = siteTheme(state);
  for (const t of tokens) {
    const name = tokenVar(t.id);
    let value = t.value;
    let link = t.group === 'text' ? linkOf(value, 'text') : null;
    // A text style linked to another (by hand, or by an older version) that leads nowhere keeps the theme's metrics.
    if (link && !textLinkLeadsToText(tokens, t.id)) {
      const own = textStyleValue(tokens, t.id, theme.tokens.find((x) => x.id === t.id)?.value);
      if (!own) continue;
      ((value = own as unknown as TokenValue), (link = null));
    }
    if (link) {
      // Text styles are read metric by metric, so one that follows another follows each metric.
      for (const k of TEXT_VAR_SUFFIXES) push(`${name}-${k}`, `var(${tokenVar(link)}-${k})`);
    } else if (t.group === 'text' && value && typeof value === 'object') {
      // A stray `token` beside the metrics (written by an older version) is ignored: the metrics are the style.
      const ts = value as TextStyleValue;
      push(`${name}-family`, tokenCssValue(ts.family));
      push(`${name}-size`, `${ts.size}`);
      push(`${name}-line-height`, `${ts.lineHeight}`);
      push(`${name}-weight`, `${ts.weight}`);
      push(`${name}-tracking`, `${ts.tracking}`);
      push(`${name}-transform`, `${ts.transform ?? 'none'}`);
      // Only settings in their one spelling (#4527); anything else is the font's own defaults.
      push(`${name}-features`, (typeof ts.features === 'string' && normalSettings(ts.features, 'features')) || 'normal');
      push(`${name}-variations`, (typeof ts.variations === 'string' && normalSettings(ts.variations, 'variations')) || 'normal');
    } else {
      push(name, tokenCssValue(t.value));
      // Match site grid's counts on a tablet and a phone (#4902), worked out here so the stylesheet needs no math.
      const count = t.id === GRID_COLUMNS ? gridColumnsValue(t.value) : null;
      if (count !== null) for (const size of SITE_GRID_NARROW) push(`${name}-${size}`, String(siteGridColumnsAt(size, Number(count))));
    }
  }
  const mode = colorSchemeMode(state.tokens);
  return { mode, root, dark: mode === 'single' ? null : darkDeclarations(state, tokens) };
}

/** The screen sizes that lay out fewer of the site's columns than it has, widest first. */
const SITE_GRID_NARROW = ['tablet', 'phone'] as const;

/**
 * The site grid's count at the width the page shows at (#4902), which Match site grid lays its columns out on: each
 * narrow size's own count, under that size's media query. Nothing on a desktop, where the site's count applies. Written
 * before the root's own declarations, at no weight, so the stylesheet still opens on the site's tokens and nothing reads
 * these as them.
 */
function siteGridWidthCss(root: TokenDecl[]): string {
  const name = tokenVar(GRID_COLUMNS);
  const rules = SITE_GRID_NARROW.filter((size) => root.some(([n]) => n === `${name}-${size}`)).map(
    (size) => `@media ${MEDIA_QUERIES[size]} {\n\t:where(:root) {\n\t\t${GRID_COLUMNS_AT_WIDTH}: var(${name}-${size});\n\t}\n}`
  );
  return rules.length ? `/* The site grid's columns at this width, for Match site grid. */\n${rules.join('\n')}\n` : '';
}

export function generateTokensCss(state: ProjectState): string {
  // Web fonts come first, so the tokens below can name their families: the theme's, then the project's own.
  const { mode, root, dark } = tokenDeclarations(state);
  // The site grid's count at the width shown, and what a grid matching it holds its items to (#4902): before the
  // root's declarations, so a palette's own rules still follow them.
  const grid = siteGridWidthCss(root);
  const lines: string[] = [
    tokenFontFaces(state) + '/* Site tokens. Generated from the theme defaults and siteorigin/tokens.json. */',
    ...(grid ? [grid.trimEnd()] : []),
    GRID_CAP_PROPERTY,
    ':root {',
    ...root.map(([name, value]) => `\t${name}: ${value};`)
  ];
  // A site with a dark palette says which palette each rule paints, so the browser's own controls and scrollbars match.
  if (mode !== 'single') lines.push('\tcolor-scheme: light;');
  lines.push('}', '');
  // Body text's OpenType features and variable axes (#4527) reach all the text that inherits them: a theme's own rules
  // read the body style metric by metric, and older ones know nothing of these two. Written only when Body has any.
  const body = textMetrics(effectiveTokens(state), BODY_TEXT);
  const settings = [
    body?.features && `\tfont-feature-settings: var(${tokenVar(BODY_TEXT)}-features);`,
    body?.variations && `\tfont-variation-settings: var(${tokenVar(BODY_TEXT)}-variations);`
  ].filter(Boolean);
  if (settings.length) lines.push('body {', ...(settings as string[]), '}', '');
  // Values come from validated documents, but a hand-edited document must still not break out of :root (safeDecl).
  const css = lines.join('\n');
  return dark ? css + darkPaletteCss(mode as 'system' | 'toggle', dark) : css;
}

/** The dark palette's declarations: each colour the dark palette gives its own value, link or colour. */
function darkDeclarations(state: ProjectState, light: TokenDef[]): TokenDecl[] {
  const dark = state.tokens.darkOverrides ?? {};
  const out: TokenDecl[] = [];
  for (const t of light) {
    if (t.group !== 'color' || !Object.hasOwn(dark, t.id)) continue;
    const v = darkValue(dark[t.id]);
    // A link must name a colour token, as the light palette's do; anything else (a hand edit) is left out.
    const target = v && typeof v === 'object' ? light.find((x) => x.id === v.token) : null;
    if (v === null || (typeof v === 'object' && target?.group !== 'color') || (typeof v === 'string' && validateStyleValue('color', v)))
      continue;
    const decl: TokenDecl = [tokenVar(t.id), tokenCssValue(v)];
    if (safeDecl(`${decl[0]}: ${decl[1]}`)) out.push(decl);
  }
  return out;
}

/**
 * The selectors a dark palette's declarations are written under, each inside its media query: while the visitor's
 * device asks for dark (`system`), or while it does and the visitor has not switched to light, and whenever they
 * have switched to dark (`toggle`, from the `data-so-theme` attribute the header's switch sets).
 */
export const DARK_PALETTE_RULES: Record<'system' | 'toggle', Array<{ media: string; selector: string }>> = {
  system: [{ media: 'screen and (prefers-color-scheme: dark)', selector: ':root' }],
  toggle: [
    { media: 'screen and (prefers-color-scheme: dark)', selector: ':root:not([data-so-theme="light"])' },
    { media: 'screen', selector: ':root[data-so-theme="dark"]' }
  ]
};

/**
 * The dark palette's rules: its colours on screen under DARK_PALETTE_RULES. Print always takes the light palette,
 * which every theme prints in; a dark section keeps its own colours there as it always has.
 */
function darkPaletteCss(mode: 'system' | 'toggle', dark: TokenDecl[]): string {
  const block = ['\t\tcolor-scheme: dark;', ...dark.map(([name, value]) => `\t\t${name}: ${value};`)].join('\n');
  const rules = DARK_PALETTE_RULES[mode].flatMap(({ media, selector }) => [`@media ${media} {`, `\t${selector} {`, block, '\t}', '}']);
  const print = [
    '@media print {',
    '\t:root {',
    '\t\tcolor-scheme: light;',
    '\t}',
    ...(mode === 'toggle' ? ['\t.so-theme-toggle {', '\t\tdisplay: none !important;', '\t}'] : []),
    '}'
  ];
  return `/* The dark palette, from siteorigin/tokens.json. Print always uses the palette above. */\n${[...rules, ...print].join('\n')}\n`;
}

/** Declarations that could escape their rule or load remote content are never written. */
export function safeDecl(decl: string): boolean {
  const i = decl.indexOf(':');
  return i > 0 && isSafeCssValue(decl.slice(i + 1).trim());
}
