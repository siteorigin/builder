/**
 * Design Variations (#5175): a conversation's family of branches (#5166) compared side by side, each as a live page of
 * its branch's design (#5172), over the centre of the editor while the chat stays open beside it. Plain functions over
 * the conversation list, so the chat's toggle, `/compare` and the stage itself all ask the same questions.
 *
 * A family is the conversations forked from one first conversation (`lineage.rootId`), that one included: each is a
 * branch the stage can show, and the one open in the chat is the one on the canvas (its saves move its branch's head).
 */
import type { BranchPreviewSource, ConversationLineage, ConversationSummary, SavedVersionPageInfo } from '@shared/api';
import { contentModeOn } from '@shared/content-mode';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { assetsExpandedShown } from './asset-view';
import { listOf } from './list-of';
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
  /** Where it was forked: from which conversation, and through which of its replies (siblings forked together share both). */
  lineage?: Pick<ConversationLineage, 'rootId' | 'parentId'> & Partial<Pick<ConversationLineage, 'throughMessageId'>>;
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

/** What the canvas under the stage shows besides its page (sameCanvasView). */
export interface CanvasView {
  mode: 'edit' | 'preview';
  definitionMode: { definitionId: string; studio?: object } | null;
  templateMode: { collectionId: string; entryId: string | null; archive?: true } | null;
  snapshot: { state: Parameters<typeof contentModeOn>[0] } | null;
}

/**
 * Whether the canvas under the stage is in the same view (#5404): the same editing mode (Edit or Preview), the same
 * component open on it (on a placement, or in Component Studio), the same collection layout on the same entry or
 * index, and the design locked (Content mode) or not alike. The stage goes as any of it changes, so the view asked for
 * shows; it follows the page shown instead (DesignVariations).
 */
