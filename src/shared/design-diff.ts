/**
 * Structural design diffs between two design states of conversation branches (#5171): what changed in the site's
 * tokens, pages, sections and components, worked out from the documents themselves (engine/design-diff.ts) without
 * asking a model. Compact enough for a branch list's row and a model's prompt alike.
 */
import type { ColorSchemeMode, ComponentDefinition, PageDoc, SiteDoc, ThemeLock, TokenDef, TokenGroup, TokensDoc } from './types';

/** The kinds of design token a diff groups its changes by. */
export type DesignDomain = 'color' | 'typography' | 'spacing' | 'shape';
export const DESIGN_DOMAINS: readonly DesignDomain[] = ['color', 'typography', 'spacing', 'shape'];

/** The domain a token group belongs to: colours, fonts and text styles, spacing and widths, corners, shadows and borders. */
export function tokenDomain(group: TokenGroup): DesignDomain {
  if (group === 'color') return 'color';
  if (group === 'font' || group === 'text') return 'typography';
  if (group === 'space' || group === 'container') return 'spacing';
  return 'shape';
}

/**
 * A token whose value differs, each side as it resolves (links followed): CSS text, or a text style in short
 * (`Fraunces 480 4.5rem/1.03`). Null on a side where the site has no such token. `scheme: 'dark'` is the dark
 * palette's colour; absent, the light (or only) one.
 */
export interface TokenChange {
  id: string;
  label: string;
  group: TokenGroup;
  scheme?: 'dark';
  before: string | null;
  after: string | null;
  /** The font family a font or text style token shows on each side, when it names one. */
  family?: { before: string | null; after: string | null };
}

/** A property of a placed component whose value differs, each side in short (absent: not set there). */
export interface PropChange {
  name: string;
  before?: string;
  after?: string;
}

/** A placed component (an instance) added, removed or changed within a section. */
export interface ComponentChange {
  id: string;
  label: string;
  definitionId: string;
  change: 'added' | 'removed' | 'modified';
  /**
   * The properties that differ, at most PROP_PREVIEWS of them; `moreProps` counts the rest. For an added placement,
   * those it was set to (`after`), and for a removed one, those it had (`before`) (#5174).
   */
  props?: PropChange[];
  moreProps?: number;
  /** Its variant choices differ. */
  variants?: true;
  /**
   * Its variant choices by axis (#5174): those that differ, or for an added or removed placement those it was set to,
   * each side in short.
   */
  variantChoices?: PropChange[];
  /** Its own styles (overrides for its parts or items) differ. */
  styles?: true;
  /** Its other settings differ: its anchor, entrance, when it shows, the data it lists. */
  settings?: true;
  /** It was in another section of the page before (`change` is then `modified`, whether or not it changed too). */
  moved?: true;
  /** It is another component's placement now (`definitionId` is the new one). */
  replaced?: { from: string };
}

/**
 * A section of a page (one of its top-level nodes) added, removed, moved among the sections both sides keep, or changed
 * inside. `edits` counts the nodes inside it, other than placed components, that changed (text, images, styles).
 */
export interface SectionChange {
  id: string;
  label: string;
  change: 'added' | 'removed' | 'moved' | 'modified';
  /** Its place among the page's sections, on the side it is on (the head's, unless removed). */
  index: number;
  components: ComponentChange[];
  edits: number;
}

/** A page added, removed, renamed, given another address, or whose sections changed. */
export interface PageChange {
  id: string;
  /** Its title on the head's side (the base's, when removed). */
  title: string;
  route: string;
  change: 'added' | 'removed' | 'modified';
  renamed?: { from: string; to: string };
  rerouted?: { from: string; to: string };
  sections: SectionChange[];
}

/** A component definition of the site's own added, removed or changed (its design, parts, properties or code). */
export interface DefinitionChange {
  id: string;
  name: string;
  change: 'added' | 'removed' | 'modified';
}

/** How many changes of each kind a diff holds: what a narrow row shows. */
export interface DesignCounts {
  color: number;
  typography: number;
  spacing: number;
  shape: number;
  pages: number;
  sections: number;
  components: number;
}

export interface DesignDiff {
  /** The theme, by ID and version, when it differs (`foundation 1.4.0`). */
  theme?: { before: string; after: string };
  /** The site's own stylesheet (Site settings > Code) differs (#5178): inspect_variation reads it whole. */
  globalCss?: true;
  /** Which colour palettes visitors get, when that differs (a dark palette turned on or off): counted as a colour change. */
  colorScheme?: { before: ColorSchemeMode; after: ColorSchemeMode };
  tokens: Record<DesignDomain, TokenChange[]>;
  /**
   * When a font family changed (#5174): every font token's family on both sides, changed or not, so the pairing a
   * branch moved to reads whole (a body font it kept beside a display font it changed).
   */
  fontFamilies?: Array<{ id: string; label: string; before: string | null; after: string | null }>;
  /** In the head's page order, then the pages it no longer has. */
  pages: PageChange[];
  definitions: DefinitionChange[];
  counts: DesignCounts;
}

/** A colour shown for a branch: its value on the head's side, and whether the branch changed it. */
export interface DesignSwatch {
  id: string;
  value: string;
  changed: boolean;
}

/**
 * What a branch's row or a variation's header shows of its design at a glance (#5171): up to SWATCH_COLORS colours (the
 * ones it changed first, then its main ones), the font families it changed to, and how many changes of each kind.
 */
export interface DesignSwatches {
  colors: DesignSwatch[];
  fonts: string[];
  counts: DesignCounts;
}

/** A comparison of two design states, or why it can't be made: a state gone from History, or one that can't be read. */
export type DesignDiffResult =
  // `head`: for a branch's comparison, the state it compared as the head (#5178), which inspect_variation reads.
  | { ok: true; diff: DesignDiff; swatches: DesignSwatches; head?: string }
  | { ok: false; unavailable: 'state-missing' | 'state-unreadable' };

/**
 * A design state's documents as saved (#5178): what inspect_variation reads a mentioned branch's exact values from.
 * `code`: each project code component's source, by definition ID, read from its file in the state.
 */
export interface DesignStateDocs {
  site: SiteDoc | null;
  tokens: TokensDoc | null;
  themeLock?: ThemeLock | null;
  themeTokens?: readonly TokenDef[];
  pages: Readonly<Record<string, PageDoc>>;
  components: Readonly<Record<string, ComponentDefinition>>;
  code: Readonly<Record<string, string>>;
}

/** At most this many colours in a branch's swatches, and font families. */
export const SWATCH_COLORS = 4;
export const SWATCH_FONTS = 4;
/** At most this many changed properties are shown for one placed component. */
export const PROP_PREVIEWS = 8;

/** The total of a diff's counts: zero for two states that look the same. */
export function changeCount(c: DesignCounts): number {
  return c.color + c.typography + c.spacing + c.shape + c.pages + c.sections + c.components;
}
