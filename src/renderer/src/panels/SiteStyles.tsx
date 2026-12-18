import {
  memo,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { useDocumentSnapshot } from '../lib/document-snapshot';
import { Check, ChevronLeft, ChevronRight, CircleAlert, Ellipsis, Eye, Globe, Link2, Plus, RotateCcw, TriangleAlert } from 'lucide-react';
import type { FontDisplay, GraphNode, ProjectState, TextStyleValue, TokenDef } from '@shared/types';
import { ELEMENT_DEFAULT_TAGS, type ElementDefaultTag } from '@shared/types';
import type { PackRefusal } from '@shared/api';
import { fluidZoomIssuesFor } from '@shared/fluid-zoom';
import { FluidZoomNotes } from './FluidZoomNotes';
import { followToken, followedText, inheritsFont, linkOf, textMetrics, tokenVar } from '@shared/styles';
import { buttonOnlyIds, buttonStyleIds, hasButtonStyles, tokenFollowers } from '@shared/button-styles';
import { effectiveTokens } from '@engine/effective-tokens';
import { colorSchemeMode, hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { strongShade, huesDiffer } from '@shared/palette';
import { parseColor, toHex6 } from '@shared/color';
import { resolveCssColor } from '../lib/color';
import { ColorSchemeControls } from './ColorSchemeControls';
import { ThemeCompare } from './Deferred';
import type { ThemeChange } from './health/ThemeReleaseCompare';
import './health/ThemeReleaseCompare.css';
import { PaletteHarmony, type PaletteScope } from './PaletteHarmony';
import { getTheme, listThemes, recordsRelease, themePinProblem, type ThemePack, siteTheme } from '@catalogue/index';
import { comparePackVersions, PACK_VERSION_RE } from '@catalogue/pack';
import { usePackPreview } from '../components/PackPreview';
import { catalogueVariation, defaultKitCovers, installedVariation, KitCoverCard, KitCoverDialog } from '../components/KitCoverPreview';
import { variationColors, variationHeadingStack, variationSwatches, type StyleColors } from '@catalogue/site-look';
import { recordedVariation } from '@shared/style-variation';
import type { SavedColorScheme, SchemeColors } from '@shared/style-preset';
import { applyColorScheme, colorSchemeMatches, type ColorSchemeLook } from '@engine/own-color-scheme';
import { SchemeDialog, useColorSchemes, type SchemeAction } from './OwnSchemes';
import { requestRedesign } from '../lib/redesign';
import { useProjectThemes } from '../lib/project-themes';
import type { ProjectThemeChoice } from '@catalogue/theme-choices';
import { downloadBlockedText, installCatalogueChoice, type CatalogueInstallRun, type CatalogueProjectApi } from '../lib/catalogue-project';
import { switchVerdict, themePickerOptions, type SwitchVerdict, type ThemePickerOption } from '../lib/theme-picker';
import { catalogueKitCovers, withFirstScreens } from '@catalogue/kit-covers';
import { installedReleaseOffers, type ThemeInstallProgress } from '@catalogue/theme-catalogue';
import { useCataloguePreviews, withPreviews } from '../lib/catalogue-previews';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import { installedFonts } from '@catalogue/fonts';
import { DEFAULT_FONT_DISPLAY, FONT_DISPLAY_CHOICES, fontDisplayKey, isFontDisplay, projectFontFamilies } from '@shared/fonts';
import {
  activePairing,
  activeTypeScale,
  availablePairings,
  FLUID_MAX_WIDTH,
  FLUID_MIN_WIDTH,
  fluidSize,
  pairingOps,
  scaleRoles,
  sizeAtWidth,
  typeScale,
  typeScaleOps,
  TYPE_SCALE_CHOICES,
  type TypeScaleChoice,
  type TypeScaleRole
} from '@shared/type-scale';
import type { TokenUsePlaces } from '@engine/tokens';
import { PresetLibrary } from './StylePresets';
import { useProjectAnswer } from '../lib/project-worker/use-project-answer';
import { textStyleReachText } from '../lib/project-worker/queries/text-style-reach';
import { tokenUsage, tokenUsageQuery } from '../lib/project-worker/queries/token-uses';
import {
  api,
  applyOps,
  claimRefusals,
  commitOps,
  dismissToast,
  getState,
  saveInLane,
  setState,
  shownAt,
  toast,
  undoAction,
  undoAvailable,
  useStore
} from '../store';
import { afterEditsSettle } from '../lib/pending';
import { styleName } from '../lib/edit-label';
import { settleEdits } from '../lib/leave';
import { ColorPick, OPEN_PICK_EVENT, opacityWords } from '../components/ColorPick';
import { ColorTextInput } from '../components/ColorTextInput';
import { OPEN_SECTION_EVENT } from '../lib/open-section';
import { markLocated } from '../lib/field-reveal';
import { Disclosure, DisclosureMark, DraftInput, Facts, Field, InfoTip, Segmented, Spinner, openSection, useMenu } from '../components/ui';
import { onEditorEscape, Tooltip } from '../components/Tooltip';
import { isRemoteShell } from '../lib/remote-session';
import { projectDisplayName } from '@shared/project-name';
import { SHOW_COLORS_EVENT, type ShowColors } from '../lib/open-destination';
import { measuringScheme } from '@shared/measuring-frame';
import { useDeviceDark } from '../lib/appearance';
import { RevealPanel, usePanelHidden, useShownValue } from '../lib/hideable';
import { OwnStyleList } from './OwnStyleList';
import { CustomTokens } from './CustomTokens';
import { PersonalStyles } from './PersonalStyles';
import { FontSelect, familyName } from './FontSelect';
import { FontFallbacks } from './FontFallbacks';
import { FontLoading } from './FontLoading';
import { FontSettingsField } from './FontSettingsControl';
import { describeSettings } from '@shared/font-features';
import { SiteMotionControls, describe as describeMotion, resetSiteMotion } from './SiteMotion';
import { siteMotion } from '@shared/motion';
import { themeMotion } from '@catalogue/motion';
import { usePreviewStack } from '../lib/editor-fonts';
import {
  BrandContrast,
  ContrastDetail,
  ContrastFix,
  ContrastFlags,
  buildContrastModel,
  contrastOwners,
  hasContrastDetail,
  shadeFor,
  summaryLead,
  useContrastStatus
} from './ContrastNotes';
import {
  compositeOver,
  contrastBetween,
  evaluatePairs,
  READABLE_TEXT_COLORS,
  TEXT_CONTRAST,
  type ContrastPair,
  type ForegroundSuggestion
} from '@shared/contrast';
import { ELEMENT_DEFAULT_LABELS, elementContrastPairs, elementOfPair } from '@shared/element-defaults';
import { SiteElementsControls, type ElementLook, type ElementSampleKit } from './SiteElements';
import './SiteStyles.css';
import {
  chooseTokens,
  endTypedPreviews,
  pointTokens,
  previewTokens,
  sendTokens,
  showTyped,
  tokenLane,
  tokenPreviewId,
  tokenPreviewRules
} from '../lib/token-preview';
import { pageOutline } from '@shared/outline';
import { VariationPointer, type VariationContext } from '../lib/variation-preview';
import type { Op } from '@shared/ops';
import { GRID_COLUMNS, GRID_COLUMNS_RANGE, GRID_GUTTER, gridColumnsError, gridColumnsValue } from '@shared/site-grid';

/**
 * What the Foundation theme uses each colour for, checked against its base CSS and component styles, so an
 * owner can predict what a change affects. Short enough to sit on one line under the colour's name.
 */
const FOUNDATION_USES: Record<string, string> = {
  'color.background': 'Page background',
  'color.surface': 'Plans and contact boxes',
  'color.surface-alt': 'Alternate sections',
  'color.text': 'Headings and body text',
  'color.muted': '',
  'color.brand': 'Buttons, links, highlights',
  'color.brand-strong': 'Buttons on hover',
  'color.on-brand': 'Text on buttons',
  'color.accent': 'Decorative highlights',
  'color.inverse': '',
  'color.on-inverse': '',
  'color.border': 'Dividers',
  // The label says it ("Keyboard focus outline", "Text on dark sections"): no second line.
  'color.focus': '',
  'color.error': 'Messages under form fields',
  'color.error-on-inverse': '',
  'color.button-secondary': 'Text of outlined buttons',
  'color.button-secondary-edge': 'Outline of outlined buttons'
};

/** What Foundation's layout values that are not self-explanatory do, so an owner can predict the effect. */
const FOUNDATION_LAYOUT_USES: Record<string, string> = {
  'space.section': 'Space above and below each section',
  'container.reading': 'Longest line of text',
  'container.content': 'Widest the page content gets',
  'container.gutter': 'Space between the content and the window edge'
};

/**
 * The site grid's styles (#4899), shown together in Layout's Grid group whatever groups the theme files them in, and
 * what each does: every theme's mean the same.
 */
const GRID_USES: Record<string, string> = {
  [GRID_COLUMNS]: 'Columns sections line up on at desktop widths, fewer on tablets and phones',
  [GRID_GUTTER]: 'Space between the columns'
};
const isGridStyle = (id: string) => Object.hasOwn(GRID_USES, id);
/** A column count as said in a reset or the review: "12 columns". */
const columnsText = (v: unknown) => `${String(v ?? '')} ${String(v) === '1' ? 'column' : 'columns'}`;

/** A text style's font when it takes the font of the text around it (`inherit`), as said beside its size and in a reset. */
const INHERITED_FONT = "the surrounding text's font";
/** The same, as a choice in its font list. */
const INHERITED_FONT_OPTION = "Surrounding text's font";

const NO_PAIRS: readonly ContrastPair[] = [];

/** Colour roles grouped by purpose, brand first: it is the one most owners change. Unknown ids go last. */
const COLOR_GROUPS: Array<{ label: string; ids: string[] }> = [
  { label: 'Brand', ids: ['color.brand', 'color.brand-strong', 'color.on-brand', 'color.accent'] },
  { label: 'Page', ids: ['color.background', 'color.surface', 'color.surface-alt', 'color.text', 'color.muted', 'color.border'] },
  { label: 'Dark sections', ids: ['color.inverse', 'color.on-inverse'] },
  {
    label: 'Buttons, forms and focus',
    ids: ['color.button-secondary', 'color.button-secondary-edge', 'color.error', 'color.error-on-inverse', 'color.focus']
  }
];

/** Where a colour's picker in Colors is opened at: its value, its link, its fix, its contrast details. */
const PICK_AT = {
  value: '.color-pop-hex',
  link: '.ss-pick-link select',
  // Its fix's button, or the advice itself when the fix is a way to move it rather than a button.
  fix: '.ss-contrast-fix button || .ss-pick-contrast',
  contrast: '.ss-contrast-block'
} as const;

/** Open a colour's picker in Colors, its row brought into view and focused first, with focus at `at` inside it. */
const openColor = (id: string, at: keyof typeof PICK_AT | null) =>
  openSection('tok-color', { focus: `[data-token-id="${CSS.escape(id)}"] [data-color-pick]`, pick: at ? PICK_AT[at] : '' });

/**
 * A line of the site's own words for the palette maker's examples: its description's first sentence, without the site's
 * name it often starts with (the example shows the name above it) or a leading article, so a short drawing starts on
 * what the business is.
 */
function siteLine(name: string, description: string | undefined): string {
  const first = description?.trim().split(/(?<=[.!?])\s/)[0] ?? '';
  // "Fieldwork Interiors is an independent interior design studio…" reads "Independent interior design studio…".
  const rest = (
    name && first.toLowerCase().startsWith(name.toLowerCase()) ? first.slice(name.length).replace(/^\s*(is|are)\s+/i, '') : first
  ).replace(/^(a|an|the)\s+/i, '');
  return rest ? rest[0].toUpperCase() + rest.slice(1) : 'A line of your page text.';
}

/**
 * The kinds of style, in the order the panel lists them, each opening a section of its own. Their ids are what the rest
 * of the editor opens them by (`openSection('tok-color', …)`).
 */
const SECTIONS = [
  { id: 'tok-basics', label: 'Basics' },
  { id: 'tok-color', label: 'Colors' },
  { id: 'tok-text', label: 'Text' },
  { id: 'tok-elements', label: 'Elements' },
  { id: 'tok-buttons', label: 'Buttons' },
  { id: 'tok-layout', label: 'Layout' },
  { id: 'tok-motion', label: 'Motion' },
  { id: 'tok-custom', label: 'Yours' }
];
/** The sections for a theme: Buttons only when it declares a button style. */
const sectionsFor = (buttons: boolean) => (buttons ? SECTIONS : SECTIONS.filter((t) => t.id !== 'tok-buttons'));
/**
 * The ids each section's parts are named from: its row in the list (`site-styles-row-tok-color`), the section
 * (`site-styles-section-tok-color`), its back button, its heading and its scrolling pane (`site-styles-panel-tok-color`).
 */
const SECTION_ID = 'site-styles';
/** The section last open, none while the list shows, so the panel opens where the owner left it. */
const SECTION_KEY = 'site-styles:section';
const readSection = (): string | null => {
  try {
    return localStorage.getItem(SECTION_KEY) || null;
  } catch {
    return null;
  }
};
const keepSection = (id: string | null) => {
  try {
    if (id) localStorage.setItem(SECTION_KEY, id);
    else localStorage.removeItem(SECTION_KEY);
  } catch {
    // Not kept: the panel opens on the list next time.
  }
};
/** The back button of the section `el` is in: where focus goes when the control it was on has gone. */
const backOf = (el: Element | null) => el?.closest('.ss-section')?.querySelector<HTMLElement>('.ss-back') ?? null;

/**
 * Says a change out loud in the panel's status region (WCAG 2.2 SC 4.1.3): a reset happens away from where focus
 * lands afterwards, so without this a screen reader user hears nothing.
 */
const SayContext = createContext<(text: string) => void>(() => {});

const LAYOUT_GROUPS = [
  { group: 'space', label: 'Spacing' },
  { group: 'container', label: 'Page widths' },
  { group: 'radius', label: 'Corners' },
  { group: 'shadow', label: 'Shadows' },
  { group: 'border', label: 'Borders' }
] as const;

const WEIGHTS: Array<[number, string]> = [
  [100, 'Thin'],
  [200, 'Extra light'],
  [300, 'Light'],
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'Semibold'],
  [700, 'Bold'],
  [800, 'Extra bold'],
  [900, 'Black']
];
/** Spacing and widths are drawn on a square-root scale within their group, so small steps stay apart. */
const barWidth = (size: number, max: number) => Math.round(10 + 30 * Math.sqrt(Math.max(0, size) / (max || 1)));

const TEXT_METRICS = ['family', 'size', 'weight', 'lineHeight', 'tracking', 'transform', 'features', 'variations'] as const;
type TextMetric = (typeof TEXT_METRICS)[number];
const METRIC_NAMES: Record<TextMetric, string> = {
  family: 'font',
  size: 'size',
  weight: 'weight',
  lineHeight: 'line height',
  tracking: 'letter spacing',
  transform: 'case',
  features: 'OpenType features',
  variations: 'variable axes'
};
const CASES: Array<[string, string]> = [
  ['none', 'As typed'],
  ['uppercase', 'UPPERCASE'],
  ['lowercase', 'lowercase'],
  ['capitalize', 'Capitalize Each Word'],
  // As the text it sits in has it, as Foundation's Heading 4 does.
  ['inherit', "Surrounding text's case"]
];
/** A text style's metric with the engine's defaults filled in, so "no case" and "none" compare equal. */
const metricOf = (v: TextStyleValue | undefined, k: TextMetric) => v?.[k] ?? (k === 'transform' ? 'none' : undefined);

/**
 * The widths Exact sizes shows each text style at: the smallest phone and the desktop a fluid size grows between, so its
 * numbers are each scale's range ends, as the choices say them.
 */
const SPECIMEN_WIDTHS = [
  { label: 'Phone', width: FLUID_MIN_WIDTH },
  { label: 'Desktop', width: FLUID_MAX_WIDTH }
] as const;
/** A size drawn small enough for the dock and in the same order as the real ones: body text reads at 13px, the biggest display near 36px. */
const specimenPx = (px: number) => Math.round(13 * Math.pow(Math.max(px, 1) / 16, 0.55) * 2) / 2;

/**
 * How much smaller the type sample draws its lines than the site does: the same for every scale and both widths, so a
 * scale pointed at grows or shrinks against the one in use, and body text stays readable. The sample is an excerpt, a
 * line of each style; how the words wrap is the canvas's to show.
 */
const SAMPLE_REDUCTION = 0.625;
/** The sample's room above and below its lines, in the dock's pixels. */
const SAMPLE_PAD = 6;
/** Each choice's title, drawn smaller by one rule at every width, so a bigger heading is always drawn bigger. */
const rowTitlePx = (px: number) => Math.round((7 + px * 0.27) * 2) / 2;
/** A line height as a multiplier, whichever way it is written ('1.06', 1.2). */
const leading = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 && n < 4 ? n : 1.2;
};

