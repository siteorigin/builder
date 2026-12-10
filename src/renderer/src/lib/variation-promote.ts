/**
 * Promoting a design variation (#5435): the branch the author picked on the Design Variations stage put back on the
 * conversation its family started from, in one guided step that ends the comparison. That first conversation opens in
 * the chat (its own design put on the canvas, as any open does) and the branch's whole design replaces it as one History
 * step, which the notice's Undo takes back; the other variations can be archived with it. Once the first conversation
 * is deleted there is nothing to put it on: the branch itself carries on, opened in the chat with its design on the
 * canvas, and the others can still be archived.
 *
 * Where a branch goes and what it offers to archive are lib/design-variations' (promoteTarget, promoteOthers); the action
 * itself (promoteVariation) is here, which the stage's card menu runs.
 */
import type { ConversationSummary } from '@shared/api';
import { withArchived } from '@shared/conversation-organization';
import {
  api,
  confirmDialog,
  confirmRemembering,
  EditsNotSaved,
  errorText,
  getState,
  navigationMark,
  openConversationAfterEdits,
  openThread,
  setState,
  toast,
  undoAction,
  type ConfirmDetail
} from '../store';
import { adoptHeld } from '../panels/AdoptVariation';
import { afterOrganizing } from '../panels/Conversations';
import { closeDesignVariations } from './actions';
import { runLabel } from './conversations';
import type { PromoteTarget } from './design-variations';

