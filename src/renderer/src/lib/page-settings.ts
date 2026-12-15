/**
 * How a page's settings are saved, wherever they are edited: the Inspector, and the SEO view for its Search & sharing
 * and structured data (#702). One `page.update`, with a history label naming the page ("Change browser title (About)"),
 * so a change and its undo read the same from either place.
 */
import type { PageDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOps, getState, setState } from '../store';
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

/**
 * Makes a published page a draft, as the step History calls `label`. While links the website shows go to it, the change
 * would stop the website export (#6500), so those are listed first and the author chooses.
 */
export function requestDraft(pageId: string, label: string): void {
  const opening = getState().snapshot?.workspaceKey;
  // A link still being saved (a field just left) counts too.
  afterLanding(() => {
    const snap = getState().snapshot;
    if (!snap || snap.workspaceKey !== opening) return;
    // A guest is not asked: drafting is the host's, whose refusal says so.
    if (!shellRole(getState()) && draftBlockers(snap.state, pageId).length)
      setState({ modal: { kind: 'draft-page', pageId, label, opening } });
    // Only the project found to have no such link: one landing first refuses the change.
    else void applyOps([{ type: 'page.update', pageId, draft: true }], label, undefined, snap.revision);
  });
}

/** Whether a page is still in the project: text kept for one of its fields goes with it (see DraftInput's keepWhile). */
export const pageAlive = (id: string) => () => Object.hasOwn(getState().snapshot?.state.pages ?? {}, id);
