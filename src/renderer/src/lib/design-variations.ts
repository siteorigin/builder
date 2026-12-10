/**
 * Design Variations (#5175): a conversation's family of branches (#5166) compared side by side, each as a live page of
 * its branch's design (#5172), over the centre of the editor while the chat stays open beside it. Plain functions over
 * the conversation list, so the chat's toggle, `/compare` and the stage itself all ask the same questions.
 *
 * A family is the conversations forked from one first conversation (`lineage.rootId`), that one included: each is a
 * branch the stage can show, and the one open in the chat is the one on the canvas (its saves move its branch's head).
 */
import type { BranchPreviewSource, ConversationLineage, ConversationSummary, SavedVersionPageInfo } from '@shared/api';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { assetsExpandedShown } from './asset-view';
import { activeWorkspace, canvasCovered } from './workspace';

/** The most branch artboards the stage shows at once, the baseline aside. */
export const MAX_ARTBOARDS = 4;
/** The fewest it starts with, when the family has as many. */
export const MIN_ARTBOARDS = 2;
/** How many it shows as it opens: the branch on the canvas and the ones worked on most recently. */
export const FIRST_ARTBOARDS = 3;

/** The widths the stage lays every artboard out at, all at once. */
export type VariationWidth = 'desktop' | 'tablet' | 'phone';
export const VARIATION_WIDTHS: ReadonlyArray<{ value: VariationWidth; label: string; width: number }> = [
  { value: 'desktop', label: 'Desktop', width: VIEWPORT_PRESETS.desktop },
  { value: 'tablet', label: 'Tablet', width: VIEWPORT_PRESETS.tablet },
  { value: 'phone', label: 'Phone', width: VIEWPORT_PRESETS.phone }
];
export const variationWidth = (w: VariationWidth): number => VARIATION_WIDTHS.find((v) => v.value === w)!.width;

/** The surface the stage draws its artboards on. */
export type VariationBackdrop = 'light' | 'dark';

/** What the family needs of a conversation: its ID, its name, when it was made and continued, and where it was forked. */
export type FamilyMember = Pick<ConversationSummary, 'id' | 'title' | 'createdAt'> & {
  /** When it was last continued: the open conversation, not yet listed, has none. */
  updatedAt?: string;
  lineage?: Pick<ConversationLineage, 'rootId' | 'parentId'>;
};

/** The family a conversation belongs to: the first conversation of its lineage, or its own ID when it was never forked. */
export const familyOf = (c: { id: string; lineage?: { rootId: string } | null }): string => c.lineage?.rootId ?? c.id;

/**
 * Whether Design Variations shows: opened in the opening on screen, on the family of the conversation the chat has
 * open, with nothing else over the centre (the store lets it go as any of that changes).
 */
export function designVariationsShown(
  s: Parameters<typeof activeWorkspace>[0] & {
    designVariations: { opening: string; family: string } | null;
    snapshot: { workspaceKey: string } | null;
    conversation: { id: string; lineage?: { rootId: string } | null } | null;
    assetsExpanded: string | null;
    leftTab: string | null;
  }
): boolean {
  const d = s.designVariations;
  return (
    !!d &&
    d.opening === s.snapshot?.workspaceKey &&
    !!s.conversation &&
    familyOf(s.conversation) === d.family &&
    !canvasCovered(activeWorkspace(s)) &&
    !assetsExpandedShown(s)
  );
}

/**
 * The conversations of `active`'s family, from the list main gave (`list`) with the open one counted even when the list
 * doesn't have it yet: the first conversation first, then the rest in the order they were forked.
 */
export function familyMembers(active: FamilyMember, list: readonly FamilyMember[]): FamilyMember[] {
  const family = familyOf(active);
  const members = list.filter((c) => familyOf(c) === family);
  if (!members.some((c) => c.id === active.id)) members.push(active);
  return members.sort((a, b) =>
    a.id === family ? -1 : b.id === family ? 1 : a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0
  );
}

/** Whether the family has branches to compare: two of its conversations or more, one of them forked. */
export const hasBranches = (members: readonly FamilyMember[]): boolean => members.length >= 2 && members.some((c) => !!c.lineage);

/**
 * The branches the stage shows as it opens: the one on the canvas, then the others continued most recently, up to
 * FIRST_ARTBOARDS, in the family's order.
 */
