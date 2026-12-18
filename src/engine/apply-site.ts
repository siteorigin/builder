/** Token, site, brief, handover and task operations (`token.*`, `site.update`, `brief.*`, `handover.*`, `task.*`). */
import {
  type ProjectState,
  type TokenGroup,
  type TokenDef,
  isAppearPreset,
  APPEAR_PRESETS,
  MOTION_SPEEDS,
  PAGE_TRANSITIONS,
  type SiteMotion,
  type FontDisplay,
  type ElementDefaults,
  type TokenValue,
  SCHEMA_VERSION,
  type ProjectTask,
  type SiteSearchSettings,
  type NotFoundLink,
  type ScalarPropSchema,
  type SiteIntegrations,
  type SiteTextFields,
  type ProjectManifest
} from '@shared/types';
import { isSiteLanguage, siteTextLanguage, ownSiteTextFor, SITE_TEXT_KEYS, ownSiteText, SITE_TEXT_LIMITS } from '@shared/site-text';
import { tooLongMessage } from '@shared/text-limits';
import { notFoundLinkLabel, notFoundLinks } from '@shared/not-found';
import { handoverPublication } from '@shared/handover-note';
import { healthRuleLabel, isHealthRule, ruleLevels } from '@shared/health-rules';
import { isMotionSpeed, isPageTransition } from '@shared/motion';
import { elementFieldProblem, isElementDefaultTag } from '@shared/element-defaults';
import type { Op } from '@shared/ops';
import { normalizeColorText } from '@shared/color-names';
import { normalSettings } from '@shared/font-features';
import { BUTTON_SECONDARY_EDGE_WIDTH } from '@shared/button-styles';
import {
  linkOf,
  validateStyleValue,
  textStyleValue,
  isSafeCssValue,
  textWeight,
  isTokenLength,
  inheritsFont,
  linkedValueError,
  STYLE_PROP_MAP
} from '@shared/styles';
import { slugify } from '@shared/routes';
import { CACHE_SECONDS } from '@shared/storefront/cache';
import { isVisitorTextKey, VISITOR_TEXT_KEYS, visitorTextLanguage, ownVisitorTextFor, ownVisitorText } from '@shared/visitor-text';
import { siteLanguageProblem, isLanguageCode, LANGUAGE_CODE_ERROR } from '@shared/languages';
import { checkSiteUrl } from '@shared/public-url';
import { patchIdentity } from '@shared/site-identity';
import { patchCrawlerPolicy, blocksAiReaders, crawlerRules } from '@shared/crawler-policy';
import { holdingMessageText, holdingTitleText, isSitePassword, shownPageMode } from '@shared/site-visibility';
import { checkSearchEndpoint, checkSearchPathPrefix, SEARCH_ENDPOINT_REQUIRED } from '@shared/site-search';
import { hasCode, headCodeProblem, codeProblemText, globalCssProblem } from '@shared/site-code';
import { isIntegrationId, integration, integrationFieldProblem } from '@shared/integrations';
import { VERIFICATION_SERVICES, readVerification, verificationService } from '@shared/site-verification';
import { collectionIndexRoutes } from '@shared/archives';
import { siteTheme } from '@catalogue/index';
import { styleTokenProblem } from '@catalogue/token-reads';
import { installedFonts, resolveFontStack } from '@catalogue/fonts';
import { DEFAULT_FONT_DISPLAY, FONT_DISPLAYS, MAX_FONT_STACK, fontDisplayKey, isFontDisplay, projectFontFamilies } from '@shared/fonts';
import { isDraftPage } from './published-state';
import { effectiveTokens } from './effective-tokens';
import { fail, EngineError } from './tree';
import { siteNameText, carrySiteName, carrySiteDescription, TAGLINE_PROP } from '@shared/site-name';
import { detailTexts, namedDetails, carryBusinessDetails, reconnectBusinessDetails } from './business-details';
import { briefText, briefFilled } from '@shared/brief';
import { projectTasks, MAX_TASKS } from '@shared/tasks';
import { clone } from './install';
import { normalizeScalar } from './values';
import {
  findTokenCycleIn,
  declaredTokens,
  tokenUsageCounts,
  literalTokenUses,
  elementDefaultUses,
  tokenPropUsageCounts,
  darkBlocksKeep,
  forEachTokenRef,
  type TokenRefSite
} from './tokens';
import { backgroundLightness, darkValue, deriveDarkPalette, deriveLightPalette, hasDarkPalette, resolvedCss } from '@shared/color-scheme';
import type { OpResult } from './apply-types';
import { own } from './apply-helpers';
import { GRID_COLUMNS, GRID_COLUMNS_RANGE, gridColumnsError, gridColumnsValue } from '@shared/site-grid';

// ---------------------------------------------------------------------------
// Tokens and site
// ---------------------------------------------------------------------------

export function assertNoTokenCycles(state: ProjectState) {
  if (findTokenCycleIn(state, 'light')) fail('That change would make site styles refer to each other in a loop.');
  const dark = findTokenCycleIn(state, 'dark');
  if (dark)
    fail(
      `That change would make the dark palette's colors refer to each other in a loop, through "${declaredTokens(state).find((t) => t.id === dark)?.label ?? dark}". Give one of them a color of its own in the dark palette.`
    );
}

/** What each kind of site style is called in messages. */
const TOKEN_KIND: Record<TokenGroup, string> = {
  color: 'color',
  font: 'font',
  text: 'text',
  space: 'spacing',
  container: 'page width',
  radius: 'corner',
  shadow: 'shadow',
  border: 'border'
};

/** `carried` are font families a value may lead with though the project has no file for them (see resolveFontStack). */
export function tokenSet(state: ProjectState, op: Op<'token.set'>, carried?: readonly string[]): OpResult {
  const tdef = declaredTokens(state).find((t) => t.id === op.tokenId) ?? fail(`Token "${op.tokenId}" does not exist.`);
  const custom = state.tokens.custom.find((t) => t.id === op.tokenId);
  if (op.value === null) {
    // A custom style's value is its own: there is no theme default under it to go back to.
    if (custom)
      fail(
        `"${custom.label}" is one of your own site styles, so it has no theme default to go back to. Give it a new value, or remove it.`
      );
    delete state.tokens.overrides[op.tokenId];
    // The theme's own value can link to a style that now links back, or be past what a property following it allows.
    assertNoTokenCycles(state);
    assertLinksFit(state, op.tokenId);
    return {};
  }
  const v = op.value as Record<string, unknown>;
  // The secondary button's edge width is a border width of its own: a spacing step it followed could become one no
  // border takes (a percentage) or more than its padding can give way to.
  if (tdef.id === BUTTON_SECONDARY_EDGE_WIDTH && v && typeof v === 'object')
    fail(`${tdef.label} takes a width of its own, from 0px to 8px, not another style.`);
  // The site's column count is a number, never another style's size (#4899).
  if (tdef.id === GRID_COLUMNS && v && typeof v === 'object')
    fail(
      `${tdef.label} takes a count of its own, a whole number from ${GRID_COLUMNS_RANGE.min} to ${GRID_COLUMNS_RANGE.max}, not another style.`
    );
  if (v && typeof v === 'object' && !Array.isArray(v) && 'token' in v)
    state.tokens.overrides[op.tokenId] = { token: tokenLinkTarget(effectiveTokens(state), tdef, v) };
  else tokenSetLiteral(state, tdef, op.value, carried);
  // A custom style has no theme default to return to: its value is its own, not an override.
  if (custom && Object.hasOwn(state.tokens.overrides, op.tokenId)) {
    custom.value = state.tokens.overrides[op.tokenId];
    delete state.tokens.overrides[op.tokenId];
  }
  assertNoTokenCycles(state);
  assertLinksFit(state, op.tokenId);
  return {};
}

