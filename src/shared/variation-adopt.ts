/**
 * Adopting a design variation (#5177): a conversation branch's whole design, or what the author picks of it (styles,
 * sections, pages), applied to the site open on the canvas as one History step, with whatever the picked items need
 * (components, images, styles) brought along. The branch it came from is left as it is, so every variation stays there
 * to compare and pick from again.
 */
import type { DesignDiff, PageChange, SectionChange, TokenChange } from './design-diff';
import { tokenDomain, type DesignDomain } from './design-diff';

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
 * A variation's review: what applying it would change on the canvas (the site now compared with the branch's head), and
 * whether the branch is on another theme, whose styles can't be picked one at a time (otherThemeRefusal).
 */
export type VariationReview = { ok: true; stamp: VariationStamp; diff: DesignDiff; otherTheme?: true } | { ok: false; message: string };

/** Why styles can't be picked one at a time from variation `from`, on another theme than the site's. */
export const otherThemeRefusal = (from: string) =>
  `“${from}” is on another theme, so its styles can’t be taken one at a time. Apply its whole design to take its theme with it.`;

/** What a variation's adoption brought along that the author did not pick, by name, for its report. */
export interface VariationCarried {
  components: string[];
  media: string[];
  styles: string[];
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

/** Whether a pick names anything. */
export const pickedAnything = (p: VariationPick): boolean => !!(p.tokens?.length || p.colorScheme || p.sections?.length || p.pages?.length);