export function firstSelection(members: readonly FamilyMember[], onCanvas: string | null): string[] {
  const others = members
    .filter((c) => c.id !== onCanvas)
    .sort((a, b) => {
      const x = a.updatedAt ?? a.createdAt;
      const y = b.updatedAt ?? b.createdAt;
      return x > y ? -1 : x < y ? 1 : 0;
    })
    .slice(0, FIRST_ARTBOARDS - (members.some((c) => c.id === onCanvas) ? 1 : 0))
    .map((c) => c.id);
  const chosen = new Set([...(onCanvas && members.some((c) => c.id === onCanvas) ? [onCanvas] : []), ...others]);
  return members.filter((c) => chosen.has(c.id)).map((c) => c.id);
}

/**
 * The branches the stage was asked to show (Compare all directions, #5179): those of `asked` the family has, in the
 * family's order, the first MAX_ARTBOARDS asked for. With fewer than MIN_ARTBOARDS of them there, its own first choice.
 */
export function askedSelection(asked: readonly string[], members: readonly FamilyMember[], onCanvas: string | null): string[] {
  const kept = [...new Set(asked)].filter((id) => members.some((c) => c.id === id)).slice(0, MAX_ARTBOARDS);
  if (kept.length < MIN_ARTBOARDS) return firstSelection(members, onCanvas);
  return members.filter((c) => kept.includes(c.id)).map((c) => c.id);
}

/**
 * The selection kept as the family changes (a branch deleted, one forked): what is gone leaves it, in the family's
 * order. Emptied, it starts again (firstSelection).
 */
export function keptSelection(selected: readonly string[], members: readonly FamilyMember[], onCanvas: string | null): string[] {
  const kept = members.filter((c) => selected.includes(c.id)).map((c) => c.id);
  if (!kept.length) return firstSelection(members, onCanvas);
  if (kept.length >= MIN_ARTBOARDS) return kept;
  // One that went (deleted) leaves too few to compare: the first choice makes up the rest.
  const more = firstSelection(members, onCanvas).filter((id) => !kept.includes(id));
  const next = new Set([...kept, ...more.slice(0, MIN_ARTBOARDS - kept.length)]);
  return members.filter((c) => next.has(c.id)).map((c) => c.id);
}

/**
 * A branch put on or taken off the stage: never past MAX_ARTBOARDS, and never below MIN_ARTBOARDS. Null when the change
 * isn't allowed, so the control says why.
 */
export function toggledSelection(selected: readonly string[], id: string, members: readonly FamilyMember[]): string[] | null {
  if (selected.includes(id)) return selected.length > MIN_ARTBOARDS ? selected.filter((s) => s !== id) : null;
  if (selected.length >= MAX_ARTBOARDS) return null;
  const next = new Set([...selected, id]);
  return members.filter((c) => next.has(c.id)).map((c) => c.id);
}

/**
 * The baseline the stage can show beside the branches: the design the first forked branch on the stage started from
 * (its fork point), and that branch. Null when no branch shown was forked.
 */
export function baselineOf(
  selected: readonly string[],
  members: readonly FamilyMember[]
): { source: BranchPreviewSource; from: FamilyMember } | null {
  const from = members.find((c) => selected.includes(c.id) && !!c.lineage);
  return from ? { source: { conversationId: from.id, at: 'base' }, from } : null;
}

/** Every page any artboard's design has, each once (by ID, the first title it was given), in the order first met. */
export function pageUnion(lists: ReadonlyArray<readonly SavedVersionPageInfo[] | null | undefined>): SavedVersionPageInfo[] {
  const seen = new Map<string, SavedVersionPageInfo>();
  for (const list of lists) for (const p of list ?? []) if (!seen.has(p.id)) seen.set(p.id, p);
  return [...seen.values()];
}

/** The least scale Fit draws an artboard at: past it, the row scrolls sideways rather than shrink its pages further. */
export const MIN_FIT_SCALE = 0.15;
/** The room between artboards, and round them. */
export const ARTBOARD_GAP = 16;

/**
 * The scale Fit draws `count` artboards at, each `width` wide, side by side in a row `room` wide: as large as fits, never
 * over 1, never under MIN_FIT_SCALE.
 */
export function fitScale(room: number, count: number, width: number): number {
  if (room <= 0 || count <= 0 || width <= 0) return 1;
  const each = (room - ARTBOARD_GAP * (count + 1)) / count;
  return Math.min(1, Math.max(MIN_FIT_SCALE, each / width));
}