/** The style a link names, checked: exactly { token }, an existing style of the same kind, leading to a value in `tokens`. */
function tokenLinkTarget(tokens: TokenDef[], tdef: TokenDef, v: Record<string, unknown>): string {
  // A reference is exactly { token } naming an existing style of the same kind.
  if (typeof v.token !== 'string' || Object.keys(v).length !== 1) fail('A site style reference must be { "token": "group.name" }.');
  // Text styles are written out metric by metric, so one cannot stand in for another as a whole.
  if (tdef.group === 'text')
    fail(`"${tdef.label}" is a text style, and a text style cannot follow another text style. Change its font, size or spacing instead.`);
  const target = tokens.find((t) => t.id === v.token) ?? fail(`Token "${v.token}" does not exist.`);
  if (target.id === GRID_COLUMNS)
    fail(`"${tdef.label}" can't follow "${target.label}": that is the site's column count, a number of columns, not a size.`);
  if (target.group !== tdef.group)
    fail(
      `"${tdef.label}" can only follow another ${TOKEN_KIND[tdef.group]} style, and "${target.label}" is a ${TOKEN_KIND[target.group]} style.`
    );
  // The style followed must lead to a value: every style further along it exists and is the same kind.
  const seen = new Set([target.id, tdef.id]);
  for (let cur = linkOf(target.value, target.group); cur && !seen.has(cur);) {
    seen.add(cur);
    const next =
      tokens.find((t) => t.id === cur) ??
      fail(
        `"${target.label}" follows "${cur}", which does not exist. Link to another style, or give "${target.label}" its own value first.`
      );
    if (next.group !== tdef.group) fail(`"${target.label}" follows "${next.label}", which is a ${TOKEN_KIND[next.group]} style.`);
    if (next.id === GRID_COLUMNS) fail(`"${target.label}" follows "${next.label}", the site's column count, which is no size.`);
    cur = linkOf(next.value, next.group);
  }
  return target.id;
}

/**
 * A colour of the dark palette: a colour, a link to another colour (followed within the dark palette), or null to
 * show its light colour again. The site must have a dark palette turned on.
 */
export function tokenSetDark(state: ProjectState, op: Op<'token.set'>): OpResult {
  const tdef = declaredTokens(state).find((t) => t.id === op.tokenId) ?? fail(`Token "${op.tokenId}" does not exist.`);
  if (tdef.group !== 'color') fail(`Only colors have a dark palette, and "${tdef.label}" is a ${TOKEN_KIND[tdef.group]} style.`);
  if (!hasDarkPalette(state.tokens)) fail('This site has one palette. Give it a dark palette first, in Site styles > Colors.');
  const dark = (state.tokens.darkOverrides ??= {});
  if (op.value === null) delete dark[op.tokenId];
  else {
    const v = op.value as Record<string, unknown>;
    if (v && typeof v === 'object' && !Array.isArray(v) && 'token' in v)
      dark[op.tokenId] = { token: tokenLinkTarget(effectiveTokens(state, 'dark'), tdef, v) };
    else {
      const color = typeof op.value === 'string' ? normalizeColorText(op.value) : undefined;
      const err = color !== undefined ? validateStyleValue('color', color) : `"${String(op.value)}" is not a color.`;
      if (err) fail(err);
      dark[op.tokenId] = color!;
    }
  }
  assertNoTokenCycles(state);
  return {};
}

/** A dark palette made from the light one as it stands. */
export function madeDarkPalette(state: ProjectState) {
  const theme = siteTheme(state);
  return deriveDarkPalette(effectiveTokens(state), theme.tokens, theme.contrastPairs ?? []);
}

/**
 * Every theme style back to its theme value, with a dark palette made from the light one (shown or kept while the site
 * has one palette) made again from the restored colours; colours only staged for a first one stay staged. It is one
 * step because no order of single changes is safe: a light reset can loop through the old dark palette's links, and a
 * palette made before the resets has the old colours. Only the end state is checked. The site's own motion style goes
 * too, so it shows its theme's again (catalogue/motion.ts).
 */
export function tokenResetAll(state: ProjectState): OpResult {
  for (const t of siteTheme(state).tokens) delete state.tokens.overrides[t.id];
  delete state.tokens.motion;
  delete state.tokens.fontDisplay;
  delete state.tokens.elementDefaults;
  // The theme's own values are the look now, not a variation's.
  delete state.tokens.variation;
  if (state.tokens.darkOverrides && !state.tokens.darkPending) state.tokens.darkOverrides = madeDarkPalette(state);
  assertNoTokenCycles(state);
  return {};
}

/**
 * Which palettes visitors get. The dark palette is made from the light one the first time it is turned on (or again,
 * on request), and kept while the site goes back to one palette, so turning it on again restores it as it was.
 */
export function tokenSetColorScheme(state: ProjectState, op: Op<'token.setColorScheme'>): OpResult {
  const t = state.tokens;
  if (op.mode === 'single') {
    if (op.regenerate) fail('A site with one palette has no dark palette to make. Choose a mode with a dark palette.');
    if (op.lightFromDark) fail('A site with one palette has no dark palette to keep its colors in. Choose a mode with a dark palette.');
    delete t.colorSchemeMode;
    return {};
  }
  if (op.lightFromDark) {
    if (op.regenerate) fail('Choose one: make the dark colors from the light ones, or keep the light ones as the dark colors.');
    t.colorSchemeMode = op.mode;
    lightPaletteFromDark(state);
    return {};
  }
  t.colorSchemeMode = op.mode;
  const staged = t.darkPending && t.darkOverrides && typeof t.darkOverrides === 'object' ? t.darkOverrides : null;
  if (op.regenerate || staged || !t.darkOverrides || typeof t.darkOverrides !== 'object') {
    // The dark colours imported components brought before it was ever on are their own, beside the theme's made ones.
    t.darkOverrides = { ...madeDarkPalette(state), ...staged };
  }
  delete t.darkPending;
  assertNoTokenCycles(state);
  return {};
}

/**
 * A site whose own colours are dark (#5771): they become its dark palette as they are, links and all, and a light
 * palette made from them takes their place as the light one. Only the theme's colours change; a colour of the site's
 * own keeps its value, and any dark colour it has. One change, so it undoes in one step.
 */
function lightPaletteFromDark(state: ProjectState) {
  const t = state.tokens;
  const theme = siteTheme(state);
  const current = effectiveTokens(state);
  const L = backgroundLightness(current);
  if (L === null)
    fail(
      'The page background is not a plain color that reads as light or dark, so no light colors can be made from it. Give the page background a plain color first.'
    );
  if (L >= 0.5) fail('The site’s colors are light already, so there is no dark design to keep. Make the dark colors from them instead.');
  const themeIds = new Set(theme.tokens.filter((d) => d.group === 'color').map((d) => d.id));
  const was = t.darkOverrides && typeof t.darkOverrides === 'object' ? t.darkOverrides : {};
  const dark: NonNullable<typeof t.darkOverrides> = {};
  for (const [id, v] of Object.entries(was)) if (!themeIds.has(id)) dark[id] = v;
  for (const c of current) {
    if (c.group !== 'color' || !themeIds.has(c.id)) continue;
    // A link to another theme colour stays a link, followed within the dark palette as it was in the light one. One
    // to a colour of the site's own is pinned to the colour it shows now: that colour's own dark value (or a link
    // back) would otherwise change it, or close a loop.
    const v = darkValue(c.value);
    const pinned = v && typeof v === 'object' && !themeIds.has(v.token) ? darkValue(resolvedCss(current, c.id)) : v;
    if (pinned !== null) dark[c.id] = pinned;
  }
  for (const [id, v] of Object.entries(deriveLightPalette(current, theme.tokens, theme.contrastPairs ?? []))) t.overrides[id] = v;
  t.darkOverrides = dark;
  delete t.darkPending;
  assertNoTokenCycles(state);
}

/**
 * How one of the site's web font families loads for visitors (CSS font-display, #4528): its theme's fonts and the
 * project's own, by the family's CSS name or, for a theme font, the name a person knows it by. `swap` is what a
 * family without a choice gets, so choosing it, or null, removes the choice.
 */
