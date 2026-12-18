/**
 * How a page's settings are saved, wherever they are edited: the Inspector, and the SEO view for its Search & sharing
 * and structured data (#702). One `page.update`, with a history label naming the page ("Change browser title (About)"),
 * so a change and its undo read the same from either place.
 */
import type { PageDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { isDraftPage } from '@engine/published-state';
import { applyOps, commitOps, getState, setState, shownAt } from '../store';
import { draftBlockers } from './draft-page';
import { afterLanding } from './pending';
import { shellRole } from './remote-session';

/** Saves a change to one page's settings. */
export type PageUpd = (patch: Record<string, unknown>, label?: string) => void;

/** The operation and history label a change to a page's settings is saved with. */
export function pageUpdate(
  page: Pick<PageDoc, 'id' | 'title'>,
  patch: Record<string, unknown>,
  label = 'Update page settings'
): { operations: EditOperation[]; label: string } {
  return { operations: [{ type: 'page.update', pageId: page.id, ...patch } as EditOperation], label: `${label} (${page.title})` };
}

/** Saves changes to `page`'s settings (see pageUpdate). */
export const pageUpdater =
  (page: Pick<PageDoc, 'id' | 'title'>): PageUpd =>
  (patch, label) => {
    const u = pageUpdate(page, patch, label);
    void applyOps(u.operations, u.label);
  };

/** A change made from Project health's sample content (#6940): History's step for it, as its footer offers it back. */
type Done = { entryId?: string; revision: number; workspaceKey: string };

/**
 * Says in Project health's footer what was done from its sample content (#6940), with an Undo of that one step while it
 * is History's newest, as it does for a change to its rules.
 */
export function sampleRetired(text: string, r: Done): void {
  // A change that made no step (it was made already) leaves what the footer says of the step that did.
  if (getState().snapshot?.workspaceKey !== r.workspaceKey || !r.entryId) return;
  setState({
    healthRuleReceipt: { text, ...(r.entryId ? { entryId: r.entryId } : {}), revision: r.revision, workspaceKey: r.workspaceKey }
  });
}

/**
 * Back to Project health's sample content from a dialog it opened (#6940): once the change `done` made is shown (its page
 * has left the review by then, so the review carries on at the next place), with what it did said in the footer.
 * Nothing when the author has moved to another project meanwhile.
 */
export async function backToSamples(done?: { text: string; r: Done }): Promise<void> {
  const opening = getState().snapshot?.workspaceKey;
  if (done) {
    await shownAt(done.r.revision, done.r.workspaceKey, 3000);
    sampleRetired(done.text, done.r);
  }
  if (!getState().snapshot || getState().snapshot?.workspaceKey !== (done?.r.workspaceKey ?? opening)) return;
  // The place it was asked from is retired: the review carries on past it, even while it is still listed (the findings
  // can come a moment after the change).
  const review = getState().sampleReview;
  if (done && review && review.workspaceKey === done.r.workspaceKey && review.at)
    setState({ sampleReview: { ...review, at: { ...review.at, retired: true } } });
  setState({ modal: { kind: 'health', section: 'samples' } });
}

/**
 * How long a retirement from Project health's sample content (#6940) that main has answered waits for the project to
 * show it before it can be asked for again.
 */
export const ASKED_FOR = 15_000;

/**
 * Asked from Project health's sample content (#6940): what its footer says once the page is a draft, and `answered`,
 * run once the request is over: `made` when the draft was made here, not when its review opened or nothing was made.
 */
export interface DraftFromSamples {
  text: string;
  answered: (made: boolean) => void;
}

/**
 * Makes a published page a draft, as the step History calls `label`. While links the website shows go to it, the change
 * would stop the website export (#6500), so those are listed first and the author chooses. From Project health's sample
 * content (`samples`), the dialog goes back there, and a change made at once is said in its footer.
 */
export function requestDraft(pageId: string, label: string, samples?: DraftFromSamples): void {
  const opening = getState().snapshot?.workspaceKey;
  // The visit of Project health it was asked from, if it was.
  const asked = getState().modal;
  // A link still being saved (a field just left) counts too.
  afterLanding(() => {
    const snap = getState().snapshot;
    if (!snap || snap.workspaceKey !== opening) return void samples?.answered(false);
    // From sample content, only a page still published (a request made twice is made once).
    const page = Object.hasOwn(snap.state.pages, pageId) ? snap.state.pages[pageId] : null;
    if (samples && (!page || isDraftPage(snap.state, page))) return void samples.answered(false);
    const operations: EditOperation[] = [{ type: 'page.update', pageId, draft: true }];
    // A guest is not asked: drafting is the host's, whose refusal says so.
    if (!shellRole(getState()) && draftBlockers(snap.state, pageId).length) {
      // Its review opens over the Project health it was asked from, never over one opened since or anything else.
      if (!samples || getState().modal === asked)
        setState({ modal: { kind: 'draft-page', pageId, label, opening, ...(samples ? { back: 'samples' as const } : {}) } });
      samples?.answered(false);
    }
    // Only the project found to have no such link: one landing first refuses the change.
    else if (!samples) void applyOps(operations, label, undefined, snap.revision);
    else
      void commitOps(operations, label, undefined, snap.revision).then(async (r) => {
        if (r?.ok) {
          sampleRetired(samples.text, r);
          // Answered once the project shows it, so a second ask sees the page a draft.
          await shownAt(r.revision, r.workspaceKey, ASKED_FOR);
        }
        samples.answered(!!r?.ok);
      });
  });
}

/** Whether a page is still in the project: text kept for one of its fields goes with it (see DraftInput's keepWhile). */
export const pageAlive = (id: string) => () => Object.hasOwn(getState().snapshot?.state.pages ?? {}, id);
