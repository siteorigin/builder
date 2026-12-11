/**
 * Adopting a design variation (#5177): a conversation branch's whole design, or what the author picks of it (styles,
 * sections, pages), applied to the site open on the canvas as one History step, with whatever the picked items need
 * (components, images, styles) brought along. The branch it came from is left as it is, so every variation stays there
 * to compare and pick from again.
 */
import type { DesignDiff, PageChange, SectionChange, TokenChange } from './design-diff';
import { DESIGN_DOMAINS, tokenDomain, type DesignDomain } from './design-diff';

/** What the author picked of a variation, each kind by ID. A page picked brings its sections whole. */
export interface VariationPick {
  /** Style (token) IDs: its value, and for a colour, the dark palette's too. */
  tokens?: string[];
  /** Which palettes visitors get: one, or a dark one beside it. */
  colorScheme?: boolean;
  /** Sections (a page's top-level elements) of a page the site has. */
  sections?: Array<{ pageId: string; sectionId: string }>;
  /** Whole pages, added or changed. */
  pages?: string[];
}

/** The whole design, or what was picked of it. */
export type VariationSelection = { whole: true } | ({ whole?: false } & VariationPick);

/**
 * What a review of a variation compared (reviewVariation): the branch (`conversationId`) at its head (`head`), with the
 * site on the canvas at `revision` while conversation `into` was open. Adopting from it refuses as stale when any of
 * that has moved on since.
 */
export interface VariationStamp {
  conversationId: string;
  into: string;
  head: string;
  revision: number;
}

/**
 * What applying a variation's whole design changes that Choose changes can't, even with everything it offers ticked
 * (#5407): the shared header or footer, the site's custom CSS, its theme, style settings no style row shows, component
 * definitions changed or taken away, collections, the media library, settings of pages it doesn't list, the order of
 * pages, pages it removed, and the site's settings, external sources and author profiles. `names`: the pages,
 * components, collections or media it is about, as the author knows them.
 */
export type WholeOnlyKind =
  | 'header'
  | 'footer'
  | 'globalCss'
  | 'theme'
  | 'styles'
  | 'components'
  | 'collections'
  | 'media'
  | 'pageSettings'
  | 'pageOrder'
  | 'removedPages'
  | 'settings'
  | 'sources'
  | 'authors';
export interface WholeOnlyChange {
  kind: WholeOnlyKind;
  names?: string[];
}

/**
 * Which branch made a change a review lists (#5437): the variation (`source`), the branch open in the chat, whose
 * design is on the canvas (`destination`), or both, each since the design the two started from.
 */
export type VariationSide = 'source' | 'destination' | 'both';

/**
 * Which branch made each change of a review's diff (#5437): its styles by ID, the palettes, and its pages by ID with
 * their sections by ID.
 */
export interface VariationSides {
  tokens: Record<string, VariationSide>;
  colorScheme?: VariationSide;
  pages: Record<string, { side: VariationSide; sections: Record<string, VariationSide> }>;
}

/**
 * A variation's review: what applying it would change on the canvas (the site now compared with the branch's head),
 * whether the branch is on another theme, whose styles can't be picked one at a time (otherThemeRefusal), and what only
 * applying its whole design changes (`wholeOnly`, empty when picking can take it all). `sides` (#5437): which branch
 * made each change, when the two branches' common starting design is known and can be read; absent, the review
 * compares the two designs as they are now.
 */
export type VariationReview =
  | { ok: true; stamp: VariationStamp; diff: DesignDiff; otherTheme?: true; wholeOnly: WholeOnlyChange[]; sides?: VariationSides }
  | { ok: false; message: string };

/** Why styles can't be picked one at a time from variation `from`, on another theme than the site's. */
export const otherThemeRefusal = (from: string) =>
  `“${from}” is on another theme, so its styles can’t be taken one at a time. Apply its whole design to take its theme with it.`;