export function tokenSetFontDisplay(state: ProjectState, op: Op<'token.setFontDisplay'>): OpResult {
  const display: unknown = op.display;
  if (display !== null && !isFontDisplay(display)) fail(`A font loads as ${FONT_DISPLAYS.join(', ')}.`);
  const key = fontDisplayKey(String(op.family ?? ''));
  const own = projectFontFamilies(state).find((f) => fontDisplayKey(f.family) === key)?.family;
  const theme = installedFonts(state).find((f) => fontDisplayKey(f.family) === key || fontDisplayKey(f.name) === key)?.family;
  const family = own ?? theme;
  if (!family)
    fail(
      `"${String(op.family).slice(0, 80)}" is not one of this site's web fonts. Choose how a font imported into the project, or one of its theme's fonts, loads.`
    );
  const at = fontDisplayKey(family);
  const was = state.tokens.fontDisplay;
  const map: Record<string, FontDisplay> = was && typeof was === 'object' && !Array.isArray(was) ? { ...was } : {};
  if (display === null || display === DEFAULT_FONT_DISPLAY) delete map[at];
  else map[at] = display;
  // Only the ways a font can load are kept: a value a hand edit left is dropped with this edit.
  for (const [k, v] of Object.entries(map)) if (!isFontDisplay(v)) delete map[k];
  if (Object.keys(map).length) state.tokens.fontDisplay = map;
  else delete state.tokens.fontDisplay;
  return {};
}

/**
 * The site's default style for one kind of element (#5386, shared/element-defaults.ts): each field of the patch given
 * its new value, or null to go back to the theme's own; a null patch takes the element back to the theme's look. One
 * change, so Site styles undoes it in one step. A field the element does not take, or a link to a style the site does
 * not have, is refused; values a hand edit left beside it are dropped with this edit.
 */
export function tokenSetElementDefault(state: ProjectState, op: Op<'token.setElementDefault'>): OpResult {
  const tag: unknown = op.tag;
  if (!isElementDefaultTag(tag)) fail('Site defaults are for headings (h1 to h6), paragraphs (p), links (a) and buttons (button).');
  const tokens = effectiveTokens(state);
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const map: Record<string, unknown> = isRecord(state.tokens.elementDefaults) ? { ...state.tokens.elementDefaults } : {};
  const own = map[tag];
  const row: Record<string, unknown> = op.patch !== null && isRecord(own) ? { ...own } : {};
  for (const [field, value] of Object.entries(op.patch ?? {})) {
    if (value === undefined) continue;
    if (value === null) {
      delete row[field];
      continue;
    }
    const problem = elementFieldProblem(tag, field, value, tokens);
    if (problem) fail(problem);
    row[field] = value && typeof value === 'object' ? { token: (value as { token: string }).token } : value;
  }
  // Only fields this element takes, each still good, are kept.
  for (const [field, value] of Object.entries(row)) if (elementFieldProblem(tag, field, value, tokens)) delete row[field];
  if (Object.keys(row).length) map[tag] = row;
  else delete map[tag];
  for (const k of Object.keys(map)) if (!isElementDefaultTag(k)) delete map[k];
  if (Object.keys(map).length) state.tokens.elementDefaults = map as ElementDefaults;
  else delete state.tokens.elementDefaults;
  return {};
}

/**
 * The site's motion style (see shared/motion.ts), or none (`null`). It is the site's to choose, so it reaches every
 * page at once; which sections take it is engine/entrance.ts's to say.
 */
