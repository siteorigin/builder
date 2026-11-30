import type { NotFoundLink } from '@shared/types';
import { notFoundLinks } from '@shared/not-found';
import { api, getState, toast } from '../store';
import { EARLIER_MS, appliesLanded, trackApply, within, type ApplyOutcome } from './pending';

/** A row of the not-found page's links, known by where it goes. */
export const keyOf = (link: NotFoundLink['link']) => `${link.type}:${link.target}`;

/** What a change on the not-found page's fields saves (site.update). */
export type NotFoundPatch = { notFoundSearch?: boolean; notFoundLinks?: NotFoundLink[]; notFoundLinkText?: NotFoundLink };

/**
 * A change to the list, made to the list as the project has it now and saved only onto that revision, never over a
 * newer list. A label left a moment ago (#2177) is waited for first, briefly, so the list is planned with it; a list
 * that changed after it was planned (a save this window had not heard of yet, an Undo, the assistant) is planned again
 * on the project's own copy, up to twice. Row `i` is the row shown there, while the project still has it there. Followed
 * from the click until it lands, so saving or leaving the project waits for it between its attempts too.
 */
export async function changeNotFoundLinks(
  i: number,
  shown: NotFoundLink | null,
  edit: (current: NotFoundLink[], at: number) => NotFoundLink[] | null,
  commitAt: (patch: NotFoundPatch, revision: number, replan: boolean) => Promise<{ ok: boolean } | null>
): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  // Taken before this change is followed, so it never waits on itself.
  const earlier = appliesLanded();
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (landed = r)));
  // A refusal is reported by its own save; one never sent because the project could not be read again is this one's.
  let outcome: ApplyOutcome = { ok: true };
  try {
    await within(earlier, EARLIER_MS);
    let snap = getState().snapshot;
    // Never planned once the project has closed or opened again.
    for (let tries = 0; snap && opening && snap.workspaceKey === opening && getState().snapshot?.workspaceKey === opening; tries++) {
      const current = notFoundLinks(snap.state.site);
      if (shown && (i >= current.length || keyOf(current[i].link) !== keyOf(shown.link))) return false;
      const next = edit(current, i);
      if (!next) return false;
      const r = await commitAt({ notFoundLinks: next }, snap.revision, tries < 2);
      // Refused, and said why by its own record (the AI started, the project changed yet again).
      if (!r) return false;
      if (r.ok) return true;
      snap = await api.project.snapshot().catch(() => null);
      if (!snap && getState().snapshot?.workspaceKey === opening) {
        const message = 'The links were not changed: the project could not be checked again. Try again.';
        toast(message, 'error');
        outcome = { ok: false, message };
      }
    }
    return false;
  } finally {
    landed(outcome);
  }
}