export function sameCanvasView(a: CanvasView, b: CanvasView): boolean {
  const da = a.definitionMode;
  const db = b.definitionMode;
  const ta = a.templateMode;
  const tb = b.templateMode;
  return (
    a.mode === b.mode &&
    (da?.definitionId ?? null) === (db?.definitionId ?? null) &&
    !!da?.studio === !!db?.studio &&
    (ta?.collectionId ?? null) === (tb?.collectionId ?? null) &&
    (ta?.entryId ?? null) === (tb?.entryId ?? null) &&
    !!ta?.archive === !!tb?.archive &&
    contentModeOn(a.snapshot?.state) === contentModeOn(b.snapshot?.state)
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

/**
 * Where a branch's design is promoted to (#5435): its family's first conversation while the project still lists it
 * (`root`), or none once that was deleted (`gone`), when the branch carries on in its place.
 */
export type PromoteTarget = { kind: 'root'; id: string; title: string } | { kind: 'gone' };

/**
 * Where branch `branch` is promoted to, as `listed` (main's list of the project's conversations) has its family's first
 * conversation: a fork of a fork goes to that first one too, not to the branch it was forked from. Null for a
 * conversation that was never forked, which is that first one itself.
 */
export function promoteTarget(
  branch: Pick<FamilyMember, 'id' | 'lineage'>,
  listed: readonly Pick<FamilyMember, 'id' | 'title'>[]
): PromoteTarget | null {
  const root = branch.lineage?.rootId;
  if (!root || root === branch.id) return null;
  const found = listed.find((c) => c.id === root);
  return found ? { kind: 'root', id: found.id, title: found.title } : { kind: 'gone' };
}

/**
 * The other variations a promotion of `branch` offers to archive: every other fork of its family, shown on the stage or
 * not, in the family's order. Never its first conversation, one already archived, or one with a request filed in it
 * (`busy`), whose work is still coming.
 */
export function promoteOthers(
  branch: Pick<FamilyMember, 'id' | 'lineage'>,
  family: readonly FamilyMember[],
  archived: ReadonlySet<string>,
  busy: (id: string) => boolean
): FamilyMember[] {
  const root = familyOf(branch);
  return family.filter((c) => c.id !== branch.id && c.id !== root && familyOf(c) === root && !archived.has(c.id) && !busy(c.id));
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
 * The selection the stage had when it was closed, put back as it reopens: what the family still has, in its order, with
 * the branch on the canvas on the stage (it takes the place of the last other one when the stage is full). Too few left,
 * or none, and it is the keptSelection's.
 */
export function rememberedSelection(remembered: readonly string[], members: readonly FamilyMember[], onCanvas: string | null): string[] {
  const have = remembered.filter((id) => members.some((c) => c.id === id));
  if (!have.length) return firstSelection(members, onCanvas);
  if (!onCanvas || have.includes(onCanvas) || !members.some((c) => c.id === onCanvas)) return keptSelection(have, members, onCanvas);
  return keptSelection([...have.slice(0, MAX_ARTBOARDS - 1), onCanvas], members, onCanvas);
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

/** The baseline the stage can show beside the branches: see baselineOf. */
export interface Baseline {
  source: BranchPreviewSource;
  /** The first forked branch on the stage: the baseline is the design it started from. */
  from: FamilyMember;
  /** Every branch on the stage forked at that same point (`from` first), so the baseline is the start of each of them. */
  shared: FamilyMember[];
}

/** Whether two branches were forked at one point: from one conversation, through one reply of it. */
const forkedTogether = (a: FamilyMember, b: FamilyMember): boolean =>
  !!a.lineage &&
  !!b.lineage &&
  a.lineage.parentId === b.lineage.parentId &&
  !!a.lineage.throughMessageId &&
  a.lineage.throughMessageId === b.lineage.throughMessageId;

/**
 * The baseline the stage can show beside the branches: the design the first forked branch on the stage started from
 * (its fork point), that branch, and every branch on the stage forked at the same point. Null when no branch shown was
 * forked.
 */
export function baselineOf(selected: readonly string[], members: readonly FamilyMember[]): Baseline | null {
  const shown = members.filter((c) => selected.includes(c.id));
  const from = shown.find((c) => !!c.lineage);
  if (!from) return null;
  const shared = [from, ...shown.filter((c) => c !== from && forkedTogether(c, from))];
  return { source: { conversationId: from.id, at: 'base' }, from, shared };
}

/**
 * What the Baseline card says it is, under its name: where the first of them was forked, and the branches shown that
 * were forked at the same reply (the start of each, without promising one design: see baselineTip).
 */
export function baselineNote(base: Baseline): string {
  const [first, ...rest] = base.shared.map((c) => `“${c.title}”`);
  return rest.length ? `Where ${first} was forked, at the same reply as ${listOf(rest)}` : `Where ${first} was forked`;
}

/**
 * What the Baseline toggle shows, said on its tooltip: the design of the first of them, `from`, which the others share
 * the reply of. (Two forks through a conversation's latest reply, with the canvas saved between them, start from two
 * designs, so the one shown is named.)
 */
export function baselineTip(base: Baseline): string {
  const [first, ...rest] = base.shared.map((c) => `“${c.title}”`);
  return rest.length
    ? `Show ${first} as it was before it was forked, at the same reply as ${listOf(rest)}, first on the stage`
    : `Show ${first} as it was before it was forked, first on the stage`;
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

/** The least scale Fit lays a row of artboards out at before it wraps them into another row (#5180). */
export const MIN_ROW_SCALE = 0.22;
/** The narrowest an artboard is drawn in a row Fit lays out: a phone page stays side by side down to it. */
export const MIN_CARD_WIDTH = 120;
/** The shortest a frame is drawn when Fit stacks rows, so each shows a page's opening screen. */
export const MIN_ROW_HEIGHT = 180;

export interface FitLayout {
  scale: number;
  /** How many artboards each row holds. */
  perRow: number;
  /** Each frame's height on screen. */
  height: number;
}

/**
 * How Fit lays out `count` artboards, each `width` wide, in room `w` by `h` (#5180): side by side in one row while
 * every one stays at least MIN_ROW_SCALE and MIN_CARD_WIDTH, each as tall as the room; otherwise in as few even rows as
 * bring them to that, each row's frames sharing the height, so every artboard shows at once and large enough to read.
 * When those rows would be shorter than MIN_ROW_HEIGHT (five desktop pages beside the chat), they keep that scale and
 * the height of as many rows as the room does hold, and the stage scrolls down to the rest: never back to one row too
 * small to read. `chrome` is the height each row spends on names (`label`) and the stage on its zoom bar (`bar`). When
 * no number of rows reaches the scale (a very small stage), one row as fitScale draws it, scrolling sideways.
 */
export function fitLayout(room: { w: number; h: number }, count: number, width: number, chrome: { label: number; bar: number }): FitLayout {
  const heightFor = (rows: number) =>
    Math.max(120, Math.floor((room.h - ARTBOARD_GAP * (rows + 1) - rows * chrome.label - chrome.bar) / rows));
  const one = { scale: fitScale(room.w, count, width), perRow: Math.max(1, count), height: heightFor(1) };
  if (room.w <= 0 || room.h <= 0 || count <= 0 || width <= 0) return one;
  for (let rows = 1; rows <= count; rows++) {
    const perRow = Math.ceil(count / rows);
    if (rows > 1 && Math.ceil(count / (rows - 1)) === perRow) continue;
    // Whole pixels, so the row never measures a pixel wider than the room.
    const each = Math.floor((room.w - ARTBOARD_GAP * (perRow + 1)) / perRow);
    const scale = Math.min(1, each / width);
    if (scale < MIN_ROW_SCALE || each < MIN_CARD_WIDTH) continue;
    const height = heightFor(rows);
    if (rows === 1 || height >= MIN_ROW_HEIGHT) return { scale, perRow, height };
    return { scale, perRow, height: scrolledHeight(room, rows, chrome) };
  }
  return one;
}

/** How much of the next row shows under the rows the stage holds, its name and a strip of its page, clear of the zoom
 * bar, so a stage that scrolls down says so and no card's actions sit under the bar. */
export const ROW_PEEK = 48;

/**
 * The frames' height when `rows` rows are more than the room holds at MIN_ROW_HEIGHT: as many rows as it does hold,
 * short enough that the next one's name and a strip of its page show above the zoom bar, never under MIN_ROW_HEIGHT.
 */
function scrolledHeight(room: { h: number }, rows: number, chrome: { label: number; bar: number }): number {
  const heightFor = (n: number, peek: number) => Math.floor((room.h - ARTBOARD_GAP * (n + 1) - n * chrome.label - chrome.bar - peek) / n);
  const peek = ARTBOARD_GAP + chrome.label + ROW_PEEK;
  let shown = Math.max(1, rows - 1);
  while (shown > 1 && heightFor(shown, peek) < MIN_ROW_HEIGHT) shown--;
  return Math.max(MIN_ROW_HEIGHT, heightFor(shown, peek));
}

/**
 * How a scale the author set lays `count` artboards out (#5180): as many to a row as the stage is wide enough for, so
 * zooming in or out keeps them together rather than sending some sideways off the stage, each as tall as the room (one
 * row) or as Fit's rows are (more).
 */
export function zoomLayout(
  room: { w: number; h: number },
  count: number,
  width: number,
  scale: number,
  chrome: { label: number; bar: number }
): FitLayout {
  const card = Math.floor(width * scale + 1e-6);
  const perRow = Math.max(1, Math.min(count, Math.floor((room.w - ARTBOARD_GAP) / (card + ARTBOARD_GAP))));
  const rows = Math.ceil(Math.max(1, count) / perRow);
  const one = Math.max(120, room.h - 2 * ARTBOARD_GAP - chrome.label - chrome.bar);
  if (rows === 1) return { scale, perRow, height: one };
  const even = Math.floor((room.h - ARTBOARD_GAP * (rows + 1) - rows * chrome.label - chrome.bar) / rows);
  return { scale, perRow, height: even >= MIN_ROW_HEIGHT ? even : scrolledHeight(room, rows, chrome) };
}
