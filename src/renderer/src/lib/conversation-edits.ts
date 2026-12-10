/**
 * Renaming and deleting a conversation, wherever it is asked for: the conversation manager (Conversations, issue 235)
 * and an artboard on Design Variations' stage (#5408). Why neither can be done now, the question Delete asks, and what
 * the editor lets go of once main has done it. Each place keeps its own form, progress, errors and focus.
 */
import type { Conversation, ConversationSummary, RunStatus } from '@shared/api';
import { api, confirmDialog, getState, setState, type ConfirmDetail } from '../store';
import { withAttachedCopy } from './chatCopiedComponent';
import { draftFor, imagesFor, screenshotsFor, textFilesFor, withDraft, withImages, withScreenshots, withTextFiles } from './chatDrafts';
import { queueFor, withQueue } from './chatQueue';
import { retargetDrops } from './chat-drop';
import { activityPhrase, cutFromRequest } from './conversations';
import { branchesOf } from './branch-tree';
import { deletedBranchNote } from './canvas-branch';
import { plural } from './storage';

export const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The first request as a confirmation quotes it: enough to tell two threads with the same title apart. */
const quoted = (text: string, max = 140) => {
  const chars = Array.from(flat(text));
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : chars.join('');
};

/** The name a conversation goes by: its whole first request when its title was cut from it. */
export const shownTitle = (c: ConversationSummary) => (cutFromRequest(c) ? flat(c.prompts[0]) : c.title);

/** A saved conversation whose file has gone since the list was read: said plainly, never as a path. */
export const missingFile = (message: string) => /ENOENT|no such file/i.test(message);

/**
 * Why no conversation can be renamed or deleted now, said after "Can’t rename or delete now:": a project read-only
 * here, or a request going or waiting its turn in any conversation (each saves its thread when it ends). Null when
 * they can be.
 */
export function conversationEditHeld(
  readOnly: string | null | undefined,
  runStatus: RunStatus | null | undefined,
  runs: Readonly<Record<string, unknown>> | null | undefined
): string | null {
  if (readOnly) return 'this project is read-only here.';
  if (!runStatus && !Object.keys(runs ?? {}).length) return null;
  return runStatus === 'awaiting-input' ? 'the AI is waiting for your answer.' : 'the AI is working.';
}

/** The same, read from the store as it is now: asked again once a question about it is answered. */
export const conversationEditHeldNow = (): string | null => {
  const s = getState();
  return conversationEditHeld(s.snapshot?.readOnly?.reason, s.runStatus, s.aiRuns);
};

/**
 * What deleting conversation `id` (null: clearing the history) would lose of the designs (#5429), as main reads it now:
 * the conversations whose own design is off the canvas and kept by no other, which can't be reopened once they go. Null
 * when it couldn't be read: the question then says what would go if one is.
 */
export const designsLost = (id: string | null, opening: string): Promise<string[] | null> =>
  Promise.resolve()
    .then(() => api.ai.designsLost(id, opening))
    .then(
      (ids) => (Array.isArray(ids) ? ids : null),
      () => null
    );

/** Said where no design goes with the conversations deleted: the site keeps every change made to it. */
const SITE_STAYS = { kind: 'keep', text: 'Changes the AI made to your site stay, and you can still undo them.' } as const;
/** Said instead where one may (#5429): only the design on the canvas stays as it is, and the one off it goes. */
const CANVAS_STAYS = { kind: 'keep', text: 'The design on the canvas stays, and you can still undo its changes.' } as const;

/**
 * What a question about clearing the history says of the designs (#5429), with `lost` as designsLost read it: each
 * conversation's design that isn't on the canvas goes with it, and the site's stays.
 */
export function clearHistoryDetails(lost: readonly string[] | null): ConfirmDetail[] {
  if (lost && !lost.length) return [SITE_STAYS];
  const text = !lost
    ? 'Any conversation’s design that isn’t on the canvas goes too, and can’t be reopened.'
    : lost.length === 1
      ? 'A conversation’s design isn’t on the canvas, so it goes too and can’t be reopened.'
      : `${lost.length} conversations have designs that aren’t on the canvas, so those go too and can’t be reopened.`;
  return [{ kind: 'lose', text }, CANVAS_STAYS];
}

/** The conversations a Delete question is being prepared for, while main reads what it would lose. */
const preparing = new Set<string>();

/**
 * Asks whether to delete conversation `c` (#5173): only it goes, with any message not yet sent in it; its branches
 * (forked from it or from one of them, in `list`) and the AI's changes to the site stay. Its own design goes too when
 * it isn't the one on the canvas, read from main as it is asked (#5429). `more` says what else follows where it is asked
 * (the stage closing), `key` lets the asker take the question back unanswered (withdrawConfirm), and `still` says
 * whether it is still wanted once main has answered. Null for no; to go ahead, whether it said its design stays, which
 * the delete passes on so main refuses it if that design would go after all (ai.deleteConversation).
 */
