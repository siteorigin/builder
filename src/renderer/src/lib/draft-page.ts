/**
 * What making a published page a draft would do to the website export, asked before the change is made (#6500): the
 * links that would stop it, as Project health would report them afterwards.
 */
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { publicationPlan, type DraftLink } from '@generator/checks';
import { isDraftPage } from '@engine/published-state';
import { holdingMode } from '@shared/site-visibility';

/**
 * The links that would stop the website export once page `pageId` is a draft: the ones the website would still show,
 * so links on drafts, and in text it shows nowhere, are not among them.
 */
export function draftBlockers(state: ProjectState, pageId: string): DraftLink[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  // Home is never a draft, and coming soon and maintenance publish one page of their own, so no link holds them back.
  if (!page || pageId === state.site.homePageId || isDraftPage(state, page) || holdingMode(state.site)) return [];
  let drafted: ProjectState;
  try {
    // The change itself, not only its flag: it also settles the old addresses a typed link may go by.
    drafted = applyOperations(state, [{ type: 'page.update', pageId, draft: true }]).state;
  } catch {
    // A change the project refuses says why when it is made.
    return [];
  }
  return publicationPlan(drafted).draftLinks.filter((l) => l.pageId === pageId);
}

/**
 * A link to the draft told apart from every other the export reports, before a change and after it: one in text by
 * its words, since a link before it that changes can renumber it (as Project health tells them apart, draftLinkSite).
 */
const linkKey = (l: DraftLink) =>
  JSON.stringify([
    l.owner,
    l.nodeId,
    ...(l.inText ? [l.key.replace(/:\d+$/, ''), l.label] : [l.key]),
    l.shownOn ?? null,
    l.pageId ?? null,
    l.entryId ?? null,
    l.anchor ?? null
  ]);

/** What making page `pageId` a draft with its links pointed at another page does (#6928), as the dialog shows it. */
export interface DraftLinksPlan {
  /** The edit that does it: one change, one Undo step. */
  operation: EditOperation;
  /** The links that open the chosen page instead. */
  moved: DraftLink[];
  /** The page's own header and footer menu items, taken out rather than pointed elsewhere. */
  removed: DraftLink[];
  /** Links to the page the change can't reach (a locked section, a synced entry): they still stop the export. */
  remaining: DraftLink[];
  /** Links to other drafts the change brings out (a card showing the chosen page's words, say): they stop it too. */
  exposed: DraftLink[];
  /** Whether the page has header or footer menu items to take out. */
  hasMenuItems: boolean;
}

/** Every link that would stop the export once `ops` are applied, or null when the change is refused. */
function linksAfter(state: ProjectState, ops: EditOperation[]): DraftLink[] | null {
  try {
    return publicationPlan(applyOperations(state, ops).state).draftLinks;
  } catch {
    return null;
  }
}

/** What planDraftLinks reads whatever page is chosen, so a dialog reads it once rather than on every choice. */
export interface DraftMenuProbe {
  /** The links to the page that would stop the export once it is a draft. */
  blockers: DraftLink[];
  /** Those left once its menu items are taken out too, or null when that is refused. */
  menuless: DraftLink[] | null;
  /** Links to other drafts that already stop the export once it is a draft: none of the change's doing. */
  others: DraftLink[];
}

/** The links planDraftLinks compares a choice with, read once for the project as it is. */
export function draftMenuProbe(state: ProjectState, pageId: string): DraftMenuProbe {
  const blockers = draftBlockers(state, pageId);
  if (!blockers.length) return { blockers, menuless: [], others: [] };
  const draft: EditOperation = { type: 'page.update', pageId, draft: true };
  const menuless = linksAfter(state, [{ ...draft, dropMenuItems: true }]);
  return {
    blockers,
    menuless: menuless && menuless.filter((l) => l.pageId === pageId),
    others: (linksAfter(state, [draft]) ?? []).filter((l) => l.pageId !== pageId)
  };
}

/** Takes from `list` the links `from` holds, each once (two links can read the same), and gives back those left over. */
function without(list: DraftLink[], from: DraftLink[]): DraftLink[] {
  const count = new Map<string, number>();
  for (const l of from) count.set(linkKey(l), (count.get(linkKey(l)) ?? 0) + 1);
  return list.filter((l) => {
    const n = count.get(linkKey(l)) ?? 0;
    if (n) count.set(linkKey(l), n - 1);
    return !n;
  });
}

/**
 * Making page `pageId` a draft with every link that would stop the export pointed at `linksTo`, its menu items taken
 * out first when `dropMenu` says so, tried on a copy so what the dialog lists is what the change does: a link to
 * another draft the change brings out (a card showing the chosen page's words, say) is listed as still stopping the
 * export too. Null when there is nothing to point elsewhere, or the change is refused.
 */
export function planDraftLinks(
  state: ProjectState,
  pageId: string,
  linksTo: string,
  dropMenu: boolean,
  known: DraftMenuProbe = draftMenuProbe(state, pageId)
): DraftLinksPlan | null {
  const { blockers, menuless, others } = known;
  if (!blockers.length) return null;
  const hasMenuItems = !!menuless && menuless.length < blockers.length;
  const drop = dropMenu && hasMenuItems;
  const operation: EditOperation = { type: 'page.update', pageId, draft: true, linksTo, ...(drop ? { dropMenuItems: true as const } : {}) };
  const after = linksAfter(state, [operation]);
  if (!after) return null;
  const still = after.filter((l) => l.pageId === pageId);
  const kept = drop ? menuless! : blockers;
  const removed = without(blockers, kept);
  return {
    operation,
    removed,
    moved: without(without(blockers, removed), still),
    remaining: still,
    exposed: without(
      after.filter((l) => l.pageId !== pageId),
      others
    ),
    hasMenuItems
  };
}

/** Whether two readings of the links that would stop the export list the same links. */
export const sameBlockers = (a: DraftLink[], b: DraftLink[]): boolean =>
  a.length === b.length && a.every((l, i) => linkKey(l) === linkKey(b[i]));