/** What the type sample reads, from the page shown: its title, its first subheading and its first paragraph. */
type PageCopy = { title: string; sub: string | null; body: string };
const copyCache = new WeakMap<ProjectState, Map<string, PageCopy>>();
const PLACEHOLDER_SUB = 'A subheading, between the title and its text';
const PLACEHOLDER_BODY = 'Body text sits under the headings, at the size most of a page is read in. This is how a few lines of it look.';
function pageCopy(state: ProjectState, pageId: string | null): PageCopy {
  const id = pageId && Object.hasOwn(state.pages, pageId) ? pageId : state.site.homePageId;
  let byPage = copyCache.get(state);
  if (!byPage) copyCache.set(state, (byPage = new Map()));
  const kept = byPage.get(id);
  if (kept) return kept;
  const page = state.pages[id];
  let title = '';
  let sub: string | null = null;
  try {
    const heads = page
      ? pageOutline(state, id)
          .rows.map((r) => r.heading)
          .filter((h) => h.text.trim())
      : [];
    const first = heads.find((h) => h.level === 1) ?? heads[0];
    title = first?.text.trim() ?? '';
    sub = heads.find((h) => h !== first && h.level >= 2 && heads.indexOf(h) > heads.indexOf(first!))?.text.trim() ?? null;
  } catch {
    // A page the outline cannot read still has its title.
  }
  // The first paragraph of the page's own text, in order, then what it says of itself, then the site's description.
  let para = '';
  if (page) {
    const nodes = page.nodes as Record<string, GraphNode>;
    const walk = (ids: string[]): boolean =>
      ids.some((nid) => {
        const n = nodes[nid];
        if (!n) return false;
        if (n.kind === 'text' && n.tag === 'p' && typeof n.text === 'string' && n.text.trim().length > 40) return !!(para = n.text.trim());
        // A section's own words: the first of its text properties that reads as a sentence (a hero's introduction, say).
        if (n.kind === 'instance') {
          const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
          const said = Object.entries(def?.properties ?? {}).find(([k, spec]) => {
            const v = Object.hasOwn(n.props, k) ? n.props[k] : spec.default;
            if (spec.type !== 'string' || typeof v !== 'string') return false;
            const t = v.trim();
            return t.length > 40 && /\s/.test(t) && /[.!?…]$/.test(t) && !/^(https?:|\/|#)/.test(t);
          });
          if (said) return !!(para = String(Object.hasOwn(n.props, said[0]) ? n.props[said[0]] : said[1].default).trim());
          if (n.slots && walk(Object.values(n.slots).flat())) return true;
        }
        return 'children' in n && Array.isArray(n.children) ? walk(n.children as string[]) : false;
      });
    walk(page.rootIds);
  }
  // A section's property that only repeats a heading is not its text.
  if (para && (para === title || para === sub)) para = '';
  const copy: PageCopy = {
    title: title || page?.title || state.site.name,
    sub: sub || PLACEHOLDER_SUB,
    body: para || page?.seo?.description?.trim() || state.site.description?.trim() || PLACEHOLDER_BODY
  };
  byPage.set(id, copy);
  return copy;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const refOf = (v: unknown) => (v && typeof v === 'object' && 'token' in (v as object) ? String((v as { token: string }).token) : null);

function resolveColor(tokens: TokenDef[], v: unknown): string {
  const ref = refOf(v);
  const end = ref ? followToken(tokens, ref) : v;
  return typeof end === 'string' ? end : '';
}

const resolvedText = followedText;

/**
 * A colour that follows the text around it (`currentColor`, or a shade of it), as a theme's secondary button has until
 * the site gives it one: it has no colour of its own to show, pick from or link to, and is named in words.
 */
const followsText = (v: string) => /\bcurrentcolor\b/i.test(v);
/** The link choice that has a colour follow the text around it again. */
const TEXT_CHOICE = '@text';
const followsTextWords = (v: string, id?: string) =>
  id === 'color.button-secondary-edge'
    ? 'a shade of the button’s text'
    : /^currentcolor$/i.test(v.trim())
      ? 'the text around it'
      : 'a shade of the text around it';

const toPx = (v: string): number | null => {
  const m = /^(-?\d*\.?\d+)(rem|em|px)$/.exec(v.trim());
  return m ? Math.round(parseFloat(m[1]) * (m[2] === 'px' ? 1 : 16) * 10) / 10 : null;
};
/**
 * How many times the size of the text around it a text size in em is ("1.05em" is 1.05), or null for any other size.
 * A text style's size in em follows the text it sits in, so it has no pixel size of its own.
 */
const emOf = (v: string): number | null => {
  const m = /^(\d*\.?\d+)em$/i.exec(v.trim());
  return m ? parseFloat(m[1]) : null;
};
/** Whether a size has a term in em anywhere (`clamp(1em, …)`), whose pixels depend on the text it sits in. */
const hasEm = (v: string) => /\d(?:\.\d+)?em\b/i.test(v.replace(/rem\b/gi, ''));
/** clamp(min, preferred, max) as its two ends in pixels; null for anything else. */
const clampRange = (v: string): [number, number] | null => {
  const m = /^clamp\(\s*([^,]+),[^,]+,\s*([^)]+)\)$/.exec(v.trim());
  if (!m) return null;
  const a = toPx(m[1]);
  const b = toPx(m[2]);
  return a !== null && b !== null ? [Math.round(a), Math.round(b)] : null;
};
/**
 * A size as an owner reads it: "36–58px" for a size that scales with the window, "16px" for a fixed one, and for a
 * text style's size in em, "1.05× the surrounding text".
 */
const friendlySize = (v: string, text = false) => {
  const em = text ? emOf(v) : null;
  if (em !== null) return `${em}× the surrounding text`;
  if (text && hasEm(v)) return v;
  const r = clampRange(v);
  if (r) return `${r[0]}–${r[1]}px`;
  const p = toPx(v);
  return p !== null ? `${p}px` : v;
};
const weightName = (w: number) => WEIGHTS.find(([n]) => n === w)?.[1] ?? String(w);
/** A weight as said beside a size: a named one by its name, any other as "Weight 480", never a bare number. */
const weightWords = (w: number) => WEIGHTS.find(([n]) => n === w)?.[1] ?? `Weight ${w}`;
/** A size in pixels as the size fields show it: to one decimal, without a trailing zero. */
const pxText = (px: number) => `${Math.round(px * 10) / 10}px`;
/** Equal as data, whatever order the keys were written in. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return String(a ?? '') === String(b ?? '');
};

/** Pixels back in the unit the value was written in, so rem-based sizes stay rem-based. */
const unitOf = (v: string) => (/rem\s*$/.test(v.trim()) ? 'rem' : /em\s*$/.test(v.trim()) ? 'em' : 'px');
const fromPx = (n: number, unit: string) => (unit === 'px' ? `${n}px` : `${+(n / 16).toFixed(4)}${unit}`);
/** A typed number of pixels; negative only where the value can be (spacing). */
const parseNum = (s: string, negative = false) => {
  const n = Number(s.trim().replace(/px$/i, ''));
  return s.trim() !== '' && Number.isFinite(n) && (negative || n >= 0) ? n : null;
};
/** clamp(min, preferred, max) split into its three parts, or null. */
const clampParts = (v: string): [string, string, string] | null => {
  const m = /^clamp\(\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/.exec(v.trim());
  return m ? [m[1].trim(), m[2].trim(), m[3].trim()] : null;
};

/**
 * The site's column count (#4899): a whole number typed in, shown on the canvas as it is typed once it is one the site
 * can take, and saved as the field is left. Anything else is said under the field and not saved.
 */
function ColumnCountControl({
  value,
  name,
  onCommit,
  onLive
}: {
  value: string;
  name: string;
  onCommit: (v: string) => void;
  onLive: (v: string | null) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  return (
    <div className="ss-size">
      <span className="ss-num">
        <DraftInput
          className="input sm"
          value={value}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
          ariaLabel={`${name}, a whole number from ${GRID_COLUMNS_RANGE.min} to ${GRID_COLUMNS_RANGE.max}`}
          check={(s) => {
            const error = gridColumnsError(s, name);
            return error ? { message: error } : null;
          }}
          onProblem={(p) => setProblem(p?.message ?? null)}
          onCommit={(s) => {
            const count = gridColumnsValue(s);
            if (count === null) return false;
            onCommit(count);
          }}
          onLive={(s) => onLive(gridColumnsValue(s))}
          onRevert={() => onLive(null)}
        />
        <span className="ss-unit">columns</span>
      </span>
      {problem && (
        <div className="ss-size-note">
          <span className="ss-size-error" role="alert" id={errorId}>
            {problem}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * A length as an owner edits it: one pixel field for a fixed size; for a size that scales with the window,
 * its smallest and largest sizes, each edited on its own so the scaling in between is kept; and the CSS
 * itself one step away for anything else.
 */
function SizeControl({
  value,
  name,
  id,
  onCommit,
  onLive,
  cssToggle = true,
  negative = false,
  css = false,
  relativeEm = false,
  hint,
  tokens
}: {
  value: string;
  name: string;
  id?: string;
  onCommit: (v: string) => void;
  /** Each size typed that would be saved, as it is typed; null while the text is none, or once it is put back. */
  onLive?: (v: string | null) => void;
  cssToggle?: boolean;
  negative?: boolean;
  css?: boolean;
  /** A text size, where one in em follows the surrounding text: edited as the CSS it is, never as pixels. */
  relativeEm?: boolean;
  /** What the size does, under its field and before its Edit as CSS switch. */ hint?: string;
  /** The site's styles, so a size that reads other styles is checked for zoom as it renders. */
  tokens?: TokenDef[];
}) {
  const [ownCss, setAsCss] = useState(false);
  const [order, setOrder] = useState(false);
  // A whole group can be switched to CSS from its heading; a row can also be switched on its own.
  const asCss = ownCss || css;
  const uid = useId();
  // The size as typed, until it is saved or put back: the zoom check follows each keystroke.
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [value]);
  const outerLive = onLive;
  const trackLive = (v: string | null) => {
    setTyped(v);
    outerLive?.(v);
  };
  const zoom = tokens ? fluidZoomIssuesFor(tokens, typed ?? value) : [];
  const parts = clampParts(value);
  // A text size in em follows the text it sits in: edited as the CSS it is, never as pixels worked out from 16px.
  const relative = relativeEm && hasEm(value);
  const range = relative ? null : clampRange(value);
  const px = relative ? null : toPx(value);
  const simple = !asCss && (range || px !== null);
  // Typed text shows as it comes only once it is a size that would be saved; put back, it shows nothing.
  const revert = () => trackLive(null);
  /** A bound typed as the size it saves: null for no number, 'order' for a smallest above the largest. */
  const boundValue = (i: 0 | 2, s: string): string | null | 'order' => {
    const n = parseNum(s, negative);
    if (n === null || !parts || !range) return null;
    // The smallest size above the largest would stop the size growing at all.
    if ((i === 0 && n > range[1]) || (i === 2 && n < range[0])) return 'order';
    const next = [...parts];
    next[i] = fromPx(n, unitOf(parts[i]));
    return `clamp(${next.join(', ')})`;
  };
  /** A size typed in the pixel field as the size it saves, or null. */
  const pxValue = (s: string): string | null => {
    const n = parseNum(s, negative);
    if (n !== null) return fromPx(n, unitOf(value));
    /* A CSS length typed into the field (1.5rem, clamp(…)) is taken as written; the project refuses one it cannot use. */
    if (!s.trim() || (/^-?\d/.test(s.trim()) && !/[a-z(%]/i.test(s))) return null;
    return s.trim();
  };
  const bound = (i: 0 | 2, label: string, first: boolean) => {
    const fieldId = first ? (id ?? `${uid}-min`) : `${uid}-max`;
    return parts && range ? (
      <span className="ss-num">
        <label className="ss-num-label" htmlFor={fieldId}>
          {label}
        </label>
        <DraftInput
          id={fieldId}
          className="input sm"
          value={String(range[i === 0 ? 0 : 1])}
          ariaLabel={`${name}, ${label.toLowerCase()}, in pixels`}
          onCommit={(s) => {
            const v = boundValue(i, s);
            if (v === null) return false;
            // Say so and keep the value.
            if (v === 'order') {
              setOrder(true);
              return false;
            }
            setOrder(false);
            onCommit(v);
          }}
          onLive={(s: string) => {
            const v = boundValue(i, s);
            trackLive(v === 'order' ? null : v);
          }}
          onRevert={revert}
        />
        <span className="ss-unit">px</span>
      </span>
    ) : null;
  };
  return (
    <div className="ss-size">
      {simple && range ? (
        <div className="ss-size-pair">
          {bound(0, 'Smallest', true)}
          <span className="ss-size-to" aria-hidden="true">
            to
          </span>
          {bound(2, 'Largest', false)}
        </div>
      ) : simple ? (
        <span className="ss-num">
          <DraftInput
            id={id}
            className="input sm"
            value={String(px)}
            ariaLabel={`${name}, in pixels or any CSS length`}
            onCommit={(s) => {
              const v = pxValue(s);
              if (v === null) return false;
              onCommit(v);
            }}
            onLive={(s) => trackLive(pxValue(s))}
            onRevert={revert}
          />
          <span className="ss-unit">px</span>
        </span>
      ) : (
        <DraftInput
          id={id}
          className="input sm mono"
          value={value}
          ariaLabel={`${name} as CSS`}
          onCommit={(v) => (v.trim() ? onCommit(v.trim()) : false)}
          onLive={(v) => trackLive(v.trim() || null)}
          onRevert={revert}
        />
      )}
      {hint && <div className="field-hint">{hint}</div>}
      <FluidZoomNotes issues={zoom} />
      {(range || px !== null) && !css && (cssToggle || range || asCss) && (
        <div className="ss-size-note">
          {range &&
            !asCss &&
            (order ? (
              <span className="ss-size-error" role="alert">
                Smallest has to be no larger than Largest.
              </span>
            ) : (
              <span>Grows with the window between these sizes.</span>
            ))}
          {/* In Layout the switch is on each group's heading, once; a row has its own only where it stands alone. */}
          {(cssToggle || ownCss) && (
            <button className="link-btn ss-css-toggle" onClick={() => setAsCss(!asCss)}>
              {asCss ? 'Use simple fields' : 'Edit as CSS'}
              <span className="sr-only"> for {name}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A shadow: its live sample does the explaining; the CSS opens on request, with room to read all of it. */
function ShadowControl({
  value,
  name,
  onCommit,
  onLive,
  css = false
}: {
  value: string;
  name: string;
  onCommit: (v: string) => void;
  /** Each shadow typed, as it is typed; null while the text is none, or once it is put back. */
  onLive?: (v: string | null) => void;
  css?: boolean;
}) {
  // Switched from the group's heading, as every Layout group is: the sample explains it until then.
  if (!css) return null;
  return (
    <div className="ss-size">
      <DraftInput
        multiline
        rows={2}
        className="textarea mono ss-css-area"
        value={value}
        ariaLabel={`${name} as CSS`}
        onCommit={(v) => (v.trim() ? onCommit(v.replace(/\s+/g, ' ').trim()) : false)}
        onLive={onLive && ((v) => onLive(v.replace(/\s+/g, ' ').trim() || null))}
        onRevert={onLive && (() => onLive(null))}
      />
    </div>
  );
}

/** A border as width, line style and one of the site's colours; anything else stays editable as CSS. */
function BorderControl({
  value,
  name,
  colors,
  onCommit,
  onLive,
  asCss = false
}: {
  value: string;
  name: string;
  colors: TokenDef[];
  onCommit: (v: string) => void;
  /** Each border typed, as it is typed; null while the text is none, or once it is put back. */
  onLive?: (v: string | null) => void;
  asCss?: boolean;
}) {
  const revert = onLive && (() => onLive(null));
  // Switched from the group's heading, as every Layout group is.
  const m = /^(\d*\.?\d+)px\s+(solid|dashed|dotted|double)\s+var\((--so-[a-z0-9-]+)\)$/i.exec(value.trim());
  const color = m ? colors.find((c) => tokenVar(c.id) === m[3]) : undefined;
  const css = (
    <DraftInput
      className="input sm mono"
      value={value}
      ariaLabel={`${name} as CSS`}
      onCommit={(v) => (v.trim() ? onCommit(v.trim()) : false)}
      onLive={onLive && ((v) => onLive(v.trim() || null))}
      onRevert={revert}
    />
  );
  if (!m || !color) return css;
  const build = (w: string, s: string, c: string) => `${w}px ${s} var(${tokenVar(c)})`;
  if (asCss) return css;
  return (
    <div className="ss-size">
      <div className="ss-border">
        <label className="ss-num">
          <DraftInput
            className="input sm"
            value={m[1]}
            ariaLabel={`${name} width, in pixels`}
            onCommit={(s) => {
              const n = parseNum(s);
              if (n === null) return false;
              onCommit(build(String(n), m[2], color.id));
            }}
            onLive={
              onLive &&
              ((s) => {
                const n = parseNum(s);
                onLive(n === null ? null : build(String(n), m[2], color.id));
              })
            }
            onRevert={revert}
          />
          <span className="ss-unit">px</span>
        </label>
        <select
          className="select sm"
          value={m[2].toLowerCase()}
          aria-label={`${name} line`}
          onChange={(e) => onCommit(build(m[1], e.target.value, color.id))}
        >
          <option value="solid">Solid</option>
          <option value="dashed">Dashed</option>
          <option value="dotted">Dotted</option>
          <option value="double">Double</option>
        </select>
        <select
          className="select sm"
          value={color.id}
          aria-label={`${name} color`}
          onChange={(e) => onCommit(build(m[1], m[2], e.target.value))}
        >
          {colors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/**
 * After a reset button disappears, put focus somewhere useful: the same row's value control while the row
 * remains, else the next reset in the same list, else the given fallback.
 */
function refocus(trigger: HTMLElement, row: Element | null, next: HTMLElement | null, fallback: () => HTMLElement | null) {
  // The change round-trips through the project before the panel re-renders: wait for the trigger to go.
  let tries = 0;
  const tick = () => {
    if (document.contains(trigger) && tries++ < 160) return void setTimeout(tick, 25);
    if (document.activeElement && document.activeElement !== document.body && document.activeElement !== trigger) return;
    const stillThere = row && document.contains(row);
    const inRow = stillThere
      ? ['input.ss-hex', 'select', 'input:not([type="color"])', 'textarea', '.link-btn', 'button:not(.reset-dot)']
          .map((s) => row!.querySelector<HTMLElement>(s))
          .find(Boolean)
      : null;
    const target = inRow ?? (next && document.contains(next) ? next : null) ?? fallback();
    target?.focus();
  };
  setTimeout(tick, 25);
}

/** A name with its reset kept on the same line as the name's last word, however the name wraps. */
function NameWithReset({ label, reset }: { label: string; reset: ReactNode }) {
  if (!reset) return <span>{label}</span>;
  const i = label.lastIndexOf(' ');
  return (
    <span>
      {i > 0 && label.slice(0, i + 1)}
      <span className="ss-nowrap">
        {i > 0 ? label.slice(i + 1) : label} {reset}
      </span>
    </span>
  );
}

/** The reset control on a changed value: the mark is the action, and it names what it puts back. */
/**
 * Where a changed value goes back to: the theme's default, the value the style variation the site starts from gave it
 * (`{ variation }`), or (in the dark palette) the colour of the light one.
 */
const RESET_FROM = { theme: ['the theme', "the theme's"], light: ['the light colors', "the light colors'"] } as const;
type ResetFrom = keyof typeof RESET_FROM | { variation: string };

function ResetDot({ label, theme, onReset, from = 'theme' }: { label: string; theme: string; onReset: () => unknown; from?: ResetFrom }) {
  const say = useContext(SayContext);
  const [origin, whose] = typeof from === 'string' ? RESET_FROM[from] : [from.variation, `${from.variation}'s`];
  return (
    <Tooltip label="Reset" state={`Changed from ${origin}. Goes back to ${whose} ${theme}.`}>
      <button
        className="reset-dot"
        aria-label={`Set ${label} back to ${whose} ${theme}`}
        onClick={(e) => {
          const row = e.currentTarget.closest('[data-ss-row]');
          const item = e.currentTarget.closest('li');
          // The next change's reset, or the one before when this was the last: never the list's own footer.
          const next =
            item?.nextElementSibling?.querySelector<HTMLElement>('.reset-dot') ??
            item?.previousElementSibling?.querySelector<HTMLElement>('.reset-dot') ??
            null;
          const panel = e.currentTarget.closest('.ss-pane');
          const trigger = e.currentTarget;
          // Said once the change has saved, never before: a refused reset says nothing.
          void Promise.resolve(onReset()).then((ok) => ok !== null && ok !== false && say(`${label} is back to ${whose} ${theme}.`));
          refocus(
            trigger,
            row,
            next,
            () => panel?.querySelector<HTMLElement>('.ss-changes button, .ss-theme-change, .ss-color.compact input.ss-hex') ?? backOf(panel)
          );
        }}
      >
        <RotateCcw />
      </button>
    </Tooltip>
  );
}

/** What a type scale does, behind the info button beside Type scale. */
const SCALE_INFO =
  'A scale sets the size, line height and letter spacing of the eight main heading and text styles at once, on phones and desktops, keeping their fonts. Each choice shows how big Heading 1 grows from phone to desktop. Point at one to see it on the page before you choose it; the sample is drawn smaller, and its numbers are the sizes on the site.';

/** The preview a theme is pictured by: its split hero, or else its first section with a thumbnail. */
function themeShotFile(theme: Pick<ThemePack, 'previews'>): string | undefined {
  return theme.previews?.['hero.split']?.default ?? Object.values(theme.previews ?? {})[0]?.default;
}

/**
 * The theme as it was drawn when its pack was built, in its own colours and fonts. Decorative: the swatch beside its
 * name shows the site's own colours, and stays the only picture for a pack built without thumbnails.
 */
function ThemeShot({ theme }: { theme: ThemePack }) {
  const url = usePackPreview(theme.id, themeShotFile(theme));
  // A pack built without thumbnails is pictured by its own colours and display font instead of an empty frame.
  if (!url) return <ThemeSketch theme={theme} />;
  return <img className="ss-theme-shot" src={url} alt="" draggable={false} data-theme={theme.id} />;
}

/**
 * A theme as the chooser pictures it: the cover of its default site kit's Home page, as the catalogue pictures its
 * release (#4990), or without one, its section thumbnail (ThemeShot).
 */
function ThemeCover({ theme, offers }: { theme: ThemePack; offers: CatalogueOffers | null }) {
  const covers = defaultKitCovers(theme, offers);
  const shot = <ThemeShot theme={theme} />;
  if (!covers) return shot;
  return <KitCoverCard className="ss-theme-shot ss-theme-cover" pages={covers.pages} fallback={shot} />;
}

/** A theme's own colour, as its pack sets it: a literal or one reference deep. */
function packHex(theme: ThemePack, id: string): string | undefined {
  const v = theme.tokens.find((t) => t.id === id)?.value;
  const ref = refOf(v);
  const value = ref ? theme.tokens.find((t) => t.id === ref)?.value : v;
  return typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined;
}

/** The stand-in for a theme with no thumbnail: a heading and a button on its background, in its own colours. */
function ThemeSketch({ theme }: { theme: ThemePack }) {
  const font = theme.tokens.find((t) => t.id === 'font.display')?.value;
  return (
    <span
      className="ss-theme-shot ss-theme-sketch"
      style={{ background: packHex(theme, 'color.background'), color: packHex(theme, 'color.text') }}
      aria-hidden="true"
    >
      <span style={{ fontFamily: typeof font === 'string' ? font : undefined }}>Aa</span>
      <i style={{ background: packHex(theme, 'color.brand') }} />
    </span>
  );
}

/** A folder's path, breaking only after its separators so no folder name is split across lines. */
function FolderPath({ path }: { path: string }) {
  const parts = path.split(/(?<=[\\/])/);
  return (
    <code>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          <wbr />
        </span>
      ))}
    </code>
  );
}

/** What the theme card draws of the site's own look: its colours and display font. */
interface SiteLook {
  background?: string;
  text?: string;
  brand?: string;
  dots: string[];
  font?: string;
}

/** A tiny page in a site's colours and display font: a heading, a button and the palette. */
function LookSwatch({ look }: { look: SiteLook }) {
  return (
    <div className="ss-look" style={{ background: look.background, color: look.text }} aria-hidden="true">
      <span className="ss-look-type" style={{ fontFamily: look.font }}>
        Aa
      </span>
      <span className="ss-look-button" style={{ background: look.brand }} />
      <span className="ss-look-dots">
        {look.dots.map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </span>
    </div>
  );
}

/**
 * The theme card: what the site is built on, a deliberate way to move it to another installed theme, and how far it
 * has moved from its theme (`changes`). Picking a theme in the chooser only picks it; one the site can switch to is
 * previewed on the site's own pages beside its theme (#6763), and the switch, there or under the list, says what it keeps,
 * and the card then says it happened, with an Undo for that switch while it can still be undone. A project open
 * read-only gets the reason in the card instead, and nothing the project would refuse.
 */
/**
 * The theme's style variations: ready-made sets of colours, fonts and spacing for the same design, with the theme's own
 * look first. Applying one sets the tokens it gives as the site's own values (one step, undoable); the rest of the
 * site's changes are kept. The one whose values the site has now is marked as Font pairings mark theirs (#4064): a ring,
 * a check and `aria-pressed`. The one the site's styles start from, once a style it sets has changed, says so instead.
 * Pointing at a tile, or moving to it with the keys, shows its look on the canvas before anything is chosen; leaving it
 * or Escape takes it off, and the look chosen stays on the canvas until its save shows (lib/variation-preview, #4594).
 */
function StyleVariations({
  theme,
  state,
  inUse,
  startsFrom,
  say,
  disabled,
  fontStack
}: {
  theme: ThemePack;
  state: ProjectState;
  /** The theme look the site's values match now: a variation's ID, '' for the theme's own, null for neither. */
  inUse: string | null;
  /** The look the site's styles start from: a variation's ID, a color scheme's of the author's own, '' for the theme's own. */
  startsFrom: string;
  say: (text: string) => void;
  disabled: boolean;
  /** A CSS font stack as the editor can draw it (usePreviewStack): the theme's fonts under their private names. */
  fontStack: (stack: string) => string;
}) {
  const variations = theme.styleVariations ?? [];
  // The author's own color schemes (#5601) are kept in the personal library on this computer: a live session's guest
  // edits the host's project, whose library it never has.
  const guest = useStore(isRemoteShell);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  // The revision `state` (and so the colors the scheme dialog shows) is of.
  const revision = useStore((s) => s.snapshot?.revision ?? -1);
  // The session's own reason, said where adding and changing schemes would be (lib/blocked readOnlyBlock).
  const readOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  const own = useColorSchemes(theme.id, guest);
  const schemes = useMemo(
    () => new Map((own ?? []).map((s) => [s.id, { id: s.id, name: s.name, colors: s.colors } satisfies ColorSchemeLook])),
    [own]
  );
  const schemesNow = useRef(schemes);
  schemesNow.current = schemes;
  // One for the theme shown: its tiles' looks, worked out against the project as it is when each is pointed at.
  const pointer = useMemo(() => {
    const context = (): VariationContext => {
      const s = getState();
      return {
        state: s.snapshot?.state ?? null,
        pack: theme,
        schemes: schemesNow.current,
        quiet: !!(s.snapshot?.aiBusy || s.snapshot?.readOnly)
      };
    };
    return new VariationPointer(context);
  }, [theme]);
  // The tiles going (the panel closing, another theme) take what was pointed at off the canvas.
  useEffect(() => () => pointer.close(), [pointer]);
  // Escape puts the page back wherever focus is (a tooltip open over the tile or not). The key is taken only from the
  // tiles, the page or nowhere in particular: a dialog or menu holding focus still closes on it too.
  const group = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      onEditorEscape(() => {
        const at = document.activeElement;
        return pointer.escape() && (!at || at === document.body || at instanceof HTMLIFrameElement || !!group.current?.contains(at));
      }),
    [pointer]
  );
  // The assistant starting work (or the project turning read-only) takes the look pointed at off; it shows again after.
  // So does a scheme changing in the library: one pointed at shows as it is now, and one removed shows nothing.
  const quiet = useStore((s) => !!(s.snapshot?.aiBusy || s.snapshot?.readOnly));
  // A scheme's tile gone from under the pointer or focus never had them leave it: it lets go of them here, so the next
  // tile pointed at or focused shows.
  const listed = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    for (const id of listed.current) if (!schemes.has(id)) (pointer.pointerOn(id, false), pointer.focusOn(id, false));
    listed.current = new Set(schemes.keys());
    pointer.refresh();
  }, [pointer, quiet, schemes]);
  const menu = useMenu();
  const [dialog, setDialog] = useState<SchemeAction | null>(null);
  // The project turning read-only (another window taking it over) closes a menu or dialog that would change schemes.
  const closeMenu = menu.close;
  const barred = guest || !!readOnly;
  useEffect(() => {
    if (!barred) return;
    setDialog(null);
    closeMenu();
  }, [barred, closeMenu]);
  // The site's colors now, as a card shows a look's: what Add scheme keeps. And its heading font now, which a scheme of
  // the author's own keeps, since it sets colors alone.
  const [nowColors, siteHeading] = useMemo(() => {
    const now = effectiveTokens(state);
    return [variationSwatches(now), variationHeadingStack(now)] as const;
  }, [state]);
  // The scheme the site starts from, chosen again, would record the colors its library entry has now: until it has
  // them (it was updated since, here or in another project), choosing it again is a change, not nothing.
  const recordedScheme = schemes.get(startsFrom);
  const startCurrent = useMemo(() => {
    if (!recordedScheme) return true;
    const fresh: ProjectState = { ...state, tokens: structuredClone(state.tokens) };
    try {
      applyColorScheme(fresh, recordedScheme);
    } catch {
      return false;
    }
    // Its name too: one renamed since is recorded under its new name when chosen again.
    return sameValue(fresh.tokens.variation, recordedVariation(state.tokens));
  }, [state, recordedScheme]);
  // The look in use, over the theme's and the author's: the one the site starts from wins a tie, then the theme's. A
  // theme look is matched over the styles its variations set alone, so it wins over a scheme only where every color of
  // the site is that look's too: a scheme differing from it in a color no variation sets is the one in use.
  const schemeInUse = useMemo(() => {
    if (!own?.length) return null;
    const matches = (s: SavedColorScheme) => colorSchemeMatches(state, s.colors);
    if (recordedScheme && matches(own.find((s) => s.id === startsFrom)!)) return startsFrom;
    if (inUse !== null) {
      const look = theme.styleVariations?.find((v) => v.id === inUse)?.tokens ?? {};
      const colors = Object.fromEntries(
        Object.entries(look).filter(([id, v]) => id.startsWith('color.') && (typeof v === 'string' || !!linkOf(v, 'color')))
      ) as SchemeColors;
      if (colorSchemeMatches(state, colors)) return null;
    }
    return own.find(matches)?.id ?? null;
  }, [own, state, recordedScheme, startsFrom, inUse, theme]);
  const lookInUse = schemeInUse ?? inUse;
  const showOwn = !guest;
  if (!variations.length && !showOwn) return null;
  // The look the site started from, since changed, is put back rather than newly used, and is said so.
  const apply = async (id: string, name: string, restore: boolean) => {
    const scheme = schemes.get(id);
    const r = await pointer.choose(id, () =>
      scheme
        ? commitOps(
            [{ type: 'token.applyColorScheme', schemeId: scheme.id, name: scheme.name, colors: scheme.colors }],
            restore ? `Restore the ${name} colors` : `Use the ${name} colors`
          )
        : commitOps(
            [{ type: 'theme.applyVariation', variationId: id || null }],
            restore ? `Restore the ${name} style` : `Use the ${name} style`
          )
    );
    if (r?.ok) {
      const done = restore ? `${name} restored.` : `${name} applied.`;
      say(`${done} You can undo this.`);
      toast(done, 'info', undoAction(r));
    }
  };
  // Each look is sampled as it would paint the site: its heading font, on its own background in its own text color,
  // beside its colors.
  const looks = [
    {
      id: '',
      name: `${theme.name} default`,
      description: `${theme.name}'s own colors, fonts and spacing.`,
      preview: undefined as string | undefined,
      colors: variationSwatches(theme.tokens),
      paint: variationColors(theme.tokens),
      heading: variationHeadingStack(theme.tokens),
      scheme: undefined as SavedColorScheme | undefined
    },
    ...variations.map((v) => ({
      id: v.id,
      name: v.name,
      description: v.description,
      preview: v.preview,
      colors: variationSwatches(theme.tokens, { tokens: v.tokens }),
      paint: variationColors(theme.tokens, { tokens: v.tokens }),
      heading: variationHeadingStack(theme.tokens, { tokens: v.tokens }),
      scheme: undefined
    })),
    ...(own ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      description: `Your own color scheme${s.from ? `, saved from ${s.from}` : ''}. Choosing it sets ${theme.name}'s colors and keeps your fonts and spacing.`,
      preview: undefined,
      colors: variationSwatches(theme.tokens, { tokens: s.colors }),
      paint: variationColors(theme.tokens, { tokens: s.colors }),
      heading: siteHeading,
      scheme: s
    }))
  ];
  const manage = (el: HTMLElement, s: SavedColorScheme) =>
    menu.openAt(
      el,
      [
        { label: 'Rename…', onSelect: () => setDialog({ kind: 'rename', scheme: s }) },
        {
          label: 'Update from current colors…',
          description: 'Keep the site’s colors now under this name',
          onSelect: () => setDialog({ kind: 'update', scheme: s })
        },
        { label: 'Remove…', danger: true, onSelect: () => setDialog({ kind: 'remove', scheme: s }) }
      ],
      `${s.name} color scheme`
    );
  // What stands in for adding and changing schemes where neither can be done, said rather than shown as dead buttons.
  const held = guest
    ? 'Color schemes of your own are kept on each computer, so the host adds and changes them in their own copy of Site styles.'
    : readOnly;
  return (
    <div ref={group} className="ss-variations" role="group" aria-label="Style variations">
      {/* Adding a scheme of one's own is a + by the heading, not a row among the looks it would join. */}
      <div className="ss-variations-head">
        <div className="ss-eyebrow">Style variations</div>
        {showOwn && !held && own && (
          <Tooltip label="Add scheme" state="Keep the site’s colors now as a scheme of your own, beside the theme’s variations.">
            <button
              type="button"
              className="icon-btn sm ss-variation-add"
              aria-label="Add scheme"
              onClick={() => setDialog({ kind: 'add' })}
              data-variation-add
            >
              <Plus aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="ss-variation-list">
        {looks.map((v) => {
          const selected = lookInUse === v.id;
          const modified = !selected && startsFrom === v.id;
          const tile = (
            <VariationTile
              key={v.id}
              theme={theme}
              name={v.name}
              description={v.description}
              preview={v.preview}
              colors={v.colors}
              paint={v.paint}
              heading={v.heading ? fontStack(v.heading) : undefined}
              selected={selected}
              modified={modified}
              current={selected && startsFrom === v.id && (!v.scheme || startCurrent)}
              disabled={disabled}
              onApply={() => void apply(v.id, v.name, modified)}
              onPoint={(on, by) => (by === 'pointer' ? pointer.pointerOn(v.id, on) : pointer.focusOn(v.id, on))}
            />
          );
          if (!v.scheme) return tile;
          const s = v.scheme;
          // The menu sits at the end of the scheme's row, drawn in the row's own text color.
          return (
            <div
              key={v.id}
              className="ss-own-variation"
              data-own-scheme={s.name}
              data-managed={held ? undefined : ''}
              style={lookPaint(v.paint)}
            >
              {tile}
              {!held && (
                <button
                  type="button"
                  className="icon-btn sm ss-own-menu"
                  aria-label={`Manage ${s.name}`}
                  {...menu.triggerProps(s.id)}
                  onClick={(e) => manage(e.currentTarget, s)}
                >
                  <Ellipsis aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {held && <p className="ss-hint ss-variation-held">{held}</p>}
      {menu.node}
      {dialog && (
        <SchemeDialog
          action={dialog}
          opening={opening}
          revision={revision}
          themeName={theme.name}
          colors={nowColors}
          defaultName={`${projectDisplayName(state)} colors`}
          onClose={() => setDialog(null)}
          say={say}
        />
      )}
    </div>
  );
}

/** White, which a site's page shows through a translucent background. */
const PAGE_WHITE = { r: 255, g: 255, b: 255, a: 1 };

/**
 * A look's own background and text color, as the CSS variables its row is painted with. A translucent background is
 * painted as a site's page shows it, over white. One the editor can't resolve (a `var()` of the site's own) can't be
 * painted here, so the row keeps the editor's face. A scheme of the author's own may pair a text color with a
 * background it can't be read on, or give one the editor can't resolve: its row's name and menu then take the first
 * plain ink that reads there, while its swatches still show the colors it has.
 */
function lookPaint(paint: StyleColors): React.CSSProperties {
  const given = paint.background ? resolveCssColor(paint.background) : null;
  if (!given) return {};
  const bg = given.a < 1 ? compositeOver(given, PAGE_WHITE) : given;
  const ink = paint.text ? resolveCssColor(paint.text) : null;
  // Text is read as it is drawn: a translucent ink over the row's background.
  const readable = !!ink && contrastBetween(compositeOver(ink, bg), bg) >= TEXT_CONTRAST;
  const text = readable
    ? paint.text
    : (READABLE_TEXT_COLORS.find((c) => contrastBetween(parseColor(c)!, bg) >= TEXT_CONTRAST) ?? '#000000');
  return { '--look-bg': given.a < 1 ? toHex6(bg) : paint.background, '--look-ink': text } as React.CSSProperties;
}

function VariationTile({
  theme,
  name,
  description,
  preview,
  colors,
  paint,
  heading,
  selected,
  modified,
  current,
  disabled,
  onApply,
  onPoint
}: {
  theme: ThemePack;
  name: string;
  description: string;
  preview?: string;
  colors: string[];
  /** The look's colors by role: its row is painted in its background and text. */
  paint: StyleColors;
  /** The stack its "Aa" is drawn in: the look's heading font, as the editor can draw it. */
  heading?: string;
  selected: boolean;
  modified: boolean;
  /** In use and the one the site starts from: choosing it again would change nothing. */
  current: boolean;
  disabled: boolean;
  onApply: () => void;
  /** The pointer, or the keys' focus, moved onto the tile (true) or off it: its look shows on the canvas while it is on. */
  onPoint: (on: boolean, by: 'pointer' | 'keys') => void;
}) {
  const shot = usePackPreview(preview ? theme.id : undefined, preview);
  // What choosing a changed look does is said as an action, since the tile only shows that it changed.
  const state = modified
    ? `Restore ${name}. Your site started from it, and some of its styles have changed since; choosing it puts them back and keeps your other changes.`
    : description;
  return (
    // A name too long for its row ends in an ellipsis on its one line, and the tooltip says it whole.
    <Tooltip state={state} clipped=".ss-variation-name">
      {/* Choosing the look the site is on again changes nothing, so it does nothing; a changed one is put back as it was,
        and one the site's values only happen to match becomes the one it starts from. */}
      <button
        type="button"
        className="ss-variation"
        style={lookPaint(paint)}
        data-current={current ? '' : undefined}
        // A changed look is named by what choosing it does, and described by why; its badge says the same to the eye.
        aria-label={modified ? `Restore ${name}` : undefined}
        aria-description={
          modified ? 'Changed since your site started from it. Choosing it puts its styles back and keeps your other changes.' : undefined
        }
        aria-pressed={selected}
        disabled={disabled}
        onClick={current ? undefined : onApply}
        onPointerEnter={(e) => e.pointerType !== 'touch' && !disabled && onPoint(true, 'pointer')}
        onPointerLeave={(e) => e.pointerType !== 'touch' && onPoint(false, 'pointer')}
        // Only focus the keys moved here: a press focuses the tile under the pointer, which already shows it.
        onFocus={(e) => !disabled && e.currentTarget.matches(':focus-visible') && onPoint(true, 'keys')}
        onBlur={() => onPoint(false, 'keys')}
      >
        {/* One line, on the look's own background: "Aa" in its heading font (or its picture, the same size), its name,
            its state, then its colors at a fixed width. The check and the badge never show together and share one
            place, so a change of state never changes the row's height or the swatches' width. */}
        <span className="ss-variation-sample" aria-hidden="true">
          {shot ? (
            <img src={shot} alt="" draggable={false} />
          ) : (
            <span className="ss-variation-aa" style={heading ? { fontFamily: heading } : undefined}>
              Aa
            </span>
          )}
        </span>
        <span className="ss-variation-name">{name}</span>
        {/* Changed at rest, Restore once pointed at or focused: what a press will do, said before it is pressed. Both words
            hold the badge's place, so the swap never moves anything. */}
        <span className="ss-variation-status">
          {selected && (
            <span className="ss-variation-mark" aria-hidden="true">
              <Check />
            </span>
          )}
          {modified && (
            <span className="badge ss-variation-badge" aria-hidden="true">
              <span className="ss-variation-badge-said">Changed</span>
              <span className="ss-variation-badge-act">Restore</span>
            </span>
          )}
        </span>
        <span className="ss-variation-dots" aria-hidden="true">
          {colors.map((c, i) => (
            <span key={i} style={{ background: c }} />
          ))}
        </span>
      </button>
    </Tooltip>
  );
}

/**
 * Themes that were found but couldn’t be loaded, other than the site’s own: installed ones, to reinstall, or development
 * releases (#3781), to rebuild and reload.
 */
function RefusedThemes({
  refused,
  missing,
  packsDir,
  dev = false
}: {
  refused: PackRefusal[];
  missing: boolean;
  packsDir?: string;
  dev?: boolean;
}) {
  if (!refused.length) return null;
  const one = refused.length === 1;
  return (
    <div className="scope-note info ss-packs-refused">
      <CircleAlert />
      <div>
        <span>
          {dev
            ? one
              ? '1 development theme release'
              : `${refused.length} development theme releases`
            : one
              ? '1 installed theme'
              : `${refused.length} installed themes`}{' '}
          couldn’t be loaded{missing ? '' : one ? ', so it isn’t offered here' : ', so they aren’t offered here'}.
        </span>
        <Disclosure className="ss-packs-fold" summary={one ? 'Why it couldn’t be loaded' : 'Why they couldn’t be loaded'}>
          <div className="ss-packs-why">
            <p className="ss-packs-fix">
              {dev
                ? `Fix and rebuild ${one ? 'the release' : 'each release'} in its development folder, then reload development themes in App settings › Themes.`
                : `Reinstall a fresh copy of ${one ? 'the theme' : 'each theme'} from wherever it came from.`}
            </p>
            <ul>
              {refused.map((r) => (
                <li key={r.dir}>
                  <strong>{r.packId ?? r.dir.split(/[\\/]/).pop()}</strong>
                  <span className="ss-packs-detail">{dev ? `${r.reason} (${r.dir})` : r.reason}</span>
                </li>
              ))}
            </ul>
            {packsDir && !missing && (
              <p className="ss-theme-folder">
                Installed themes go in <FolderPath path={packsDir} />
              </p>
            )}
          </div>
        </Disclosure>
      </div>
    </div>
  );
}

/**
 * A theme card's note for a project open read-only because of its theme: not installed (on a fresh install, nothing
 * is: #5060), couldn't be loaded, or not the copy the site was made with. What it means and what to do, in the owner's
 * words; the exact reason stays one click away, for support.
 */
function BlockedTheme({
  st,
  name,
  missing,
  ownRefusal,
  pin,
  pinFix,
  packsDir
}: {
  st: ProjectState;
  name: string;
  missing: boolean;
  ownRefusal: PackRefusal | undefined;
  pin: string | null;
  pinFix: string;
  packsDir: string;
}) {
  const lock = st.themeLock?.theme?.id === st.site.themeId ? st.themeLock.theme : undefined;
  return (
    <>
      <div className="ss-theme-text">
        <div className="ss-eyebrow">Theme</div>
        <div className="ss-theme-name">
          <strong>{name}</strong>
          {lock && <span className="ss-theme-version">{lock.version}</span>}
          <span className="ss-theme-chip">{!missing ? 'Can’t be used' : ownRefusal ? 'Couldn’t load' : 'Not installed'}</span>
        </div>
      </div>
      <div className="scope-note danger" role="note">
        <TriangleAlert />
        <div className="ss-theme-blocked">
          <span>
            {missing ? (
              <>
                <strong>This site’s theme {ownRefusal ? 'couldn’t be loaded' : 'isn’t installed'}</strong>, so the site is open read-only
                and can’t be previewed.{' '}
                {ownRefusal?.dev
                  ? 'Rebuild its development release, then reload development themes in App settings › Themes and open the project again.'
                  : !lock?.digest
                    ? 'The site doesn’t record which copy of the theme it was made with, so installing one won’t open it: open it in the copy of SiteOrigin Studio it was made with.'
                    : !recordsRelease(lock)
                      ? 'The site’s record of its theme release is damaged: restore siteorigin/theme-lock.json from the copy the site was made with.'
                      : `${ownRefusal ? 'Reinstall a fresh copy of it' : 'Install it'}, then open the project again.`}
              </>
            ) : (
              <>
                <strong>This site’s theme can’t be used here</strong>, so the site is open read-only. {pinFix}
              </>
            )}
          </span>
          {packsDir && (
            <span className="ss-theme-folder">
              Installed themes go in <FolderPath path={packsDir} />
            </span>
          )}
          {(ownRefusal || !missing) && (
            <Disclosure className="ss-packs-fold" summary={ownRefusal ? 'Why it couldn’t be loaded' : 'Why it can’t be used'}>
              <span className="ss-theme-reason ss-packs-detail">{ownRefusal ? ownRefusal.reason : pin}</span>
            </Disclosure>
          )}
        </div>
      </div>
    </>
  );
}

function ThemeCard({
  st,
  theme,
  dev,
  look,
  changedCount,
  changes,
  changesToggle,
  say
}: {
  st: ProjectState;
  theme: ThemePack;
  /** A development build: its development fixtures are offered to switch to (#3781). */
  dev: boolean;
  look: SiteLook;
  changedCount: number;
  /** The list of the site's changes, under the card while it is open. */
  changes: ReactNode;
  /** The control that opens that list, which names how many there are; on the release's line, under the name. */
  changesToggle?: ReactNode;
  say: (text: string) => void;
}) {
  const uid = useId();
  const snap = useStore((s) => s.snapshot);
  const refusedPacks = useStore((s) => s.packs.refused);
  const packsDir = useStore((s) => s.packs.userDir);
  // A guest in someone else's live session: the host chooses the site's theme.
  const guest = useStore((s) => s.remote.phase === 'admitted');
  const [choosing, setChoosing] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The switch this card just made, for its receipt and Undo, shown while that history entry can still be undone.
  const [done, setDone] = useState<{ from: ThemePack; to: string; kept: number; undo: ReturnType<typeof undoAction> } | null>(null);
  const missing = theme.id !== st.site.themeId;
  // Why the project is open read-only because of its theme: not installed, or not the copy it was made with.
  const pin = themePinProblem(st);
  const readOnly = snap?.readOnly;
  const live = !!done && done.to === st.site.themeId && !!done.undo?.undoes && undoAvailable(done.undo.undoes, snap);
  // Undone, by any route: said once. The switch is kept, so a redo brings its receipt and Undo back.
  const wasLive = useRef(false);
  // Set when this card makes the switch, which it says itself; a later return of the same entry is a redo.
  const fresh = useRef(false);
  useEffect(() => {
    if (wasLive.current && !live && done && st.site.themeId === done.from.id) say(`Back on ${done.from.name}.`);
    if (!wasLive.current && live && done) {
      if (fresh.current) fresh.current = false;
      else say(`Switched to ${getTheme(done.to).name} again.`);
    }
    wasLive.current = live;
  }, [live, done, st.site.themeId, say]);
  // A project held read-only by its theme: the card shows what the project records, never the copy it refused.
  const blocked = missing || !!pin;
  // The picker is always there to open (#4992): with the site's theme the only one installed, it offers the catalogue's.
  // Open read-only, the site can't switch in place, and every other theme is offered as a redesigned copy.
  const canSwitch = !readOnly && !pin && !guest;
  const canChoose = !pin && !missing && !guest;
  const chooserId = `${uid}-chooser`;
  const changeId = `${uid}-change`;
  const focusChange = () => requestAnimationFrame(() => document.getElementById(changeId)?.focus());
  const close = (focus = true) => {
    if (busy) return;
    setChoosing(false);
    setRefusal(null);
    if (focus) focusChange();
  };
  const open = () => {
    setRefusal(null);
    setChoosing(true);
    // Into the list at the theme in use, as a radio group is entered.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`#${CSS.escape(chooserId)} input:checked`)?.focus());
  };
  /** Switch the site to `next`, in place: true once it has. A refusal is said here. */
  const use = async (next: ThemePack): Promise<boolean> => {
    if (next.id === theme.id || busy) return false;
    setBusy(true);
    setRefusal(null);
    const from = theme;
    const opening = getState().snapshot?.workspaceKey;
    let started: { ok: true; value: Awaited<ReturnType<typeof commitOps>> } | { ok: false; problems: string[] };
    try {
      // What is still being typed lands first: the site is saved to Saved versions as it is before the switch (#1156).
      started = await afterEditsSettle(
        () => settleEdits(),
        // The refusal is said where it is shown (role=alert), once.
        async () =>
          getState().snapshot?.workspaceKey !== opening
            ? null
            : claimRefusals(
                (e) => {
                  setRefusal(e.message);
                  return true;
                },
                () => commitOps([{ type: 'theme.apply', themeId: next.id }], `Switch theme to ${next.name}`)
              )
      );
    } catch (e) {
      started = { ok: false, problems: [`The theme was not changed: ${(e as Error).message}`] };
    } finally {
      setBusy(false);
    }
    if (!started.ok) return (setRefusal(started.problems[0]), false);
    const r = started.value;
    if (!r?.ok) return false;
    fresh.current = true;
    setDone({ from, to: next.id, kept: changedCount, undo: undoAction(r) });
    say(
      `Switched to ${next.name}. Your content${changedCount ? ` and ${plural(changedCount, 'changed style', 'changed styles')} were` : ' was'} kept. You can undo this.`
    );
    setChoosing(false);
    focusChange();
    return true;
  };
  const lock = st.themeLock?.theme?.id === st.site.themeId ? st.themeLock.theme : undefined;
  // A checkout's committed release SiteOrigin signed (#5459) pins the site as an installed one does, but no other
  // release installed or downloaded is used in its place: only updating the site to it, when it is newer, helps here.
  const committed = theme.source === 'bundled' && theme.signed === true;
  // The first thing to do for each way the installed copy can be the wrong one (themePinProblem's cases).
  const pinFix =
    theme.source === 'user' && !lock?.digest
      ? 'The site doesn’t record which copy of the theme it was made with. Open it in the copy of SiteOrigin Studio it was made with and switch its theme there.'
      : lock?.digest && theme.source === 'dev'
        ? 'A development release of the theme is loaded in place of the installed copy the site was made with. Start SiteOrigin Studio without the development folder that has it, with the theme installed, to edit the site.'
        : lock?.digest && theme.source !== 'user' && !committed
          ? 'A different release of a theme with the same name as this site’s is loaded here. Open the site in the version of SiteOrigin Studio it was made with and switch it to another theme there.'
          : lock && (typeof lock.version !== 'string' || !PACK_VERSION_RE.test(lock.version))
            ? 'The site’s record of its theme version is damaged: restore siteorigin/theme-lock.json from the copy the site was made with.'
            : committed && !recordsRelease(lock)
              ? 'The site’s record of its theme release is damaged: restore siteorigin/theme-lock.json from the copy the site was made with.'
              : lock && comparePackVersions(theme.version, lock.version) < 0
                ? committed
                  ? `The site was made with version ${lock.version} of this theme, and this copy of SiteOrigin Studio has the older ${theme.version}. Open the project where ${lock.version} is installed.`
                  : `The site was made with version ${lock.version} of this theme, and the installed copy is the older ${theme.version}. Install ${lock.version} or a newer version, then open the project again.`
                : lock && comparePackVersions(theme.version, lock.version) > 0
                  ? committed
                    ? `The site was made with version ${lock.version} of this theme, which isn’t on this computer, and this copy of SiteOrigin Studio has the newer ${theme.version}. Update the site to ${theme.version} in Project health.`
                    : `The site was made with version ${lock.version} of this theme, which isn’t on this computer, and the newer ${theme.version} is installed. Download ${lock.version}, or update the site to ${theme.version}, in Project health.`
                  : committed
                    ? 'The copy of the theme this copy of SiteOrigin Studio has isn’t the one the site was made with: open the project where that copy is installed.'
                    : 'The installed copy isn’t the one the site was made with: reinstall that copy, then open the project again.';
  const kept = changedCount
    ? `Your content and the ${plural(changedCount, 'style', 'styles')} you changed are kept.`
    : 'Your content and any style changes are kept.';
  // An installed copy of the site's own theme that could not be loaded is the same problem as the missing theme.
  // A release whose pack.json couldn't be read names no ID: its folder, named for the pack, does.
  const ownRefusal = missing ? refusedPacks.find((r) => (r.packId ?? r.dir.split(/[\\/]/).pop()) === st.site.themeId) : undefined;
  const otherRefused = refusedPacks.filter((r) => r !== ownRefusal);
  const changeButton = (
    <button
      type="button"
      id={changeId}
      className="btn btn-sm ss-theme-change"
      data-theme-chooser=""
      aria-expanded={choosing}
      aria-controls={chooserId}
      disabled={busy}
      onClick={() => (choosing ? close() : open())}
    >
      Change theme
    </button>
  );

  return (
    <div className="ss-theme" data-missing={missing ? '' : undefined}>
      {blocked ? (
        <BlockedTheme
          st={st}
          name={missing ? st.site.themeId : theme.name}
          missing={missing}
          ownRefusal={ownRefusal}
          pin={pin}
          pinFix={pinFix}
          packsDir={packsDir}
        />
      ) : (
        <div className="ss-theme-id">
          <LookSwatch look={look} />
          <div className="ss-theme-text">
            <div className="ss-theme-name">
              <strong>{theme.name}</strong>
            </div>
            {/* The release, and once anything has changed, how much: one line that is there from the start, so the first
                change fills it in place rather than adding a row that moves the brand colour down. */}
            <div className="ss-theme-meta">
              <span className="ss-theme-version">{theme.version}</span>
              {!readOnly && changesToggle}
            </div>
            {/* Beside the swatch, under the name: the card stays one block tall, so the brand colour starts higher. */}
            {canChoose && changeButton}
          </div>
        </div>
      )}
      {!pin && !missing && readOnly && (
        <p className="ss-theme-what">
          This site is open read-only, so its theme can’t be switched in place.{guest ? '' : ' You can still create a redesigned copy.'}
        </p>
      )}
      {live && !choosing && done && (
        <div className="ss-theme-receipt">
          <Check />
          <span>
            Switched from {done.from.name}. Your content{done.kept ? ` and ${plural(done.kept, 'changed style', 'changed styles')}` : ''}{' '}
            came with it.{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                done.undo?.run();
                focusChange();
              }}
            >
              Undo
            </button>
          </span>
        </div>
      )}
      {canChoose && (
        <div
          className="ss-theme-chooser"
          id={chooserId}
          hidden={!choosing}
          onKeyDown={(e) => {
            // Escape in a dialog the picker opened (its pages compared) closes that dialog alone: React brings the key
            // here through the portal.
            if (e.key === 'Escape' && e.currentTarget.contains(e.target as Node)) {
              e.stopPropagation();
              close();
            }
          }}
        >
          {choosing && (
            <ThemeChooser
              theme={theme}
              dev={dev}
              canSwitch={canSwitch}
              chooserId={chooserId}
              kept={kept}
              busy={busy}
              refusal={refusal}
              onSwitch={use}
              onPick={() => setRefusal(null)}
              onClose={close}
              say={say}
            />
          )}
        </div>
      )}
      <RefusedThemes refused={otherRefused.filter((r) => !r.dev)} missing={missing} packsDir={packsDir} />
      <RefusedThemes refused={otherRefused.filter((r) => r.dev)} missing={missing} dev />
      {!blocked && !readOnly && changes}
    </div>
  );
}

/** A download from the theme catalogue the picker has under way, or has just finished while the theme loads. */
interface ThemeDownload {
  id: string;
  name: string;
  run: CatalogueInstallRun;
  progress: ThemeInstallProgress | null;
  canceling: boolean;
  /** Installed: the picker waits for the theme to load, then offers what it can do. */
  landed: boolean;
}

/** What the download is doing, in words. */
function downloadWords(d: ThemeDownload): string {
  if (d.landed) return `Installing ${d.name}…`;
  const p = d.progress;
  if (!p || p.phase === 'queued') return `Waiting to download ${d.name}…`;
  if (p.phase === 'installing') return `Installing ${d.name}…`;
  return p.total > 0 ? `Downloading ${d.name}, ${Math.min(100, Math.round((p.received / p.total) * 100))}%` : `Downloading ${d.name}…`;
}

/**
 * A theme the catalogue offers, pictured as its default kit's Home page (#4990), drawn by its release before download;
 * `open` for the theme chosen rather than one in the list, so its picture goes ahead of the list's (#5144).
 */
function CatalogueCover({ choice, open }: { choice: Extract<ProjectThemeChoice, { kind: 'available' }>; open?: boolean }) {
  const covers = catalogueCovers(choice);
  const fallback = (
    <span className="ss-theme-shot ss-theme-sketch" aria-hidden="true">
      <span>Aa</span>
    </span>
  );
  return covers ? <KitCoverCard className="ss-theme-shot ss-theme-cover" pages={covers.pages} fallback={fallback} open={open} /> : fallback;
}

/**
 * The kit a catalogue theme is pictured by (the one New project selects first, else its first), with its covers: those of
 * `pictured`, what its release offers with every picture it has (withPreviews), else those the index lists.
 */
function catalogueCovers({ theme, release }: Extract<ProjectThemeChoice, { kind: 'available' }>, pictured?: CatalogueOffers | null) {
  const offers = pictured ?? release.offers;
  const kit = offers.siteKits.find((k) => k.id === offers.defaultKit) ?? offers.siteKits[0];
  if (!kit) return null;
  // Its first screens: the inspector shows no page the catalogue only rendered whole (#5147).
  const pages = withFirstScreens(catalogueKitCovers(offers, kit.id));
  return pages.length ? { kit, pages, variation: catalogueVariation(theme.name, offers, kit.variation) } : null;
}

/**
 * Change theme's picker (#4992): every theme installed and every one the catalogue offers, in one list. A theme of the
 * site's family is checked by the project's session when picked, and offered as Switch theme only if the switch would
 * land; any other is offered as a redesigned copy, a new project from it with the site's details, collections and
 * pictures, leaving this project as it is. A theme not installed is downloaded first, here, and then offered as either.
 * Mounted only while open: the catalogue is read and checked as it opens, and a download still running when it closes
 * is canceled.
 */
function ThemeChooser({
  theme,
  dev,
  canSwitch,
  chooserId,
  kept,
  busy,
  refusal,
  onSwitch,
  onPick,
  onClose,
  say
}: {
  theme: ThemePack;
  dev: boolean;
  /** Whether the site can switch in place now (not open read-only): otherwise every other theme is a redesigned copy. */
  canSwitch: boolean;
  chooserId: string;
  /** What a switch keeps, in words. */
  kept: string;
  busy: boolean;
  refusal: string | null;
  onSwitch: (next: ThemePack) => Promise<boolean>;
  onPick: () => void;
  onClose: (focus?: boolean) => void;
  say: (text: string) => void;
}) {
  const uid = useId();
  const snap = useDocumentSnapshot();
  const packs = useStore((s) => s.packs);
  const opening = snap?.workspaceKey ?? '';
  const revision = snap?.revision ?? 0;
  const { themes: catalogue, view: catalogueView, checking: catalogueChecking, retry } = useProjectThemes();
  const [picked, setPicked] = useState(theme.id);
  // Its default kit's pages, previewed in a dialog of their own (#4990).
  const [inspecting, setInspecting] = useState(false);
  // The site's own pages in the theme picked beside its theme, in a dialog as large as the window allows (#6763).
  const [comparing, setComparing] = useState(false);
  // What the session said of a switch to each theme of the family, for the project as it was asked about: a verdict
  // for another opening, revision or set of themes is asked again. Null while it is being asked.
  const [verdicts, setVerdicts] = useState<
    Record<string, { opening: string; revision: number; packs: unknown; ask: number; verdict: SwitchVerdict | null }>
  >({});
  const [download, setDownload] = useState<ThemeDownload | null>(null);
  const [downloadProblem, setDownloadProblem] = useState<{ name: string; message: string } | null>(null);
  // The download as its callbacks last left it, read by those that run outside a render.
  const downloading = useRef<ThemeDownload | null>(null);
  // Try again pressed on a theme that couldn't be downloaded.
  const retried = useRef(false);
  const putDownload = (d: ThemeDownload | null) => {
    downloading.current = d;
    setDownload(d);
  };
  // Each check asked, numbered: an answer fills only the record of the check that asked it.
  const asks = useRef(0);
  const verdictOf = (id: string) => {
    const v = verdicts[id];
    return v && v.opening === opening && v.revision === revision && v.packs === packs ? v : undefined;
  };
  const refusals = useMemo(
    () =>
      new Map(
        Object.entries(verdicts).flatMap(([id, v]) =>
          v.opening === opening && v.revision === revision && v.packs === packs && v.verdict?.state === 'refused'
            ? [[id, v.verdict.message] as const]
            : []
        )
      ),
    [verdicts, opening, revision, packs]
  );
  const options = useMemo(
    () =>
      themePickerOptions({
        current: theme,
        installed: listThemes(),
        choices: catalogue?.choices ?? [],
        dev,
        refusals,
        switching: canSwitch
      }),
    [theme, packs, catalogue, dev, refusals, canSwitch] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The theme picked stays picked as the list changes around it (a download that lands, the catalogue answering).
  const option = options.find((o) => o.id === picked) ?? options[0];
  const next = option.choice.kind === 'installed' ? option.choice.theme : null;
  const checked = option.action === 'switch' ? verdictOf(option.id) : undefined;

  // A theme of the family is checked as it is picked, never before: the check reads the whole project.
  const checking = option.action === 'switch' && !checked;
  useEffect(() => {
    if (!checking || !opening) return;
    const id = option.id;
    const asked = { opening, revision, packs, ask: ++asks.current };
    // Recorded as asked, which ends `checking`: the answer is kept only by the record of this check.
    setVerdicts((v) => ({ ...v, [id]: { ...asked, verdict: null } }));
    void Promise.resolve()
      .then(() => api.project.checkThemeSwitch(id, opening, revision))
      .then(switchVerdict, (e: unknown) => ({ state: 'unknown', message: e instanceof Error ? e.message : String(e) }) as const)
      .then((verdict) => setVerdicts((v) => (v[id]?.ask === asked.ask ? { ...v, [id]: { ...asked, verdict } } : v)));
  }, [checking, option.id, opening, revision, packs]);

  // A download still running when the picker closes, or the project it was for, is canceled. What already went in
  // place stays installed.
  useEffect(
    () => () => {
      const d = downloading.current;
      if (d && !d.landed) void d.run.cancel().catch(() => undefined);
    },
    []
  );
  // Installed, the theme is offered as soon as it has loaded.
  useEffect(() => {
    if (download?.landed && options.some((o) => o.id === download.id && o.choice.kind === 'installed')) putDownload(null);
  }, [download, options]);

  const pointer = useRef(false);
  const pick = (id: string) => {
    setPicked(id);
    setInspecting(false);
    setComparing(false);
    onPick();
    // A click brings the picked theme's preview and its action into view, as a long list can push them below the
    // panel. Arrowing through the list leaves the scroll to the focused row, so browsing never loses its place.
    if (pointer.current)
      requestAnimationFrame(() =>
        document.querySelector(`#${CSS.escape(chooserId)} .ss-theme-confirm`)?.scrollIntoView({ block: 'nearest' })
      );
    pointer.current = false;
  };

  const startDownload = (choice: Extract<ProjectThemeChoice, { kind: 'available' }>) => {
    if (downloading.current || !catalogue?.canDownload) return;
    setDownloadProblem(null);
    const run = installCatalogueChoice(api as unknown as CatalogueProjectApi, choice, {
      onProgress: (progress) => setDownload((d) => (d && d.run === run ? { ...d, progress } : d))
    });
    const started: ThemeDownload = { id: choice.theme.id, name: choice.theme.name, run, progress: null, canceling: false, landed: false };
    putDownload(started);
    say(`Downloading ${choice.theme.name}.`);
    void run.done.then((r) => {
      if (downloading.current?.run !== run) return;
      if (r.ok) {
        say(`${choice.theme.name} is installed.`);
        // Already loaded (installed meanwhile, from a file say): nothing to wait for.
        const loaded = listThemes().some((t) => t.id === choice.theme.id);
        putDownload(loaded ? null : { ...started, landed: true });
        return;
      }
      putDownload(null);
      if ('canceled' in r && r.canceled) return say(`The download of ${choice.theme.name} was canceled.`);
      setDownloadProblem({ name: choice.theme.name, message: r.message });
    });
  };
  const cancelDownload = () => {
    const d = downloading.current;
    if (!d || d.landed || d.canceling) return;
    const mark = (canceling: boolean) => {
      if (downloading.current?.run !== d.run) return;
      downloading.current = { ...downloading.current, canceling };
      setDownload((now) => (now?.run === d.run ? { ...now, canceling } : now));
    };
    mark(true);
    // The download goes on when the request to stop it fails: said so, with Cancel back to try again.
    void d.run.cancel().catch(() => {
      mark(false);
      toast('The download could not be canceled, and is still running. Try Cancel again.', 'error');
    });
  };
  const redesign = (id: string) => {
    if (!opening) return;
    requestRedesign({ themeId: id, opening });
    onClose(false);
  };
  /** Ask the session about a theme again: its answer from check `ask` (the latest, by default) is set aside. */
  const recheck = (id: string, ask?: number) =>
    setVerdicts((v) => {
      if (!v[id] || (ask !== undefined && v[id].ask !== ask)) return v;
      const { [id]: _gone, ...rest } = v;
      return rest;
    });
  // Refused all the same (the project changed on disk, a save failed), the switch is said where it was asked for, and
  // checked again: a site that can't move to the theme then has it offered as a redesigned copy. A check asked since
  // the click (the project moved on meanwhile) already stands for the project as it is.
  const switchTo = async (to: ThemePack) => {
    const ask = verdicts[to.id]?.ask;
    if (!(await onSwitch(to))) recheck(to.id, ask);
  };

  // The picked theme's pictures, before a new copy or a download: its default kit's covers (#4990), else its section
  // thumbnail once it has loaded. One the site can switch to is shown on the site's own pages instead (#6763).
  const nextOffers = next ? installedReleaseOffers(catalogueView, next) : null;
  // Its other pages are listed apart from the catalogue's index (#5877), and read once they are looked at.
  const shownOffers = next ? nextOffers : option.choice.kind === 'available' ? option.choice.release.offers : null;
  const previews = useCataloguePreviews(shownOffers?.previews?.sha256, inspecting);
  const nextCovers = next && option.action !== 'current' ? defaultKitCovers(next, withPreviews(nextOffers, previews)) : null;
  const nextShot = usePackPreview(
    next && option.action !== 'current' && !nextCovers ? next.id : undefined,
    next ? themeShotFile(next) : undefined
  );
  const offered = option.choice.kind === 'available' ? option.choice : null;
  const offeredCovers = offered ? catalogueCovers(offered, withPreviews(shownOffers, previews)) : null;
  // The catalogue's pictures can go while the pages are open (it expired, or lists a release without them): the dialog
  // closes with them, rather than opening again by itself once they are back.
  const pictured = !!(next ? nextCovers : offeredCovers);
  useEffect(() => {
    if (!pictured) setInspecting(false);
  }, [pictured]);
  const thisDownload = download?.id === option.id ? download : null;
  const verdict = checked?.verdict ?? null;
  // A theme the site can switch to is previewed on the site's own pages, beside the theme it has now.
  const switchable = option.action === 'switch' && !!next && verdict?.state === 'ok';
  const comparison = useMemo<ThemeChange | null>(
    () =>
      next
        ? {
            operation: { type: 'theme.apply', themeId: next.id },
            kind: 'switch',
            title: `Preview ${next.name} on your site`,
            subtitle: `Your pages in ${theme.name} and in ${next.name}, side by side`,
            before: { label: 'Now', theme: theme.name },
            after: { label: 'If you switch', theme: next.name },
            action: `Switch to ${next.name}`,
            dismiss: `Keep ${theme.name}`,
            ready: `Only a preview: your site stays on ${theme.name} until you switch. ${kept} You can undo the switch.`,
            taking: `Switching to ${next.name}…`
          }
        : null,
    [next, theme.name, kept]
  );
  // While the switch is checked again for a site that changed, the comparison stays open and holds its switch: it
  // closes only once the theme is offered as something else (a redesigned copy, once the site can't switch to it).
  const stillSwitch = option.action === 'switch';
  // Pages the comparison found to break with this switch, for this revision of the site: the switch is held from
  // the picker too until they are compared again and work (#6763).
  const brokenOf = JSON.stringify([opening, revision, option.id]);
  // One record for each theme compared, so comparing another theme never clears what was found of this one.
  const [brokenFound, setBrokenFound] = useState<Record<string, Record<string, string>>>({});
  const brokenPages = brokenFound[brokenOf] ?? NO_PAGES;
  const brokenTitles = Object.values(brokenPages);
  const onBrokenPages = useCallback(
    (update: (was: Record<string, string>) => Record<string, string>) =>
      setBrokenFound((was) => {
        const before = was[brokenOf] ?? NO_PAGES;
        const pages = update(before);
        return pages === before ? was : { ...was, [brokenOf]: pages };
      }),
    [brokenOf]
  );
  useEffect(() => {
    if (!stillSwitch) setComparing(false);
  }, [stillSwitch]);
  const notice = catalogue?.notice;
  // A theme to download from a saved copy of the catalogue (#5137): it can be looked at, and says a download needs a
  // connection, with Try again, in place of the list's own notice. One already downloading goes on as it was.
  const downloadBlocked = option.action === 'download' && !catalogue?.canDownload && !thisDownload;
  const canRetry = !!notice && notice.kind !== 'online' && notice.canRetry;
  // The check Try again asked for has ended. When it found the catalogue, its button went: focus, left nowhere, goes to
  // the theme picked, never to Download, which a held key would press.
  useEffect(() => {
    if (!retried.current || catalogueChecking) return;
    retried.current = false;
    const at = document.activeElement;
    if (downloadBlocked || (at && at !== document.body)) return;
    document.querySelector<HTMLInputElement>(`input[name="${CSS.escape(`${uid}-theme`)}"]:checked`)?.focus();
  }, [downloadBlocked, catalogueChecking, uid]);
  const chip = (o: ThemePickerOption) =>
    o.action === 'current'
      ? 'Current'
      : o.action === 'redesign'
        ? 'New copy'
        : o.action === 'download'
          ? 'Download'
          : verdictOf(o.id)?.verdict?.state === 'ok'
            ? 'Switch'
            : null;
  // Why the picked theme is a new project rather than a switch.
  const redesignWhy = option.refusal
    ? `${option.name} can’t take ${theme.name}’s place on this site, so it`
    : canSwitch
      ? `${option.name} is a different design, so it`
      : `This site is open read-only, so ${option.name}`;
  const what =
    option.action === 'current'
      ? 'Pick a theme to see it here before you change.'
      : option.action === 'switch'
        ? verdict?.state === 'ok' && brokenTitles.length
          ? `Part of ${brokenTitles.join(' and ')} doesn’t work in ${option.name}, so the switch is held. Preview it on your pages again to check, or keep ${theme.name}.`
          : verdict?.state === 'ok'
            ? `${option.name} restyles every page: its layouts, colors and fonts. ${kept} Nothing changes until you switch, and you can undo it.`
            : verdict
              ? `Whether this site can switch to ${option.name} couldn’t be checked. ${verdict.message}`
              : `Checking whether this site can switch to ${option.name}…`
        : option.action === 'redesign'
          ? `${redesignWhy} starts a new project from one of its site kits, with your site details, collections and pictures. This project and its pages stay as they are.`
          : downloadBlocked
            ? `${option.name} isn’t installed. ${downloadBlockedText(option.name, canRetry)}`
            : `${option.name} isn’t installed. Download it, then switch to it if this site can, or create a redesigned copy from it. This project stays as it is until you choose.`;

  return (
    <>
      <fieldset className="ss-theme-options" disabled={busy} onKeyDown={() => (pointer.current = false)}>
        <legend className="ss-theme-legend">Choose a theme</legend>
        {options.map((o) => {
          const label = chip(o);
          return (
            <label
              key={o.id}
              className="ss-theme-option"
              data-theme-option={o.id}
              data-theme-action={o.action}
              onPointerDown={() => (pointer.current = true)}
            >
              <input type="radio" name={`${uid}-theme`} value={o.id} checked={option.id === o.id} onChange={() => pick(o.id)} />
              {o.choice.kind === 'installed' ? (
                <ThemeCover theme={o.choice.theme} offers={installedReleaseOffers(catalogueView, o.choice.theme)} />
              ) : (
                <CatalogueCover choice={o.choice} />
              )}
              <span className="ss-theme-option-text">
                <span className="ss-theme-option-name">
                  <strong>{o.name}</strong>
                  {label && <span className="ss-theme-chip">{label}</span>}
                </span>
                <span className="ss-theme-option-desc">{o.description}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {(option.action === 'redesign' || option.action === 'download') && (
        <div className="ss-theme-preview" role="group" aria-label={`${option.name}, before you choose`}>
          {/* Its default kit as the release drew it, with each of its pages a click away. */}
          {(nextCovers || offeredCovers) && (
            <figure>
              {next ? <ThemeCover theme={next} offers={nextOffers} /> : offered && <CatalogueCover choice={offered} open />}
              <figcaption>
                {(nextCovers ?? offeredCovers)!.kit.name} site kit{' '}
                <button type="button" className="link-btn" aria-haspopup="dialog" onClick={() => setInspecting(true)}>
                  Preview pages
                </button>
              </figcaption>
            </figure>
          )}
          {/* A pack built without thumbnails has no layout to show: the sample takes the room. */}
          {next && !nextCovers && nextShot && (
            <figure>
              <img className="ss-theme-shot" src={nextShot} alt="" draggable={false} data-theme={next.id} />
              <figcaption>Example layout</figcaption>
            </figure>
          )}
        </div>
      )}
      {inspecting && nextCovers && next && (
        <KitCoverDialog
          name={nextCovers.kit.name}
          subtitle={`A site kit of the ${next.name} theme`}
          pages={nextCovers.pages}
          previews={previews}
          variation={installedVariation(next, nextCovers.kit.variation)}
          onClose={() => setInspecting(false)}
        />
      )}
      {inspecting && !next && offeredCovers && offered && (
        <KitCoverDialog
          name={offeredCovers.kit.name}
          subtitle={`A site kit of the ${offered.theme.name} theme`}
          pages={offeredCovers.pages}
          previews={previews}
          variation={offeredCovers.variation}
          onClose={() => setInspecting(false)}
        />
      )}
      {comparing && stillSwitch && comparison && next && (
        <ThemeCompare
          change={comparison}
          revision={revision}
          workspaceKey={opening}
          held={
            verdict?.state === 'ok'
              ? null
              : verdict
                ? `Whether this site can switch to ${next.name} couldn’t be checked. ${verdict.message}`
                : `Checking whether this site can still switch to ${next.name}…`
          }
          refused={refusal}
          brokenPages={brokenPages}
          onBrokenPages={onBrokenPages}
          busy={busy}
          onTake={() => void switchTo(next)}
          onClose={() => setComparing(false)}
        />
      )}
      {/* Said as it changes, so an answer to the check is heard without moving to the button it enables. */}
      <p className="ss-theme-what" id={`${uid}-what`} aria-live="polite">
        {what}
        {option.action === 'switch' && verdict && verdict.state !== 'ok' && (
          <>
            {' '}
            <button type="button" className="link-btn" onClick={() => recheck(option.id)}>
              Check again
            </button>
          </>
        )}
        {downloadBlocked && canRetry && (
          <>
            {' '}
            {/* Still focusable while it checks, so the key pressed on it keeps its place while the answer comes. */}
            <button
              type="button"
              className="link-btn"
              data-theme-retry=""
              aria-disabled={catalogueChecking || undefined}
              onClick={() => {
                if (catalogueChecking) return;
                retried.current = true;
                retry();
              }}
            >
              {catalogueChecking ? 'Checking…' : 'Try again'}
            </button>
          </>
        )}
      </p>
      {option.refusal && (
        <Disclosure className="ss-packs-fold" summary="Why it can’t switch in place">
          <span className="ss-theme-reason ss-packs-detail">{option.refusal}</span>
        </Disclosure>
      )}
      {refusal && (
        <p className="field-error" role="alert">
          {refusal} {theme.name} is still this site’s theme.
        </p>
      )}
      {downloadProblem && (
        <p className="field-error" role="alert">
          {downloadProblem.name} wasn’t downloaded. {downloadProblem.message}
        </p>
      )}
      {/* Whichever theme is picked: a download goes on, and stays in reach, while others are looked at. */}
      {download && (
        <p className="ss-theme-download" role="status">
          <Spinner decorative />
          <span>{download.canceling ? `Canceling the download of ${download.name}…` : downloadWords(download)}</span>
          {!download.landed && (
            <button type="button" className="link-btn" disabled={download.canceling} onClick={cancelDownload}>
              Cancel download
            </button>
          )}
          {download.progress?.phase === 'downloading' && download.progress.total > 0 && (
            <progress max={download.progress.total} value={download.progress.received} aria-hidden="true" />
          )}
        </p>
      )}
      <div className="ss-theme-confirm">
        {/* Kept focusable while the switch is on its way, so a refusal leaves focus where it was. */}
        {option.action === 'redesign' ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-theme-redesign={option.id}
            aria-describedby={`${uid}-what`}
            disabled={busy || !opening}
            onClick={() => redesign(option.id)}
          >
            Create a redesigned copy…
          </button>
        ) : option.action === 'download' ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-theme-download={option.id}
            aria-describedby={`${uid}-what`}
            disabled={!!download || !catalogue?.canDownload}
            onClick={() => offered && startDownload(offered)}
          >
            {thisDownload ? `Downloading ${option.name}…` : `Download ${option.name}`}
          </button>
        ) : (
          <>
            {/* Looking comes first: the switch is offered beside it, for when the preview can't be shown. */}
            {stillSwitch && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-theme-compare={option.id}
                aria-haspopup="dialog"
                aria-describedby={`${uid}-what`}
                // Kept, and focusable, while the comparison it opened is open and the switch is checked again, so focus
                // comes back to it.
                disabled={busy}
                aria-disabled={!switchable || undefined}
                onClick={() => switchable && setComparing(true)}
              >
                <Eye aria-hidden="true" />
                Preview on your pages
              </button>
            )}
            <button
              type="button"
              className={`btn btn-sm${stillSwitch ? '' : ' btn-primary'}`}
              data-theme-switch-to={option.id}
              disabled={option.action === 'current' || verdict?.state !== 'ok' || brokenTitles.length > 0}
              aria-disabled={busy || undefined}
              aria-describedby={`${uid}-what`}
              onClick={() => next && void switchTo(next)}
            >
              {busy ? 'Switching…' : 'Switch theme'}
            </button>
          </>
        )}
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => onClose()}>
          {download && !download.landed ? 'Close' : 'Cancel'}
        </button>
      </div>
      {/* Where the rest of the themes are: being read, a saved copy's, or online while the catalogue can't be reached. A
          check under way says nothing: its answer updates the list in place (#5137). */}
      {!catalogue && (
        <p className="ss-theme-more" role="status">
          <Spinner decorative /> Loading themes…
        </p>
      )}
      {notice && notice.kind !== 'online' && !downloadBlocked && (
        <p className="ss-theme-more" role="status" data-notice={notice.kind}>
          <span>{notice.message}</span>
          {notice.canRetry && (
            <button type="button" className="link-btn" disabled={notice.checking} onClick={retry}>
              {notice.checking ? 'Checking…' : 'Try again'}
            </button>
          )}
        </p>
      )}
    </>
  );
}

const NO_PAGES: Record<string, string> = {};
const NO_USES = new Map<string, TokenUsePlaces>();

/**
 * Site styles. With no theme installed at all (#5060) there are no styles to show or edit: the project is open
 * read-only for want of its theme, and the panel says so. An install brings the whole panel back, as a removal of the
 * last theme takes it away.
 */
export const SiteStyles = memo(function SiteStyles() {
  const snap = useDocumentSnapshot();
  useStore((s) => s.packs);
  return snap && !listThemes().length ? <NoThemeSiteStyles st={snap.state} /> : <ThemedSiteStyles />;
});

/** Site styles with no theme to read them from: the theme card's note, and any theme that couldn't be loaded. */
function NoThemeSiteStyles({ st }: { st: ProjectState }) {
  const refusedPacks = useStore((s) => s.packs.refused);
  const packsDir = useStore((s) => s.packs.userDir);
  const ownRefusal = refusedPacks.find((r) => (r.packId ?? r.dir.split(/[\\/]/).pop()) === st.site.themeId);
  const otherRefused = refusedPacks.filter((r) => r !== ownRefusal);
  return (
    <div className="side-panel-view ss-frame">
      <div className="panel-body ss ss-pane">
        <div className="ss-intro">
          <div className="ss-theme" data-missing="">
            <BlockedTheme
              st={st}
              name={st.site.themeId}
              missing
              ownRefusal={ownRefusal}
              pin={themePinProblem(st)}
              pinFix=""
              packsDir={packsDir}
            />
            <RefusedThemes refused={otherRefused.filter((r) => !r.dev)} missing packsDir={packsDir} />
            <RefusedThemes refused={otherRefused.filter((r) => r.dev)} missing dev />
          </div>
        </div>
      </div>
    </div>
  );
}

function ThemedSiteStyles() {
  const snap = useDocumentSnapshot();
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const [dev, setDev] = useState(false);
  useEffect(() => void api.app.info().then((i) => setDev(i.dev)), []);
  // And the theme release the project uses (#5353): moving to a newer one changes the theme's defaults, not its ID.
  const tokens = useMemo(
    () => (snap ? effectiveTokens(snap.state) : []),
    [snap?.state.tokens, snap?.state.site.themeId, snap?.state.themeLock.theme, loadedPacks] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Where and how much the project uses each style: walks of the whole site, worked out by the project worker as it
  // changes (#4301). Yours reads the same answer, so its counts and the places it names are always one state's.
  const usage = useProjectAnswer(tokenUsageQuery, snap?.state ?? null, tokenUsage, 'tokenUses');
  const uses = usage.value?.places ?? NO_USES;
  const [openText, setOpenText] = useState<string | null>(null);
  // The Elements row shown open: one at a time, as Text's rows; Project health opens the one its finding is about.
  const [openElement, setOpenElement] = useState<ElementDefaultTag | null>(null);
  // Type scale (#5907): whether its comparison is open, the scale the pointer is on (drawn in the sample and shown on the
  // canvas, never saved), and the width the sample is drawn at when the owner picks one (null: the canvas's).
  const [scaleOpen, setScaleOpen] = useState(false);
  const [pointedScale, setPointedScale] = useState<TypeScaleChoice | null>(null);
  const [sampleWidth, setSampleWidth] = useState<'phone' | 'desktop' | null>(null);
  const canvasWidth = useStore((s) => s.viewport);
  const shownPageId = useStore((s) => s.pageId);
  // The canvas changing width takes the sample with it.
  useEffect(() => setSampleWidth(null), [canvasWidth]);
  const pointed = useRef<{ now: TypeScaleChoice | null; held: TypeScaleChoice | null }>({ now: null, held: null });
  // The sample's width in the dock, which its page column is drawn down to fit.
  const [sampleBox, setSampleBox] = useState(0);
  const sampleWatch = useRef<ResizeObserver | null>(null);
  const sampleRef = useCallback((el: HTMLDivElement | null) => {
    sampleWatch.current?.disconnect();
    sampleWatch.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(([e]) => setSampleBox(Math.round(e.contentRect.width)));
    watch.observe(el);
    sampleWatch.current = watch;
  }, []);
  // Escape takes the scale pointed at off the canvas, wherever focus is; it shows again once the pointer moves to another.
  useEffect(
    () =>
      onEditorEscape(() => {
        const p = pointed.current;
        if (!p.now) return false;
        [p.held, p.now] = [p.now, null];
        pointTokens(null);
        setPointedScale(null);
        return true;
      }),
    []
  );
  // The panel going takes the scale pointed at off the canvas.
  useEffect(() => () => void pointTokens(null), []);
  // Type scale choices, one at a time: the arrow keys choose as they move, faster than a choice saves. Each is planned
  // against the project as the one before it left it; a choice overtaken while it waits is skipped for the newest.
  // The toast the last choice raised gives way to the next one's rather than stacking under it.
  const scaleRun = useRef<{ busy: Promise<void>; seq: number; toast: number | null; after: { opening: string; revision: number } | null }>({
    busy: Promise.resolve(),
    seq: 0,
    toast: null,
    after: null
  });
  // The choice being saved: the radios follow it at once, so focus and the checked option never part while it saves. Once
  // saved it carries its revision, and counts only until the panel shows that revision.
  const [pendingScale, setPendingScale] = useState<{ choice: string; opening: string; revision?: number } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const uid = useId();
  // On a site with a dark palette, Colors shows and edits one palette at a time: the one the canvas previews, however
  // it was chosen (here, the toolbar's Preview colors, the site's own Light/Dark switch), and on System this computer's.
  // This computer's setting as the panel last showed it: a change while it is hidden takes no field it holds away.
  const previewScheme = useStore((s) => s.previewScheme);
  const deviceDark = useShownValue(useDeviceDark(), usePanelHidden());
  const dual = hasDarkPalette(snap?.state.tokens);
  const palette: PaletteScheme = measuringScheme(undefined, dual, previewScheme, deviceDark) ?? 'light';
  // Each palette has its own colour fields: a colour typed in one and shown on the canvas goes with them when the
  // other is shown (the other fields stay); everything typed goes with the panel.
  const paletteIds = useRef(new Set<string>());
  paletteIds.current = new Set(tokens.filter((t) => t.group === 'color').map((t) => t.id));
  useEffect(() => () => endTypedPreviews((id) => paletteIds.current.has(id)), [palette]);
  useEffect(() => () => endTypedPreviews(), []);
  const darkTokens = useMemo(
    () => (snap ? effectiveTokens(snap.state, 'dark') : []),
    [snap?.state.tokens, snap?.state.site.themeId, snap?.state.themeLock.theme, loadedPacks]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const shownTokens = palette === 'dark' ? darkTokens : tokens;
  // Which paired colours the theme sets against each other, and whether they are readable as they stand, in the
  // palette shown; and in the other one, so a pair spoiled there is never out of sight.
  // The theme's pairs, and those the site's element defaults make (#5386), checked alike.
  const themePairs = snap ? siteTheme(snap.state).contrastPairs : undefined;
  const elementTokens = snap?.state.tokens.elementDefaults;
  const pairs = useMemo(
    () =>
      snap ? [...(themePairs ?? []), ...elementContrastPairs({ elementDefaults: elementTokens }, tokens, themePairs ?? [])] : undefined,
    [themePairs, elementTokens, tokens] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const contrast = useMemo(() => buildContrastModel(shownTokens, pairs), [shownTokens, pairs]);
  const otherContrast = useMemo(
    () => (dual ? buildContrastModel(palette === 'dark' ? tokens : darkTokens, pairs) : null),
    [dual, palette, tokens, darkTokens, pairs]
  );
  const contrastStatus = useContrastStatus(contrast);
  // Project health's way to a colour pair: its palette shown (and previewed), then Colors opened at the colour.
  useEffect(() => {
    const onShow = (e: Event) => {
      const { scheme, token, element } = (e as CustomEvent<ShowColors>).detail ?? { scheme: 'light' };
      if (hasDarkPalette(getState().snapshot?.state.tokens)) setState({ previewScheme: scheme });
      // An element default's colour (#5386): its row in Elements, at the colour it chose.
      if (element) return (setOpenElement(element), openSection('tok-elements', { focus: `[data-element-field="${element}:color"]` }));
      // At the colour's contrast, in its picker's details, as the palette's own contrast summary opens it.
      if (token) openColor(token, 'contrast');
      else openSection('tok-color', {});
    };
    window.addEventListener(SHOW_COLORS_EVENT, onShow);
    return () => window.removeEventListener(SHOW_COLORS_EVENT, onShow);
  }, []);
  // What a reset just did, for the status region; a repeat of the same words still changes the text, so it is read again.
  const [said, setSaid] = useState('');
  const packs = useStore((s) => s.packs);
  // The release the site is on too (#5353): moving to one that adds a button style adds its control.
  const themeButtons = useMemo(
    () => buttonStyleIds(snap ? siteTheme(snap.state).tokens : []),
    [snap?.state.site.themeId, snap?.state.themeLock.theme, packs] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const hasButtons = hasButtonStyles(themeButtons);
  const tabs = useMemo(() => sectionsFor(hasButtons), [hasButtons]);
  const frameRef = useRef<HTMLDivElement>(null);
  /** The section's own element, found in this panel: `part` is row, section, back, heading or panel. */
  const partOf = (part: string, id: string) =>
    frameRef.current?.querySelector<HTMLElement>(`#${CSS.escape(`${SECTION_ID}-${part}-${id}`)}`) ?? null;
  // One kind of style at a time, or none while the list shows. A section the theme no longer has (Buttons) shows the list.
  const [chosenTab, setChosenTab] = useState<string | null>(readSection);
  const shownTab = chosenTab && tabs.some((t) => t.id === chosenTab) ? chosenTab : null;
  // Where focus goes once the next render is drawn: the back button of a section just opened from its row, or the row of
  // one just left.
  const focusNext = useRef<{ part: 'row' | 'back'; id: string } | null>(null);
  // A section that goes while focus is in it or on its row (Buttons, when an undo or a change of theme takes the button styles away):
  // the list shows in its place, with focus on its first row, so the keyboard keeps its place in the panel. Focus
  // anywhere else stays put.
  const focusedIn = useRef<{ el: HTMLElement; id: string } | null>(null);
  const onFrameFocus = useCallback((e: React.FocusEvent) => {
    const el = e.target as HTMLElement;
    // A control in a section, or the section's own row in the list (Buttons' row goes with it).
    const id = el.closest<HTMLElement>('.ss-section, .ss-section-row[data-section]')?.dataset.section;
    focusedIn.current = id ? { el, id } : null;
  }, []);
  // Focus that leaves a control while it is still in the panel (for another control, or for nowhere, as a click on the
  // canvas takes it) forgets it, so a later change of theme never pulls focus back into the list.
  const onFrameBlur = useCallback((e: React.FocusEvent) => {
    const el = e.target as HTMLElement;
    setTimeout(() => {
      if (focusedIn.current?.el === el && el.isConnected && document.activeElement !== el) focusedIn.current = null;
    });
  }, []);
  useLayoutEffect(() => {
    if (chosenTab && !shownTab) {
      // Forgotten, so a later change of theme never opens it again by itself.
      setChosenTab(null);
      keepSection(null);
    }
    const gone = focusedIn.current;
    if (!gone || tabs.some((t) => t.id === gone.id) || gone.el.isConnected) return;
    focusedIn.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    frameRef.current?.querySelector<HTMLElement>('.ss-section-row')?.focus();
  }, [tabs]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    partOf(next.part, next.id)?.focus();
  });
  // Another kind of style shown takes the scale pointed at off the canvas: its choices are out of view.
  useEffect(() => {
    if (shownTab === 'tok-text' || !pointed.current.now) return;
    pointed.current = { now: null, held: null };
    setPointedScale(null);
    pointTokens(null);
  }, [shownTab]);
  // A text style opened (from its row, from Exact sizes, from Review) comes into view whole under the scale's row, which
  // stays at the top of the pane, so its fields show with its name.
  useEffect(() => {
    if (!openText) return;
    const frame = requestAnimationFrame(() =>
      frameRef.current
        ?.querySelector(`#${CSS.escape(`${SECTION_ID}-panel-tok-text`)} [data-token-id="${CSS.escape(openText)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    );
    return () => cancelAnimationFrame(frame);
  }, [openText]);
  const chooseTab = useCallback((id: string) => {
    setChosenTab(id);
    keepSection(id);
  }, []);
  // Opened from elsewhere (a change in Review, Project health, Get started, a result in chat): its section is shown, then
  // the control asked for is brought into view in its pane and focused, or the section's back button when none was named.
  const [landing, setLanding] = useState<{ id: string; focus?: string; pick?: string } | null>(null);
  /** A section chosen from its row in the list: shown, with focus on its back button. */
  const openFromList = (id: string) => {
    setLanding(null);
    chooseTab(id);
    focusNext.current = { part: 'back', id };
  };
  /** Back to the list, with focus on the row of the section left. */
  const backToList = (id: string) => {
    setLanding(null);
    setChosenTab(null);
    keepSection(null);
    focusNext.current = { part: 'row', id };
  };
  const tabsNow = useRef(tabs);
  tabsNow.current = tabs;
  // Listening from the render that draws the panel, so a request sent as it first shows is heard.
  useLayoutEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<string | { id: string; scroll?: boolean; focus?: string; pick?: string }>).detail;
      const { id, scroll = true, focus, pick } = typeof detail === 'string' ? { id: detail } : (detail ?? { id: '' });
      // Only a section this theme has (Buttons only when it declares a button style).
      if (!tabsNow.current.some((t) => t.id === id)) return;
      chooseTab(id);
      // A later request, or leaving for the list, takes the place of one still on its way.
      setLanding(scroll ? { id, focus, pick } : null);
    };
    window.addEventListener(OPEN_SECTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SECTION_EVENT, onOpen);
  }, [chooseTab]);
  useLayoutEffect(() => {
    if (!landing) return;
    // Asked for from another panel, Site styles may still be on its way into the column: wait a few frames for it.
    let frame = 0;
    let tries = 0;
    const land = () => {
      const pane = partOf('panel', landing.id);
      // The section left meanwhile (back to the list, or gone with the theme's button styles): nothing to land on.
      if (!pane || pane.closest<HTMLElement>('.ss-section')?.hidden !== false) return;
      if (!pane.getClientRects().length) return void (tries++ < 20 && (frame = requestAnimationFrame(land)));
      const control = (landing.focus && pane.querySelector<HTMLElement>(landing.focus)) || null;
      // A row with nothing of its own to focus (a shadow, while its group is not edited as CSS) is still brought into
      // view, with focus on the section's back button.
      const row = control ? null : /^\[data-token-id="[^"]*"\]/.exec(landing.focus ?? '')?.[0];
      const target = control ?? (row ? pane.querySelector<HTMLElement>(row) : null);
      const behavior: ScrollBehavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      const box = pane.getBoundingClientRect();
      // A target whose row is already wholly in view stays where it is, so nothing above it (the theme card at the top
      // of Basics) is scrolled under the section's head (#5217). A row taller than the pane needs only the target in view.
      const rowOf = target?.closest<HTMLElement>('[data-ss-row], [data-token-id]');
      const rowBox = (rowOf && pane.contains(rowOf) ? rowOf : target)?.getBoundingClientRect();
      const shown = rowBox && (rowBox.height > box.height ? target!.getBoundingClientRect() : rowBox);
      const inView = !!shown && shown.top >= box.top && shown.bottom <= box.bottom;
      // A little below the section's head, so the row's name above its control is in view too.
      const top = target ? target.getBoundingClientRect().top - box.top + pane.scrollTop - 40 : 0;
      // In view, an earlier jump's smooth scroll still under way is stopped where it is, or it would carry this one off.
      pane.scrollTo(inView ? { top: pane.scrollTop, behavior: 'instant' } : { top: Math.max(0, top), behavior });
      if (control) control.focus({ preventScroll: true });
      if (!control || document.activeElement !== control) partOf('back', landing.id)?.focus({ preventScroll: true });
      // Where the author landed, ringed briefly: the row in view stays put (above), and a focused swatch shows no ring
      // to a pointer, so without it nothing says which of the pane's controls this is.
      if (target) markLocated(rowOf && pane.contains(rowOf) ? rowOf : target);
      // A colour's swatch, asked for at a part of its picker: the picker opens there, from the swatch it returns to.
      if (control && landing.pick !== undefined && control.matches('[data-color-pick]'))
        control.dispatchEvent(new CustomEvent(OPEN_PICK_EVENT, { detail: landing.pick }));
    };
    frame = requestAnimationFrame(land);
    return () => cancelAnimationFrame(frame);
  }, [landing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Layout groups whose sizes are shown as CSS, switched from the group's heading.
  const [cssGroups, setCssGroups] = useState<Set<string>>(() => new Set());
  const say = useCallback((text: string) => setSaid((prev) => (prev === text ? `${text} ` : text)), []);
  // Samples are drawn in the project's imported files and its theme's fonts, which the editor loads under names of its own.
  const shownStack = usePreviewStack();
  // Make a palette from brand: whether its fold is open, and a way in asked for from the palette switch above it.
  const [harmonyOpen, setHarmonyOpen] = useState(false);
  const [harmonyAsk, setHarmonyAsk] = useState<{ scope: PaletteScope; n: number } | null>(null);
  if (!snap) return null;
  const st = snap.state;
  const theme = siteTheme(st);
  const overrides = st.tokens.overrides;
  const byId = (id: string) => tokens.find((t) => t.id === id);
  /** A style as History names its change (#6140): "Brand color", "Small spacing", or its id when it is not found. */
  const nameOf = (id: string) => ((t) => (t ? styleName(t.label, t.group) : id))(byId(id));
  // The style variation the site's styles start from (TokensDoc.variation, #4064): the values it gave are where the
  // site's own changes are counted from and go back to, as the theme's are for every style it leaves alone.
  const start = recordedVariation(st.tokens);
  const fromVariation = (id: string) => !!start && Object.hasOwn(start.tokens, id) && theme.tokens.some((t) => t.id === id);
  const baseTokens = start ? theme.tokens.map((t) => (fromVariation(t.id) ? { ...t, value: start.tokens[t.id] } : t)) : theme.tokens;
  /** Where a change of a style goes back to, for its reset's words. */
  const resetFrom = (id: string): ResetFrom => (fromVariation(id) ? { variation: start!.name } : 'theme');
  const themeValue = (id: string) => (baseTokens.find((t) => t.id === id) ?? st.tokens.custom.find((t) => t.id === id))?.value;
  /** Two values of a style alike as the panel shows them: a text style metric by metric. */
  const alike = (id: string, a: unknown, b: unknown) =>
    byId(id)?.group === 'text'
      ? TEXT_METRICS.every((k) => sameValue(metricOf(a as TextStyleValue, k), metricOf(b as TextStyleValue, k)))
      : sameValue(a, b);
  const ownValue = (id: string) => theme.tokens.find((t) => t.id === id)?.value;
  /** A theme style's value now: the site's own, or the theme's. */
  const nowValue = (id: string) => (Object.hasOwn(overrides, id) ? overrides[id] : ownValue(id));
  // A saved override that happens to equal the theme's value (or the variation's) is not a change the owner can see. A
  // style a variation set and something since put back to the theme's (a reset by the assistant, a type scale) is one.
  const changed = (id: string) => {
    // Your own styles have no theme value to differ from, or to go back to.
    if (!theme.tokens.some((t) => t.id === id) || (!Object.hasOwn(overrides, id) && !fromVariation(id))) return false;
    return !alike(id, nowValue(id), themeValue(id));
  };
  /** Save a change of a style a variation set: refused if the project moved on, so it never overwrites a newer variation. */
  const setOnVariation = (ops: Op<'token.set'>[], id: string) =>
    sendTokens(st, ops, () => commitOps(ops, `Change ${nameOf(id)}`, undefined, snap.revision));
  /**
   * Put a style back where the site's styles start: the theme's value, or the variation's as it gave it. A text style's
   * value is merged metric by metric with the one it replaces, so it is put back from none at all, in the same step.
   */
  const reset = (id: string) => {
    if (!fromVariation(id)) return set(id, null);
    if (byId(id)?.group !== 'text') return setOnVariation([{ type: 'token.set', tokenId: id, value: start!.tokens[id] }], id);
    const value = textMetrics(baseTokens, id) ?? start!.tokens[id];
    return setOnVariation(
      [
        { type: 'token.set', tokenId: id, value: null },
        { type: 'token.set', tokenId: id, value }
      ],
      id
    );
  };
  // The look the site's values match now, over every style a variation sets: the variation's values (the theme's where it
  // leaves one alone), or the theme's own (''). The one the site starts from wins a tie.
  const lookInUse = ((): string | null => {
    const variations = theme.styleVariations ?? [];
    const ids = [...new Set(variations.flatMap((v) => Object.keys(v.tokens)))].filter((id) => theme.tokens.some((t) => t.id === id));
    const matches = (vals?: Record<string, unknown>) =>
      ids.every((id) => alike(id, nowValue(id), vals && Object.hasOwn(vals, id) ? vals[id] : ownValue(id)));
    const looks = [{ id: '', tokens: undefined }, ...variations].sort(
      (a, b) => Number(b.id === (start?.id ?? '')) - Number(a.id === (start?.id ?? ''))
    );
    return looks.find((v) => matches(v.tokens))?.id ?? null;
  })();
  /**
   * A change of a site style, shown on the canvas at once and handed to its save (lib/token-preview); a picker shows
   * its own picks. Resolves to the save's result, or null when it was refused.
   */
  const send = (op: Op<'token.set'>, label: string, key?: string, by?: 'picker') =>
    sendTokens(
      getState().snapshot?.state,
      [op],
      // One site style's saves go one at a time, the newest waiting (saveInLane): a font axis tapped never queues them.
      // A text style's fields are saved as patches of it (its size, its weight), each a lane of its own, so a newer
      // patch of one field never takes the place of another's.
      () => saveInLane(tokenLane(op), () => commitOps([op], label, key)) as ReturnType<typeof commitOps>,
      by !== 'picker'
    );
  /** A picker's changes merge with each other, never with a typed value: undo returns to what was typed. */
  const set = (id: string, value: unknown, by?: 'picker') =>
    send({ type: 'token.set', tokenId: id, value }, `Change ${nameOf(id)}`, by ? `token:${id}:${by}` : `token:${id}`, by);
  /** Linking and unlinking are steps of their own, so undo always returns to the link before. */
  const relink = (id: string, value: unknown) => send({ type: 'token.set', tokenId: id, value }, `Change ${nameOf(id)}`);
  /** A value being typed for a site style, shown on the canvas as it is typed (null: nothing to show). */
  const live = (id: string, value: unknown) => showTyped(getState().snapshot?.state, { type: 'token.set', tokenId: id, value }, value);
  const group = (g: TokenDef['group']) => tokens.filter((t) => t.group === g);
  // The button styles have one place in the panel, Buttons: Text and Layout leave them out. The secondary button's
  // colours are colours like any other, in Colors as well.
  const buttonIds = buttonOnlyIds(themeButtons);
  const listed = (g: TokenDef['group']) => group(g).filter((t) => !buttonIds.includes(t.id));
  /** A Layout group's rows: the site grid's styles have a group of their own there, Grid, whatever group they are filed in. */
  const layoutListed = (g: TokenDef['group']) => listed(g).filter((t) => !isGridStyle(t.id));
  /** Take a suggested text color: one change of its own, refused if the project moved on while the author chose. */
  const chooseReadable = (s: ForegroundSuggestion, trigger: HTMLElement) => {
    const label = nameOf(s.token);
    // The offer goes once it is taken, so focus moves to the colour's own row, or to Brand in Basics, or in a colour's
    // picker to its value.
    const row = trigger.closest('[data-ss-row]');
    const panel = trigger.closest('.ss-pane');
    const pop = trigger.closest<HTMLElement>('.color-pop');
    const op: Op<'token.set'> = {
      type: 'token.set',
      tokenId: s.token,
      value: s.value,
      ...(palette === 'dark' ? { scheme: 'dark' as const } : {})
    };
    void sendTokens(snap.state, [op], () =>
      commitOps([op], `Use a readable ${label}${palette === 'dark' ? ' (dark colors)' : ''}`, undefined, snap.revision)
    );
    // Brand's value is plain text while it follows another colour: then its "Use its own color" button is what can take focus.
    refocus(
      trigger,
      row,
      null,
      () =>
        (pop?.isConnected ? (pop.querySelector<HTMLElement>(PICK_AT.value) ?? pop) : null) ??
        panel?.querySelector<HTMLElement>('.ss-color.compact input.ss-hex, .ss-color.compact .ss-follows .link-btn') ??
        null
    );
  };
  /**
   * Open a colour's picker in Colors and put focus on its value, or, when it follows another colour, on what it links
   * to. `scheme` names the palette whose colour it is, when that is not the one shown.
   */
  const jumpTo = (id: string, scheme?: 'light' | 'dark') =>
    openColor(id, refOf((scheme === 'light' ? byId(id) : shownById(id))?.value) ? 'link' : 'value');
  /** Open where a changed style is edited, from its line in the review: its row, its text style, or its font in Basics. */
  const jumpToToken = (id: string) => {
    const t = byId(id);
    if (!t) return;
    const at = `[data-token-id="${CSS.escape(id)}"]`;
    if (buttonIds.includes(id)) return void openSection('tok-buttons', { focus: `${at} :is(select, input)` });
    if (t.group === 'color') {
      // Review lists the light colors: on a site with both palettes, its link shows the light one, and says so there.
      if (dual && palette === 'dark') choosePalette('light');
      return jumpTo(id, dual ? 'light' : undefined);
    }
    // A shadow's own value is edited as CSS: its group's CSS opens, at its field.
    if (t.group === 'shadow') setCssGroups((prev) => (prev.has('shadow') ? prev : new Set(prev).add('shadow')));
    if (t.group === 'text') return void (setOpenText(id), openSection('tok-text', { focus: `${at} .ss-text-toggle` }));
    if (t.group === 'font') return void openSection('tok-basics', { focus: `${at} select` });
    openSection('tok-layout', { focus: `${at} :is(input, select, textarea, button:not(.reset-dot))` });
  };
  const changedIds = tokens.map((t) => t.id).filter(changed);
  // The site's own motion style, which Review lists beside them and Reset all removes (token.resetAll, #3510).
  const ownMotion = siteMotion(st.tokens);
  // How web fonts load (#4528): Review lists the families that load their own way, and Reset all puts them back to swap.
  const loadingChoices = Object.entries(
    st.tokens.fontDisplay && typeof st.tokens.fontDisplay === 'object' && !Array.isArray(st.tokens.fontDisplay) ? st.tokens.fontDisplay : {}
  ).filter((e): e is [string, FontDisplay] => isFontDisplay(e[1]) && e[1] !== DEFAULT_FONT_DISPLAY);
  const loadingName = (key: string) =>
    projectFontFamilies(st).find((f) => fontDisplayKey(f.family) === key)?.family ??
    installedFonts(st).find((f) => fontDisplayKey(f.family) === key)?.name ??
    key;
  // The site's element defaults (#5386): Review lists the elements that have one, and Reset all removes them.
  // As the document holds them, so one left linking to a style the theme no longer has is listed too, and reset.
  const storedElements = st.tokens.elementDefaults as Record<string, unknown> | undefined;
  const ownElements = ELEMENT_DEFAULT_TAGS.filter((tag) => {
    const row = storedElements?.[tag];
    return !!row && typeof row === 'object' && Object.keys(row).length > 0;
  });
  const changesCount = changedIds.length + (ownMotion ? 1 : 0) + (loadingChoices.length ? 1 : 0) + (ownElements.length ? 1 : 0);
  const themeMotionWords = ((m) => (m ? describeMotion(m) : 'none'))(themeMotion(st));
  // A dark palette that was made (shown, or kept while the site has one palette) is made again by Reset all. Colours
  // only brought by imported components, for a palette never turned on, are not one.
  const remakesDark = !!st.tokens.darkOverrides && !st.tokens.darkPending;
  const resetAll = (e: React.MouseEvent<HTMLButtonElement>) => {
    const panel = e.currentTarget.closest('.ss-pane');
    const trigger = e.currentTarget;
    // The site's own motion style goes back to the theme's too (token.resetAll).
    const n = changesCount;
    // It resets whatever the project holds, so it is refused if that moved on from what Review listed.
    void applyOps([{ type: 'token.resetAll' }], 'Use theme defaults', undefined, snap.revision).then(
      (ok) =>
        ok &&
        say(
          `${plural(n, 'change', 'changes')} put back to ${theme.name}.${remakesDark ? ' Dark colors remade from the light ones.' : ''} You can undo this.`
        )
    );
    // The changes bar goes with the reset: focus moves to the theme, the next thing down, not back to the top.
    refocus(
      trigger,
      null,
      null,
      () => panel?.querySelector<HTMLElement>('.ss-theme-change, .ss-color.compact input.ss-hex') ?? backOf(panel)
    );
  };
  const hex = (id: string) => resolveColor(tokens, byId(id)?.value);
  const themeHex = (id: string) => resolveColor(baseTokens, themeValue(id));
  // Colours as the palette shown has them. In the dark palette a colour is changed when it has a dark value of its
  // own, and going back shows its light colour again.
  const darkOwn = st.tokens.darkOverrides ?? {};
  const shownById = (id: string) => shownTokens.find((t) => t.id === id);
  const shownHex = (id: string) => resolveColor(shownTokens, shownById(id)?.value);
  const shownChanged = (id: string) => (palette === 'dark' ? Object.hasOwn(darkOwn, id) : changed(id));
  const setShown = (id: string, value: unknown, by?: 'picker') =>
    palette === 'dark'
      ? send(
          { type: 'token.set', tokenId: id, value, scheme: 'dark' },
          `Change ${nameOf(id)} (dark colors)`,
          by ? `token:dark:${id}:${by}` : `token:dark:${id}`,
          by
        )
      : set(id, value, by);
  const relinkShown = (id: string, value: unknown) =>
    palette === 'dark'
      ? send({ type: 'token.set', tokenId: id, value, scheme: 'dark' }, `Change ${nameOf(id)} (dark colors)`)
      : relink(id, value);
  /** The palette shown's op for a colour, to show a pick or typed colour on the canvas as it comes. */
  const shownOp = (id: string, value: unknown): Op<'token.set'> =>
    palette === 'dark' ? { type: 'token.set', tokenId: id, value, scheme: 'dark' } : { type: 'token.set', tokenId: id, value };
  const liveShown = (id: string, value: unknown) => showTyped(getState().snapshot?.state, shownOp(id, value), value);
  const previewPick = (id: string, value: string) =>
    previewTokens(tokenPreviewId(shownOp(id, value)), getState().snapshot?.state, [shownOp(id, value)]);
  /** Show and edit one palette, and preview it on the canvas. */
  const choosePalette = (p: PaletteScheme) => setState({ previewScheme: p });
  const fontStack = (id: string) => resolvedText(tokens, id);
  // The palette maker's examples are small pages of this site: its name and first words, in its own fonts.
  const siteLook = {
    name: st.site.name || 'Your site',
    line: siteLine(st.site.name, st.site.description),
    display: shownStack(fontStack('font.display') || fontStack('font.body')),
    body: shownStack(fontStack('font.body'))
  };
  /** The font a text style is drawn in here: its own, or Body's for one that takes the font of the text around it. */
  const textStack = (v: TextStyleValue): string => {
    if (inheritsFont(v.family)) {
      const body = textMetrics(tokens, 'text.body', themeValue('text.body'));
      return body && !inheritsFont(body.family) ? textStack(body) : fontStack('font.body');
    }
    const ref = refOf(v.family);
    return ref ? fontStack(ref) : String(v.family);
  };
  /**
   * A text style's size at a window width, in pixels. One in em follows the text around it, worked out here from Body,
   * the text it most often sits in.
   */
  const sizeAt = (id: string, size: string, width: number): number | null => {
    const em = emOf(size);
    // Any other size with a term in em (inside clamp()) is shown as written.
    if (em === null) return hasEm(size) ? null : sizeAtWidth(size, width);
    const body = textMetrics(tokens, 'text.body', themeValue('text.body'));
    // Body itself, and a Body in em, are relative to the page's 16px.
    const bodyEm = body ? emOf(body.size) : null;
    const base = id === 'text.body' || !body ? 16 : bodyEm !== null ? bodyEm * 16 : sizeAtWidth(body.size, width);
    return base === null ? null : Math.round(em * base * 10) / 10;
  };
  const colors = group('color');
  const colorIds = colors.map((t) => t.id);
  const fontIds = group('font').map((t) => t.id);
  /** Colours that already follow `id`, directly or through another colour: linking to them would loop. */
  const followers = (id: string): Set<string> => tokenFollowers(shownTokens, id, 'color');

  /** The palette's other colours, as its picker offers them to copy. */
  const colorPresets = (id: string) =>
    colorIds
      .filter((c) => c !== id && !!shownHex(c) && !followsText(shownHex(c)))
      .map((c) => ({ id: c, label: byId(c)?.label ?? c, value: shownHex(c)! }));

  /** What this project sets directly to a style, grouped by where it is. */
  const usesOf = (id: string) => {
    const u = uses.get(id);
    // The styles that follow it as the theme has them, and any saved link the theme no longer declares a style for.
    const linkedIds = new Map(
      tokens
        .filter((x) => refOf(x.value) === id || refOf((x.value as TextStyleValue | undefined)?.family) === id)
        .map((x) => [x.id, x.label])
    );
    for (const [k, label] of u?.styles ?? []) if (!linkedIds.has(k)) linkedIds.set(k, label);
    const linked = [...linkedIds.values()];
    const lines: Array<[string, string[]]> = [
      ['Pages', [...(u?.pages.values() ?? [])]],
      ['Shared', [...(u?.shared.values() ?? [])]],
      ['Components', [...(u?.components.values() ?? [])]],
      ['Style presets', [...(u?.presets.values() ?? [])]],
      ['Styles', linked],
      ['Dark colors', [...(u?.dark.values() ?? [])]],
      ['Elements', [...(u?.elements.values() ?? [])]]
    ];
    const filled = lines.filter(([, names]) => names.length);
    return { count: filled.reduce((n, [, names]) => n + names.length, 0), lines: filled };
  };
  const usesBlock = (id: string) => {
    // Not worked out yet (the panel's first showing): said, rather than shown as unused.
    if (!usage.value)
      return (
        <div className="ss-uses-block">
          <div className="ss-detail-label">Set directly in this project</div>
          <p className="ss-none">Looking for where it is used…</p>
        </div>
      );
    const { lines, count } = usesOf(id);
    // A theme's own value set nowhere by hand is simply in use where the theme puts it, which the rows above say:
    // nothing to list, so nothing is shown.
    // Nor for a text style the sections named above it read.
    if (!lines.length && (theme.tokens.some((x) => x.id === id) || usage.value.textReach[id]?.sections.length)) return null;
    return (
      <div className="ss-uses-block">
        <div className="ss-detail-label">Set directly in this project{count ? ` (${count})` : ''}</div>
        {lines.length ? (
          <dl className="ss-uses">
            {lines.map(([k, names]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{names.join(', ')}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="ss-none">Not used anywhere yet.</p>
        )}
      </div>
    );
  };

  /** Which sections of the site can read a text style, and where they show (#6934). */
  const reachBlock = (id: string) => {
    // Not worked out yet: the block under it says so.
    if (!usage.value) return null;
    const direct = usesOf(id).lines.some(([k]) => k === 'Pages' || k === 'Shared' || k === 'Style presets' || k === 'Elements');
    const { lead, list, base } = textStyleReachText(usage.value.textReach[id], direct);
    if (!lead && !base) return null;
    return (
      <div className="ss-uses-block ss-reach">
        <div className="ss-detail-label">On this site</div>
        {lead && <p className="ss-theme-use">{lead}</p>}
        {list.length > 0 && (
          <ul className="ss-reach-list">
            {list.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        {base && <p className="ss-theme-use">{base}</p>}
      </div>
    );
  };

  /** A changed style's name in the review list; layout steps share names ("Medium"), so they carry their group. */
  const reviewName = (id: string) => {
    if (buttonIds.includes(id))
      return `Buttons: ${id === themeButtons.radius ? 'Corners' : id === themeButtons.text ? 'Label' : 'Secondary edge width'}`;
    const t = byId(id);
    if (isGridStyle(id)) return `Grid: ${t?.label ?? id}`;
    const g = LAYOUT_GROUPS.find((x) => x.group === t?.group);
    return g ? `${g.label}: ${t?.label}` : (t?.label ?? id);
  };
  /** One readable value: a font by name, a size in px, a link by the colour it follows. */
  const show = (group: TokenDef['group'], k: TextMetric | null, v: unknown): string => {
    const ref = refOf(v);
    if (ref)
      return k === 'family' || group === 'font'
        ? (byId(ref)?.label ?? 'a style that is no longer available')
        : `same as ${byId(ref)?.label ?? 'a style that is no longer available'}`;
    if (k === 'family' || group === 'font') return inheritsFont(v) ? INHERITED_FONT : familyName(String(v));
    if (group === 'color' && typeof v === 'string' && followsText(v)) return followsTextWords(v);
    if (k === 'size') return friendlySize(String(v), true);
    if ((group === 'space' || group === 'container' || group === 'radius') && k === null) return friendlySize(String(v));
    if (k === 'weight') return weightName(Number(v));
    if (k === 'transform') return (CASES.find(([c]) => c === (v ?? 'none'))?.[1] ?? String(v)).toLowerCase();
    if (k === 'features' || k === 'variations') return describeSettings(v, k);
    return String(v ?? '');
  };
  /** What changed in a style, metric by metric for text styles: "size 48px (theme 36–58px)". */
  const differences = (id: string): Array<{ what: string; now: string; was: string; nowColor?: string; wasColor?: string }> => {
    const t = byId(id);
    if (!t) return [];
    if (t.group === 'text') {
      const v = textMetrics(tokens, id, themeValue(id)) ?? undefined;
      const b = themeValue(id) as TextStyleValue;
      return TEXT_METRICS.filter((k) => !sameValue(metricOf(v, k), metricOf(b, k))).map((k) => ({
        what: METRIC_NAMES[k],
        now: show('text', k, metricOf(v, k)),
        was: show('text', k, metricOf(b, k))
      }));
    }
    // A colour is shown as itself beside its value, so a change can be judged without reading hex.
    // One that follows the text around it has no colour of its own to show: its words say it.
    const chip = (v: string) => (followsText(v) ? undefined : v);
    const colorsOf = t.group === 'color' ? { nowColor: chip(hex(id)), wasColor: chip(themeHex(id)) } : {};
    // With two palettes, a colour's line says which it is: Review lists the light ones.
    return [
      {
        what: t.group === 'color' && dual ? 'light' : '',
        now: id === GRID_COLUMNS ? columnsText(t.value) : show(t.group, null, t.value),
        was: id === GRID_COLUMNS ? columnsText(themeValue(id)) : show(t.group, null, themeValue(id)),
        ...colorsOf
      }
    ];
  };

  /** The colours whose pickers hold the fix for what is hard to read, in the palette shown. */
  const fixOwners = contrastOwners(contrast);

  /** What a colour links to, in its picker in Colors: another colour, the text around it, or its own. */
  const linkField = (t: TokenDef, d: ColorRowData) => (
    <div className="ss-pick-link">
      <Field
        label="Link to"
        hint={
          d.lost
            ? 'The color it followed is no longer available. Choose another, or give it its own color.'
            : 'A linked color changes when the one it follows does.'
        }
      >
        {/* Its own for each palette, as the value's field is: a choice begun in one never lands in the other. */}
        <select
          key={`link-${palette}`}
          // A colour whose link is lost has nothing else to begin with: its picker opens here.
          data-autofocus={d.lost ? true : undefined}
          className="select sm"
          value={d.ref ?? (d.textual ? TEXT_CHOICE : '')}
          onChange={(e) =>
            void relinkShown(
              t.id,
              e.target.value === TEXT_CHOICE
                ? d.textValue
                : e.target.value
                  ? { token: e.target.value }
                  : (!d.textual && d.value) || d.own || themeHex(t.id) || '#000000'
            )
          }
        >
          {d.lost && (
            <option value={d.ref!} disabled>
              No longer available
            </option>
          )}
          <option value="">Its own color</option>
          {/* The theme's way back to following the text, while it is not what the colour does. */}
          {(d.textValue || d.textual) && (
            <option value={TEXT_CHOICE} disabled={!d.textValue}>
              The text around it
            </option>
          )}
          {colorIds
            // The colour it follows stays listed, and chosen, even where it is no longer one to link to anew.
            .filter((id) => (id === d.ref && !d.lost) || (id !== t.id && !d.loops.has(id) && !!shownHex(id) && !followsText(shownHex(id))))
            .map((id) => (
              <option key={id} value={id}>
                {byId(id)?.label}
              </option>
            ))}
        </select>
      </Field>
    </div>
  );

  /** Everything a colour's row and picker are worked out from, in the palette shown. */
  type ColorRowData = ReturnType<typeof colorRowData>;
  const colorRowData = (light: TokenDef) => {
    // The colour as the palette shown has it: its own dark value, or its light one shown again.
    const t = shownById(light.id) ?? light;
    const value = shownHex(t.id);
    const ref = refOf(t.value);
    // The text around it, as a theme's secondary button has it until the site gives it a colour: shown as a link is, to
    // nothing that can be opened; its own colour starts from the text colour it shows on the page.
    const textual = !!value && followsText(value);
    // A colour of its own starts from the one it shows: an edge from the button's text (its own colour, or the text around
    // it), the rest from Primary text.
    const seedFrom = (id: string): string => {
      const v = shownHex(id);
      if (!followsText(v)) return v;
      return id === 'color.button-secondary' ? seedFrom('color.text') : '';
    };
    const own = textual ? seedFrom(t.id === 'color.button-secondary-edge' ? 'color.button-secondary' : 'color.text') || '#000000' : value;
    const themeOwn = themeValue(t.id);
    const textValue = typeof themeOwn === 'string' && followsText(themeOwn) ? themeOwn : null;
    // A link to a colour that is gone (renamed, removed with its pack) says so, rather than naming an ID.
    const follows = ref
      ? byId(ref) && value
        ? byId(ref)!.label
        : 'a color that is no longer available'
      : textual
        ? followsTextWords(value, t.id)
        : null;
    // Gone, or followed through a chain that ends nowhere: either way there is no colour to show.
    const lost = !!ref && (!byId(ref) || !value);
    return { t, value, ref, textual, own, textValue, follows, lost, loops: followers(t.id) };
  };

  /** A changed colour's reset: to the theme's colour, or in the dark palette to its light one. */
  const colorReset = (t: TokenDef) =>
    shownChanged(t.id) &&
    (palette === 'dark' ? (
      <ResetDot
        label={`${t.label} (dark colors)`}
        from="light"
        theme={
          refOf(byId(t.id)?.value)
            ? `color, ${show('color', null, byId(t.id)?.value)} in the dark colors`
            : `color, ${show('color', null, hex(t.id))}`
        }
        onReset={() => setShown(t.id, null)}
      />
    ) : (
      <ResetDot
        label={t.label}
        theme={`color, ${show('color', null, themeHex(t.id))}`}
        from={resetFrom(t.id)}
        onReset={() => reset(t.id)}
      />
    ));

  /**
   * A colour in Colors: one row, its swatch, name and value, that opens its picker. Everything else about the colour
   * (what it is for, what is hard to read and its fix, linking, contrast and where it is used) is in that picker, so
   * the list stays one line a colour. A changed colour keeps its reset on the row.
   */
  const listColorRow = (light: TokenDef) => {
    const d = colorRowData(light);
    const { t, value, ref, textual, own, follows, lost } = d;
    const darkShown = palette === 'dark';
    const desc = (theme.id.startsWith('foundation') ? FOUNDATION_USES[t.id] : undefined) ?? t.description;
    // How see-through it is, in words beside what it colours: the swatch shows it, this says how much.
    const opacity = textual ? null : opacityWords(value);
    const owned = fixOwners.get(t.id);
    const owns = !!owned;
    const uses = usesBlock(t.id);
    const pairs = hasContrastDetail(contrast, t.id);
    const label = `${t.label}${/\bcolor$/i.test(t.label) ? '' : ' color'}${darkShown ? ' (dark)' : ''}`;
    // A value it has no colour of its own for says what it shows instead, in a word or two.
    const shown = lost ? 'Not available' : textual ? (/^currentcolor$/i.test(value.trim()) ? 'Text color' : 'Text shade') : value;
    return (
      <div className={`ss-color-row${shownChanged(t.id) ? ' set' : ''}`} key={t.id} data-ss-row data-token-id={t.id}>
        {/* Each palette has its own picker: a pick or a draft under way never carries over to the other. */}
        <ColorPick
          key={`picker-${palette}`}
          value={textual ? '' : value}
          follows={follows}
          onFollowed={lost || !ref ? undefined : () => jumpTo(ref)}
          onOwn={own ? () => relinkShown(t.id, own) : undefined}
          onPick={(next) => setShown(t.id, next, 'picker')}
          onPreview={(next) => previewPick(t.id, next)}
          onLiveText={(v) => liveShown(t.id, v)}
          presets={colorPresets(t.id)}
          compactPresets
          label={label}
          alert={owned ? `${summaryLead(owned).toLowerCase()}, its fix is in its picker` : undefined}
          row={
            <>
              <span className="ss-color-name">{t.label}</span>
              {owns && (
                <span className="ss-color-warn" aria-hidden="true">
                  <TriangleAlert />
                </span>
              )}
              <span className="ss-color-value mono">{shown}</span>
            </>
          }
          extras={{
            about: (desc || opacity) && (
              <Facts>
                {desc}
                {opacity && <span className="ss-nowrap">{opacity}</span>}
              </Facts>
            ),
            fix: owns && <ContrastFix model={contrast} tokenId={t.id} onUse={chooseReadable} onJump={jumpTo} />,
            foot: (
              <div className="ss-pick-foot">
                {linkField(t, d)}
                {(pairs || uses) && (
                  <Disclosure
                    className="ss-pick-fold"
                    summary={pairs && uses ? 'Contrast and where it’s used' : pairs ? 'Contrast' : 'Where it’s used'}
                  >
                    <div className="ss-pick-fold-body">
                      <ContrastDetail model={contrast} tokenId={t.id} />
                      {uses}
                    </div>
                  </Disclosure>
                )}
              </div>
            )
          }}
        />
        {colorReset(t)}
      </div>
    );
  };

  /**
   * A colour where it is changed beside other styles (Brand in Basics, the secondary button's in Buttons): its swatch,
   * name and value field, with what it follows below. Its details are in its picker in Colors.
   */
  const colorRow = (light: TokenDef, compact = false) => {
    if (!compact) return listColorRow(light);
    const { t, value, ref, textual, own, follows, lost } = colorRowData(light);
    const darkShown = palette === 'dark';
    return (
      <div className={`ss-color compact${shownChanged(t.id) ? ' set' : ''}${follows ? ' linked' : ''}`} key={t.id} data-ss-row>
        {/* Each palette has its own picker and field: a pick or a draft under way never carries over to the other. */}
        <ColorPick
          key={`picker-${palette}`}
          value={textual ? '' : value}
          follows={follows}
          onFollowed={lost || !ref ? undefined : () => jumpTo(ref)}
          onOwn={own ? () => relinkShown(t.id, own) : undefined}
          onPick={(next) => setShown(t.id, next, 'picker')}
          onPreview={(next) => previewPick(t.id, next)}
          presets={colorPresets(t.id)}
          label={`${t.label}${/\bcolor$/i.test(t.label) ? '' : ' color'}${darkShown ? ' (dark)' : ''}`}
        />
        <div className="ss-color-text">
          <div className="ss-name">
            <NameWithReset
              label={`${t.label}${/\bcolor$/i.test(t.label) ? '' : ' color'}${darkShown ? ' (dark colors)' : ''}`}
              reset={colorReset(t)}
            />
          </div>
        </div>
        {follows ? (
          <Tooltip
            state={
              lost
                ? 'The color it followed is no longer available. Choose another in Colors.'
                : `Follows ${follows}. Choose “Use its own color” to set it separately.`
            }
          >
            <span className="ss-hex ss-hex-linked mono">{(!textual && value) || '—'}</span>
          </Tooltip>
        ) : (
          <ColorTextInput
            key={`field-${palette}`}
            className="input sm mono ss-hex"
            errorClassName="ss-color-extra"
            value={value}
            onSave={(v) => setShown(t.id, v)}
            onLive={(v) => liveShown(t.id, v)}
            ariaLabel={`${t.label.replace(/\s+colou?rs?$/i, '')} color value${darkShown ? ', dark palette' : ''}`}
          />
        )}
        {/* Below the row, under the name: what it follows. Never squeezed beside the value. */}
        {follows && (
          <div className="ss-follows ss-color-extra">
            <Link2 aria-hidden="true" />
            <span>
              Same as{' '}
              {lost || !ref ? (
                follows
              ) : (
                <button type="button" className="link-btn ss-jump" onClick={() => jumpTo(ref!)}>
                  {follows}
                  <span className="sr-only">, go to its color</span>
                </button>
              )}
            </span>
            {/* With nothing to keep (the colour it followed is gone), the way out is to choose another colour in its picker. */}
            {lost && (
              <button className="link-btn" onClick={() => openColor(t.id, 'link')}>
                Choose another<span className="sr-only"> color for {t.label}</span>
              </button>
            )}
            {own && (
              <button
                className="link-btn"
                onClick={(e) => {
                  const row = e.currentTarget.closest('[data-ss-row]');
                  const trigger = e.currentTarget;
                  void relinkShown(t.id, own);
                  refocus(trigger, row, null, () => null);
                }}
              >
                Use its own color
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const fontRow = (t: TokenDef) => {
    const stack = fontStack(t.id);
    const ref = refOf(t.value);
    const selectId = `${uid}-font-${t.id}`;
    return (
      <div className={`ss-font${changed(t.id) ? ' set' : ''}`} key={t.id} data-ss-row data-token-id={t.id}>
        <span className="ss-font-sample" style={{ fontFamily: shownStack(stack) }} aria-hidden="true">
          Aa
        </span>
        <div className="ss-font-body">
          <div className="ss-name">
            <label htmlFor={selectId}>{t.label}</label>
            {changed(t.id) && (
              <>
                {' '}
                <ResetDot
                  label={t.label}
                  theme={`font, ${familyName(resolvedText(baseTokens, t.id))}`}
                  from={resetFrom(t.id)}
                  onReset={() => reset(t.id)}
                />
              </>
            )}
          </div>
          <FontSelect
            id={selectId}
            state={st}
            stack={stack}
            follows={ref ? (byId(ref)?.label ?? 'a style that is no longer available') : null}
            importable={t.label}
            fallbackChoice={!!ref}
            onChoose={(next) => set(t.id, next)}
          />
          {!ref && <FontFallbacks state={st} stack={stack} label={t.label} onChange={(next) => set(t.id, next)} />}
        </div>
      </div>
    );
  };

  /** A text style's fields (font, size, weight and case, line height and letter spacing), each with its own reset. */
  const textFields = (t: TokenDef, bodyId: string, hints: Partial<Record<TextMetric, string>> = {}) => {
    const v = textMetrics(tokens, t.id, themeValue(t.id));
    if (!v) return null;
    // The theme's own metrics, worked out through its links, so a field is marked changed only when it differs from them.
    const base = (textMetrics(baseTokens, t.id) ?? themeValue(t.id) ?? v) as TextStyleValue;
    const famRef = refOf(v.family);
    const stack = textStack(v);
    const inherits = inheritsFont(v.family);
    // The named weights, with the style's own and the theme's among them when they fall between (Foundation's buttons are 550).
    const between = [...new Set([v.weight, base.weight])].filter(
      (n) => typeof n === 'number' && Number.isFinite(n) && !WEIGHTS.some(([w]) => w === n)
    );
    const weights = [...WEIGHTS, ...between.map((n) => [n, String(n)] as [number, string])].sort((a, b) => a[0] - b[0]);
    const metricChanged = (k: TextMetric) => changed(t.id) && !sameValue(metricOf(v, k), metricOf(base, k));
    // Put back one metric; when that leaves the whole style matching the theme, drop the change entirely.
    const resetMetric = (k: TextMetric) =>
      TEXT_METRICS.every((m) => m === k || sameValue(metricOf(v, m), metricOf(base, m)))
        ? reset(t.id)
        : fromVariation(t.id)
          ? setOnVariation([{ type: 'token.set', tokenId: t.id, value: { [k]: metricOf(base, k) ?? null } }], t.id)
          : set(t.id, { [k]: metricOf(base, k) ?? null });
    /** One metric: its label (with the reset beside it, outside the label) over its control. */
    // A control that places the hint itself (Size, which keeps it under its field and above its Edit as CSS) takes it.
    const metric = (k: TextMetric, control: (id: string, hint?: string) => ReactNode, ownHint = false) => {
      const id = `${bodyId}-${k}`;
      const hint = hints[k];
      return (
        <div className="field ss-field" data-ss-row>
          <div className="ss-name ss-field-name ss-nowrap">
            <label htmlFor={id}>
              {METRIC_NAMES[k][0].toUpperCase() + METRIC_NAMES[k].slice(1)}
              <span className="sr-only"> of {t.label}</span>
            </label>
            {metricChanged(k) && (
              <>
                {' '}
                <ResetDot
                  label={`${t.label} ${METRIC_NAMES[k]}`}
                  theme={`${METRIC_NAMES[k]}, ${show('text', k, metricOf(base, k))}`}
                  from={resetFrom(t.id)}
                  onReset={() => resetMetric(k)}
                />
              </>
            )}
          </div>
          {control(id, hint)}
          {hint && !ownHint && <div className="field-hint">{hint}</div>}
        </div>
      );
    };
    return (
      <>
        {metric('family', (id) => (
          <select
            id={id}
            className="select sm"
            value={famRef ?? (inherits ? 'inherit' : '')}
            onChange={(e) => void set(t.id, { family: e.target.value === 'inherit' ? 'inherit' : { token: e.target.value } })}
          >
            {!famRef && !inherits && <option value="">{familyName(stack)}</option>}
            {/* Any text style can take the font of the text it sits in, as Foundation's Heading 4 does. */}
            <option value="inherit">{INHERITED_FONT_OPTION}</option>
            {famRef && !byId(famRef) && (
              <option value={famRef} disabled>
                No longer available
              </option>
            )}
            {group('font').map((f) => (
              <option key={f.id} value={f.id}>
                {f.label} ({familyName(fontStack(f.id))})
              </option>
            ))}
          </select>
        ))}
        {metric(
          'size',
          (id, hint) => (
            <SizeControl
              id={id}
              value={v.size}
              name={`${t.label} size`}
              tokens={tokens}
              relativeEm
              hint={hint}
              onCommit={(size) => void set(t.id, { size })}
              onLive={(size) => live(t.id, size && { size })}
            />
          ),
          true
        )}
        <div className="grid-2">
          {metric('weight', (id) => (
            <select id={id} className="select sm" value={v.weight} onChange={(e) => void set(t.id, { weight: Number(e.target.value) })}>
              {weights.map(([n, name]) => (
                <option key={n} value={n}>
                  {name === String(n) ? n : `${name} (${n})`}
                </option>
              ))}
            </select>
          ))}
          {metric('transform', (id) => (
            <select
              id={id}
              className="select sm"
              value={String(metricOf(v, 'transform'))}
              onChange={(e) => void set(t.id, { transform: e.target.value })}
            >
              {/* The surrounding text's case is offered where the style or its theme has it (Heading 4): an element given a
                  text style draws its case with a fallback of its own, so elsewhere it would read as typed. */}
              {CASES.filter(([c]) => c !== 'inherit' || [metricOf(v, 'transform'), metricOf(base, 'transform')].includes('inherit')).map(
                ([c, label]) => (
                  <option key={c} value={c}>
                    {label}
                  </option>
                )
              )}
            </select>
          ))}
        </div>
        <div className="grid-2">
          {metric('lineHeight', (id) => (
            <DraftInput
              id={id}
              className="input sm"
              value={v.lineHeight}
              onCommit={(lineHeight) => (lineHeight.trim() ? set(t.id, { lineHeight: lineHeight.trim() }) : false)}
              onLive={(lineHeight) => live(t.id, lineHeight.trim() ? { lineHeight: lineHeight.trim() } : null)}
              onRevert={() => live(t.id, null)}
            />
          ))}
          {metric('tracking', (id) => (
            <DraftInput
              id={id}
              className="input sm"
              value={v.tracking}
              onCommit={(tracking) => (tracking.trim() ? set(t.id, { tracking: tracking.trim() }) : false)}
              onLive={(tracking) => live(t.id, tracking.trim() ? { tracking: tracking.trim() } : null)}
              onRevert={() => live(t.id, null)}
            />
          ))}
        </div>
        {/* What the style's font offers (#4527): Body's, for a style that takes the font of the text around it. */}
        {metric('features', (id) => (
          <FontSettingsField
            id={id}
            kind="features"
            label={`OpenType features of ${t.label}`}
            value={v.features}
            stack={stack}
            weight={v.weight}
            onSet={(features) => set(t.id, { features })}
          />
        ))}
        {metric('variations', (id) => (
          <FontSettingsField
            id={id}
            kind="variations"
            label={`Variable axes of ${t.label}`}
            value={v.variations}
            stack={stack}
            weight={v.weight}
            onSet={(variations) => set(t.id, { variations })}
            onLive={(variations) => live(t.id, variations ? { variations } : null)}
          />
        ))}
      </>
    );
  };

  const textRow = (t: TokenDef) => {
    const v = textMetrics(tokens, t.id, themeValue(t.id));
    if (!v) return null;
    const famRef = refOf(v.family);
    const stack = textStack(v);
    const famLabel = inheritsFont(v.family)
      ? INHERITED_FONT
      : famRef
        ? (byId(famRef)?.label ?? 'a font that is no longer available')
        : familyName(stack);
    const max = (emOf(v.size) !== null ? sizeAt(t.id, v.size, SPECIMEN_WIDTHS[1].width) : (clampRange(v.size)?.[1] ?? toPx(v.size))) ?? 16;
    const open = openText === t.id;
    const bodyId = `${uid}-text-${t.id}`;
    const nameId = `${bodyId}-name`;
    return (
      <div className={`ss-text${open ? ' open' : ''}${changed(t.id) ? ' set' : ''}`} key={t.id} data-ss-row data-token-id={t.id}>
        {/* The whole head opens the row (the toggle's hit area covers it); the reset sits beside the name, as on every Site styles row. */}
        <div className="ss-text-head">
          <button
            className="ss-text-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-describedby={`${bodyId}-meta`}
            onClick={() => setOpenText(open ? null : t.id)}
          >
            <DisclosureMark />
            <span
              id={nameId}
              className="ss-specimen"
              style={{
                fontFamily: shownStack(stack),
                fontWeight: v.weight,
                // A compressed scale: big styles stay bigger than small ones without filling the dock.
                fontSize: Math.round(Math.min(30, 12 + (max - 12) * 0.28)),
                letterSpacing: v.tracking,
                textTransform: (v.transform as React.CSSProperties['textTransform']) ?? 'none'
              }}
            >
              {t.label}
            </span>
          </button>
          {changed(t.id) && <ResetDot label={t.label} theme="text style" from={resetFrom(t.id)} onReset={() => reset(t.id)} />}
          <span className="ss-text-meta" id={`${bodyId}-meta`}>
            {friendlySize(v.size, true)}, {weightWords(v.weight).toLowerCase()}, {famLabel}
          </span>
        </div>
        <div className="ss-text-body" id={bodyId} role="group" aria-labelledby={nameId} hidden={!open}>
          {open && (
            <>
              {textFields(t, bodyId)}
              {t.description && (
                <div className="ss-uses-block">
                  <div className="ss-detail-label">In the theme</div>
                  <p className="ss-theme-use">{t.description}</p>
                </div>
              )}
              {reachBlock(t.id)}
              {usesBlock(t.id)}
            </>
          )}
        </div>
      </div>
    );
  };

  /** One Layout row; `cssKey` names the heading whose Edit as CSS switch it follows (its group's, or Grid's). */
  const layoutRow = (g: TokenDef['group'], t: TokenDef, groupMax: number, cssKey: string = g) => {
    const asCss = cssGroups.has(cssKey);
    // A style that follows another is drawn and described with the value it follows.
    const value = resolvedText(tokens, t.id);
    const ref = refOf(t.value);
    const follows = ref ? (byId(ref)?.label ?? 'a style that is no longer available') : null;
    const px = toPx(value);
    const size = px ?? clampRange(value)?.[1] ?? 0;
    const bg = hex('color.background') || undefined;
    const card = hex('color.surface') || '#fff';
    const noun = isGridStyle(t.id) ? undefined : { space: 'spacing', radius: 'corner', shadow: 'shadow' }[g as string];
    const desc = isGridStyle(t.id) ? GRID_USES[t.id] : theme.id.startsWith('foundation') ? FOUNDATION_LAYOUT_USES[t.id] : undefined;
    const name = noun ? `${t.label} ${noun}` : t.label;
    let preview: ReactNode = null;
    // Spacing and widths are drawn to scale within their group, so the steps read as a progression.
    if (g === 'space' || g === 'container') preview = <span className="ss-bar" style={{ width: barWidth(size, groupMax) }} />;
    // A corner drawn at its real radius up to what the sample can show; a fully rounded one is drawn as the capsule it makes.
    else if (g === 'radius')
      preview =
        px !== null && px >= 100 ? (
          <span className="ss-corner pill">
            <i />
          </span>
        ) : (
          <span className="ss-corner">
            <i style={{ borderTopLeftRadius: px !== null ? Math.min(px, 26) : value }} />
          </span>
        );
    // Shadows and borders are drawn on a card three times larger, then scaled down, so their real offsets
    // and spreads survive; both sit on the site's own background and card colours.
    else if (g === 'shadow')
      preview = (
        <span className="ss-well shadow" style={{ background: bg }}>
          {/* The card keeps a hairline under the shadow, so a soft shadow on a pale page still has an edge to read. */}
          <i
            style={{
              boxShadow:
                value && value !== 'none' ? `inset 0 0 0 3.5px rgb(0 0 0 / 0.16), ${value}` : 'inset 0 0 0 3.5px rgb(0 0 0 / 0.16)',
              background: card
            }}
          />
        </span>
      );
    else if (g === 'border')
      preview = (
        <span className="ss-well" style={{ background: bg }}>
          <i
            style={{
              border: value.replace(
                /var\((--so-[a-z0-9-]+)\)/gi,
                (m, n: string) => resolveColor(tokens, tokens.find((x) => tokenVar(x.id) === n)?.value) || m
              ),
              background: card
            }}
          />
        </span>
      );
    const wide = !!follows || g === 'border' || !!clampRange(value) || asCss || (g !== 'shadow' && px === null && value.length > 12);
    const commit = (v: string) => void set(t.id, v);
    const typed = (v: string | null) => live(t.id, v);
    return (
      <div className={`ss-token${wide ? ' wide' : ''}${changed(t.id) ? ' set' : ''}`} key={t.id} data-ss-row data-token-id={t.id}>
        <div className="ss-token-label">
          <span className="ss-preview" aria-hidden="true">
            {preview}
          </span>
          <span className="ss-token-text">
            <span className="ss-name">
              <NameWithReset
                label={t.label}
                reset={
                  changed(t.id) && (
                    <ResetDot
                      label={name}
                      theme={`value, ${show(g, null, themeValue(t.id))}`}
                      from={resetFrom(t.id)}
                      onReset={() => reset(t.id)}
                    />
                  )
                }
              />
            </span>
            {g === 'shadow' && value.trim().toLowerCase() === 'none' ? (
              <span className="ss-desc">No shadow</span>
            ) : (
              desc && <span className="ss-desc">{desc}</span>
            )}
          </span>
        </div>
        {follows ? (
          <div className="ss-follows">
            <Link2 aria-hidden="true" />
            <span>
              Same as {follows}
              {value && g !== 'shadow' && g !== 'border' && <span className="faint"> ({show(g, null, value)})</span>}
            </span>
            {(value || typeof themeValue(t.id) === 'string') && (
              <button
                className="link-btn"
                onClick={(e) => {
                  const row = e.currentTarget.closest('[data-ss-row]');
                  const trigger = e.currentTarget;
                  // What it shows now, or the theme's own value when what it followed is gone.
                  void relink(t.id, value || themeValue(t.id));
                  refocus(trigger, row, null, () => null);
                }}
              >
                Use its own value<span className="sr-only"> for {name}</span>
              </button>
            )}
          </div>
        ) : g === 'border' ? (
          <BorderControl value={value} name={name} colors={colors} onCommit={commit} onLive={typed} asCss={asCss} />
        ) : g === 'shadow' ? (
          <ShadowControl value={value} name={name} onCommit={commit} onLive={typed} css={asCss} />
        ) : (
          <SizeControl value={value} name={name} onCommit={commit} onLive={typed} cssToggle={false} negative={g === 'space'} css={asCss} />
        )}
      </div>
    );
  };

  /**
   * A Layout group's heading, with its one Edit as CSS switch, always at the right: every Layout group the same, unless
   * nothing in it has CSS to show (a grid with a count alone).
   */
  const layoutHead = (key: string, label: string, css = true) => (
    <div className="ss-group-label ss-group-head">
      <span>{label}</span>
      {css && (
        <button
          className="link-btn ss-css-toggle"
          onClick={() =>
            setCssGroups((prev) => {
              const next = new Set(prev);
              if (!next.delete(key)) next.add(key);
              return next;
            })
          }
        >
          {/* Shadows have no simple fields: their switch only shows and hides the CSS. */}
          {cssGroups.has(key) ? (key === 'shadow' ? 'Hide CSS' : 'Use simple fields') : 'Edit as CSS'}
          <span className="sr-only"> for {label.toLowerCase()}</span>
        </button>
      )}
    </div>
  );

  /** The site's column count (#4899): a whole number of its own, its sample the columns themselves. */
  const columnsRow = (t: TokenDef) => {
    const value = resolvedText(tokens, t.id);
    const shown = gridColumnsValue(value);
    return (
      <div className={`ss-token${changed(t.id) ? ' set' : ''}`} key={t.id} data-ss-row data-token-id={t.id}>
        <div className="ss-token-label">
          <span className="ss-preview" aria-hidden="true">
            <span className="ss-columns">
              {Array.from({ length: shown === null ? 0 : Number(shown) }, (_, i) => (
                <i key={i} />
              ))}
            </span>
          </span>
          <span className="ss-token-text">
            <span className="ss-name">
              <NameWithReset
                label={t.label}
                reset={
                  changed(t.id) && (
                    <ResetDot
                      label={t.label}
                      theme={`count, ${columnsText(themeValue(t.id))}`}
                      from={resetFrom(t.id)}
                      onReset={() => reset(t.id)}
                    />
                  )
                }
              />
            </span>
            <span className="ss-desc">{GRID_USES[t.id]}</span>
          </span>
        </div>
        <ColumnCountControl value={value} name={t.label} onCommit={(v) => void set(t.id, v)} onLive={(v) => live(t.id, v)} />
      </div>
    );
  };

  /**
   * The site grid (#4899): its column count and the space between its columns, together whatever groups the theme
   * files them in (the count with the page widths, the gutter with the spacing sizes). None for a theme without one.
   */
  const gridGroup = () => {
    const columns = byId(GRID_COLUMNS);
    const gutter = byId(GRID_GUTTER);
    if (!columns && !gutter) return null;
    // The gutter's measure is drawn on the scale of the sizes it is filed with, the spacing sizes.
    const spacing = gutter ? group(gutter.group) : [];
    const max = Math.max(...spacing.map((t) => toPx(resolvedText(tokens, t.id)) ?? clampRange(resolvedText(tokens, t.id))?.[1] ?? 0));
    return (
      <div className="ss-group" key="grid" role="group" aria-label="Grid">
        {layoutHead('grid', 'Grid', !!gutter)}
        {columns && columnsRow(columns)}
        {gutter && layoutRow(gutter.group, gutter, max, 'grid')}
      </div>
    );
  };

  /** Button corners: a step of Layout > Corners it follows, or a value of its own, started from what it shows now. */
  const cornerField = (t: TokenDef) => {
    const ref = refOf(t.value);
    const value = resolvedText(tokens, t.id);
    const loops = tokenFollowers(tokens, t.id, 'radius');
    // Only steps with a value to follow: one whose own link leads nowhere would be refused.
    const steps = group('radius').filter((x) => x.id !== t.id && !loops.has(x.id) && !!resolvedText(tokens, x.id));
    const id = `${uid}-button-corners`;
    const stepName = (x: TokenDef) => {
      const v = resolvedText(tokens, x.id);
      const px = toPx(v);
      return `${x.label} (${px !== null && px >= 100 ? 'fully rounded' : friendlySize(v)})`;
    };
    return (
      <div className="field ss-field" data-ss-row data-token-id={t.id}>
        <div className="ss-name ss-field-name ss-nowrap">
          <label htmlFor={id}>
            Corners<span className="sr-only"> of buttons</span>
          </label>
          {changed(t.id) && (
            <>
              {' '}
              <ResetDot
                label="Button corners"
                theme={`corners, ${show('radius', null, themeValue(t.id))}`}
                from={resetFrom(t.id)}
                onReset={() => reset(t.id)}
              />
            </>
          )}
        </div>
        {/* Linking and unlinking are steps of their own; "Its own value" keeps the corners as they are drawn now. */}
        <select
          id={id}
          className="select sm"
          value={ref ?? ''}
          onChange={(e) => void relink(t.id, e.target.value ? { token: e.target.value } : value || '0px')}
        >
          {ref && !steps.some((x) => x.id === ref) && (
            <option value={ref} disabled>
              No longer available
            </option>
          )}
          {steps.map((x) => (
            <option key={x.id} value={x.id}>
              Same as {stepName(x)}
            </option>
          ))}
          <option value="">Its own value</option>
        </select>
        {!ref && (
          <SizeControl
            value={value}
            name="Button corners"
            hint="Buttons only. 0px makes them square."
            onCommit={(v) => void set(t.id, v)}
            onLive={(v) => live(t.id, v)}
          />
        )}
        {ref && (
          <div className="field-hint">
            {value && byId(ref) ? (
              <>
                Changes with{' '}
                <button
                  type="button"
                  className="link-btn ss-jump"
                  onClick={() => openSection('tok-layout', { focus: `[data-token-id="${CSS.escape(ref)}"] input` })}
                >
                  {byId(ref)!.label}
                </button>{' '}
                in Layout › Corners.
              </>
            ) : (
              'The corner it followed is no longer available. Choose another, or give it its own value.'
            )}
          </div>
        )}
      </div>
    );
  };

  /** The secondary button's edge width: a length of its own, kept to what an edge can be. */
  const edgeWidthField = (t: TokenDef) => {
    const id = `${uid}-button-edge-width`;
    return (
      <div className="field ss-field" data-ss-row data-token-id={t.id}>
        <div className="ss-name ss-field-name ss-nowrap">
          <label htmlFor={id}>
            Edge width<span className="sr-only"> of secondary buttons</span>
          </label>
          {changed(t.id) && (
            <>
              {' '}
              <ResetDot
                label="Secondary button edge width"
                theme={`width, ${show('space', null, themeValue(t.id))}`}
                from={resetFrom(t.id)}
                onReset={() => reset(t.id)}
              />
            </>
          )}
        </div>
        <SizeControl
          id={id}
          value={resolvedText(tokens, t.id)}
          name="Secondary button edge width"
          hint="The button keeps its size: its padding gives way."
          cssToggle={false}
          onCommit={(v) => void set(t.id, v)}
          onLive={(v) => live(t.id, v)}
        />
      </div>
    );
  };

  /**
   * What Elements draws its style book with: a text style in its own face at the type specimen's scale (so the order of
   * sizes and the steps between them hold, from body text at 13px to the biggest display near 36px), the colours of the
   * palette shown, the theme's button, and the Site styles reset.
   */
  // A text style's size on a desktop page, before the specimen scales it for the dock.
  const desktopPx = (id: string, size: string) =>
    (emOf(size) !== null ? sizeAt(id, size, SPECIMEN_WIDTHS[1].width) : (clampRange(size)?.[1] ?? toPx(size))) ?? 16;
  const elementKit = (): ElementSampleKit => ({
    look: (id: string): ElementLook | null => {
      const v = textMetrics(tokens, id, themeValue(id));
      if (!v) return null;
      const px = desktopPx(id, v.size);
      // Leading as a ratio of the size, so it holds at the specimen's scale; one written in a length is drawn as 1.45.
      const lead = Number(v.lineHeight);
      return {
        fontFamily: shownStack(textStack(v)),
        fontWeight: v.weight,
        fontSize: specimenPx(px),
        lineHeight: Number.isFinite(lead) && lead > 0 ? Math.max(1.1, Math.min(2, lead)) : undefined,
        letterSpacing: v.tracking,
        textTransform: (v.transform as React.CSSProperties['textTransform']) ?? 'none'
      };
    },
    identity: (id: string) => {
      const v = textMetrics(tokens, id, themeValue(id));
      // The size's whole range too, so two that meet on a desktop and part on a phone are not called the same.
      return v
        ? JSON.stringify([
            textStack(v),
            v.weight,
            desktopPx(id, v.size),
            clampRange(v.size),
            v.lineHeight,
            v.tracking,
            v.transform ?? 'none'
          ])
        : '';
    },
    ink: shownHex,
    button: (() => {
      // Its label at the specimen's scale too, from its size on the page rather than the Buttons section's clamped drawing,
      // so a bigger or smaller button label shows beside the text around it.
      const look = buttonLook();
      const label = themeButtons.text ? byId(themeButtons.text) : undefined;
      const v = label ? textMetrics(tokens, label.id, themeValue(label.id)) : null;
      return {
        ...look,
        fontSize: label && v ? specimenPx(desktopPx(label.id, v.size)) : 13,
        background: shownHex('color.brand') || undefined,
        color: shownHex('color.on-brand') || undefined
      };
    })(),
    reset: (label, what, onReset) => <ResetDot label={label} theme={what} onReset={onReset} />
  });

  /** A button's corners and label text as the theme draws them, at its real size as far as the dock has room for. */
  const buttonLook = (): React.CSSProperties => {
    const r = themeButtons.radius ? byId(themeButtons.radius) : undefined;
    const label = themeButtons.text ? byId(themeButtons.text) : undefined;
    const v = label ? textMetrics(tokens, label.id, themeValue(label.id)) : null;
    const stack = v ? textStack(v) : fontStack('font.body');
    // At its real size, as far as the dock has room for (a size that grows with the window, at its largest); the padding
    // is in em, as the theme's is, so it scales with it. A size written some other way is drawn as written.
    const px = v ? (toPx(v.size) ?? clampRange(v.size)?.[1] ?? (Number(v.size.trim()) === 0 ? 0 : null)) : 16;
    const look: React.CSSProperties = {
      borderRadius: r ? resolvedText(tokens, r.id) || undefined : undefined,
      fontFamily: shownStack(stack),
      // A keyword (x-large) can't go inside clamp(); one is never bigger than the dock can show.
      fontSize: px !== null ? Math.max(11, Math.min(24, px)) : v && /\d/.test(v.size) ? `clamp(11px, ${v.size}, 24px)` : v?.size,
      ...(v
        ? {
            fontWeight: v.weight,
            lineHeight: v.lineHeight,
            letterSpacing: v.tracking,
            textTransform: (v.transform as React.CSSProperties['textTransform']) ?? 'none'
          }
        : {})
    };
    return look;
  };

  /** Site styles > Buttons: a sample drawn as the theme draws its buttons, then their corners and their label. */
  const buttonsBody = () => {
    const r = themeButtons.radius ? byId(themeButtons.radius) : undefined;
    const label = themeButtons.text ? byId(themeButtons.text) : undefined;
    const secondary = [themeButtons.secondary, themeButtons.secondaryEdge].map((id) => (id ? byId(id) : undefined));
    const edgeWidth = themeButtons.secondaryEdgeWidth ? byId(themeButtons.secondaryEdgeWidth) : undefined;
    const look = buttonLook();
    const ink = shownHex('color.text') || undefined;
    // The secondary button in the palette shown, as the browser would draw it: the text around it is the sample's ink,
    // and the site's own colours inside a colour (a color-mix() of var(--so-color-brand)) are filled in.
    const sampleColor = (id: string | null) => {
      const v = id ? shownHex(id) : '';
      return (
        v.replace(
          /var\((--so-[a-z0-9-]+)\)/gi,
          (m, n: string) => resolveColor(shownTokens, shownTokens.find((x) => tokenVar(x.id) === n)?.value) || m
        ) || undefined
      );
    };
    const secondaryLook: React.CSSProperties = {
      ...look,
      color: sampleColor(themeButtons.secondary),
      borderColor: sampleColor(themeButtons.secondaryEdge),
      // A heavier edge comes out of the padding, as the theme draws it.
      ...(edgeWidth && resolvedText(tokens, edgeWidth.id)
        ? {
            borderWidth: resolvedText(tokens, edgeWidth.id),
            padding: `max(0px, calc(0.7em - (${resolvedText(tokens, edgeWidth.id)} - 1px))) max(0px, calc(1.35em - (${resolvedText(tokens, edgeWidth.id)} - 1px)))`
          }
        : {})
    };
    // Named as Colors names them, each a jump to its row: the fields below say the size, weight and font.
    const colorIds = ['color.brand', 'color.brand-strong', 'color.on-brand'].filter((id) => byId(id));
    return (
      <>
        <div className="ss-btn-sample" style={{ background: shownHex('color.background') || undefined, color: ink }} aria-hidden="true">
          <span
            className="ss-btn-sample-btn"
            style={{ ...look, background: shownHex('color.brand') || undefined, color: shownHex('color.on-brand') || undefined }}
          >
            Get in touch
          </span>
          <span className="ss-btn-sample-btn secondary" style={secondaryLook}>
            Learn more
          </span>
        </div>
        <p className="ss-btn-note">
          Every button the theme draws.
          {colorIds.length > 0 && (
            <>
              {' '}
              {secondary.some(Boolean) ? 'Filled buttons take' : 'Their colors are'}{' '}
              {colorIds.map((id, i) => (
                <span key={id}>
                  {i > 0 && (i === colorIds.length - 1 ? ' and ' : ', ')}
                  <button type="button" className="link-btn ss-jump" onClick={() => jumpTo(id)}>
                    {byId(id)!.label}
                  </button>
                </span>
              ))}
              , in Colors.
            </>
          )}
          {secondary.some(Boolean) && (
            <>
              {' '}
              Outlined ones take {secondary.flatMap((t) => (t ? [t.label] : [])).join(' and ')}, below, and the text around them on dark and
              brand sections.
            </>
          )}
        </p>
        <div className="ss-btn-fields">
          {r && cornerField(r)}
          {label && (
            <div className="ss-btn-fields" data-token-id={label.id} role="group" aria-label="Button label">
              {textFields(label, `${uid}-button-label`, { size: 'The padding grows and shrinks with it.' })}
            </div>
          )}
          {(secondary.some(Boolean) || edgeWidth) && (
            <div className="ss-btn-fields" role="group" aria-label="Secondary buttons">
              <div className="ss-group-label">Secondary buttons</div>
              {/* The colours of one palette at a time, as in Colors: the one the canvas previews. */}
              {dual && (
                <Segmented
                  label="Palette shown"
                  value={palette}
                  options={[
                    { value: 'light', label: 'Light colors' },
                    { value: 'dark', label: 'Dark colors' }
                  ]}
                  onChange={(p) => choosePalette(p)}
                />
              )}
              {/* The same colours as in Colors, with what is hard to read about them; their details are there. */}
              {secondary.map(
                (t) =>
                  t && (
                    <div key={t.id} data-token-id={t.id}>
                      {colorRow(t, true)}
                      <div className="ss-color-extra ss-flags-slot">
                        <ContrastFlags
                          model={contrast}
                          tokenId={t.id}
                          onUse={chooseReadable}
                          onJump={jumpTo}
                          onShowAll={() => openColor(t.id, 'contrast')}
                        />
                      </div>
                    </div>
                  )
              )}
              {edgeWidth && edgeWidthField(edgeWidth)}
            </div>
          )}
        </div>
      </>
    );
  };

  const displayStack = fontStack('font.display') || fontStack(fontIds[0] ?? '');
  // Headings first: the display font is the one that sets a site's character.
  const fontsOrdered = [...group('font')].sort((a, b) => Number(b.id === 'font.display') - Number(a.id === 'font.display'));
  const brand = byId('color.brand') ?? colors[0];
  // A new brand colour over a hover colour of another hue, the theme's or the owner's earlier one: buttons would hover to
  // a colour from another palette. A hover colour that follows another colour is left to it.
  const strong = byId('color.brand-strong');
  // Site variables inside a colour (a color-mix() of var(--so-color-accent)) are filled in before it is read.
  const readToken = (id: string) =>
    resolveCssColor(
      hex(id).replace(
        /var\((--so-[a-z0-9-]+)\)/gi,
        (m, n: string) => resolveColor(tokens, tokens.find((x) => tokenVar(x.id) === n)?.value) || m
      )
    );
  const strayHover = (() => {
    if (palette !== 'light' || brand?.id !== 'color.brand' || !changed(brand.id) || !strong || refOf(strong.value)) return false;
    const read = readToken;
    const rest = read(brand.id);
    const hover = read(strong.id);
    return !!rest && !!hover && huesDiffer(rest, hover);
  })();

  // A hover in the new brand's hue: the usual step from it, then further, until the text on it reads; none while the
  // button at rest is unreadable and the brand itself is offered a readable shade (that comes first), nor one that would
  // make any readable pair fail. Once the button reads (its text changed instead), links still wanting a darker brand
  // don't hold it back.
  const hoverMatch = (() => {
    if (!strayHover) return null;
    const button = contrast.results.find((r) => r.pair.id === 'button');
    if (button?.status !== 'pass' && shadeFor(contrast, 'color.brand')) return null;
    const passing = new Set(contrast.results.filter((r) => r.status === 'pass').map((r) => r.pair.id));
    // Both read as the browser shows them, so a brand written as a color-mix() still has a shade.
    const rest = readToken('color.brand');
    const onRead = readToken('color.on-brand');
    if (!rest) return null;
    const on = onRead ? toHex6(onRead) : '#ffffff';
    let candidate = strongShade(toHex6(rest), on);
    for (let i = 0; i < 6; i++) {
      const after = evaluatePairs(contrast.tokens, contrast.pairs, resolveCssColor, { 'color.brand-strong': candidate });
      // The hover itself must read, measured: with the text on it following Brand (strong), both would move together.
      const hover = after.find((r) => r.pair.id === 'button-hover');
      const readable = !hover || hover.status === 'pass';
      if (readable && after.every((r) => !(passing.has(r.pair.id) && r.status === 'fail'))) return candidate;
      candidate = strongShade(candidate, on);
    }
    return null;
  })();

  // Font pairings: both fonts the theme ships, set together in one step.
  const pairings =
    byId('font.display')?.group === 'font' && byId('font.body')?.group === 'font' ? availablePairings(installedFonts(st)) : [];
  const pairing = activePairing(pairings, fontStack('font.display'), fontStack('font.body'));
  const choosePairing = (p: (typeof pairings)[number]) => {
    const ops = pairingOps(p, tokens);
    if (ops.length) void applyOps(ops, `Use ${p.display} and ${p.body}`, undefined, snap.revision);
  };

  // Type scale: every heading and text size at once, keeping each style's font; one step to undo.
  const roles = scaleRoles(theme.tokens, tokens);
  const scale = activeTypeScale(tokens, theme.tokens);
  const pendingChoice =
    pendingScale &&
    pendingScale.opening === snap.workspaceKey &&
    (pendingScale.revision === undefined || snap.revision < pendingScale.revision)
      ? pendingScale.choice
      : null;
  const scaleName = (c: TypeScaleChoice) => (c === 'theme' ? 'Theme' : typeScale(c).label);
  const scaleDescription = (c: TypeScaleChoice) => (c === 'theme' ? `${theme.name}’s own sizes` : typeScale(c).description);
  // Said in a toast with its Undo, as the palette's choices are: one step puts back every size it replaced, own sizes included.
  /** What a choice would set now, as edits: nothing for the scale the sizes already match. */
  const scaleOpsNow = (c: TypeScaleChoice) => {
    const s = getState().snapshot;
    if (!s) return null;
    const { ops } = typeScaleOps(effectiveTokens(s.state), siteTheme(s.state).tokens, s.state.tokens.overrides, c);
    return { state: s.state, ops: ops as Array<Op<'token.set'>>, quiet: !!(s.aiBusy || s.readOnly) };
  };
  /**
   * The scale the pointer is on (null: none), shown on the canvas over the saved sizes and drawn in the sample, never
   * saved: History and the project are untouched. Moving from one choice to the next replaces it in one step, so the
   * saved sizes never flash between them; leaving the choices or Escape takes it off.
   */
  const pointScale = (c: TypeScaleChoice | null) => {
    const p = pointed.current;
    if (c === null) p.held = null;
    else if (p.held === c) return;
    else p.held = null;
    if (p.now === c) return;
    p.now = c;
    setPointedScale(c);
    const plan = c ? scaleOpsNow(c) : null;
    pointTokens(plan && !plan.quiet && plan.ops.length ? tokenPreviewRules(plan.state, plan.ops) : null);
  };
  const chooseScale = (c: TypeScaleChoice) => {
    const run = scaleRun.current;
    // Made in this opening of this project, and applied and answered only there.
    const opening = snap.workspaceKey;
    const seq = ++run.seq;
    const newest = () => run.seq === seq;
    const here = () => getState().snapshot?.workspaceKey === opening;
    setPendingScale({ choice: c, opening });
    // Shown on the canvas at once, in place of the one pointed at, and kept until the page shows its save (or it is
    // refused, or overtaken by the next choice), so a choice made with the keys shows as it is made.
    let settle: (r: unknown) => void = () => {};
    const answered = new Promise<unknown>((r) => (settle = r));
    const plan = scaleOpsNow(c);
    void chooseTokens(plan && !plan.quiet && plan.ops.length ? tokenPreviewRules(plan.state, plan.ops) : null, () => answered);
    pointed.current.now = null;
    setPointedScale(null);
    let saved = false;
    const say = (text: string, kind: 'info' | 'error' = 'info', undo?: Parameters<typeof toast>[2]) => {
      if (!here()) return;
      if (run.toast !== null) dismissToast(run.toast);
      toast(text, kind, undo);
      run.toast = getState().toasts.at(-1)?.id ?? null;
    };
    run.busy = run.busy
      .then(async () => {
        if (!newest()) return;
        // Planned against the project as the last choice made in this opening left it, never an older copy.
        if (run.after?.opening === opening && !(await shownAt(run.after.revision, opening))) {
          say('The type scale could not be changed just now. Choose it again.', 'error');
          return;
        }
        const now = getState().snapshot;
        if (!now || now.workspaceKey !== opening || !newest()) return;
        const themeNow = siteTheme(now.state);
        const tokensNow = effectiveTokens(now.state);
        const { ops, unscalable } = typeScaleOps(tokensNow, themeNow.tokens, now.state.tokens.overrides, c);
        const kept = unscalable.map((id) => tokensNow.find((t) => t.id === id)?.label ?? id);
        const keptText = kept.length ? `${kept.join(', ')} kept ${kept.length === 1 ? 'its' : 'their'} own size.` : '';
        if (!ops.length) {
          if (keptText) say(keptText);
          return;
        }
        const r = await commitOps(
          ops,
          c === 'theme' ? "Use the theme's type scale" : `Use the ${typeScale(c).label} type scale`,
          undefined,
          now.revision
        );
        settle(r);
        if (!r?.ok || r.workspaceKey !== opening) return;
        run.after = { opening, revision: r.revision };
        saved = true;
        if (newest()) setPendingScale({ choice: c, opening, revision: r.revision });
        say(
          `${c === 'theme' ? `Headings and text are back to ${themeNow.name}'s sizes.` : `Headings and text now use the ${typeScale(c).label} scale.`}${keptText ? ` ${keptText}` : ''}`,
          'info',
          undoAction(r)
        );
        // The next choice waits until the panel shows this one.
        await shownAt(r.revision, opening);
      })
      // One choice that fails never stops the next.
      .catch(() => say('The type scale could not be changed. Choose it again.', 'error'))
      .finally(() => {
        // Whatever was not saved comes off the canvas.
        settle(null);
        // A saved choice stays pending until the panel shows its revision; anything else lets go at once.
        if (newest() && !saved) setPendingScale(null);
      });
  };
  // How big the style each choice pictures (Heading 1, else the largest a scale sets) runs, phone to desktop: said on each
  // choice beside its sample, so its words are never the only clue and its numbers are the sample's.
  const lead = roles.includes('text.h1') ? 'text.h1' : roles[0];
  const scaleRange = (c: TypeScaleChoice) => {
    if (!lead) return '';
    if (c !== 'theme') {
      const [lo, hi] = typeScale(c).roles[lead];
      return lo === hi ? `${lo}px` : `${lo}–${hi}px`;
    }
    const v = textMetrics(theme.tokens, lead);
    return v ? friendlySize(v.size) : '';
  };
  /** A style's size, line height and letter spacing at a window width under a choice ('now': as the site has it). */
  const roleAt = (c: TypeScaleChoice | 'now', id: TypeScaleRole, width: number) => {
    if (c !== 'now' && c !== 'theme') {
      const [lo, hi, lineHeight, tracking] = typeScale(c).roles[id];
      const px = sizeAtWidth(fluidSize(lo, hi), width);
      return px === null ? null : { px, lineHeight, tracking };
    }
    const v = c === 'theme' ? textMetrics(theme.tokens, id) : textMetrics(tokens, id, themeValue(id));
    const px = v ? sizeAt(id, v.size, width) : null;
    return v && px !== null ? { px, lineHeight: v.lineHeight, tracking: v.tracking } : null;
  };
  /** The look a style keeps whatever the scale: its font, weight and letter case, as the site has them. */
  const roleLook = (id: string): React.CSSProperties => {
    const v = textMetrics(tokens, id, themeValue(id));
    return v
      ? {
          fontFamily: shownStack(textStack(v)),
          fontWeight: v.weight,
          textTransform: (v.transform as React.CSSProperties['textTransform']) ?? 'none'
        }
      : {};
  };
  // The scale in view: the one pointed at, else the one being chosen, else the one the sizes match (or the site's own).
  const inUse: TypeScaleChoice | 'now' = ((pendingChoice as TypeScaleChoice | null) ?? scale ?? 'now') as TypeScaleChoice | 'now';
  const viewing: TypeScaleChoice | 'now' = pointedScale && pointedScale !== inUse ? pointedScale : inUse;
  const previewing = viewing !== inUse;
  // Drawn at the width the canvas shows (a phone's under 768px), unless the owner picks the other.
  const phoneCanvas = canvasWidth < 768;
  const sampleAt: 'phone' | 'desktop' = sampleWidth ?? (phoneCanvas ? 'phone' : 'desktop');
  const sampleVw =
    sampleAt === 'phone' ? (phoneCanvas ? canvasWidth : FLUID_MIN_WIDTH) : phoneCanvas ? FLUID_MAX_WIDTH : Math.max(768, canvasWidth);
  const copy = pageCopy(st, shownPageId);
  const sampleRoles = (['text.h1', 'text.h2', 'text.body'] as const).filter((id) => roles.includes(id));
  const lineOf = (c: TypeScaleChoice | 'now', id: (typeof sampleRoles)[number]) => {
    const m = roleAt(c, id, sampleVw);
    const text = id === 'text.h1' ? copy.title : id === 'text.h2' ? copy.sub : copy.body;
    return m && text ? { id, m, text, label: byId(id)?.label ?? id } : null;
  };
  const sampleLines = sampleRoles.flatMap((id) => lineOf(viewing, id) ?? []);
  // One line of each style, at one reduction: the sample is as tall as the tallest scale draws it at this width, so
  // pointing from one scale to the next never moves the choices under the pointer.
  const linesHeight = (c: TypeScaleChoice | 'now') =>
    sampleRoles.reduce((sum, id, i) => {
      const l = lineOf(c, id);
      return l ? sum + l.m.px * leading(l.m.lineHeight) + (i ? l.m.px * 0.3 : 0) : sum;
    }, 0);
  const sampleHeight = Math.ceil(
    Math.max(...[...TYPE_SCALE_CHOICES, inUse].map((c) => linesHeight(c))) * SAMPLE_REDUCTION + SAMPLE_PAD * 2
  );
  // A size that grows with the window is said in whole pixels, as the ranges are; a fixed one as its field shows it.
  const grows = (c: TypeScaleChoice | 'now', id: string) => {
    if (c !== 'now' && c !== 'theme') return true;
    const v = c === 'theme' ? textMetrics(theme.tokens, id) : textMetrics(tokens, id, themeValue(id));
    return !!v && !!clampRange(v.size);
  };
  const sizeText = (px: number, fluid = true) => (fluid ? `${Math.round(px)}px` : `${Math.round(px * 10) / 10}px`);
  const scaleWord = (c: TypeScaleChoice | 'now') => (c === 'now' ? 'Your own sizes' : scaleName(c));
  // Each choice draws the page's title at its Heading 1 size and letter spacing, by one rule at every width, so what gets
  // louder reads down the list, and from phone to desktop.
  const rowSample = (c: TypeScaleChoice) => {
    const m = roles.includes('text.h1') ? roleAt(c, 'text.h1', sampleVw) : null;
    return m ? { fontSize: rowTitlePx(m.px), letterSpacing: m.tracking } : null;
  };
  const specimen = roles.flatMap((id) => {
    const t = byId(id);
    const v = textMetrics(tokens, id, themeValue(id));
    if (!t || !v) return [];
    const ends = clampRange(v.size);
    return [
      {
        id,
        label: t.label,
        v,
        // Worked out where the size allows (one in em from Body's at that width); a size written some other way is shown as
        // written, never guessed. A size that grows with the window is said in whole pixels, as its row's range is; a
        // fixed one as its size field shows it.
        sizes: SPECIMEN_WIDTHS.map((w) => {
          const px = sizeAt(id, v.size, w.width);
          return { px, text: px === null ? 'Custom CSS' : ends ? `${Math.round(px)}px` : pxText(px) };
        })
      }
    ];
  });

  // Exact sizes say what the sample shows: the scale pointed at, while one is.
  const exactRows = specimen.map((r) => {
    if (!previewing || viewing === 'now') return r;
    return {
      ...r,
      sizes: SPECIMEN_WIDTHS.map((w, i) => {
        const px = roleAt(viewing, r.id as TypeScaleRole, w.width)?.px;
        return px === undefined ? r.sizes[i] : { px, text: `${Math.round(px)}px` };
      })
    };
  });

  // Every style drawn bigger than the one above it, among the headings or among the text styles, at either width: said in
  // words. The two runs are judged apart: Lead may outsize Heading 3, which themes keep for card titles and questions.
  const inverted = SPECIMEN_WIDTHS.flatMap((w, i) =>
    [
      ['text.display', 'text.h1', 'text.h2', 'text.h3', 'text.h4'],
      ['text.lead', 'text.body', 'text.small']
    ].flatMap((chain) => {
      const rows = chain
        .map((id) => specimen.find((r) => r.id === id))
        .filter((r): r is (typeof specimen)[number] => !!r && r.sizes[i].px !== null);
      return rows.flatMap((r, k) =>
        k > 0 && r.sizes[i].px! > rows[k - 1].sizes[i].px! + 0.5
          ? [`On a ${w.label.toLowerCase()}, ${r.label} is bigger than ${rows[k - 1].label}.`]
          : []
      );
    })
  );

  const reviewId = `${uid}-review`;

  // One pane per section, each scrolling on its own; Basics opens with the theme card, the first thing an owner looks for.
  const panes: Record<string, ReactNode> = {
    'tok-basics': (
      <>
        <div className="ss-intro">
          <ThemeCard
            st={st}
            theme={theme}
            dev={dev}
            look={{
              background: shownHex('color.background') || undefined,
              text: shownHex('color.text') || undefined,
              brand: shownHex('color.brand') || undefined,
              dots: ['color.brand', 'color.accent', 'color.inverse', 'color.surface-alt'].map(shownHex).filter(Boolean),
              font: shownStack(displayStack)
            }}
            changedCount={changedIds.length}
            say={say}
            changesToggle={
              changesCount > 0 && (
                <button
                  type="button"
                  className="link-btn ss-changes-toggle"
                  aria-expanded={reviewing}
                  aria-controls={reviewId}
                  onClick={() => setReviewing(!reviewing)}
                >
                  <DisclosureMark />
                  Review {plural(changesCount, 'change', 'changes')}
                  <span className="sr-only"> from {start?.name ?? theme.name}</span>
                </button>
              )
            }
            changes={
              changesCount > 0 && (
                <div className="ss-changes" hidden={!reviewing}>
                  <ul className="ss-review" id={reviewId} hidden={!reviewing}>
                    {reviewing &&
                      changedIds.map((id) => {
                        const diffs = differences(id);
                        return (
                          <li key={id}>
                            <button type="button" className="link-btn ss-review-name" onClick={() => jumpToToken(id)}>
                              {reviewName(id)}
                              <span className="sr-only">, go to it</span>
                            </button>
                            {diffs.map((d, i) => (
                              <span className="ss-review-vals" key={i}>
                                {d.what && <span className="ss-review-what">{d.what} </span>}
                                {d.nowColor && <span className="ss-chip" style={{ background: d.nowColor }} aria-hidden="true" />}
                                {d.now}
                                <span className="ss-review-was">
                                  {fromVariation(id) ? ` instead of ${start!.name}’s ` : ' instead of the theme’s '}
                                  {d.wasColor && <span className="ss-chip" style={{ background: d.wasColor }} aria-hidden="true" />}
                                  {d.was}
                                </span>
                              </span>
                            ))}
                            <ResetDot
                              label={reviewName(id)}
                              theme={diffs.length === 1 ? `${diffs[0].what ? diffs[0].what + ', ' : ''}${diffs[0].was}` : 'values'}
                              from={resetFrom(id)}
                              onReset={() => reset(id)}
                            />
                          </li>
                        );
                      })}
                    {reviewing && ownMotion && (
                      <li key="motion">
                        <button
                          type="button"
                          className="link-btn ss-review-name"
                          onClick={() => openSection('tok-motion', { focus: '.ss-motion select' })}
                        >
                          Motion
                          <span className="sr-only">, go to it</span>
                        </button>
                        <span className="ss-review-vals">
                          {describeMotion(ownMotion)}
                          <span className="ss-review-was">{` instead of the theme’s ${themeMotionWords}`}</span>
                        </span>
                        <ResetDot label="Motion" theme={`motion, ${themeMotionWords}`} onReset={resetSiteMotion} />
                      </li>
                    )}
                    {reviewing && ownElements.length > 0 && (
                      <li key="elements">
                        <button
                          type="button"
                          className="link-btn ss-review-name"
                          onClick={() => openSection('tok-elements', { focus: '.ss-elements select' })}
                        >
                          Elements
                          <span className="sr-only">, go to it</span>
                        </button>
                        <span className="ss-review-vals">
                          {ownElements.map((tag) => ELEMENT_DEFAULT_LABELS[tag]).join(', ')}
                          <span className="ss-review-was"> instead of the theme’s own</span>
                        </span>
                      </li>
                    )}
                    {reviewing && loadingChoices.length > 0 && (
                      <li key="font-loading">
                        <button
                          type="button"
                          className="link-btn ss-review-name"
                          onClick={() => openSection('tok-basics', { focus: '.font-loading > summary' })}
                        >
                          Font loading
                          <span className="sr-only">, go to it</span>
                        </button>
                        <span className="ss-review-vals">
                          {loadingChoices.map(([k, v]) => `${loadingName(k)} (${FONT_DISPLAY_CHOICES[v].label.toLowerCase()})`).join(', ')}
                          <span className="ss-review-was"> instead of showing text at once</span>
                        </span>
                      </li>
                    )}
                    {reviewing && (
                      <li className="ss-review-all">
                        {/* The bulk reset lives with the list it acts on, and names the values it goes back to. */}
                        <button className="btn btn-sm" aria-describedby={`${reviewId}-undo`} onClick={resetAll}>
                          <RotateCcw />
                          Reset all to {theme.name}
                        </button>
                        <span className="ss-review-undo" id={`${reviewId}-undo`}>
                          {start ? `Also removes the ${start.name} style. ` : ''}
                          {remakesDark ? `Also remakes the ${dual ? '' : 'saved '}dark colors, including ones you changed. ` : ''}You can
                          undo this.
                        </span>
                      </li>
                    )}
                  </ul>
                </div>
              )
            }
          />
          <StyleVariations
            theme={theme}
            state={st}
            inUse={lookInUse}
            startsFrom={start?.id ?? ''}
            say={say}
            disabled={!!snap.readOnly}
            fontStack={shownStack}
          />
        </div>
        <div className="ss-pane-body">
          <div className="ss-group">
            {brand && colorRow(brand, true)}
            {brand?.id === 'color.brand' && <BrandContrast model={contrast} onUse={chooseReadable} onJump={jumpTo} />}
            {strayHover && (
              <div className="ss-hover-note">
                <span className="ss-chip" style={{ background: hex('color.brand-strong') }} aria-hidden="true" />
                <span>
                  On hover, buttons turn {changed('color.brand-strong') ? '' : 'the theme’s '}
                  <button type="button" className="link-btn ss-jump" onClick={() => jumpTo('color.brand-strong')}>
                    Brand (strong)
                  </button>
                  , a different hue.
                </span>
                {/* The one step that answers it: a shade of the new brand, as a palette from it would make, offered only when it
                  keeps the text on it readable and the brand itself is not being fixed (that comes first). */}
                {hoverMatch && (
                  <button type="button" className="btn btn-sm ss-hover-match" onClick={() => void set('color.brand-strong', hoverMatch)}>
                    <span className="ss-chip" style={{ background: hoverMatch }} aria-hidden="true" />
                    Match hover to brand
                    <span className="ss-offer-value">{hoverMatch}</span>
                  </button>
                )}
              </div>
            )}
            {fontsOrdered.map(fontRow)}
            <FontLoading
              state={st}
              onChoose={(family, name, display) =>
                void commitOps([{ type: 'token.setFontDisplay', family, display }], `Change how ${name} loads`, `font-display:${family}`)
              }
            />
            {pairings.length > 0 && (
              <div className="ss-pairings" role="group" aria-labelledby={`${uid}-pairings`}>
                <div className="ss-group-label" id={`${uid}-pairings`}>
                  Font pairings
                </div>
                <div className="ss-pairing-list">
                  {pairings.map((p) => (
                    <button key={p.id} className="ss-pairing" aria-pressed={pairing?.id === p.id} onClick={() => choosePairing(p)}>
                      <span className="ss-pairing-fonts">
                        <span style={{ fontFamily: shownStack(p.displayStack) }}>{p.display}</span>
                        <span className="faint"> + </span>
                        <span style={{ fontFamily: shownStack(p.bodyStack) }}>{p.body}</span>
                      </span>
                      <span className="ss-pairing-note">{p.note}</span>
                      {/* The pair in use is marked as a chosen card is everywhere in the app: a ring and a check, never the fill alone. */}
                      {pairing?.id === p.id && (
                        <span className="ss-pairing-mark" aria-hidden="true">
                          <Check />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* Taking styles to or from other projects and files is occasional, so it follows the colors and fonts. */}
          <PersonalStyles state={st} say={say} disabled={!!snap.readOnly} />
        </div>
      </>
    ),
    'tok-color': (
      <div className="ss-pane-body">
        <ColorSchemeControls
          state={st}
          palette={palette}
          onPalette={choosePalette}
          contrast={contrast}
          otherContrast={otherContrast}
          revision={snap.revision}
          onRemake={() => {
            // The remake lives in the palette maker: opened on Dark colors, brought into view.
            setHarmonyOpen(true);
            setHarmonyAsk((a) => ({ scope: 'dark', n: (a?.n ?? 0) + 1 }));
            requestAnimationFrame(() =>
              document.querySelector('#dock-panel-styles [data-testid="ss-harmony-fold"]')?.scrollIntoView({ block: 'start' })
            );
          }}
          onJump={(id, fix, pairId) => {
            // A pair only an element default makes: that element's colour, in Elements, as Project health goes there.
            const element = pairId ? elementOfPair(pairId, { elementDefaults: elementTokens }, tokens) : null;
            if (element)
              return (setOpenElement(element), openSection('tok-elements', { focus: `[data-element-field="${element}:color"]` }));
            openColor(id, fix ? 'fix' : 'contrast');
          }}
        />
        {[...COLOR_GROUPS, { label: 'Other colors', ids: colorIds.filter((id) => !COLOR_GROUPS.some((g) => g.ids.includes(id))) }]
          .map((g) => ({ ...g, list: g.ids.map(byId).filter((t): t is TokenDef => !!t && t.group === 'color') }))
          .filter((g) => g.list.length)
          .map((g) => (
            <div className="ss-group" key={g.label} role="group" aria-label={dual ? `${g.label}, ${palette} colors` : g.label}>
              <div className="ss-group-label">
                {g.label}
                {/* Which palette these rows edit, on every group, so it stays in view once the switch scrolls away. */}
                {dual && (
                  <span className="ss-group-scheme" aria-hidden="true">
                    {palette === 'dark' ? 'Dark colors' : 'Light colors'}
                  </span>
                )}
              </div>
              <div className="ss-color-list">{g.list.map((t) => colorRow(t))}</div>
            </div>
          ))}
        {/* A whole new palette is an occasional, big step: folded under the colours, which come first on every visit. It
            makes the light colors, the dark ones or both, the same way whichever palette the rows show. */}
        <Disclosure
          className="ss-harmony-fold"
          summary="Make a palette from brand"
          testId="ss-harmony-fold"
          open={harmonyOpen}
          onToggle={(e) => setHarmonyOpen(e.currentTarget.open)}
        >
          <PaletteHarmony
            tokens={tokens}
            pairs={pairs ?? NO_PAIRS}
            themeTokens={theme.tokens}
            themePairs={themePairs ?? NO_PAIRS}
            darkOverrides={st.tokens.darkOverrides}
            darkPending={!!st.tokens.darkPending}
            mode={colorSchemeMode(st.tokens)}
            revision={snap.revision}
            shown={palette}
            look={siteLook}
            request={harmonyAsk ?? undefined}
            onBrand={() => {
              // The colour a palette is made from is the light Brand: shown, then its row.
              if (palette !== 'light') choosePalette('light');
              requestAnimationFrame(() => openColor('color.brand', null));
            }}
          />
        </Disclosure>
      </div>
    ),
    'tok-text': (
      <div className="ss-pane-body">
        {roles.length > 0 && (
          <>
            {/* The scale in use, on a row that stays at the top of the pane while the comparison or the styles scroll under
                it, so which scale is in use never scrolls away. It opens the comparison; the styles follow it directly. */}
            <div className="ss-scale-head">
              <button
                type="button"
                className="ss-scale-toggle"
                aria-expanded={scaleOpen}
                aria-controls={`${uid}-scale-body`}
                data-testid="ss-scale-fold"
                onClick={(e) => {
                  if (scaleOpen) pointScale(null);
                  else {
                    // Opened from a style far down the list: back up to the comparison, under this row.
                    const pane = e.currentTarget.closest<HTMLElement>('.ss-pane');
                    if (pane && pane.scrollTop > 0) requestAnimationFrame(() => pane.scrollTo({ top: 0 }));
                  }
                  setScaleOpen(!scaleOpen);
                }}
              >
                <DisclosureMark />
                <span className="ss-scale-title" id={`${uid}-scale`}>
                  Type scale
                </span>
                <span className="ss-scale-now" id={`${uid}-scale-now`}>
                  {scaleWord(inUse)}
                </span>
              </button>
              <InfoTip label="Type scale">{SCALE_INFO}</InfoTip>
            </div>
            {/* Sizes that run the wrong way are said under the scale, open or not: the list below is where they are fixed. */}
            {inverted.length > 0 && (
              <ul className="ss-scale-warn">
                {inverted.map((line) => (
                  <li key={line}>
                    <TriangleAlert aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="ss-scale" id={`${uid}-scale-body`} hidden={!scaleOpen}>
              {scaleOpen && (
                <>
                  {/* A line of each of the page's own styles (its title, a subheading, its text), in the scale in view: the
                      one pointed at, else the one in use. All at one reduction, so how loud the title is against its text
                      reads at a glance, and the canvas shows how the words wrap. */}
                  <div className="ss-scale-sample-head">
                    <span className="ss-scale-viewing" aria-live="polite">
                      {previewing ? (
                        <>
                          <Eye aria-hidden="true" />
                          <span className="sr-only">Previewing </span>
                          <span className="ss-scale-viewing-name">{scaleWord(viewing)}</span>
                        </>
                      ) : (
                        <span className="ss-scale-viewing-at">Sizes at {sampleVw}px wide</span>
                      )}
                    </span>
                    <Segmented
                      label="Show sizes on"
                      value={sampleAt}
                      onChange={(v) => setSampleWidth(v)}
                      options={[
                        { value: 'phone', label: 'Phone' },
                        { value: 'desktop', label: 'Desktop' }
                      ]}
                    />
                  </div>
                  <div
                    className="ss-scale-sample"
                    ref={sampleRef}
                    aria-hidden="true"
                    style={
                      {
                        height: sampleHeight,
                        background: shownHex('color.background') || undefined,
                        color: shownHex('color.text') || undefined
                      } as React.CSSProperties
                    }
                  >
                    <div className="ss-scale-page" style={{ width: (sampleBox || 240) / SAMPLE_REDUCTION - 32, zoom: SAMPLE_REDUCTION }}>
                      {sampleLines.map((l) => (
                        <div
                          key={l.id}
                          className="ss-scale-line"
                          data-role={l.id}
                          style={{ ...roleLook(l.id), fontSize: l.m.px, lineHeight: l.m.lineHeight, letterSpacing: l.m.tracking }}
                        >
                          {l.text}
                        </div>
                      ))}
                    </div>
                  </div>
                  {/* The exact sizes of what the sample draws, at the width it is drawn for; while another scale is pointed at,
                      each says what it becomes. Label over value, in columns that never wrap, so pointing moves nothing. */}
                  <dl className="ss-scale-facts">
                    {sampleLines.map((l) => {
                      const was = previewing ? roleAt(inUse, l.id, sampleVw)?.px : undefined;
                      const now = sizeText(l.m.px, grows(viewing, l.id));
                      return (
                        <div key={l.id}>
                          <dt>{l.label}</dt>
                          <dd>
                            {was !== undefined && sizeText(was, grows(inUse, l.id)) !== now ? (
                              <>
                                {sizeText(was, grows(inUse, l.id)).replace('px', '')} <span aria-label="becomes">→</span> {now}
                              </>
                            ) : (
                              now
                            )}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                  <span id={`${uid}-scale-hint`} hidden>
                    {SCALE_INFO}
                  </span>
                  {/* The shared radio cards (one tab stop, the arrows choose), one to a row: each names its scale, says how big
                      its largest style runs, phone to desktop, and draws the page's title at its size, all at one reduction,
                      so what gets louder reads down the list. Pointing at one shows it on the canvas and in the sample. */}
                  <div
                    className="ss-scale-choices"
                    onPointerOver={(e) => {
                      if (e.pointerType === 'touch') return;
                      const card = (e.target as Element).closest('[role="radio"]');
                      const i = card ? [...e.currentTarget.querySelectorAll('[role="radio"]')].indexOf(card) : -1;
                      if (i >= 0) pointScale(TYPE_SCALE_CHOICES[i]);
                    }}
                    onPointerLeave={() => pointScale(null)}
                    onBlur={(e) => {
                      // Focus moving on (Tab) takes the scale pointed at off, until the pointer moves to another, as Escape does.
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      const p = pointed.current;
                      if (!p.now) return;
                      [p.held, p.now] = [p.now, null];
                      pointTokens(null);
                      setPointedScale(null);
                    }}
                  >
                    <Segmented
                      radio
                      cards
                      labelledBy={`${uid}-scale`}
                      describedBy={`${uid}-scale-now ${uid}-scale-hint`}
                      value={(pendingChoice ?? scale ?? '') as TypeScaleChoice}
                      options={TYPE_SCALE_CHOICES.map((c) => ({
                        value: c,
                        label: scaleName(c),
                        detail: (
                          <>
                            <span className="ss-scale-range">
                              <span className="sr-only">{byId(lead)?.label ?? 'Largest style'} </span>
                              {scaleRange(c)}
                              <span className="sr-only">. {scaleDescription(c)}</span>
                            </span>
                            {rowSample(c) && (
                              <span className="ss-scale-row-sample" aria-hidden="true" style={{ ...roleLook('text.h1'), ...rowSample(c) }}>
                                {copy.title}
                              </span>
                            )}
                          </>
                        )
                      }))}
                      onChange={chooseScale}
                    />
                  </div>
                  {/* Every scaled style's size at the smallest phone and on a desktop, the ends each scale grows between; a
                      style's name opens it in the list below, to adjust it alone. */}
                  <Disclosure
                    className="ss-scale-exact"
                    summary={
                      <>
                        Exact sizes
                        {previewing && (
                          <span className="ss-scale-exact-preview">
                            <Eye aria-hidden="true" />
                            <span className="sr-only">, previewing </span>
                            {scaleWord(viewing)}
                          </span>
                        )}
                      </>
                    }
                  >
                    <table className="ss-type-specimen">
                      <caption className="sr-only">Text sizes on a phone and on a desktop</caption>
                      <thead>
                        <tr>
                          <th scope="col">Style</th>
                          {SPECIMEN_WIDTHS.map((w) => (
                            <th scope="col" key={w.label}>
                              {w.label} <span className="ss-type-width">{w.width}px</span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {exactRows.map((r) => (
                          <tr key={r.id}>
                            <th scope="row">
                              <button
                                type="button"
                                className="ss-type-open"
                                onClick={() => {
                                  // To the style's own fields: the comparison folds away, its row above still naming the scale.
                                  pointScale(null);
                                  setScaleOpen(false);
                                  jumpToToken(r.id);
                                }}
                              >
                                {r.label}
                              </button>
                            </th>
                            {SPECIMEN_WIDTHS.map((w, i) => (
                              <td key={w.label}>
                                <span className="ss-type-px">{r.sizes[i].text}</span>
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Disclosure>
                </>
              )}
            </div>
          </>
        )}
        <div className="ss-text-list">{listed('text').map(textRow)}</div>
      </div>
    ),
    'tok-elements': (
      <div className="ss-pane-body">
        <SiteElementsControls
          state={st}
          tokens={tokens}
          results={contrast.results}
          kit={elementKit()}
          open={openElement}
          onOpen={setOpenElement}
        />
      </div>
    ),
    'tok-buttons': hasButtons ? <div className="ss-pane-body">{buttonsBody()}</div> : null,
    'tok-layout': (
      <div className="ss-pane-body">
        {LAYOUT_GROUPS.flatMap(({ group: g, label }) => {
          const rows = layoutListed(g);
          const max = Math.max(...rows.map((t) => toPx(resolvedText(tokens, t.id)) ?? clampRange(resolvedText(tokens, t.id))?.[1] ?? 0));
          const own = rows.length ? (
            <div className="ss-group" key={g} role="group" aria-label={label}>
              {layoutHead(g, label)}
              {rows.map((t) => layoutRow(g, t, max))}
            </div>
          ) : null;
          // The site grid sits beside the page widths: the columns the content is laid out on inside them.
          return g === 'container' ? [own, gridGroup()] : [own];
        })}
      </div>
    ),
    'tok-motion': (
      <div className="ss-pane-body">
        <SiteMotionControls state={st} reset={(p) => <ResetDot {...p} />} />
      </div>
    ),
    'tok-custom': (
      <div className="ss-pane-body">
        <CustomTokens
          state={st}
          usage={usage}
          say={say}
          whereUsed={(id) =>
            usesOf(id).lines.flatMap(([k, names]) => (k === 'Dark colors' ? names.map((n) => `${n} (dark colors)`) : names))
          }
          onEditText={(id) => (setOpenText(id), openSection('tok-text', { focus: `[data-token-id="${CSS.escape(id)}"] .ss-text-toggle` }))}
        />
        <OwnStyleList state={st} active={shownTab === 'tok-custom'} />
        <PresetLibrary state={st} tokens={tokens} />
      </div>
    )
  };

  // What each kind of style holds now, beside its name in the list: the theme, the palette shown, the headings' font and
  // a button as the theme draws it. The rest are named alone. Samples are for the eye; Basics' theme is said too.
  const swatches = [...COLOR_GROUPS.flatMap((g) => g.ids), ...colorIds]
    .filter((id, i, all) => all.indexOf(id) === i && colorIds.includes(id))
    .map(shownHex)
    .filter(Boolean)
    .slice(0, 4);
  const sampleButton = buttonLook();
  const previews: Record<string, ReactNode> = {
    'tok-basics': (
      <span className="ss-section-theme" id={`${SECTION_ID}-value-tok-basics`}>
        {theme.id !== st.site.themeId ? st.site.themeId : theme.name}
      </span>
    ),
    'tok-color': swatches.length ? (
      <span className="ss-section-swatches" aria-hidden="true">
        {swatches.map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </span>
    ) : null,
    'tok-text': (
      <span className="ss-section-type" style={{ fontFamily: shownStack(displayStack) }} aria-hidden="true">
        Aa
      </span>
    ),
    'tok-buttons': (
      <span
        className="ss-section-button"
        style={{
          borderRadius: sampleButton.borderRadius,
          fontFamily: sampleButton.fontFamily,
          fontWeight: sampleButton.fontWeight,
          letterSpacing: sampleButton.letterSpacing,
          textTransform: sampleButton.textTransform,
          background: shownHex('color.brand') || undefined,
          color: shownHex('color.on-brand') || undefined
        }}
        aria-hidden="true"
      >
        Button
      </span>
    )
  };

  return (
    <SayContext.Provider value={say}>
      <div ref={frameRef} className="side-panel-view ss-frame" onFocus={onFrameFocus} onBlur={onFrameBlur}>
        <div className="sr-only" role="status" aria-live="polite">
          {contrastStatus}
        </div>
        {/* Resets and removals are said here; the status region above stays the one place contrast is reported. */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {said}
        </div>
        {/* Who every section's changes reach, under the column's head and above the list and each section, so it stays in
            view whichever shows and however far it scrolls. Site-wide is this panel's ordinary scope, so it is a quiet line with the site
            scope's hue on its icon only (as the Inspector's ordinary scope is), not a tinted box. It names the screen sizes
            too, since the preview beside it may show only one (#5909). */}
        <p className="ss-scope">
          <Globe aria-hidden="true" />
          <span>Site-wide, at every screen size: pages use these unless they set their own</span>
        </p>
        {/* Under the column's head, which names the panel (Editor.tsx): the kinds of style, a row each, every row a way into
            its section with a small sample of what it holds now where one helps. */}
        <nav className="panel-body ss ss-sections" aria-label="Site styles sections" hidden={!!shownTab}>
          <ul>
            {tabs.map((t) => {
              const preview = previews[t.id];
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    id={`${SECTION_ID}-row-${t.id}`}
                    className="ss-section-row"
                    data-section={t.id}
                    aria-labelledby={`${SECTION_ID}-name-${t.id}`}
                    aria-describedby={t.id === 'tok-basics' ? `${SECTION_ID}-value-${t.id}` : undefined}
                    onClick={() => openFromList(t.id)}
                  >
                    <span className="ss-section-name" id={`${SECTION_ID}-name-${t.id}`}>
                      {t.label}
                    </span>
                    {preview && <span className="ss-section-value">{preview}</span>}
                    <ChevronRight className="ss-section-chev" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
        {/* Each section alone, under a head that leads back to the list and names it, so the head stays in view and the
            pane's scrollbar starts below it. Every section stays mounted, so it keeps its scroll, its open rows and any
            text being typed while the list or another section shows; a field asked for while its section is away (Keep
            editing, Not saved) shows the section first. */}
        {tabs.map((t) => {
          const away = shownTab !== t.id;
          return (
            <div key={t.id} className="ss-section" id={`${SECTION_ID}-section-${t.id}`} data-section={t.id} hidden={away}>
              <div className="ss-section-head">
                <button
                  type="button"
                  id={`${SECTION_ID}-back-${t.id}`}
                  className="btn btn-sm btn-ghost ss-back"
                  onClick={() => backToList(t.id)}
                >
                  <ChevronLeft aria-hidden="true" />
                  Site styles
                </button>
                <h3 className="ss-section-title" id={`${SECTION_ID}-heading-${t.id}`}>
                  {t.label}
                </h3>
              </div>
              <section
                id={`${SECTION_ID}-panel-${t.id}`}
                className="panel-body ss ss-pane"
                aria-labelledby={`${SECTION_ID}-heading-${t.id}`}
                tabIndex={0}
              >
                <RevealPanel hidden={away} show={() => chooseTab(t.id)}>
                  {panes[t.id]}
                </RevealPanel>
              </section>
            </div>
          );
        })}
      </div>
    </SayContext.Provider>
  );
}