export async function askDeleteConversation(
  c: ConversationSummary,
  list: readonly ConversationSummary[],
  opening: string,
  { more = [], key, still }: { more?: ConfirmDetail[]; key?: string; still?: () => boolean } = {}
): Promise<{ designKept: boolean } | null> {
  // A second press while main reads it asks nothing more.
  if (preparing.has(c.id)) return null;
  preparing.add(c.id);
  const lost = await designsLost(c.id, opening).finally(() => preparing.delete(c.id));
  if (getState().snapshot?.workspaceKey !== opening || (still && !still())) return null;
  const designKept = !!lost && !lost.includes(c.id);
  const s = getState();
  // Follow-ups queued in it (#1998, #4540) are unsent too.
  const unsent =
    !!draftFor(s.chatDrafts, c.id).trim() ||
    imagesFor(s.chatImages, c.id).length > 0 ||
    textFilesFor(s.chatTextFiles, c.id).length > 0 ||
    screenshotsFor(s.chatScreenshots, c.id).length > 0 ||
    !!queueFor(s.chatQueue, c.id);
  const first = c.prompts[0];
  // Its branches (#5173), every one forked from it or from one of them: each stays, whole, with its own design.
  const kids = branchesOf(list, c.id);
  const onCanvas = deletedBranchNote(s.snapshot?.designOwner, c, list);
  const yes = await confirmDialog({
    title: 'Delete this conversation?',
    body: kids.length
      ? `Only this conversation is deleted. Its ${plural(kids.length, 'branch', 'branches')} and your other conversations stay.`
      : 'Only this conversation is deleted. Your other conversations stay.',
    subject: shownTitle(c),
    subjectNote: `${plural(c.prompts.length, 'request', 'requests')}, last active ${activityPhrase(c.updatedAt)}`,
    details: [
      ...(onCanvas ? [{ kind: 'note' as const, text: onCanvas }] : []),
      // Two threads can share a title: what it starts with says which one this is.
      ...(first && quoted(first) !== c.title && !cutFromRequest(c)
        ? [{ kind: 'note' as const, text: `It starts “${quoted(first)}”` }]
        : []),
      ...(unsent ? [{ kind: 'lose' as const, text: 'The message you haven’t sent in it goes too.' }] : []),
      // Its own design, when the canvas holds another's and no other conversation keeps it (#5429).
      ...(!lost
        ? [{ kind: 'lose' as const, text: 'If its design isn’t the one on the canvas, that goes too and can’t be reopened.' }]
        : designKept
          ? []
          : [{ kind: 'lose' as const, text: 'Its design isn’t the one on the canvas, so it goes too and can’t be reopened.' }]),
      ...(kids.length
        ? [
            {
              kind: 'keep' as const,
              text:
                kids.length === 1
                  ? `Its branch “${kids[0].title}” keeps its messages and its design, and says it was forked from this one.`
                  : `Its ${kids.length} branches keep their messages and their designs, and say they were forked from this one.`
            }
          ]
        : []),
      ...more,
      designKept ? SITE_STAYS : CANVAS_STAYS,
      { kind: 'final' as const, text: 'A deleted conversation can’t be brought back.' }
    ],
    confirmLabel: 'Delete conversation',
    tone: 'danger',
    icon: 'delete',
    ...(key ? { key } : {})
  });
  return yes === true ? { designKept } : null;
}

/**
 * Lets go of what the editor kept for conversation `id` once main has deleted it, leaving `active` open (a new one,
 * where `id` was the one open): its unsent message, images, files, screenshots, copied component and queued follow-ups,
 * images still being added included, its unread mark and its site grant. The lists of conversations read again.
 */
export function forgetConversation(id: string, active: Conversation): void {
  retargetDrops(id, null);
  const now = getState();
  const { [id]: _read, ...stillUnread } = now.chatUnread;
  const { [id]: _granted, ...stillGranted } = now.chatSiteGrants;
  setState({
    chatDrafts: withDraft(now.chatDrafts, id, ''),
    chatImages: withImages(now.chatImages, id, []),
    chatTextFiles: withTextFiles(now.chatTextFiles, id, []),
    chatScreenshots: withScreenshots(now.chatScreenshots, id, []),
    chatCopiedComponent: withAttachedCopy(now.chatCopiedComponent, id, null),
    chatQueue: withQueue(now.chatQueue, id, null),
    chatUnread: stillUnread,
    // Main forgot it as it deleted it: a later save of the grants never brings it back.
    ...(Object.hasOwn(now.chatSiteGrants, id) ? { chatSiteGrants: stillGranted } : {}),
    conversationsEdited: now.conversationsEdited + 1,
    ...(now.conversation?.id === id ? { conversation: active } : {})
  });
}

/** Conversation `id` renamed `title` by main: the one on screen shows its new name at once, and the lists read again. */
export function renamedConversation(id: string, title: string): void {
  const now = getState();
  setState({
    conversationsEdited: now.conversationsEdited + 1,
    ...(now.conversation?.id === id ? { conversation: { ...now.conversation, title, named: true } } : {})
  });
}