/** What a variation's adoption brought along that the author did not pick, by name, for its report. */
export interface VariationCarried {
  components: string[];
  media: string[];
  styles: string[];
  /** Style presets the site lacked (#5437): one it deleted since comes back, so the author hears of it first. */
  presets?: string[];
}

export interface AdoptVariationResult {
  ok: boolean;
  /** Why it was refused. */
  message?: string;
  /** The branch, the site or the open conversation moved on since the review: review it again. */
  stale?: boolean;
  /** The site already had what was picked, so nothing changed. */
  unchanged?: boolean;
  revision?: number;
  /** The History step it made, for its Undo. */
  entryId?: string;
  carried?: VariationCarried;
}

/** Said of a review the branch, the site or the open conversation has moved on from. */
export const VARIATION_STALE = 'That changed since it was compared. Look at the changes again before applying them.';

/** The most items a pick may name of each kind: more than any design has, so a request past it is not one. */
export const MAX_PICKED = 2000;

/** The token changes of a diff, one per token (its light and dark palette changes together), in the diff's order. */
/**
 * Whether `diff`'s dark colours differ because one side shows a dark palette and the other doesn't: they come with the
 * palettes then, so no style lists them as its own.
 */
export function darkFromPalettes(diff: DesignDiff): boolean {
  const single = (mode: string) => mode === 'single';
  return !!diff.colorScheme && single(diff.colorScheme.before) !== single(diff.colorScheme.after);
}

/** The changes style `id`'s row lists (#5437): none when the list has no row for it. */
export function listedStyleChanges(diff: DesignDiff, id: string): TokenChange[] {
  const dark = darkFromPalettes(diff);
  for (const domain of DESIGN_DOMAINS)
    if (pickableTokens(diff, domain).some((t) => t.id === id))
      return diff.tokens[domain].filter((t) => t.id === id && !(dark && t.scheme === 'dark'));
  return [];
}

export function pickableTokens(diff: DesignDiff, domain: DesignDomain): TokenChange[] {
  const seen = new Set<string>();
  const out: TokenChange[] = [];
  for (const t of diff.tokens[domain]) {
    if (tokenDomain(t.group) !== domain || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/**
 * The sections of a changed page that can be picked on their own: those added, or changed inside (one the branch also
 * moved among the others included: picked, its changes apply where the section is here).
 */
export const pickableSections = (page: PageChange): SectionChange[] =>
  page.change === 'modified'
    ? page.sections.filter(
        (s) => s.change === 'added' || s.change === 'modified' || (s.change === 'moved' && (s.edits > 0 || s.components.length > 0))
      )
    : [];

/** The pages of a diff that can be picked: those the branch added or changed (one it removed is left as it is). */
export const pickablePages = (diff: DesignDiff): PageChange[] => diff.pages.filter((p) => p.change !== 'removed');

/**
 * Everything Choose changes offers of a review's `diff` ticked at once (#5407): each style with a change of its own (a
 * dark colour that differs only because a dark palette is turned on or off comes with the palettes), the palettes, and
 * every page added or changed. A branch on another theme offers no styles.
 */
export function offeredPick(diff: DesignDiff, otherTheme = false): VariationPick {
  const out: VariationPick = {};
  if (!otherTheme) {
    const single = (mode: string) => mode === 'single';
    const darkFromPalettes = !!diff.colorScheme && single(diff.colorScheme.before) !== single(diff.colorScheme.after);
    const tokens = DESIGN_DOMAINS.flatMap((domain) =>
      pickableTokens(diff, domain)
        .filter((first) => diff.tokens[domain].some((t) => t.id === first.id && !(darkFromPalettes && t.scheme === 'dark')))
        .map((t) => t.id)
    );
    if (tokens.length) out.tokens = tokens;
    if (diff.colorScheme) out.colorScheme = true;
  }
  const pages = pickablePages(diff).map((p) => p.id);
  if (pages.length) out.pages = pages;
  return out;
}

/** Whether a pick names anything. */
export const pickedAnything = (p: VariationPick): boolean => !!(p.tokens?.length || p.colorScheme || p.sections?.length || p.pages?.length);
