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
  JSON.stringify([l.owner, l.nodeId, ...(l.inText ? [l.key.replace(/:\d+$/, ''), l.label] : [l.key]), l.shownOn ?? null, l.anchor ?? null]);

/** What making page `pageId` a draft with its links pointed at another page does (#6928), as the dialog shows it. */
export interface DraftLinksPlan {
  /** The edit that does it: one change, one Undo step. */
  operation: EditOperation;
  /** The links that open the chosen page instead. */
  moved: DraftLink[];
  /** The page's own header and footer menu items, taken out rather than pointed elsewhere. */
  removed: DraftLink[];
  /** Links the change can't reach (a typed address, a locked section, a synced entry): they still stop the export. */
  remaining: DraftLink[];
  /** Whether the page has header or footer menu items to take out. */
  hasMenuItems: boolean;
}

/** The links that would stop the export once `ops` are applied, or null when the change is refused. */
function blockersAfter(state: ProjectState, pageId: string, ops: EditOperation[]): DraftLink[] | null {
  try {
    return publicationPlan(applyOperations(state, ops).state).draftLinks.filter((l) => l.pageId === pageId);
  } catch {
    return null;
  }
}

/**
 * What planDraftLinks reads whatever page is chosen: the links that would stop the export, and those left once the
 * page's menu items are taken out (null when that is refused). A dialog reads them once, not on every choice.
 */
export function draftMenuProbe(state: ProjectState, pageId: string): { blockers: DraftLink[]; menuless: DraftLink[] | null } {
  const blockers = draftBlockers(state, pageId);
  return {
    blockers,
    menuless: blockers.length ? blockersAfter(state, pageId, [{ type: 'page.update', pageId, draft: true, dropMenuItems: true }]) : []
  };
}

/**
 * Making page `pageId` a draft with every link that would stop the export pointed at `linksTo`, its menu items taken
 * out first when `dropMenu` says so, tried on a copy so what the dialog lists is what the change does. Null when there
 * is nothing to point elsewhere, or the change is refused.
 */
export function planDraftLinks(
  state: ProjectState,
  pageId: string,
  linksTo: string,
  dropMenu: boolean,
  known: { blockers: DraftLink[]; menuless: DraftLink[] | null } = draftMenuProbe(state, pageId)
): DraftLinksPlan | null {
  const { blockers, menuless } = known;
  if (!blockers.length) return null;
  const draft: EditOperation = { type: 'page.update', pageId, draft: true };
  const hasMenuItems = !!menuless && menuless.length < blockers.length;
  const drop = dropMenu && hasMenuItems;
  const operation: EditOperation = { ...draft, linksTo, ...(drop ? { dropMenuItems: true as const } : {}) };
  const remaining = blockersAfter(state, pageId, [operation]);
  if (!remaining) return null;
  const left = (list: DraftLink[]) => new Set(list.map(linkKey));
  const kept = drop ? left(menuless!) : left(blockers);
  const still = left(remaining);
  return {
    operation,
    removed: blockers.filter((l) => !kept.has(linkKey(l))),
    moved: blockers.filter((l) => kept.has(linkKey(l)) && !still.has(linkKey(l))),
    remaining,
    hasMenuItems
  };
}

/** Whether two readings of the links that would stop the export list the same links. */
export const sameBlockers = (a: DraftLink[], b: DraftLink[]): boolean =>
  a.length === b.length && a.every((l, i) => linkKey(l) === linkKey(b[i]));