/** Names in a sentence, each quoted: `“A”`, `“A” and “B”`, `“A”, “B” and “C”`, past three `“A”, “B” and 2 more`. */
export function quotedNames(titles: readonly string[]): string {
  const names = titles.map((t) => `“${t}”`);
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** What the box under the question says: which variations ticking it archives. */
export const archiveLabel = (others: readonly { title: string }[]): string =>
  `Archive the other ${others.length === 1 ? 'variation' : `${others.length} variations`}: ${quotedNames(others.map((o) => o.title))}`;

/** Where archived conversations are found again, as the question and the notice say it. */
const FOUND_AGAIN = 'Show archived in AI conversations lists';

/** Whether conversation `id` has a request filed in it now, as this window has heard: being made, waiting, or asking. */
const busyNow = (id: string) => Object.values(getState().aiRuns ?? {}).some((r) => !!runLabel(id, r));

/** A conversation that went before it could be opened: main says it is unknown or deleted, or its file is gone. */
const goneConversation = (e: unknown) => /Unknown conversation|deleted|ENOENT/i.test(errorText(e));

/** The project opening a promotion is under way in, whichever opening of the stage asked for it: one at a time there. */
let underWay: string | null = null;
/** Whether a promotion is under way in project opening `opening`: the stage's item says so rather than start another. */
export const promotionUnderWay = (opening: string | null) => !!opening && underWay === opening;

/** What the stage hands the action: the branch picked, where it goes, the variations offered, and the question's key. */
export interface PromoteRequest {
  branch: { id: string; title: string };
  target: PromoteTarget;
  /** The other variations offered to archive (promoteOthers), as the author is asked about them. */
  others: ReadonlyArray<{ id: string; title: string }>;
  opening: string;
  /** Names the question, so the stage can take it back unanswered (withdrawConfirm) as it closes. */
  key: string;
}

/** How archiving the other variations ended: how many were archived, or why it couldn't be saved. */
type Archived = { count: number } | { message: string };

/**
 * Archive the variations `ids` the author agreed to, of those main still lists as they were asked about: none archived
 * already, none with a request filed in it since (as main lists it, or as this window has heard), none the author has
 * opened in the chat since, and none at all once the family's first conversation (`root`, when it has one) is gone,
 * whose design they were compared for. Saved as one change to the project's organization, after any save of it already
 * under way; counted as main saved it.
 */
async function archiveOthers(ids: readonly string[], root: string | null, opening: string): Promise<Archived> {
  try {
    await afterOrganizing();
    if (getState().snapshot?.workspaceKey !== opening) return { count: 0 };
    const listed = await api.ai.conversations();
    if (getState().snapshot?.workspaceKey !== opening) return { count: 0 };
    const list: ConversationSummary[] = listed.list;
    if (root && !list.some((c) => c.id === root)) return { message: 'the original conversation was deleted meanwhile.' };
    const was = new Set(listed.organization.archived);
    const open = getState().conversation?.id;
    const take = ids.filter((id) => list.some((c) => c.id === id && !c.run) && !was.has(id) && !busyNow(id) && id !== open);
    if (!take.length) return { count: 0 };
    const next = take.reduce((org, id) => withArchived(org, id, true), listed.organization);
    const saved = await api.ai.organizeConversations(next, listed.revision, opening);
    if (getState().snapshot?.workspaceKey === opening) setState({ conversationsEdited: getState().conversationsEdited + 1 });
    return { count: take.filter((id) => saved.organization.archived.includes(id)).length };
  } catch (e) {
    return { message: errorText(e) || 'try again from AI conversations.' };
  }
}

/** What the notice adds of the archiving, after what was applied. */
function archivedText(a: Archived | null): string {
  if (!a) return '';
  if ('message' in a) return ` The archive change couldn’t be saved: ${a.message}`;
  if (!a.count) return '';
  return a.count === 1
    ? ` The other variation is archived, and ${FOUND_AGAIN} it.`
    : ` The other ${a.count} variations are archived, and ${FOUND_AGAIN} them.`;
}

/**
 * Promote branch `branch` (#5435), once the author confirms, naming where it goes: its family's first conversation
 * opens in the chat, with its own design put on the canvas, and the branch's whole design is applied to it as one step,
 * which the notice's Undo takes back. With that conversation deleted, the branch itself opens in the chat instead, its
 * design on the canvas, and nothing is applied. The other variations are archived once that is done, if the author
 * ticked it, and Design Variations closes. True once done. Each step is asked again once the one before has answered:
 * the project closed, another conversation opened, or the AI started meanwhile stops it before the next. The stage
 * closing does not, once the author has confirmed: the open itself can close it (a view the first conversation's design
 * doesn't have). One at a time in a project (promotionUnderWay).
 */
export async function promoteVariation(request: PromoteRequest): Promise<boolean> {
  if (underWay === request.opening) return false;
  underWay = request.opening;
  try {
    return await promote(request);
  } finally {
    if (underWay === request.opening) underWay = null;
  }
}

async function promote({ branch, target, others, opening, key }: PromoteRequest): Promise<boolean> {
  const here = () => getState().snapshot?.workspaceKey === opening;
  /** The stage this was asked from, still open: closed or opened again before the author answered, it was left. */
  const stage = getState().designVariations;
  const staged = () => here() && !!stage && getState().designVariations === stage;
  const root = target.kind === 'root' ? target : null;
  /** The conversation the site is to follow from now on. */
  const dest = root?.id ?? branch.id;
  const heldNow = () => {
    if (!getState().snapshot) return 'That project is no longer open.';
    if (busyNow(branch.id)) return `“${branch.title}” is still being made. Try again once the AI has finished with it.`;
    return root ? adoptHeld(getState()) : null;
  };
  const held = heldNow();
  if (held) return (toast(held, 'error'), false);
  const archive: ConfirmDetail[] = others.length
    ? [{ kind: 'note', text: `Archived conversations stay in the project, and ${FOUND_AGAIN} them.` }]
    : [];
  const ask = root
    ? {
        key,
        title: `Apply “${branch.title}” to “${root.title}”?`,
        body: `This opens “${root.title}”, the original conversation, in the chat, and replaces its design with the whole design of “${branch.title}”, including its styles, pages, collections, components and media library.`,
        confirmLabel: 'Apply design',
        tone: 'caution' as const,
        icon: 'replace' as const,
        details: [
          { kind: 'keep' as const, text: `“${branch.title}” stays as it is.` },
          { kind: 'undo' as const, text: `Undo puts back the design “${root.title}” has now, in one step.` },
          ...archive
        ]
      }
    : {
        key,
        title: `Carry on in “${branch.title}”?`,
        body: `The original conversation was deleted, so there is none to apply “${branch.title}” to. “${branch.title}” opens in the chat instead, with its design on the canvas, to carry on from.`,
        confirmLabel: `Carry on in “${branch.title}”`,
        confirmFirst: true,
        details: archive
      };
  const answer = others.length
    ? await confirmRemembering({ ...ask, remember: archiveLabel(others) })
    : { ok: await confirmDialog(ask), remember: false };
  if (!answer.ok || !staged()) return false;
  // Asked again now it is answered: the AI may have started, or the project been made read-only, meanwhile.
  const heldThen = heldNow();
  if (heldThen) return (toast(heldThen, 'error'), false);
  /** Which variations to archive, as the author was asked about them: none added since. */
  const archiving = answer.remember ? others.map((o) => o.id) : [];

  // The conversation opened in the chat, its design put on the canvas, unless both are so already. What it did to the
  // site is said as any open says it (designNotice).
  const s = getState();
  if (s.conversation?.id === dest && s.snapshot?.canvasBranch?.conversationId === dest && s.snapshot.canvasBranch.known)
    setState({ aiOpen: true });
  else {
    let shown: boolean;
    try {
      shown = await openThread(
        (current) => openConversationAfterEdits(dest, current),
        opening,
        () => ({ aiOpen: true })
      );
    } catch (e) {
      if (!here()) return false;
      if (root && !(e instanceof EditsNotSaved) && goneConversation(e)) {
        // The stage reads the list again, and offers to carry on in the branch instead.
        setState({ conversationsEdited: getState().conversationsEdited + 1 });
        toast(`“${root.title}” was deleted meanwhile, so nothing was applied.`, 'error');
      } else toast(errorText(e) || `Could not open “${root?.title ?? branch.title}”.`, 'error');
      return false;
    }
    if (!shown || !here()) return false;
  }
  /** The chat still where this left it: a move made since is the author's, and nothing more is done here. */
  const mark = navigationMark();
  const stayed = () => here() && navigationMark() === mark && getState().conversation?.id === dest;
  // Whose design the site holds, as main says it now rather than as its notices have reached this window yet: the
  // conversation opened, with its own design known to be there. An open that left the site another's (a request at work
  // elsewhere, Content mode), or that carries on from a design it can't read or doesn't know for its own, stops here.
  const snap = await api.project.snapshot().catch(() => null);
  if (!stayed()) {
    if (here() && (root || archiving.length)) toast(`Nothing was ${root ? 'applied' : 'archived'}: ${MOVED_ON}`, 'info');
    return false;
  }
  if (snap?.workspaceKey !== opening || snap.canvasBranch?.conversationId !== dest || !snap.canvasBranch.known) {
    toast(
      root ? `“${branch.title}” wasn’t applied to “${root.title}”.` : `Couldn’t show the design of “${branch.title}” on the canvas.`,
      'info'
    );
    return false;
  }

  let text = `Carrying on in “${branch.title}”.`;
  let undo: ReturnType<typeof undoAction>;
  if (root) {
    try {
      const review = await api.project.reviewVariation(branch.id, root.id, opening);
      if (!here()) return false;
      if (!review.ok) return (toast(review.message, 'error'), false);
      if (!stayed()) return (toast(`Nothing was applied: ${MOVED_ON}`, 'info'), false);
      const r = await api.project.adoptVariation(review.stamp, { whole: true }, branch.title, opening);
      if (!here()) return false;
      if (!r.ok) return (toast(r.message ?? 'That design could not be applied.', 'error'), false);
      text = r.unchanged
        ? `“${root.title}” already has the design of “${branch.title}”.`
        : `“${root.title}” now has the design of “${branch.title}”.`;
      if (!r.unchanged) undo = undoAction({ entryId: r.entryId, revision: r.revision ?? 0, workspaceKey: opening });
    } catch (e) {
      if (here()) toast(errorText(e) || 'That design could not be applied.', 'error');
      return false;
    }
  }
  const archived = archiving.length ? await archiveOthers(archiving, root?.id ?? null, opening) : null;
  if (!here()) return true;
  toast(`${text}${archivedText(archived)}`, archived !== null && 'message' in archived ? 'error' : 'info', undo);
  // The comparison is over: back to the single canvas, which shows the design kept. Only the stage this was asked from.
  if (staged()) closeDesignVariations();
  return true;
}

/** Why a promotion stopped once the author moved on. */
const MOVED_ON = 'another conversation is open in the chat now.';