export function tokenSetMotion(state: ProjectState, op: Op<'token.setMotion'>): OpResult {
  const m: unknown = op.motion;
  if (m === null) {
    delete state.tokens.motion;
    return {};
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail("Give the site's motion style an entrance and a speed, or null to remove it.");
  const { entrance, speed, pageTransition, ...extra } = m as Record<string, unknown>;
  if (Object.keys(extra).length)
    fail(`A motion style has an entrance, a speed and a page transition only, not ${Object.keys(extra).join(', ')}.`);
  if (!(entrance === 'none' || isAppearPreset(entrance))) fail(`A site's entrance is none, ${APPEAR_PRESETS.join(', ')}.`);
  if (!isMotionSpeed(speed)) fail(`A site's motion speed is ${MOTION_SPEEDS.join(', ')}.`);
  if (pageTransition !== undefined && !isPageTransition(pageTransition))
    fail(`A site's page transition is ${PAGE_TRANSITIONS.join(', ')}.`);
  // Pages change at once unless the style says otherwise, so only a cross-fade is stored.
  const next: SiteMotion = { entrance, speed, ...(pageTransition === 'cross-fade' ? { pageTransition } : {}) };
  // The style it has already (stored in any key order) is no change, so it records no History step.
  const was = state.tokens.motion as Record<string, unknown> | undefined;
  if (
    was &&
    Object.keys(was).length === Object.keys(next).length &&
    was.entrance === entrance &&
    was.speed === speed &&
    was.pageTransition === next.pageTransition
  )
    return {};
  state.tokens.motion = next;
  return {};
}

const TEXT_KEYS = ['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform', 'features', 'variations'] as const;

/** Check a literal value for a style's kind and store it as the style's override. */
function tokenSetLiteral(state: ProjectState, tdef: TokenDef, v: unknown, carried?: readonly string[]) {
  const id = tdef.id;
  if (typeof v === 'string' && /--so-/i.test(v)) {
    const css = siteTheme(state).baseCss + '\n' + (state.site.globalCss ?? '');
    const issue = styleTokenProblem(v, effectiveTokens(state), css);
    if (issue) {
      const length = tdef.group === 'space' || tdef.group === 'container' || tdef.group === 'radius';
      fail(`${tdef.label}: ${issue.message}${length ? ' Use a length or link another style instead of reading a CSS variable.' : ''}`);
    }
  }
  if (tdef.group === 'color') {
    if (typeof v !== 'string') fail(`"${String(v)}" is not a color.`);
    const color = normalizeColorText(v);
    const err = validateStyleValue('color', color);
    if (err) fail(err);
    state.tokens.overrides[id] = color;
  } else if (tdef.group === 'text') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail('Text styles need { family, size, lineHeight, weight, tracking }.');
    // A text style saved as a link to another (hand-edited, or from an older version) starts from what it is
    // written out with: the text style it follows, or the theme's own metrics when the link leads nowhere.
    const declared = siteTheme(state).tokens.find((t) => t.id === id)?.value;
    const cur = textStyleValue(effectiveTokens(state), id, declared) ?? undefined;
    // Only the text-style keys are kept, so nothing else can change how the style is written out.
    const merged: Record<string, unknown> = Object.fromEntries(
      TEXT_KEYS.map((k) => [k, Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : cur?.[k]]).filter(([, x]) => x !== undefined)
    );
    if (merged.family === undefined || merged.family === null || merged.family === '') fail('Text styles need a font family.');
    for (const k of ['size', 'lineHeight', 'tracking'] as const) {
      const x = merged[k];
      const s = typeof x === 'number' && Number.isFinite(x) ? String(x) : typeof x === 'string' ? x : '';
      if (!s.trim() || !/^[0-9a-z.,%+\-*/ ()]+$/i.test(s) || !isSafeCssValue(s))
        fail(`Invalid ${k} "${x === undefined ? '' : String(x)}".`);
    }
    const w = textWeight(merged.weight);
    if (!Number.isFinite(w) || w < 100 || w > 900) fail('Weight must be between 100 and 900.');
    merged.weight = w;
    const fam = merged.family as unknown;
    if (fam && typeof fam === 'object') {
      const ref = (fam as { token?: unknown }).token;
      if (typeof ref !== 'string' || !effectiveTokens(state).some((t) => t.id === ref && t.group === 'font'))
        fail('A text style font must reference an existing font token.');
    } else if (Object.hasOwn(v, 'family') && inheritsFont(fam)) {
      // The text around it gives the font (a theme's Heading 4 inside text): no font of its own to find.
      merged.family = 'inherit';
    } else if (Object.hasOwn(v, 'family')) {
      // Only a family being set now is checked, so an older value never blocks an unrelated change.
      if (!/^[\p{L}\p{N}_\s'",.-]{1,200}$/u.test(String(fam)) || !isSafeCssValue(String(fam)))
        fail('Font names may contain letters, numbers, spaces, quotes, commas and hyphens only.');
      const font = resolveFontStack(state, String(fam), carried);
      if ('error' in font) fail(font.error);
      merged.family = font.stack;
    }
    // inherit: the case of the text around it (a theme's Heading 4 inside text).
    if (merged.transform !== undefined && !['none', 'uppercase', 'lowercase', 'capitalize', 'inherit'].includes(String(merged.transform)))
      fail('Text transform must be none, uppercase, lowercase, capitalize or inherit.');
    // OpenType features and variable axes (#4527), kept in their one spelling; none (null, "" or normal) is the font's own.
    for (const k of ['features', 'variations'] as const) {
      const x = merged[k];
      if (x === null || x === '' || x === 'normal') {
        delete merged[k];
        continue;
      }
      if (x === undefined) continue;
      const css = typeof x === 'string' && x.length <= 2000 ? normalSettings(x, k) : null;
      // A broken value kept from before (a hand edit) is let go rather than blocking an unrelated change.
      if (css === null && !Object.hasOwn(v, k)) {
        delete merged[k];
        continue;
      }
      if (css === null)
        fail(
          k === 'features'
            ? `Features must be four-letter OpenType tags in quotes, each with 1 for on or 0 for off, such as "tnum" 1, "liga" 0, not "${String(x).slice(0, 60)}".`
            : `Variations must be four-letter axis tags in quotes, each with a number, such as "opsz" 32, "wdth" 90, not "${String(x).slice(0, 60)}".`
        );
      if (css === 'normal') delete merged[k];
      else merged[k] = css;
    }
    state.tokens.overrides[id] = merged as unknown as TokenValue;
  } else if (tdef.group === 'font') {
    const s = String(v);
    if (!/^[\p{L}\p{N}_\s'",.-]+$/u.test(s) || s.length > MAX_FONT_STACK || !isSafeCssValue(s))
      fail('Font stacks may contain names, quotes, commas and hyphens only.');
    const font = resolveFontStack(state, s, carried);
    if ('error' in font) fail(font.error);
    state.tokens.overrides[id] = font.stack;
  } else if (id === BUTTON_SECONDARY_EDGE_WIDTH) {
    // The secondary button's edge: a border width, which takes no percentage and nothing negative, and no more than a
    // button's padding can give way to.
    const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    const m = /^(\d*\.?\d+)(px|em|rem)$/.exec(s) ?? (/^0*\.?0+$/.test(s) ? ['0', '0', 'px'] : null);
    if (!m || parseFloat(m[1]) * (m[2] === 'px' ? 1 : 16) > 8)
      fail(`"${(s || String(v)).slice(0, 60)}" is not an edge width for ${tdef.label}. Use a width from 0px to 8px, such as 1px or 2px.`);
    // Written with its unit: the theme subtracts it from a length, where a bare 0 is not one.
    state.tokens.overrides[id] = `${m[1]}${m[2]}`;
  } else if (id === GRID_COLUMNS) {
    // A count, kept in its one spelling: `--so-grid-columns: 12`.
    const count = gridColumnsValue(v);
    if (count === null) fail(gridColumnsError(v, tdef.label)!);
    state.tokens.overrides[id] = count;
  } else if (tdef.group === 'space' || tdef.group === 'container' || tdef.group === 'radius') {
    const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    const negative = tdef.group === 'space';
    if (!isTokenLength(s, { negative }) || s.length > 200 || !isSafeCssValue(s))
      fail(
        `"${(s || String(v)).slice(0, 60)}" is not a valid length for ${tdef.label}. Use a ${negative ? '' : 'positive '}value such as 24px, 1.5rem, 50% or clamp(1rem, 2vw, 2rem).`
      );
    state.tokens.overrides[id] = s;
  } else {
    const s = String(v);
    if (!/^[0-9a-z.,%+\-*/ ()#]+$/i.test(s) || s.length > 200 || !isSafeCssValue(s)) fail(`Invalid value "${s}".`);
    if (tdef.group === 'border' || tdef.group === 'shadow') {
      const issue = validateStyleValue(tdef.group, s);
      if (issue) fail(issue);
    }
    state.tokens.overrides[id] = v as TokenValue;
  }
}

export function customToken(state: ProjectState, tokenId: string): TokenDef {
  const t = state.tokens.custom.find((x) => x.id === tokenId);
  if (t) return t;
  if (siteTheme(state).tokens.some((x) => x.id === tokenId))
    fail(`"${tokenId}" belongs to the theme. Only your own site styles can be renamed or removed.`);
  fail(`Token "${tokenId}" does not exist.`);
}

export function tokenCreate(state: ProjectState, op: Op<'token.create'>): OpResult {
  if (state.tokens.custom.length >= 200) fail('A project can have at most 200 custom site styles.');
  if (op.value === null || op.value === undefined || op.value === '') fail('A new site style needs a value.');
  if (op.group === 'text') {
    const v = op.value as Record<string, unknown>;
    if (v && typeof v === 'object' && 'token' in v)
      fail('A text style cannot follow another text style. Start it from one instead, and change its font, size or spacing.');
    const missing = ['family', 'size', 'lineHeight', 'weight', 'tracking'].filter(
      (k) => !v || typeof v !== 'object' || v[k] === undefined || v[k] === ''
    );
    if (missing.length) fail(`A text style needs ${missing.join(', ')}.`);
    // Only the text-style keys are kept, so nothing else can change how the style is generated.
    op = {
      ...op,
      value: Object.fromEntries(TEXT_KEYS.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]))
    };
  }
  // Custom IDs carry a "custom-" step so a later theme token can never take the same name.
  const base = `${op.group}.custom-${slugify(op.label) || 'style'}`;
  const taken = new Set(effectiveTokens(state).map((t) => t.id));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  const def: TokenDef = { id, label: op.label.trim(), group: op.group, value: op.value as TokenValue };
  if (op.description?.trim()) def.description = op.description.trim();
  state.tokens.custom.push(def);
  // The value passes the same checks as token.set, which keeps it as the style's own value.
  tokenSet(state, { type: 'token.set', tokenId: id, value: op.value });
  return { tokenId: id };
}

/** A token's value with references followed, for turning its uses into explicit values. */
function resolvedTokenValue(state: ProjectState, tokenId: string, scheme: 'light' | 'dark' = 'light'): TokenValue | undefined {
  const tokens = effectiveTokens(state, scheme);
  let v = tokens.find((t) => t.id === tokenId)?.value;
  const seen = new Set([tokenId]);
  while (v && typeof v === 'object' && 'token' in v) {
    const ref = (v as { token: string }).token;
    if (seen.has(ref)) fail('That site style refers to itself in a loop.');
    seen.add(ref);
    v = tokens.find((t) => t.id === ref)?.value;
  }
  if (v === undefined) fail('That site style refers to a style that does not exist.');
  return v;
}

export function tokenRemove(state: ProjectState, op: Op<'token.remove'>): OpResult {
  const t = customToken(state, op.tokenId);
  const uses = tokenUsageCounts(state)[t.id] ?? 0;
  // CSS text (code component sources, literal values) can name the variable; it cannot be rewritten safely.
  const literal = literalTokenUses(state, t.id);
  if (literal.length) fail(`"${t.label}" is written into ${literal.join(', ')}. Change those first.`);
  if (op.replacementTokenId) tokenReplace(state, t.id, op.replacementTokenId);
  else if (uses) {
    if (!op.detach)
      throw new EngineError(
        'VALIDATION_FAILED',
        `"${t.label}" is used ${uses} time${uses === 1 ? '' : 's'}. Choose a replacement style, or keep its current value where it is used.`,
        { references: uses }
      );
    if (t.group === 'text') fail('A text style cannot be kept as a plain value. Choose a replacement text style.');
    // A token property always holds a token, so its uses can only move to another one.
    // So does the site's default for an element (#5386).
    const elements = elementDefaultUses(state, t.id);
    if (elements.length)
      fail(`"${t.label}" is the site's default for ${elements.join(', ')}, which can only hold a site style. Choose a replacement style.`);
    const props = tokenPropUsageCounts(state)[t.id] ?? 0;
    if (props)
      fail(
        `"${t.label}" is chosen by ${props} component propert${props === 1 ? 'y' : 'ies'}, which can only hold a site style. Choose a replacement style.`
      );
    const literal = resolvedTokenValue(state, t.id);
    // A colour can look different in the dark palette. Where it is used directly, one value cannot keep both; a
    // colour that follows it keeps each palette's value in that palette.
    const dark = t.group === 'color' && state.tokens.darkOverrides ? resolvedTokenValue(state, t.id, 'dark') : literal;
    const differs = JSON.stringify(dark) !== JSON.stringify(literal);
    // Kept while the dark palette is turned off too: turning it back on must find each use as it was.
    if (darkBlocksKeep(state, t))
      fail(
        `"${t.label}" has a different color in the dark palette${hasDarkPalette(state.tokens) ? '' : ' (kept for when it is turned back on)'}, so the places that use it cannot keep one color for both. Choose a replacement color.`
      );
    const darkMap = state.tokens.darkOverrides;
    // A dark palette never made yet makes the theme's own colours when it is first turned on: none is kept for them.
    const theme = state.tokens.darkPending ? new Set(siteTheme(state).tokens.map((x) => x.id)) : null;
    forEachTokenRef(state, (id, site) => {
      if (id !== t.id) return;
      // A colour whose light value followed it, and has no dark value of its own, followed it in the dark palette too.
      if (
        differs &&
        darkMap &&
        typeof dark === 'string' &&
        site.kind === 'token' &&
        site.scheme === 'light' &&
        site.tokenId &&
        !Object.hasOwn(darkMap, site.tokenId) &&
        !theme?.has(site.tokenId)
      )
        darkMap[site.tokenId] = dark;
      site.replace(clone(site.scheme === 'dark' ? dark : literal));
    });
  } else {
    // Only what elements started with names it (#4172): they keep its value, so a reset never brings back a style the
    // site no longer has. A text style has no plain value, nor a style whose value can't be worked out: their rules go.
    const starts: TokenRefSite[] = [];
    forEachTokenRef(state, (id, site) => {
      if (id === t.id && site.start) starts.push(site);
    });
    let literal: TokenValue | undefined;
    if (starts.length && t.group !== 'text')
      try {
        literal = resolvedTokenValue(state, t.id);
      } catch {
        literal = undefined;
      }
    for (const site of starts) site.replace(literal === undefined ? undefined : clone(literal));
  }
  state.tokens.custom = state.tokens.custom.filter((x) => x.id !== t.id);
  delete state.tokens.overrides[t.id];
  if (state.tokens.darkOverrides) delete state.tokens.darkOverrides[t.id];
  return {};
}

export function tokenReplace(state: ProjectState, fromId: string, toId: string): OpResult {
  const tokens = effectiveTokens(state);
  const from = tokens.find((t) => t.id === fromId) ?? fail(`Token "${fromId}" does not exist.`);
  const to = tokens.find((t) => t.id === toId) ?? fail(`Token "${toId}" does not exist.`);
  if (from.id === to.id) fail('Choose a different site style to replace it with.');
  // The column count is no size, and no size stands in for it (#4899).
  if (from.id === GRID_COLUMNS || to.id === GRID_COLUMNS)
    fail(
      `"${from.id === GRID_COLUMNS ? from.label : to.label}" is the site's column count: it can't replace a size, or be replaced by one.`
    );
  if (from.group !== to.group)
    fail(`"${from.label}" is a ${from.group} style and "${to.label}" is a ${to.group} style; replace it with a ${from.group} style.`);
  let replaced = 0;
  forEachTokenRef(state, (id, site) => {
    if (id !== from.id) return;
    const only =
      site.kind === 'style' && site.property && Object.hasOwn(STYLE_PROP_MAP, site.property)
        ? STYLE_PROP_MAP[site.property].containerTokens
        : undefined;
    if (only && to.group === 'container' && !only.includes(to.id)) {
      // A starting style the element no longer shows keeps the value it showed, so a reset brings that back even once
      // the style it named is gone.
      if (site.start) {
        let literal: TokenValue | undefined;
        try {
          literal = resolvedTokenValue(state, from.id);
        } catch {
          literal = undefined;
        }
        site.replace(literal === undefined ? undefined : clone(literal));
        return;
      }
      fail(
        `"${to.label}" is a page width, and ${STYLE_PROP_MAP[site.property!].label} uses "${from.label}" in ${site.label}: padding of that size would push the page sideways. Replace it with another spacing size or the page gutter.`
      );
    }
    site.replace({ token: to.id });
    if (!site.start) replaced++;
  });
  assertNoTokenCycles(state);
  assertLinksFit(state, to.id);
  return { replaced };
}

/**
 * A site style's new value, or a link pointed at another, never takes a style past what its property allows (#4530): a
 * shift beyond its limits, a size or padding below zero. The edit is refused, naming where the style is used, rather
 * than moving an element off the page. A starting style is kept for its reset and is checked when it is set again.
 */
function assertLinksFit(state: ProjectState, changed: string) {
  const tokens = effectiveTokens(state);
  const byId = new Map(tokens.map((t) => [t.id, t]));
  // Only the links that reach the changed style: another already past its limits is no reason to refuse this edit.
  const reaches = (id: string) => {
    const seen = new Set<string>();
    for (let cur: string | undefined = id; cur && !seen.has(cur);) {
      if (cur === changed) return true;
      seen.add(cur);
      cur = linkOf(byId.get(cur)?.value, byId.get(cur)?.group) ?? undefined;
    }
    return false;
  };
  forEachTokenRef(state, (id, site) => {
    if (site.start || site.kind !== 'style' || !site.property || !Object.hasOwn(STYLE_PROP_MAP, site.property)) return;
    if (!reaches(id)) return;
    const err = linkedValueError(tokens, site.property, { token: id });
    if (err) fail(`${err} It is used in ${site.label}.`);
  });
}

/**
 * The project's private brief (#518): only the fields given change, kept as typed. A brief left with nothing in
 * either field is no document at all, as for a project that never had one.
 */
export function briefUpdate(state: ProjectState, op: Op<'brief.update'>): OpResult {
  if (op.description === undefined && op.notes === undefined) fail('brief.update needs a description or notes to change.');
  const description = op.description ?? briefText(state.brief, 'description');
  const notes = op.notes ?? briefText(state.brief, 'notes');
  if (!briefFilled(description) && !briefFilled(notes)) delete state.brief;
  else state.brief = { schemaVersion: state.brief?.schemaVersion ?? SCHEMA_VERSION, description, notes };
  return {};
}

/** The client handover note (#2406), kept as typed. A note of nothing but spaces is no document at all. */
export function handoverUpdate(state: ProjectState, op: Op<'handover.update'>): OpResult {
  const published = handoverPublication(state.handover) ?? undefined;
  // The note cleared leaves no document, unless it still says where the site is published (#2655).
  if (!op.note.trim() && !published) delete state.handover;
  else
    state.handover = {
      schemaVersion: state.handover?.schemaVersion ?? SCHEMA_VERSION,
      note: op.note.trim() ? op.note : '',
      ...(published ? { published } : {})
    };
  return {};
}

/**
 * One of Project health's rules for this project (#4553): a check turned off, or shown at another severity, kept in the
 * manifest; `null` puts it back as it reports itself. Only a check that can be tuned (shared/health-rules.ts), never one
 * whose findings stop the website being made. Only the rule named changes: anything else the file holds, even an entry
 * the app can't use, is left as it is. A manifest left with no rule keeps no `healthRules` at all.
 */
export function healthSetRule(state: ProjectState, op: Op<'health.setRule'>): OpResult {
  if (!isHealthRule(op.code)) fail(`${op.code} is not a Project health check that can be turned off or changed.`);
  if (op.level !== null && op.level !== 'off' && !ruleLevels(op.code).includes(op.level))
    fail(`“${healthRuleLabel(op.code)}” can only be turned off or on, not shown as another severity.`);
  const raw: unknown = state.manifest.healthRules;
  const rules: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  if (op.level === null) delete rules[op.code];
  else rules[op.code] = op.level;
  const { healthRules: _was, ...manifest } = state.manifest;
  void _was;
  state.manifest = Object.keys(rules).length ? { ...manifest, healthRules: rules as ProjectManifest['healthRules'] } : manifest;
  return {};
}

/**
 * The project's private to-do list (#1927). Each operation names its task by ID; the list keeps the author's order, done
 * and to-do together, and is no document at all once it holds no task, as for a project that never had one.
 */
export function taskOp(
  state: ProjectState,
  op: Op<'task.add' | 'task.update' | 'task.setDone' | 'task.move' | 'task.remove' | 'task.clearCompleted'>
): OpResult {
  const items = [...projectTasks(state)];
  const at = (id: string): number => {
    const i = items.findIndex((t) => t.id === id);
    if (i < 0) fail(`There is no task ${id} in the project's to-do list.`);
    return i;
  };
  switch (op.type) {
    case 'task.add': {
      if (items.some((t) => t.id === op.taskId)) fail(`The to-do list already has a task ${op.taskId}.`);
      if (items.length >= MAX_TASKS) fail(`The to-do list holds at most ${MAX_TASKS} tasks. Remove or clear some first.`);
      // A note is made a task once (#4040): its task, done or not, stands for it until it is removed.
      if (op.sourceNoteId !== undefined && items.some((t) => t.sourceNoteId === op.sourceNoteId))
        fail('That note is already a task on the to-do list.');
      // What the note says goes with it (#5749): its tick resolves the note only while the note still says that.
      if ((op.sourceNoteId === undefined) !== (op.sourceNoteText === undefined))
        fail('A task made from a note names the note and what it says, both.');
      const task: ProjectTask = { id: op.taskId, title: op.title, done: false };
      if (op.note) task.note = op.note;
      if (op.target) task.target = op.target;
      if (op.queued) task.queued = true;
      if (op.sourceNoteId !== undefined && op.sourceNoteText !== undefined) {
        task.sourceNoteId = op.sourceNoteId;
        task.sourceNoteText = op.sourceNoteText;
      }
      items.splice(op.beforeId === undefined ? items.length : at(op.beforeId), 0, task);
      break;
    }
    case 'task.update': {
      if (op.title === undefined && op.note === undefined && op.target === undefined && op.queued === undefined)
        fail('task.update needs a title, note, link or place in the AI queue to change.');
      const i = at(op.taskId);
      const task = { ...items[i] };
      if (op.title !== undefined) task.title = op.title;
      if (op.note === null || op.note === '') delete task.note;
      else if (op.note !== undefined) task.note = op.note;
      if (op.target === null) delete task.target;
      else if (op.target !== undefined) task.target = op.target;
      // Only an open task waits for the AI.
      if (op.queued === false) delete task.queued;
      else if (op.queued) {
        if (task.done) fail('A task that is done cannot be lined up for the AI. Reopen it first.');
        task.queued = true;
      }
      items[i] = task;
      break;
    }
    case 'task.setDone': {
      const i = at(op.taskId);
      if (items[i].done === op.done) return {};
      // Ticked off, it has left the AI's queue too.
      const { queued: _queued, ...rest } = items[i];
      items[i] = op.done ? { ...rest, done: true } : { ...items[i], done: false };
      break;
    }
    case 'task.move': {
      // Within its group (to do, or completed), in the places that group holds in the list: the other group's tasks
      // keep theirs, so moving a task down and back up leaves the list as it was.
      if (op.anchorId === op.taskId) fail('A task cannot move beside itself.');
      const done = items[at(op.taskId)].done;
      if (items[at(op.anchorId)].done !== done)
        fail('A task moves among the tasks to do, or among the completed ones, not from one to the other.');
      const slots = items.flatMap((t, i) => (t.done === done ? [i] : []));
      const group = slots.map((i) => items[i]);
      const [task] = group.splice(
        group.findIndex((t) => t.id === op.taskId),
        1
      );
      const anchor = group.findIndex((t) => t.id === op.anchorId);
      group.splice(op.side === 'before' ? anchor : anchor + 1, 0, task);
      slots.forEach((slot, k) => (items[slot] = group[k]));
      break;
    }
    case 'task.remove':
      items.splice(at(op.taskId), 1);
      break;
    case 'task.clearCompleted': {
      const left = items.filter((t) => !t.done);
      if (left.length === items.length) return {};
      items.splice(0, items.length, ...left);
      break;
    }
  }
  if (items.length) state.tasks = { schemaVersion: state.tasks?.schemaVersion ?? SCHEMA_VERSION, items };
  else delete state.tasks;
  return {};
}

/**
 * Change the site's search settings (shared/site-search.ts): only the fields given, each checked as the website will
 * use it. The site's own index is no setting, so it is stored as none; the SearchSocket fields stay for a switch back.
 */
function setSiteSearch(s: ProjectState['site'], patch: NonNullable<Op<'site.update'>['search']> | null): void {
  if (patch === null) {
    delete s.search;
    return;
  }
  const next: SiteSearchSettings = s.search && typeof s.search === 'object' && !Array.isArray(s.search) ? { ...s.search } : {};
  if (patch.provider !== undefined) {
    if (patch.provider === 'searchsocket') next.provider = 'searchsocket';
    else delete next.provider;
  }
  if (patch.endpoint !== undefined) {
    const check = checkSearchEndpoint(patch.endpoint);
    if (!check.ok) fail(check.message);
    // Clearing the address while SearchSocket stays chosen would leave every search on the website failing.
    if (!check.value && next.provider === 'searchsocket') fail(SEARCH_ENDPOINT_REQUIRED);
    if (check.value) next.endpoint = check.value;
    else delete next.endpoint;
  }
  if (patch.pathPrefix !== undefined) {
    const check = checkSearchPathPrefix(patch.pathPrefix);
    if (!check.ok) fail(check.message);
    if (check.value) next.pathPrefix = check.value;
    else delete next.pathPrefix;
  }
  if (patch.scrollToText !== undefined) {
    if (patch.scrollToText) delete next.scrollToText;
    else next.scrollToText = false;
  }
  if (Object.keys(next).length) s.search = next;
  else delete s.search;
}

/**
 * One recovery link's label, changed alone: the link to that target keeps its place, and the other links stay as they
 * are, whatever changed them since the label was typed.
 */
function relabelNotFoundLink(state: ProjectState, change: NonNullable<Op<'site.update'>['notFoundLinkText']>) {
  const label = notFoundLinkLabel(change.label);
  if (!label) fail('A not-found page link needs a label.');
  const links = notFoundLinks(state.site);
  const at = links.findIndex((l) => l.link.type === change.link.type && l.link.target === change.link.target);
  if (at < 0) fail('The not-found page no longer has that link.');
  links[at] = { ...links[at], label };
  state.site.notFoundLinks = links;
}

/** Takes the not-found page's recovery links to a page or collection that is going out of the list. */
export function dropNotFoundLinks(state: ProjectState, type: NotFoundLink['link']['type'], target: string) {
  const links = notFoundLinks(state.site);
  const kept = links.filter((l) => !(l.link.type === type && l.link.target === target));
  if (kept.length === links.length) return;
  if (kept.length) state.site.notFoundLinks = kept;
  else delete state.site.notFoundLinks;
}

/**
 * The not-found page's recovery links, replaced whole. A new link must lead somewhere the website has: a published
 * page, or a collection with an index. A link to a target the list already had stays even if its page has since become
 * a draft (the page leaves it out meanwhile), so editing another link, or its own label, never fails on it.
 */
function setNotFoundLinks(state: ProjectState, rows: NonNullable<Op<'site.update'>['notFoundLinks']>) {
  const kept = notFoundLinks(state.site);
  const next: NotFoundLink[] = rows.map((row, i) => {
    const label = notFoundLinkLabel(row.label);
    const at = `Not-found page link ${i + 1}`;
    if (!label) fail(`${at} needs a label.`);
    const link: NotFoundLink = { label, link: { type: row.link.type, target: row.link.target } };
    if (kept.some((k) => k.link.type === link.link.type && k.link.target === link.link.target)) return link;
    if (link.link.type === 'page') {
      const page = own(state.pages, link.link.target);
      if (!page) fail(`${at}: page "${link.link.target.slice(0, 60)}" does not exist.`);
      if (isDraftPage(state, page))
        fail(`${at}: "${page.title}" is a draft, so visitors can't open it. Publish it first, or choose another page.`);
    } else if (!Object.hasOwn(collectionIndexRoutes(state), link.link.target)) {
      fail(`${at}: the website has no index page for collection "${link.link.target.slice(0, 60)}".`);
    }
    return link;
  });
  if (next.length) state.site.notFoundLinks = next;
  else delete state.site.notFoundLinks;
}

export function siteUpdate(state: ProjectState, op: Op<'site.update'>): OpResult {
  const s = state.site;
  // The site's business details as its sections show them before the change (the hours are written in its language).
  const details = detailTexts(s);
  if (op.name !== undefined) {
    // One line, as the header, the footer and the browser title show it.
    const name = siteNameText(op.name);
    if (!name) fail('The site needs a name.');
    // The shared header and footer that showed the old name show the new one; a label of the author's own stays.
    const problem = carrySiteName(state, s.name, name);
    if (problem) fail(problem);
    s.name = name;
    // The project's own file names it as the site is called (#2755): the trust prompt, and a copy handed on, read it there.
    state.manifest.name = name;
  }
  if (op.language !== undefined) {
    const problem = siteLanguageProblem(state, op.language);
    if (problem) fail(problem);
    s.language = op.language;
  }
  // Automatic is no choice at all: the language decides.
  if (op.direction !== undefined) {
    if (op.direction === 'auto') delete s.direction;
    else s.direction = op.direction;
  }
  if (op.description !== undefined) {
    // The footer's tagline that showed the old description shows the new one; a tagline of the author's own stays.
    const problem = carrySiteDescription(state, s.description, op.description, (def, node, text) => {
      try {
        return {
          value: normalizeScalar(
            def.properties[TAGLINE_PROP] as ScalarPropSchema,
            text,
            state,
            `${def.name} → ${def.properties[TAGLINE_PROP].label}`,
            node.props[TAGLINE_PROP]
          ) as string
        };
      } catch (e) {
        if (e instanceof EngineError) return { problem: e.message };
        throw e;
      }
    });
    if (problem) fail(problem);
    s.description = op.description;
  }
  if (op.baseUrl !== undefined) {
    // Checked and stored the way browsers and the site build read it, so every generated link agrees with it.
    const check = checkSiteUrl(op.baseUrl);
    if (!check.ok) fail(check.message);
    s.baseUrl = check.url || undefined;
  }
  if (op.favicon !== undefined) {
    if (op.favicon && own(state.assets.assets, op.favicon)?.kind !== 'image') fail('Favicon asset not found.');
    s.favicon = op.favicon;
  }
  if (op.socialImage !== undefined) {
    if (op.socialImage && own(state.assets.assets, op.socialImage)?.kind !== 'image') fail('Social image asset not found.');
    s.socialImage = op.socialImage;
  }
  // The not-found page's search box (shared/not-found.ts) is stored only while on; it waits for a search page if none.
  if (op.notFoundSearch !== undefined) {
    if (op.notFoundSearch) s.notFoundSearch = true;
    else delete s.notFoundSearch;
  }
  if (op.notFoundLinks !== undefined) setNotFoundLinks(state, op.notFoundLinks);
  if (op.notFoundLinkText) relabelNotFoundLink(state, op.notFoundLinkText);
  // Who can see the site (shared/site-visibility.ts): a holding mode is stored only while on, and the holding page's
  // text only while it is the author's own. Set before noindex, which says the mode the site is left in.
  if (op.visibility !== undefined) {
    if (op.visibility === 'public') delete s.visibility;
    else s.visibility = op.visibility;
  }
  // The password a Password protected site asks for (#2618), as its salted hash alone; kept while the site is Public.
  if (op.password !== undefined) {
    if (op.password === null) delete s.password;
    else if (!isSitePassword(op.password)) fail('The password record is not one a server can check.');
    else s.password = { iterations: op.password.iterations, salt: op.password.salt, hash: op.password.hash };
  }
  if (op.holdingTitle !== undefined || op.holdingMessage !== undefined) {
    const page = { ...s.holdingPage };
    if (op.holdingTitle !== undefined) {
      const title = holdingTitleText(op.holdingTitle);
      if (title) page.title = title;
      else delete page.title;
    }
    if (op.holdingMessage !== undefined) {
      const message = holdingMessageText(op.holdingMessage);
      if (message) page.message = message;
      else delete page.message;
    }
    s.holdingPage = page;
  }
  // The site-wide Hide from search engines (shared/seo.ts siteNoindex) is stored only while on; pages keep their own.
  // In a holding mode or Password protected it is those modes' own setting, on unless turned off, so Public's is kept
  // for the return.
  if (op.noindex !== undefined) {
    if (shownPageMode(s)) {
      const page = { ...s.holdingPage };
      if (op.noindex) delete page.noindex;
      else page.noindex = false;
      s.holdingPage = page;
    } else if (op.noindex) s.noindex = true;
    else delete s.noindex;
  }
  if (s.holdingPage && !Object.keys(s.holdingPage).length) delete s.holdingPage;
  // Agentic discovery (shared/llms.ts): each setting is stored only while it differs from its default (llmsTxt below).
  if (op.llmsFull !== undefined) {
    if (op.llmsFull) s.llmsFull = true;
    else delete s.llmsFull;
  }
  if (op.markdownMirrors !== undefined) {
    if (op.markdownMirrors) s.markdownMirrors = true;
    else delete s.markdownMirrors;
  }
  if (op.llmsSummary !== undefined) {
    const summary = op.llmsSummary.replace(/\s+/g, ' ').trim();
    if (summary) s.llmsSummary = summary;
    else delete s.llmsSummary;
  }
  // WebMCP (shared/webmcp.ts) is stored only while it is on.
  if (op.webmcp !== undefined) {
    if (op.webmcp) s.webmcp = true;
    else delete s.webmcp;
  }
  // The visitor's language selector (generator/language-selector.ts) is stored only while it is on.
  if (op.languageSelector !== undefined) {
    if (op.languageSelector) s.languageSelector = true;
    else delete s.languageSelector;
  }
  if (op.search !== undefined) setSiteSearch(s, op.search);
  // The site's own code (shared/site-code.ts), kept exactly as typed once it passes its check; nothing but space is none.
  if (op.headCode !== undefined) {
    if (!hasCode(op.headCode)) delete s.headCode;
    else {
      const problem = headCodeProblem(op.headCode);
      if (problem) fail(codeProblemText('Head code', problem));
      s.headCode = op.headCode;
    }
  }
  if (op.globalCss !== undefined) {
    if (!hasCode(op.globalCss)) delete s.globalCss;
    else {
      const problem = globalCssProblem(op.globalCss);
      if (problem) fail(codeProblemText('Custom CSS', problem));
      if (/--so-/i.test(op.globalCss)) {
        const issue = styleTokenProblem(op.globalCss, effectiveTokens(state), siteTheme(state).baseCss);
        if (issue) fail(`Custom CSS, line ${issue.line}: ${issue.message}`);
      }
      s.globalCss = op.globalCss;
    }
  }
  if (op.integrations !== undefined) setIntegrations(s, op.integrations);
  if (op.privacyConsent === true) s.privacyConsent = true;
  else if (op.privacyConsent === false) delete s.privacyConsent;
  if (op.verification !== undefined) setVerification(s, op.verification);
  // The header's links to the site's other languages (shared/language-switcher.ts), stored only while on.
  if (op.languageSwitcher !== undefined) {
    if (op.languageSwitcher) s.languageSwitcher = true;
    else delete s.languageSwitcher;
  }
  // The header menu keeps its own order unless it follows the pages (engine/header-order.ts): stored only then.
  if (op.headerMenuOrder !== undefined) {
    if (op.headerMenuOrder === 'follow') s.headerMenuOrder = 'follow';
    else delete s.headerMenuOrder;
  }
  // How the website is built (shared/deploy-target.ts): null puts back the default, picked when it is published (#2798).
  if (op.deployTarget !== undefined) {
    if (op.deployTarget === null) delete s.deployTarget;
    else s.deployTarget = op.deployTarget;
  }
  // The storefront's own settings (#3219) are kept only while they differ from the defaults; its templates stay.
  if (op.storefront) {
    const next = { ...s.storefront };
    if (op.storefront.cacheSeconds === null || op.storefront.cacheSeconds === CACHE_SECONDS) delete next.cacheSeconds;
    else if (op.storefront.cacheSeconds !== undefined) next.cacheSeconds = op.storefront.cacheSeconds;
    if (op.storefront.prerender === false) next.prerender = false;
    else if (op.storefront.prerender) delete next.prerender;
    if (Object.keys(next).length) s.storefront = next;
    else delete s.storefront;
  }
  if (op.visitorText) setVisitorText(s, op.visitorText.language, op.visitorText.text);
  if (op.siteText) setSiteText(s, op.siteText);
  // The crawler policy (shared/crawler-policy.ts) is kept only while it differs from the default.
  if (op.crawlerPolicy !== undefined) {
    const next = patchCrawlerPolicy(s.crawlerPolicy, op.crawlerPolicy);
    if (!next.ok) fail(next.message);
    if (next.value) s.crawlerPolicy = next.value;
    else delete s.crawlerPolicy;
  }
  // The llms.txt index (shared/llms.ts) follows the policy set just above while unset: on, or off while Crawlers keeps AI
  // search and AI assistants out. Turned off, it stays off whatever the policy becomes; turned on, it is kept only
  // against a policy whose default is off.
  if (op.llmsTxt !== undefined) {
    if (!op.llmsTxt) s.llmsTxt = false;
    else if (blocksAiReaders(crawlerRules(s))) s.llmsTxt = true;
    else delete s.llmsTxt;
  }
  if (op.identity !== undefined) {
    const next = patchIdentity(s.identity, op.identity, (id) => own(state.assets.assets, id)?.kind === 'image');
    if (!next.ok) fail(next.message);
    if (next.value) s.identity = next.value;
    else delete s.identity;
  }
  // The sections, links and footer that showed a detail (or its sample) show its new value (#1368); their own stay.
  // An edit of a detail also replaces a sample still shown of it when it leaves its value as it was (a section pasted in).
  const named = namedDetails(op.identity);
  const problem = carryBusinessDetails(state, details, named, op.adoptDetail);
  if (problem) fail(problem);
  // Those left behind when a detail was cleared take its new value only when asked to (#6841).
  if (op.reconnectDetails?.length) {
    const refused = reconnectBusinessDetails(state, op.reconnectDetails);
    if (refused) fail(refused);
  }
  return {};
}

/**
 * Adds, changes or removes the integrations given (shared/integrations.ts), leaving the others as they are. Of one
 * given, only the settings given change, each checked: a new one needs every setting it cannot work without, and an
 * optional one given as "" is left out. One a hand edit left unusable keeps its other settings as they are, so they
 * can be corrected one at a time (the diagnostics say which). The integrations are stored only while one is added.
 */
function setIntegrations(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['integrations']>): void {
  const next: Record<string, unknown> =
    site.integrations && typeof site.integrations === 'object' && !Array.isArray(site.integrations) ? { ...site.integrations } : {};
  for (const [id, given] of Object.entries(patch)) {
    if (!isIntegrationId(id) || given === undefined) continue;
    if (given === null) {
      delete next[id];
      continue;
    }
    const { name, fields, fillsUpdates } = integration(id);
    const settingsGiven: Record<string, string | undefined> = { ...given };
    // A pasted snippet names other settings too: taken with it, never over one given that says otherwise.
    if (fillsUpdates)
      for (const field of fields) {
        // Read from what was given, never from what an earlier one filled, so two snippets are held against each other.
        for (const [key, named] of Object.entries(field.fills?.((given as Record<string, unknown>)[field.key]) ?? {})) {
          if (key === field.key) continue;
          const other = fields.find((f) => f.key === key)!;
          const own = (given as Record<string, string | undefined>)[key];
          if (own !== undefined && other.text(own) !== other.text(named)) fail(`${name}: the pasted snippet gives another ${other.label}.`);
          settingsGiven[key] = named;
        }
      }
    const existing = !!next[id] && typeof next[id] === 'object' && !Array.isArray(next[id]);
    const before = existing ? (next[id] as Record<string, unknown>) : {};
    // Its own settings as stored, broken ones too (each corrected on its own); any it does not have (a hand edit's
    // misspelling) go, so correcting it in Site settings leaves nothing behind that keeps it from running.
    const settings: Record<string, unknown> = Object.fromEntries(
      fields.filter((f) => before[f.key] !== undefined).map((f) => [f.key, before[f.key]])
    );
    for (const field of fields) {
      if (settingsGiven[field.key] === undefined) {
        // Not given: kept as stored. A new one needs every setting it cannot work without; one already added (a hand
        // edit left without one) is corrected a setting at a time, in any order.
        if (before[field.key] === undefined && !field.optional && !existing) fail(`${name}: ${integrationFieldProblem(field, '')}`);
        continue;
      }
      const problem = integrationFieldProblem(field, settingsGiven[field.key]);
      if (problem) fail(`${name}: ${problem}`);
      const kept = field.text(settingsGiven[field.key]);
      // What belongs to the value it had goes with it, unless this change gives it too.
      if (existing && kept !== field.text(before[field.key]))
        for (const key of field.resets ?? []) if (settingsGiven[key] === undefined) delete settings[key];
      if (kept) settings[field.key] = kept;
      else delete settings[field.key];
    }
    next[id] = settings;
  }
  if (Object.keys(next).length) site.integrations = next as SiteIntegrations;
  else delete site.integrations;
}

/**
 * Sets or removes the search engine verification codes given (shared/site-verification.ts), leaving the others as they
 * are. A pasted <meta> tag keeps only its code. The codes are stored only while one is set.
 */
function setVerification(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['verification']>): void {
  const own: unknown = site.verification;
  const next: Record<string, string> = own && typeof own === 'object' && !Array.isArray(own) ? { ...(own as Record<string, string>) } : {};
  for (const { id } of VERIFICATION_SERVICES) {
    const input = patch[id];
    if (input === undefined) continue;
    const read = readVerification(id, input);
    if ('problem' in read) fail(`${verificationService(id).name}: ${read.problem}`);
    else if (read.code) next[id] = read.code;
    else delete next[id];
  }
  if (Object.keys(next).length) site.verification = next;
  else delete site.verification;
}

/**
 * Sets the author's wording for pieces of visitor text in one language. Empty wording restores the built-in one, and
 * a language left with none of its own is dropped, as is the whole map once it is empty.
 */
function setVisitorText(site: ProjectState['site'], language: string, text: Record<string, string>): void {
  if (!isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  const unknown = Object.keys(text).filter((key) => !isVisitorTextKey(key));
  if (unknown.length) fail(`“${unknown[0]}” is not a piece of visitor text. Use one of: ${VISITOR_TEXT_KEYS.join(', ')}.`);
  const code = visitorTextLanguage(language);
  const all = site.visitorText && typeof site.visitorText === 'object' && !Array.isArray(site.visitorText) ? { ...site.visitorText } : {};
  // The language's wording as the site reads it, under its lower-case code: a key written by hand in another case is
  // folded in, and pieces that say nothing are dropped.
  const own: Record<string, string> = ownVisitorTextFor({ visitorText: all }, code);
  for (const key of Object.keys(all)) if (visitorTextLanguage(key) === code) delete all[key];
  for (const key of VISITOR_TEXT_KEYS) {
    if (!Object.hasOwn(text, key) || text[key] === undefined) continue;
    const value = ownVisitorText(text[key], key);
    if (value) own[key] = value;
    else delete own[key];
  }
  if (Object.keys(own).length) all[code] = own;
  else delete all[code];
  if (Object.keys(all).length) site.visitorText = all;
  else delete site.visitorText;
}

/**
 * Sets the site's name and default search description in one of its other languages (shared/site-text.ts). Only the
 * pieces given change; "" puts back the site's own. A language left with neither is dropped, as is the whole map once it
 * is empty. The site's own language has no entry: its name and description are the site's.
 */
function setSiteText(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['siteText']>): void {
  const { language } = patch;
  if (!isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  if (isSiteLanguage(site, language))
    fail(`${language} is the site's own language: set its name and description with name and description.`);
  const code = siteTextLanguage(language);
  const all: Record<string, SiteTextFields> =
    site.siteText && typeof site.siteText === 'object' && !Array.isArray(site.siteText) ? { ...site.siteText } : {};
  // The language's wording as the site reads it, under its lower-case code: a key written by hand in another case is
  // folded in, and pieces that say nothing are dropped.
  const own = ownSiteTextFor({ siteText: all }, code);
  for (const key of Object.keys(all)) if (siteTextLanguage(key) === code) delete all[key];
  for (const piece of SITE_TEXT_KEYS) {
    const given = patch[piece];
    if (given === undefined) continue;
    // A name is one line, as the site's own is.
    const text = piece === 'name' ? siteNameText(ownSiteText(given)) : ownSiteText(given);
    if (text.length > SITE_TEXT_LIMITS[piece]) fail(tooLongMessage(text.length, SITE_TEXT_LIMITS[piece]));
    if (text) own[piece] = text;
    else delete own[piece];
  }
  if (Object.keys(own).length) all[code] = own;
  else delete all[code];
  if (Object.keys(all).length) site.siteText = all;
  else delete site.siteText;
}
