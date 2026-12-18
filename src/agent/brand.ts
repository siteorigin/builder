/**
 * The site's brand in one call: its theme, name, tagline, contact details, colors and dark palette, fonts, type scale,
 * favicon, text direction, header menu order, language selector and not-found page wording. It compiles to one validated batch that keeps
 * site settings, the shared header and footer, and the derived color tokens in step.
 */
import { z } from 'zod';
import {
  APPEAR_PRESETS,
  COLOR_SCHEME_MODES,
  MOTION_SPEEDS,
  PAGE_TRANSITIONS,
  type InstanceNode,
  type MotionSpeed,
  type PageTransition,
  type SiteMotion,
  type LinkValue,
  type ListItem,
  type ProjectState
} from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { FontCategory } from '@shared/types';
import { FALLBACK_STACKS, importedFontStack, projectFontFamilies, stackLeadsWith } from '@shared/fonts';
import { contrastBetween, evaluatePairs, isFailing, pairsOf, relativeLuminance } from '@shared/contrast';
import { colorSchemeMode, hasDarkPalette } from '@shared/color-scheme';
import { siteMotion } from '@shared/motion';
import { effectiveMotion } from '@catalogue/motion';
import { parseColor } from '@shared/color';
import {
  PALETTE_MOODS,
  PALETTE_MOOD_INFO,
  darkPins,
  darkSection,
  harmonizePalette,
  onBrandFor,
  paletteChanges,
  paletteSeed,
  strongShade
} from '@shared/palette';
import { fontFamilies, installedFonts, resolveFontStack } from '@catalogue/fonts';
import {
  closeFamilyNames,
  FONT_LIBRARY,
  fontsourceFamilyNamed,
  type FontsourceListing,
  type LibraryFamily,
  type LibraryFontRef
} from '@catalogue/font-library';
import { effectiveTokens } from '@engine/effective-tokens';
import { listThemes, siteTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { themeCodeReader } from './theme-update';
import { TYPE_SCALE_CHOICES, scaleRoles, typeScaleOps } from '@shared/type-scale';
import { normalizeLink } from '@engine/values';
import { dialString } from '@shared/contact-links';
import { checkEmail, checkTelephone } from '@shared/site-identity';
import { clearedDetailNotes, clearedPlaces, detailPlaces } from '@engine/business-details';
import { isLanguageCode, siteLanguage, translationGroup } from '@shared/languages';
import { NOT_FOUND_LIMITS, NOT_FOUND_TEXT_KEYS, ownVisitorText, ownVisitorTextFor } from '@shared/visitor-text';
import { checkSiteUrl } from '@shared/public-url';
import {
  BRAND_PROP,
  COPYRIGHT_PROP,
  TAGLINE_PROP,
  brandLabel,
  brandPlacements,
  followsSiteDescription,
  followsSiteName,
  siteNameText,
  taglinePlacements
} from '@shared/site-name';
import { fieldError, type FieldIssue } from './macros';
import type { JsonSchema } from './propschema';
import type { ToolHost, ToolOutcome } from './tools';
import { applyFailure, leaving, toolError } from './result';

/** The site's motion style (#3499): an entrance for the top-level sections of its pages and collection layouts, or "" to remove the style. */
const MOTION_ENTRANCE_CHOICES = ['', 'none', ...APPEAR_PRESETS] as ['', 'none', ...string[]];

export const BRAND_ARGS = z.object({
  theme: z.string().max(40).optional(),
  siteName: z.string().min(1).max(80).optional(),
  tagline: z.string().max(200).optional(),
  description: z.string().max(320).optional(),
  brandColor: z.string().max(9).optional(),
  accentColor: z.string().max(9).optional(),
  // Room for the quotes and spaces a name may come with: Fontsource's longest names run to about 60 letters (#5569).
  headingFont: z.string().max(80).optional(),
  bodyFont: z.string().max(80).optional(),
  installFont: z.string().trim().min(1).max(80).optional(),
  typeScale: z.enum(TYPE_SCALE_CHOICES).optional(),
  paletteMood: z.enum(PALETTE_MOODS).optional(),
  contactEmail: z.string().max(120).optional(),
  contactPhone: z.string().max(30).optional(),
  copyright: z.string().max(200).optional(),
  baseUrl: z.string().max(200).optional(),
  language: z.string().max(20).optional(),
  socialImage: z.string().max(200).optional(),
  colorScheme: z.enum(['single', 'system', 'toggle']).optional(),
  regenerateDarkPalette: z.boolean().optional(),
  lightPaletteFromDark: z.boolean().optional(),
  motionEntrance: z.enum(MOTION_ENTRANCE_CHOICES).optional(),
  motionSpeed: z.enum(MOTION_SPEEDS as [MotionSpeed, ...MotionSpeed[]]).optional(),
  pageTransition: z.enum(PAGE_TRANSITIONS as [PageTransition, ...PageTransition[]]).optional(),
  favicon: z.string().max(200).optional(),
  direction: z.enum(['auto', 'ltr', 'rtl']).optional(),
  headerMenuOrder: z.enum(['own', 'follow']).optional(),
  languageSelector: z.boolean().optional(),
  notFoundHeading: z.string().max(NOT_FOUND_LIMITS.notFoundHeading).optional(),
  notFoundMessage: z.string().max(NOT_FOUND_LIMITS.notFoundMessage).optional(),
  notFoundLinkLabel: z.string().max(NOT_FOUND_LIMITS.notFoundLinkLabel).optional()
});
export type BrandArgs = z.infer<typeof BRAND_ARGS>;

const LOCAL_FONT = ' Use installFont alone for a local fontStack. headingFont and bodyFont are site-wide.';

/**
 * A large model's description: it sets the dark palette, favicon, text direction, header menu order and not-found wording
 * with apply_operations (token.setColorScheme, site.update), so only a focused run's tool offers them (#1950), and the
 * general tool set stays inside the room its window keeps for reads.
 */
export const BRAND_DESCRIPTION =
  'Update the theme (content stays), site identity, contact details, palette, fonts, type scale, motion, public URL, language or link preview. Send only changes. Header and footer follow site settings while custom names and copyrights stay. paletteMood derives site colors from the brand. Use site, theme or system fonts or any Fontsource family by its exact name, which choosing adds with its license.' +
  LOCAL_FONT;

/** A focused run's description, with the site settings its tool also sets (#1950). */
export const BRAND_FOCUSED_DESCRIPTION =
  "Update the site brand in one call: the theme (the whole design; content is kept), the site name, tagline and contact details everywhere they appear (site settings, header, footer; a header or footer name or copyright line the author wrote themselves is kept), the brand color with its derived colors (paletteMood re-colors the whole site from it), fonts, the type scale (the size of every heading and text style at once), site motion, the site's public address, language, text direction and link preview image, whether visitors get a dark palette (colorScheme), the favicon, the header menu's order and the not-found page's wording. Send only what changes. Fonts are the site's own, its theme's, a system font, or any Fontsource family by its exact name, which choosing adds with its license; an error names close matches." +
  LOCAL_FONT;

export const BRAND_BRIEF =
  'Switch the theme (the whole design; content stays), set the site name, tagline and contact details everywhere they appear, the brand color with its derived colors (paletteMood re-colors the whole site from it, or from the current brand; an accentColor sent stays), fonts (any Fontsource family by its exact name, added when chosen), the type scale (every heading and text size at once), site motion, the site address, language, text direction and link preview image, the dark palette (colorScheme; regenerateDarkPalette remakes its colors; lightPaletteFromDark keeps the dark colors of a dark site as its dark palette and makes light ones from them), favicon, header menu order and not-found page wording. Send only what changes.' +
  LOCAL_FONT;

/** The themes a site can switch to: every installed pack but its own theme and development fixtures. */
export function brandThemes(state: Pick<ProjectState, 'site'>) {
  return listThemes().filter((t) => !t.devOnly && t.id !== state.site.themeId);
}

/**
 * Whether a focused run's tool offers the visitors' language selector: while it is on, or once two pages are linked
 * translations, the only pages it shows on (generator/language-selector.ts). Elsewhere it would show nothing, so a
 * single-language site's window keeps the room.
 */
export function offersLanguageSelector(state: Pick<ProjectState, 'site' | 'pages'>): boolean {
  if (state.site.languageSelector === true) return true;
  const groups = new Set<string>();
  for (const page of Object.values(state.pages)) {
    const group = page && translationGroup(page);
    if (!group) continue;
    if (groups.has(group)) return true;
    groups.add(group);
  }
  return false;
}

/** The tool's schema; the dark palette and site settings only in a focused run's (see BRAND_DESCRIPTION). */
export function brandToolSchema(state: ProjectState, focused = false): JsonSchema {
  const themes = brandThemes(state);
  // Any family on Fontsource is a choice (#5569), so the fields take any name, checked when the call is made; the site's
  // own fonts and the library's are named for the model, never Fontsource's whole list.
  const toAdd = libraryFamiliesToAdd(state).map((f) => f.name);
  const font = (description: string) => ({ type: 'string', maxLength: 80, description });
  const color = (description: string) => ({ type: 'string', pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$', description });
  return {
    type: 'object',
    properties: {
      ...(themes.length
        ? {
            theme: {
              type: 'string',
              enum: themes.map((t) => t.id),
              description: `Switch the site's design; content stays. ${themes.map((t) => `${t.id}: ${t.description}`).join(' ')}`
            }
          }
        : {}),
      siteName: { type: 'string', maxLength: 80 },
      tagline: { type: 'string', maxLength: 200 },
      description: { type: 'string', maxLength: 320, description: 'Search engine description of the site.' },
      brandColor: color('Main brand color as hex. Hover, on-brand text and dark section colors follow it.'),
      accentColor: color('Accent color as hex.'),
      headingFont: font(
        `Font for headings. The site has ${siteFontNames(state).join(', ')}.${toAdd.length ? ` The font library ships ${toAdd.join(', ')}.` : ''} Any other Fontsource family works by its exact name. One the site doesn't have is added with its license when chosen.`
      ),
      bodyFont: font('Font for body text, from the same choices as headingFont.'),
      installFont: font('Make this family available for local styles and return its fontStack. Leaves site-wide typography unchanged.'),
      paletteMood: {
        type: 'string',
        enum: [...PALETTE_MOODS],
        description: `Re-color the whole site from the brand color, every pair readable. ${PALETTE_MOODS.map((m) => `${m}: ${PALETTE_MOOD_INFO[m].brief}`).join('; ')}. Without brandColor, uses the site's brand; an accentColor sent stays.`
      },
      typeScale: {
        type: 'string',
        enum: [...TYPE_SCALE_CHOICES],
        description:
          "Sizes of every heading and text style at once; fonts are kept. compact: modest and dense. balanced: clear steps, for most sites. editorial: large headings, roomy reading text. bold-display: dramatic headlines. theme: the theme's own sizes."
      },
      motionEntrance: {
        type: 'string',
        enum: [...MOTION_ENTRANCE_CHOICES],
        description:
          'How page sections enter unless they or their design choose. "none" turns motion off. "" removes the site\'s own style, so it follows its theme\'s default again.'
      },
      motionSpeed: { type: 'string', enum: [...MOTION_SPEEDS], description: 'Of every entrance.' },
      pageTransition: { type: 'string', enum: [...PAGE_TRANSITIONS], description: 'Between pages.' },
      contactEmail: { type: 'string', maxLength: 120 },
      contactPhone: { type: 'string', maxLength: 30 },
      copyright: {
        type: 'string',
        maxLength: 200,
        description: 'Footer copyright line; {year} is this year. Follows the site name if omitted.'
      },
      baseUrl: { type: 'string', maxLength: 200, description: 'Public URL or /folder. "" clears it.' },
      language: { type: 'string', maxLength: 20, description: 'Language code, such as "en".' },
      socialImage: { type: 'string', maxLength: 200, description: 'Link preview image assetId. "" removes it.' },
      ...(focused
        ? {
            colorScheme: {
              type: 'string',
              enum: [...COLOR_SCHEME_MODES],
              description:
                'Dark palette: none (single), for devices set to dark (system), or that plus a header Light/Dark switch (toggle).'
            },
            regenerateDarkPalette: { type: 'boolean', description: 'Remake the dark colors from the light ones.' },
            lightPaletteFromDark: {
              type: 'boolean',
              description:
                "For a site whose colors are dark: keep them as the dark palette and make light colors from them, replacing the dark palette's theme colors. Needs colorScheme system or toggle."
            },
            favicon: { type: 'string', maxLength: 200, description: 'Browser tab icon assetId. "" removes it.' },
            direction: { type: 'string', enum: ['auto', 'ltr', 'rtl'], description: 'auto follows the language.' },
            headerMenuOrder: { type: 'string', enum: ['own', 'follow'], description: 'follow: page links keep the page order.' },
            ...(offersLanguageSelector(state)
              ? {
                  languageSelector: {
                    type: 'boolean',
                    description: 'A bar above the header on pages with linked translations, leading to each published version.'
                  }
                }
              : {}),
            notFoundHeading: {
              type: 'string',
              maxLength: NOT_FOUND_LIMITS.notFoundHeading,
              description: 'Not-found page wording, in the site language; "" restores a default.'
            },
            notFoundMessage: { type: 'string', maxLength: NOT_FOUND_LIMITS.notFoundMessage },
            notFoundLinkLabel: { type: 'string', maxLength: NOT_FOUND_LIMITS.notFoundLinkLabel }
          }
        : {})
    },
    additionalProperties: false
  };
}

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

/** Always available without loading anything. */
const SYSTEM_FONTS = ['system-ui', 'Georgia', 'ui-serif', 'ui-monospace'];

/** The fonts a site has now, by the names a font choice takes (#5569): its theme's, its own and the system's. */
export function siteFontNames(state: ProjectState): string[] {
  return [...new Set([...installedFonts(state).map((f) => f.name), ...projectFontFamilies(state).map((f) => f.family), ...SYSTEM_FONTS])];
}

/** A font choice's name as it was meant (#5569): the quotes and spaces around it, and runs of spaces in it, don't count. */
const plainName = (name: string) =>
  name
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .replace(/\s+/g, ' ');

/** A family's name as every kind of font choice matches it: as the font picker matches it, case aside too. */
const fontKey = (name: string) => plainName(name).toLowerCase();

/**
 * The families the font library ships (#2284) that the site can't draw yet: neither the project's own fonts nor its
 * theme's. Choosing one adds its files and licence to the project, as the font picker does.
 */
export function libraryFamiliesToAdd(state: ProjectState): LibraryFamily[] {
  const have = new Set(
    [...installedFonts(state).flatMap((f) => [f.name, f.family]), ...projectFontFamilies(state).map((f) => f.family)].map(fontKey)
  );
  return FONT_LIBRARY.filter((f) => !have.has(fontKey(f.name)));
}

/** A family the font library ships that the site can't draw yet, by the name a font choice gives it. */
const libraryFamilyToAdd = (state: ProjectState, name: string): LibraryFamily | undefined =>
  libraryFamiliesToAdd(state).find((f) => fontKey(f.name) === fontKey(name));

/** Why a request that can't add fonts can't use a family of the font library. */
const cannotAdd = (f: LibraryFamily) =>
  `${f.name} is in the font library but not in this project yet, and this request cannot add fonts. Choose an installed font, or ask the user to add ${f.name} from the font picker in Site styles.`;

/** A Fontsource category as the project's fonts keep it: display and handwriting families fall back to sans-serif. */
const fontsourceCategory = (category: string): FontCategory | undefined =>
  category === 'serif' || category === 'sans-serif' || category === 'monospace' ? category : undefined;

/**
 * Why a name neither the site, the font library nor Fontsource has can't be a font (#5569): the few Fontsource families
 * close to it and the fonts the site has, so the model can choose one, never one swapped in for it.
 */
function noSuchFont(state: ProjectState, name: string, families: readonly FontsourceListing[]): string {
  const close = closeFamilyNames(
    families.map((f) => f.family),
    name
  );
  return `"${plainName(name)}" is not a font this site has, and Fontsource has no family of that name.${close.length ? ` Close matches on Fontsource: ${close.join(', ')}.` : ''} Fonts the site has: ${siteFontNames(state).join(', ')}.`;
}

/** Why a name the site doesn't have can't be added now: Fontsource couldn't be asked, which says nothing of the font. */
const cannotDownload = (state: ProjectState, name: string, why: string) =>
  `"${plainName(name)}" is not a font this site has, and it can't be downloaded from Fontsource right now (${why.replace(/\.$/, '')}). Fonts the site has still work: ${siteFontNames(state).join(', ')}.`;

/** The font stacks an edit batch's font choices name: a site style's (token.set, token.create), or a text style's family. */
function fontStacksOf(ops: EditOperation[]): string[] {
  const stacks: string[] = [];
  for (const op of ops) {
    if (op.type !== 'token.set' && op.type !== 'token.create') continue;
    const v: unknown = op.value;
    if (typeof v === 'string') stacks.push(v);
    else if (v && typeof v === 'object' && typeof (v as { family?: unknown }).family === 'string')
      stacks.push((v as { family: string }).family);
  }
  return stacks;
}

/**
 * Where a family goes that an edit batch refused for naming it (#5569): a site style's own font choice adds only the
 * families the font library ships, so a run that can add fonts is told that update_site_brand adds any other from
 * Fontsource. Only a stack's first family, the one meant to show, is about; nothing is asked of Fontsource for it.
 */
export function fontsourceHint(
  ops: EditOperation[],
  host: Pick<ToolHost, 'state' | 'fontsourceFamilies' | 'addLibraryFont'>,
  error?: { code: string }
): string | undefined {
  // A batch sent on an old revision was refused for that, whatever fonts it names.
  if (!host.fontsourceFamilies || error?.code === 'STALE_REVISION') return undefined;
  const state = host.state();
  // A font style's stack, or a text style's family: never another style's value (a color) read as a family.
  const local = ops.some(
    (op) =>
      op.type === 'node.setStyle' &&
      op.property === 'fontFamily' &&
      typeof op.value === 'string' &&
      'error' in resolveFontStack(state, op.value)
  );
  if (local && host.addLibraryFont)
    return 'Use update_site_brand with installFont alone to add the family by name, then retry the local style using the returned fontStack. This keeps the site fonts unchanged.';
  const stacks = ops.flatMap((op) => {
    if (op.type !== 'token.set' && op.type !== 'token.create') return [];
    const v: unknown = op.value;
    if (typeof v === 'string') return (op.type === 'token.set' ? op.tokenId.startsWith('font.') : op.group === 'font') ? [v] : [];
    return v && typeof v === 'object' && typeof (v as { family?: unknown }).family === 'string' ? [(v as { family: string }).family] : [];
  });
  const unknown = stacks
    .map((stack) => fontFamilies(stack)[0])
    .some((name) => !!name && 'error' in fontStackFor(state, name) && !libraryFamilyToAdd(state, name));
  return unknown
    ? 'A font style takes only the fonts the site has and the font library ships: to use another family from Fontsource, choose it by its exact name with update_site_brand (headingFont, bodyFont), which adds it to the project.'
    : undefined;
}

/**
 * Add the font library's families an edit batch's font choices name (#2284) before the batch is applied, as runs of
 * the run's own: a site style's font stack (token.set, token.create), or a text style's family, naming one the site
 * can't draw yet. A batch on a stale revision, or reaching past what the run may change, adds nothing. Answers with the
 * revision the batch now applies on (past the families' own change), or the refusal to send back, with nothing of the
 * batch applied.
 */
/** What the author reads for a change refused after the fonts it chose were added (#6941). */
export const FONTS_ADDED = 'The change was not applied, though a font it needed was added to the project.';

export async function addLibraryFontsFor(
  ops: EditOperation[],
  expectedRevision: number,
  host: ToolHost
): Promise<{ ok: true; revision: number; ops: EditOperation[]; families: string[] } | { ok: false; outcome: ToolOutcome }> {
  const state = host.state();
  const stacks = fontStacksOf(ops);
  const wanted = [
    ...new Map(
      stacks
        .flatMap(fontFamilies)
        .map((n) => libraryFamilyToAdd(state, n))
        .filter((f): f is LibraryFamily => !!f)
        .map((f) => [f.id, f])
    ).values()
  ];
  if (!wanted.length) return { ok: true, revision: expectedRevision, ops: [], families: [] };
  const added: EditOperation[] = [];
  const refuse = (outcome: ToolOutcome) => ({ ok: false as const, outcome: leaving(outcome, added) });
  if (!host.addLibraryFont)
    return refuse(
      toolError('SCOPE_MISMATCH', `${wanted.map(cannotAdd).join(' ')} Nothing in this batch was applied.`, {
        recoverable: true,
        revision: host.revision()
      })
    );
  // A batch that would be refused for its revision or its reach adds nothing first: the fonts land only for an edit
  // that can follow them.
  if (expectedRevision !== host.revision())
    return refuse(
      toolError(
        'STALE_REVISION',
        `Expected revision ${expectedRevision} but the project is at ${host.revision()}. Nothing in this batch was applied: read the latest state and try again.`,
        { revision: host.revision() }
      )
    );
  const reach = host.outsideReach?.(ops);
  if (reach) return refuse(toolError('SCOPE_MISMATCH', reach, { revision: host.revision() }));
  // The families whose files this batch brought, by the name the project gives them.
  const landed: string[] = [];
  // A refusal after a font has landed says so to the author (#6941): that font stays.
  const refuseAfter = (outcome: Extract<ToolOutcome, { ok: false }>) =>
    refuse(
      added.length ? { ...outcome, content: { ...outcome.content, error: { ...outcome.content.error, author: FONTS_ADDED } } } : outcome
    );
  for (const f of wanted) {
    const r = await host.addLibraryFont({ source: 'bundled', id: f.id });
    if (!r.ok)
      return refuseAfter({
        ok: false,
        content: {
          revision: r.revision,
          error: {
            ...r.error,
            message: `${f.name} could not be added from the font library, so nothing in this batch was applied: ${r.error.message}`
          }
        }
      });
    added.push(...r.ops);
    if (r.ops.length) landed.push(r.family);
    // Its files matched a family the project already has under a name of the author's own: the batch names that one.
    if (fontKey(r.family) !== fontKey(f.name))
      return refuseAfter(
        toolError(
          'INVALID_ARGUMENT',
          `${f.name} is in this project as "${r.family}", the name the author gave its files. Nothing in this batch was applied: send it again naming "${r.family}" (font stack ${r.stack}).`,
          { recoverable: true, revision: host.revision() }
        )
      );
  }
  return { ok: true, revision: host.revision(), ops: added, families: [...new Set(landed)] };
}

/** The font stack for a name, by the same rules as a font token, or an error naming the choices. */
export function fontStackFor(state: ProjectState, input: string): { stack: string } | { error: string } {
  const name = plainName(input);
  const imported = projectFontFamilies(state).find((f) => f.family.toLowerCase() === name.toLowerCase());
  return imported ? { stack: importedFontStack(imported.family, imported.category) } : resolveFontStack(state, name);
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

function parseHex(v: string): RGB | null {
  const m = v.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

const toHex = (c: RGB) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;

const asRgb = (c: RGB) => ({ r: c[0], g: c[1], b: c[2] });

export function contrastRatio(a: RGB, b: RGB): number {
  return contrastBetween(asRgb(a), asRgb(b));
}

/**
 * The tokens that follow the brand color, in OKLCH so a shade stays the brand's hue (src/shared/palette.ts). Text on
 * the brand takes white, the site's ink or black, the first that reads; the strong shade moves a perceptual step
 * away from that text, so filled and inverted buttons both stay legible; dark sections take the brand's hue, dark
 * enough for their text to read at 7:1.
 */
export function derivedBrandTokens(brand: string, onInverse: string): Record<string, string> {
  const base = toHex(parseHex(brand)!);
  const onBrand = onBrandFor(base);
  return {
    'color.brand': base,
    'color.brand-strong': strongShade(base, onBrand),
    'color.on-brand': onBrand,
    'color.inverse': darkSection(base, onInverse)
  };
}

// ---------------------------------------------------------------------------
// Compile
// ---------------------------------------------------------------------------

/** The shell's own component: the placement that carries the site name. */
function shellInstance(state: ProjectState, shell: 'header' | 'footer'): InstanceNode | null {
  const tree = state.site.shell[shell];
  for (const id of tree.rootIds) {
    const n = tree.nodes[id];
    if (n?.kind === 'instance' && state.components[n.definitionId]?.properties.siteName) return n;
  }
  return null;
}

/** A token's value with references followed. */
function resolvedColor(tokens: Map<string, { value: unknown }>, id: string): string {
  let v = tokens.get(id)?.value;
  for (let i = 0; i < 8 && v && typeof v === 'object' && 'token' in v; i++) v = tokens.get(String((v as { token: unknown }).token))?.value;
  return typeof v === 'string' ? v : '';
}

export async function runBrand(args: BrandArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  let state = host.state();
  // The revision the call is worked out on: Fontsource is asked while it is (#5569), and the call lands only on it.
  const startRevision = host.revision();
  const issues: FieldIssue[] = [];
  const ops: EditOperation[] = [];
  const warnings: string[] = [];
  if (!Object.values(args).some((v) => v !== undefined))
    return fieldError([{ field: 'arguments', message: 'send at least one brand field' }], 'Nothing was applied.');

  // A theme switch goes first, and everything else in the call is worked out against the new theme (its fonts, its
  // colors, its text styles), so the batch reads as one change.
  if (args.theme !== undefined && args.theme !== state.site.themeId) {
    const choices = brandThemes(state);
    if (!choices.some((t) => t.id === args.theme))
      issues.push({
        field: 'theme',
        message: choices.length
          ? `"${args.theme}" is not an installed theme. Use one of: ${choices.map((t) => t.id).join(', ')}`
          : `"${args.theme}" is not an installed theme, and there is no other theme to switch to.`
      });
    else {
      const op: EditOperation = { type: 'theme.apply', themeId: args.theme };
      try {
        state = applyOperations(state, [op]).state;
        ops.push(op);
      } catch (e) {
        issues.push({ field: 'theme', message: (e as Error).message });
      }
    }
  }

  // Whether visitors get a dark palette when the call is done, and whether its colors are made again: a dark palette
  // remade from the new light one keeps nothing of its own, so nothing in it needs keeping (darkPins) or checking. One
  // turned off in the same call still keeps its colors, for when it is turned on again; only one left on is checked.
  const mode = colorSchemeMode(state.tokens);
  const nextMode = args.colorScheme ?? mode;
  if (args.regenerateDarkPalette && nextMode === 'single')
    issues.push({
      field: 'regenerateDarkPalette',
      message: 'this site has one palette, so there is no dark palette to make. Send colorScheme "system" or "toggle" with it'
    });
  // A site that starts dark (#5771): its colors, as the call leaves them, become the dark palette, and light ones are
  // made from them, so nothing of the dark palette it had is kept either.
  if (args.lightPaletteFromDark && nextMode === 'single')
    issues.push({
      field: 'lightPaletteFromDark',
      message: 'this site has one palette, so there is no dark palette to keep its colors in. Send colorScheme "system" or "toggle" with it'
    });
  if (args.lightPaletteFromDark && args.regenerateDarkPalette)
    issues.push({
      field: 'lightPaletteFromDark',
      message:
        'send it or regenerateDarkPalette, not both: one makes the dark colors from the light ones, the other the light ones from the dark'
    });
  const keepsDark = hasDarkPalette(state.tokens) && !args.regenerateDarkPalette && !args.lightPaletteFromDark;
  const showsDark = keepsDark && nextMode !== 'single';

  const tokens = new Map(effectiveTokens(state).map((t) => [t.id, t]));
  const setToken = (tokenId: string, value: string) => {
    if (tokens.has(tokenId) && tokens.get(tokenId)!.value !== value) ops.push({ type: 'token.set', tokenId, value });
  };
  const base = args.brandColor === undefined ? null : parseHex(args.brandColor);
  if (args.brandColor !== undefined && !base)
    issues.push({ field: 'brandColor', message: `"${args.brandColor}" is not a hex color such as #1f5a4c` });
  const accent = args.accentColor === undefined ? null : parseHex(args.accentColor);
  if (args.accentColor !== undefined && !accent)
    issues.push({ field: 'accentColor', message: `"${args.accentColor}" is not a hex color such as #d98f48` });
  if (args.paletteMood !== undefined) {
    // The whole palette from the brand, checked against every pair the theme sets: it replaces the four derived colors.
    const list = [...tokens.values()];
    const seed = base ? toHex(base) : args.brandColor === undefined ? paletteSeed(list) : null;
    if (args.brandColor === undefined && !seed)
      issues.push({ field: 'brandColor', message: "this site's brand color cannot be read; send brandColor with the palette mood" });
    if (seed && (args.accentColor === undefined || accent)) {
      const pairs = siteTheme(state).contrastPairs ?? [];
      const palette = harmonizePalette({
        brand: seed,
        mood: args.paletteMood,
        tokens: list,
        pairs,
        accent: accent ? toHex(accent) : undefined
      });
      const unreadable = palette.unreadable;
      // The accent is named only when it is what every unreadable pair hangs on, colors that follow it in the palette included.
      const proposed = list.map((t) =>
        Object.hasOwn(palette.values, t.id) && t.id !== 'color.accent'
          ? { ...t, value: palette.values[t.id as keyof typeof palette.values]! }
          : t
      );
      const accentPairs = new Set(pairsOf(pairs, 'color.accent', proposed).map((p) => p.id));
      const byAccent = !!accent && unreadable.every((r) => accentPairs.has(r.pair.id));
      const named = unreadable.map((r) => `${r.pair.use.toLowerCase()}${r.status === 'unknown' ? ' (cannot be checked)' : ''}`).join(', ');
      if (unreadable.length)
        issues.push({
          field: byAccent ? 'accentColor' : 'paletteMood',
          message: `no ${args.paletteMood} palette keeps ${named} readable in this theme${byAccent ? ' with this accent color; send a lighter accentColor, or leave it out and one is made' : ''}`
        });
      else {
        // Only what the site does not show already: a link that still lands on the palette's color keeps following.
        const changes = paletteChanges(list, palette.values);
        for (const [id, v] of changes) setToken(id, v);
        // A dark palette visitors see keeps showing what it does: the colors it took from the light ones keep their present values.
        if (keepsDark) {
          for (const [tokenId, value] of darkPins(
            list,
            state.tokens.darkOverrides,
            changes.map(([id]) => id)
          ))
            ops.push({ type: 'token.set', tokenId, value, scheme: 'dark' });
        }
        if (palette.adjusted)
          warnings.push(
            `${seed} was made ${relativeLuminance(asRgb(parseHex(palette.brand)!)) > relativeLuminance(asRgb(parseHex(seed)!)) ? 'lighter' : 'darker'} (${palette.brand}) so brand-colored links stay readable on the page, cards and sections; no page color can carry it as it was.`
          );
        if (palette.page === 'dark')
          warnings.push(
            `With ${palette.brand}, this theme's colors read only on dark backgrounds, so the site's backgrounds are now dark.`
          );
        if (showsDark) {
          // Measured on the dark palette as the batch leaves it, against the theme now in use, beside how it read before the call.
          const before = host.state();
          // Only pairs that read before and do not now: one that could not be measured before has no change to report.
          const was = new Set(
            evaluatePairs(effectiveTokens(before, 'dark'), siteTheme(before).contrastPairs ?? [])
              .filter((r) => r.status !== 'pass')
              .map((r) => r.pair.id)
          );
          let fresh: string[] = [];
          try {
            const after = applyOperations(
              state,
              ops.filter((o) => o.type === 'token.set')
            ).state;
            fresh = evaluatePairs(effectiveTokens(after, 'dark'), pairs)
              .filter((r) => isFailing(r) && !was.has(r.pair.id))
              .map((r) => r.pair.use.toLowerCase());
          } catch {
            // The batch is checked as a whole when it is applied; a refusal there says why.
          }
          const remake = 'regenerateDarkPalette: true makes the dark colors again from the new palette.';
          warnings.push(
            fresh.length
              ? `The dark palette kept its colors, and ${fresh.length === 1 ? 'one pair there is' : `${fresh.length} pairs there are`} now hard to read (${fresh.join(', ')}). ${remake}`
              : `The dark palette kept its colors. ${remake}`
          );
        }
      }
    }
  } else {
    if (base) {
      for (const [id, v] of Object.entries(derivedBrandTokens(args.brandColor!, resolvedColor(tokens, 'color.on-inverse') || '#ffffff')))
        setToken(id, v);
      // The page background may be saved in any form a colour takes (a name, rgb()): only an opaque one is measured.
      const page = parseColor(resolvedColor(tokens, 'color.background'));
      const bg: RGB | null = page && page.a === 1 ? [page.r, page.g, page.b] : null;
      if (bg && contrastRatio(base, bg) < 3)
        warnings.push(
          `${args.brandColor} has low contrast on the page background (${contrastRatio(base, bg).toFixed(1)}:1), so brand-colored text and icons may be hard to read.`
        );
    }
    if (accent) setToken('color.accent', toHex(accent));
  }
  // The font library's families chosen: added once the whole call checks out, each token then set to the stack the
  // project names it by, in its place among the call's changes. A name is the site's own font, its theme's or a system
  // font first; then a family the library ships (#2284), which needs no network; then any family Fontsource lists
  // (#5569), found by its name in Fontsource's own list, so nothing is fetched for a name it doesn't have.
  let fontStack: string | undefined;
  const fromLibrary: Array<{ at?: number; ref: LibraryFontRef; name: string; fallback: string }> = [];
  const queue = (tokenId: string | undefined, ref: LibraryFontRef, name: string, category: FontCategory | undefined) => {
    if (tokenId && !tokens.has(tokenId)) return;
    fromLibrary.push({ at: tokenId ? ops.length : undefined, ref, name, fallback: FALLBACK_STACKS[category ?? 'sans-serif'] });
    if (tokenId) ops.push({ type: 'token.set', tokenId, value: importedFontStack(name, category) });
  };
  /** Fontsource's families, asked for once a call, and only for a name nothing nearer has. */
  let fontsource: ReturnType<NonNullable<ToolHost['fontsourceFamilies']>> | undefined;
  for (const [field, tokenId] of [
    ['headingFont', 'font.display'],
    ['bodyFont', 'font.body'],
    ['installFont', undefined]
  ] as const) {
    const name = args[field];
    if (name === undefined) continue;
    const font = fontStackFor(state, name);
    const current = tokenId ? state.tokens.overrides[tokenId] : undefined;
    const unknownKind = projectFontFamilies(state).find((f) => !f.category && fontKey(f.family) === fontKey(name));
    const library = 'error' in font ? libraryFamilyToAdd(state, name) : undefined;
    if (library && !host.addLibraryFont) issues.push({ field, message: cannotAdd(library) });
    else if (library) queue(tokenId, { source: 'bundled', id: library.id }, library.name, library.category);
    else if ('error' in font) {
      if (!host.addLibraryFont || !host.fontsourceFamilies) {
        issues.push({
          field,
          message: `${font.error} This request cannot add fonts: the user can add a family from Fontsource with the font picker in Site styles.`
        });
        continue;
      }
      const listed = await (fontsource ??= host.fontsourceFamilies());
      // A run that may not add a font is refused as adding one would be, before Fontsource is asked.
      if (!listed.ok && 'error' in listed) return { ok: false, content: { revision: listed.revision, error: listed.error } };
      const found = listed.ok ? fontsourceFamilyNamed(listed.families, name) : undefined;
      if (found) queue(tokenId, { source: 'fontsource', id: found.id }, found.family, fontsourceCategory(found.category));
      else
        issues.push({ field, message: listed.ok ? noSuchFont(state, name, listed.families) : cannotDownload(state, name, listed.message) });
    } else if (!tokenId) fontStack = font.stack;
    // An imported font of no known kind that the style already uses keeps the fallback the author chose for it (#1490).
    else if (!(unknownKind && typeof current === 'string' && stackLeadsWith(current, unknownKind.family))) setToken(tokenId, font.stack);
  }
  // Fontsource was asked while the call was worked out (#5569): a project changed meanwhile gets nothing of it, and no
  // answer worked out on what it was.
  if (host.revision() !== startRevision)
    return toolError(
      'STALE_REVISION',
      `The project changed (revision ${startRevision} to ${host.revision()}) while the fonts were looked up. Nothing in this call was applied: send it again.`,
      { revision: host.revision() }
    );
  if (args.typeScale !== undefined) {
    const themeTokens = siteTheme(state).tokens;
    // The scale keeps each style's font, so a font changed in this same call still shows in every style.
    const scale = typeScaleOps([...tokens.values()], themeTokens, state.tokens.overrides, args.typeScale);
    const names = scale.unscalable.map((id) => `"${tokens.get(id)?.label ?? id}"`).join(', ');
    if (!scaleRoles(themeTokens, [...tokens.values()]).length)
      issues.push({ field: 'typeScale', message: "this site's theme has none of the text styles a type scale sets" });
    else if (scale.unscalable.length)
      issues.push({
        field: 'typeScale',
        message: `${names} ${scale.unscalable.length === 1 ? 'has' : 'have'} a font or letter case that cannot be kept; the user can fix ${scale.unscalable.length === 1 ? 'it' : 'them'} in Site styles`
      });
    else ops.push(...scale.ops);
  }
  // After every light color the call sets, so a dark palette made now (the first time, or remade) is made from them.
  if (nextMode !== mode || args.regenerateDarkPalette || args.lightPaletteFromDark)
    ops.push({
      type: 'token.setColorScheme',
      mode: nextMode,
      ...(args.regenerateDarkPalette ? { regenerate: true } : {}),
      ...(args.lightPaletteFromDark ? { lightFromDark: true } : {})
    });
  // The site's motion style, the one Site styles sets (#3499): what the call leaves out stays as the site shows it (its
  // own style, else its theme's default, after any theme switch above), so a speed alone keeps the entrance and the page
  // transition, and a new style without one changes no section's entrance. Asking for what the theme already gives
  // makes it the site's own, which a later theme switch keeps.
  if (args.motionEntrance !== undefined || args.motionSpeed !== undefined || args.pageTransition !== undefined) {
    const own = siteMotion(state.tokens);
    const shown = effectiveMotion(state);
    if (args.motionEntrance === '') {
      for (const field of ['motionSpeed', 'pageTransition'] as const)
        if (args[field] !== undefined)
          issues.push({ field, message: 'leave it out when motionEntrance is "", which removes the site\'s own motion style' });
      if (args.motionSpeed === undefined && args.pageTransition === undefined && state.tokens.motion !== undefined)
        ops.push({ type: 'token.setMotion', motion: null });
    } else {
      const pageTransition = args.pageTransition ?? shown?.pageTransition ?? 'none';
      const next: SiteMotion = {
        entrance: (args.motionEntrance as SiteMotion['entrance'] | undefined) ?? shown?.entrance ?? 'none',
        speed: args.motionSpeed ?? shown?.speed ?? 'standard',
        ...(pageTransition === 'none' ? {} : { pageTransition })
      };
      // Against the site's own style, so an entrance or speed the theme already gives becomes the site's. A page
      // transition alone asks only for that: the one the site already shows (its theme's style, else no entrance at the
      // standard speed and pages that change at once) is no change.
      const asksStyle = args.motionEntrance !== undefined || args.motionSpeed !== undefined;
      const was = own ?? (asksStyle && shown ? undefined : (shown ?? { entrance: 'none', speed: 'standard' }));
      if (next.entrance !== was?.entrance || next.speed !== was?.speed || next.pageTransition !== was?.pageTransition)
        ops.push({ type: 'token.setMotion', motion: next });
    }
  }
  // A dark palette turned on again brings back the colors it had (src/pipeline/apply.ts tokenSetColorScheme).
  const darkKept = state.tokens.darkOverrides;
  if (
    mode === 'single' &&
    nextMode !== 'single' &&
    !args.regenerateDarkPalette &&
    !args.lightPaletteFromDark &&
    !state.tokens.darkPending &&
    darkKept &&
    typeof darkKept === 'object' &&
    Object.keys(darkKept).length
  )
    warnings.push(
      "The dark palette came back with its own colors from when it was last on; any it takes from the light palette show today's. regenerateDarkPalette: true makes them all again from the light ones."
    );

  const contactLink = (field: 'contactEmail' | 'contactPhone', value: string | undefined, type: 'email' | 'tel'): LinkValue | null => {
    if (value === undefined) return null;
    if (type === 'tel' && /[a-z]/i.test(value)) {
      issues.push({ field, message: 'use digits only, without an extension' });
      return null;
    }
    const target = type === 'tel' ? dialString(value) : value.trim();
    try {
      return normalizeLink({ type, target }, state, field);
    } catch (e) {
      issues.push({ field, message: (e as Error).message.replace(`${field}: `, '') });
      return null;
    }
  };
  const email = contactLink('contactEmail', args.contactEmail, 'email');
  const phone = contactLink('contactPhone', args.contactPhone, 'tel');
  // The site's own email and telephone (Site details' publisher, #1368): every section, link and footer row that shows
  // the old one, or the sample, shows the new one; a value of the author's own stays.
  const identity: { email?: string; telephone?: string } = {};
  const stored = (state.site.identity ?? {}) as { email?: unknown; telephone?: unknown };
  const places = detailPlaces(state);
  for (const [field, link, value, key, check] of [
    ['contactEmail', email, args.contactEmail, 'email', checkEmail],
    ['contactPhone', phone, args.contactPhone, 'telephone', checkTelephone]
  ] as const) {
    if (!link || value === undefined) continue;
    const c = check(value);
    if (!c.ok) issues.push({ field, message: c.message });
    // The site's value sent again still replaces a sample left somewhere (a section pasted in).
    else if (c.value !== stored[key] || places.some((p) => p.detail === key && p.shows === 'sample')) identity[key] = c.value;
  }
  // How the site is found and shared, set with the brand so a rebrand ships complete.
  // A value the site already has is left out, so a call that changes nothing says so.
  const seo: {
    baseUrl?: string;
    language?: string;
    socialImage?: string | null;
    favicon?: string | null;
    direction?: 'auto' | 'ltr' | 'rtl';
    headerMenuOrder?: 'own' | 'follow';
    languageSelector?: boolean;
    visitorText?: { language: string; text: Record<string, string> };
  } = {};
  if (args.baseUrl !== undefined) {
    // Checked first and compared as the site keeps it, so a spelling of the same address changes nothing, and an
    // address that cannot be used is refused even when the site already has it.
    const url = checkSiteUrl(args.baseUrl);
    if (!url.ok) issues.push({ field: 'baseUrl', message: url.message });
    else if (url.url !== (state.site.baseUrl ?? '')) seo.baseUrl = url.url;
  }
  if (args.language !== undefined) {
    if (!isLanguageCode(args.language.trim())) issues.push({ field: 'language', message: 'use a language code such as "fr" or "en-GB"' });
    else if (args.language.trim() !== state.site.language) seo.language = args.language.trim();
  }
  if (args.socialImage !== undefined) {
    const id = args.socialImage.trim();
    if (id && !(Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image'))
      issues.push({
        field: 'socialImage',
        message: `no library image has the assetId "${id}". Use an assetId search_assets returns, or "" to remove it`
      });
    else if ((id || null) !== (state.site.socialImage || null)) seo.socialImage = id || null;
  }
  if (args.favicon !== undefined) {
    const id = args.favicon.trim();
    if (id && !(Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image'))
      issues.push({
        field: 'favicon',
        message: `no library image has the assetId "${id}". Use an assetId search_assets returns, or "" to remove it`
      });
    else if ((id || null) !== (state.site.favicon || null)) seo.favicon = id || null;
  }
  // The site keeps only what differs from the default: "auto" and "own" are what an absent value means.
  if (args.direction !== undefined && args.direction !== (state.site.direction ?? 'auto')) seo.direction = args.direction;
  if (args.headerMenuOrder !== undefined && args.headerMenuOrder !== (state.site.headerMenuOrder ?? 'own'))
    seo.headerMenuOrder = args.headerMenuOrder;
  if (args.languageSelector !== undefined && args.languageSelector !== (state.site.languageSelector === true))
    seo.languageSelector = args.languageSelector;
  // The not-found page's wording is the site language's visitor text (shared/visitor-text.ts): the language this call
  // leaves the site in, compared as the site reads it, so wording it already shows (or "" where it has none) changes nothing.
  const wordingLanguage = seo.language ?? siteLanguage(state.site);
  const ownWording = ownVisitorTextFor(state.site, wordingLanguage);
  const notFound: Record<string, string> = {};
  for (const key of NOT_FOUND_TEXT_KEYS) {
    const value = args[key];
    if (value !== undefined && ownVisitorText(value, key) !== (ownWording[key] ?? '')) notFound[key] = value;
  }
  if (Object.keys(notFound).length) seo.visitorText = { language: wordingLanguage, text: notFound };
  if (issues.length) return fieldError(issues, 'Nothing was applied. Send the call again with these fields fixed.');

  // A line asked for goes in every footer that holds one. With a rename, the line is cleared first (an empty line names
  // no site, so the rename never grows a line about to be replaced) and set after it, so it wins as it was asked for.
  const footers = state.site.shell.footer.rootIds
    .map((id) => state.site.shell.footer.nodes[id])
    .filter(
      (n): n is InstanceNode => n?.kind === 'instance' && state.components[n.definitionId]?.properties[COPYRIGHT_PROP]?.type === 'string'
    );
  const copyright = (value: string): EditOperation[] =>
    footers
      .filter((n) => args.siteName !== undefined || n.props[COPYRIGHT_PROP] !== value)
      .map((n) => ({ type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: n.id, prop: COPYRIGHT_PROP, value }));
  if (args.copyright !== undefined && args.siteName !== undefined) ops.push(...copyright(''));
  const details = Object.keys(identity).length ? { identity } : {};
  // The tagline asked for goes in every footer that holds one (#1882). One that follows the description (shared/site-name.ts)
  // takes it before the description changes, so the description is never carried into a tagline about to be replaced,
  // nor refused for one too short to hold it: an empty tagline first while the words asked for are the old description
  // (an empty one follows nothing), or the words themselves. Each is set again after, so it wins as it was asked for.
  const taglines = args.tagline !== undefined ? taglinePlacements(state) : [];
  const describes = args.description !== undefined && args.description !== state.site.description;
  const following = describes ? taglines.filter((p) => followsSiteDescription(state, p.node, TAGLINE_PROP) === true) : [];
  const sameWords = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  const setTagline = (node: InstanceNode, value: string): EditOperation => ({
    type: 'instance.setProp',
    owner: { kind: 'shell', id: 'footer' },
    nodeId: node.id,
    prop: TAGLINE_PROP,
    value
  });
  for (const p of following) {
    const required =
      p.def.properties[TAGLINE_PROP].type === 'string' && !!(p.def.properties[TAGLINE_PROP] as { required?: boolean }).required;
    if (!sameWords(args.tagline!, state.site.description)) ops.push(setTagline(p.node, args.tagline!));
    else if (!required) ops.push(setTagline(p.node, ''));
  }
  if (
    args.siteName !== undefined ||
    args.description !== undefined ||
    (args.tagline !== undefined && !state.site.description) ||
    Object.keys(seo).length ||
    details.identity
  ) {
    const description = args.description ?? (!state.site.description ? args.tagline : undefined);
    ops.push({
      type: 'site.update',
      ...(args.siteName !== undefined ? { name: args.siteName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...seo,
      ...details
    });
  }
  if (args.copyright !== undefined) ops.push(...copyright(args.copyright));

  // The rename itself carries the name into the header and footer that showed the old one (shared/site-name.ts);
  // a label of the author's own stays, and the reply says where, so the model can mention it.
  const footer = shellInstance(state, 'footer');
  if (args.siteName !== undefined && siteNameText(args.siteName) !== state.site.name) {
    for (const p of brandPlacements(state))
      if (followsSiteName(state, p.node, BRAND_PROP) === false)
        warnings.push(
          `The ${p.part} keeps its own name, “${brandLabel(p)}”, so it still shows that. Set its siteName with instance.setProp if it should change too.`
        );
  }
  // A detail cleared before stays on the pages, which its new value leaves alone until they are asked to take it (#6841).
  const cleared = clearedDetailNotes(state);
  for (const [key, given] of [
    ['email', args.contactEmail],
    ['telephone', args.contactPhone]
  ] as const) {
    const places = given !== undefined && cleared[key]?.places.map((p) => p.words);
    if (places)
      warnings.push(
        `The ${key} cleared from the site's details before is still on ${[...new Set(places)].join(' and ')}. Send site.update with reconnectDetails ["${key}"] if they should show the new one.`
      );
  }
  // Compared with what each footer shows (its own words, or its design's): writing the words it already shows would
  // release the mark that keeps an author's tagline through description changes (InstanceNode.keepsText).
  for (const p of taglines) {
    const shown = Object.hasOwn(p.node.props, TAGLINE_PROP) ? p.node.props[TAGLINE_PROP] : p.def.properties[TAGLINE_PROP].default;
    if (following.includes(p) || shown !== args.tagline) ops.push(setTagline(p.node, args.tagline!));
  }
  // A footer tagline of another kind (rich text) follows nothing: it takes the words as before.
  const otherTagline =
    footer &&
    !taglines.some((p) => p.node === footer) &&
    Object.hasOwn(state.components[footer.definitionId]?.properties ?? {}, TAGLINE_PROP);
  if (args.tagline !== undefined && otherTagline && footer.props[TAGLINE_PROP] !== args.tagline) ops.push(setTagline(footer, args.tagline));
  if (footer) {
    const schema = state.components[footer.definitionId]?.properties.contact;
    if (schema?.type === 'list') {
      // The rows the footer shows: its own, or its design's while it keeps none.
      const own = footer.props.contact;
      const list = (Array.isArray(own) ? own : own === undefined && Array.isArray(schema.default) ? schema.default : []) as ListItem[];
      let room = schema.max === undefined ? Infinity : schema.max - list.length;
      // The rows whose link opens the site's email or number, or the sample, follow the site's new one (a deliberate
      // label such as "Call reception" keeps its words, and only the destination behind it changes).
      const owner = { kind: 'shell' as const, id: 'footer' };
      const left = clearedPlaces(state).filter((p) => p.node === footer && p.kind === 'link');
      const following = detailPlaces(state, { owner, node: footer }).filter((p) => p.prop === 'contact' && p.kind === 'link' && !p.kept);
      for (const [link, label, detail] of [
        [email, args.contactEmail, 'email'],
        [phone, args.contactPhone, 'telephone']
      ] as const) {
        if (!link) continue;
        if (list.some((i) => (i.link as LinkValue | undefined)?.type === link.type)) {
          if (!following.some((p) => p.detail === detail) && !left.some((p) => p.detail === detail))
            warnings.push(
              `The footer's ${detail === 'email' ? 'email link opens an address' : 'telephone link dials a number'} of the author's own, so it still does. Change its contact row with instance.setProp if it should open ${label!.trim()} too.`
            );
        } else if (room-- > 0)
          ops.push({ type: 'instance.listInsert', owner, nodeId: footer.id, prop: 'contact', item: { label: label!.trim(), link } });
        else warnings.push(`The footer's contact list is full, so ${label} was not added.`);
      }
    }
  }

  if (!ops.length && !fromLibrary.length)
    return {
      ok: true,
      content: {
        ok: true,
        revision: host.revision(),
        ...(fontStack ? { fontStack } : { note: 'The brand already matches.' }),
        ...(warnings.length ? { warnings } : {})
      }
    };
  // The fonts a call chooses land before its batch is applied, so the batch is checked first, as the session will apply
  // it (#5569): each of their styles set where it is to the fallback its stack ends in, which is a literal stack as the
  // font's own will be. A call the project would refuse (a site name of spaces) then adds no font.
  if (fromLibrary.length && ops.length) {
    const draft = [...ops];
    for (const { at, fallback } of fromLibrary)
      if (at !== undefined) draft[at] = { ...(ops[at] as Extract<EditOperation, { type: 'token.set' }>), value: fallback };
    try {
      applyOperations(host.state(), draft, { codeNames: themeCodeReader() });
    } catch (e) {
      return toolError('VALIDATION_FAILED', `${(e as Error).message} Nothing in this call was applied, and no font was added.`, {
        revision: host.revision()
      });
    }
  }
  // Only now the call checks out, its library families are added (#2284), one change of the run's each, before the
  // tokens name them: by the name and stack the project gives each, which may be the author's for matching files.
  let expected = startRevision;
  const added: EditOperation[] = [];
  const stacks = new Map<string, string>();
  const landed: string[] = [];
  for (const { at, ref, name } of fromLibrary) {
    const key = `${ref.source}:${ref.id}`;
    let stack = stacks.get(key);
    if (stack === undefined) {
      const r = await host.addLibraryFont!(ref);
      if (!r.ok) {
        const before = landed.length ? ` The fonts added before it (${landed.join(', ')}) stay in the project.` : '';
        const from = ref.source === 'fontsource' ? 'downloaded from Fontsource' : 'added from the font library';
        return leaving(
          {
            ok: false,
            content: {
              revision: r.revision,
              error: {
                ...r.error,
                message: `${name} could not be ${from}, so nothing else in this call was applied: ${r.error.message}${before}`
              }
            }
          },
          added
        );
      }
      added.push(...r.ops);
      if (r.ops.length) landed.push(r.family);
      expected = r.revision;
      // What a static family arrived without (#5568), as the font picker says it.
      if (r.note && r.ops.length) warnings.push(r.note);
      stacks.set(key, (stack = r.stack));
    }
    if (at === undefined) fontStack = stack;
    else {
      const op = ops[at] as Extract<EditOperation, { type: 'token.set' }>;
      ops[at] = { ...op, value: stack };
    }
  }
  // A local family is an asset edit in its own right. Never issue a dummy change to a site token.
  const res = ops.length
    ? await host.apply(ops, expected, 'Update site brand', callId)
    : { ok: true as const, revision: expected, results: [] };
  if (!res.ok)
    return leaving(
      applyFailure(res, landed.length ? `The fonts added from the font library (${landed.join(', ')}) stay in the project.` : undefined),
      added
    );
  return {
    ok: true,
    mutated: !!(added.length || ops.length),
    ops: [...added, ...ops],
    results: [...added.map(() => ({})), ...(res.results ?? [])],
    content: {
      ok: true,
      revision: res.revision,
      changed: ops.length,
      ...(fontStack ? { fontStack } : {}),
      ...(landed.length ? { fontsAdded: landed } : {}),
      ...(warnings.length ? { warnings } : {})
    }
  };
}
