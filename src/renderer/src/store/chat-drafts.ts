/** What is written in the chat and not sent yet, by conversation. */
import { waitingQuestion } from '../lib/chatQuestions';
import {
  attachImage,
  chatStatePatch,
  draftFor,
  moveDraft,
  moveDraftSettings,
  moveImages,
  moveScreenshots,
  moveTextFiles,
  keepAnswer,
  imagesFor,
  withDraft
} from '../lib/chatDrafts';
import { keptWithQueue } from '../lib/chat-queue-state';
import { carryPick, type ChatModel } from '../lib/chatModel';
import { moveAttachedCopy } from '../lib/chatCopiedComponent';
import type { State } from './state';
import { api } from './api';
import { getState, setState } from './instance';
import { toast } from './toasts';
import { shownRun } from './conversations';

/** The unsent message of the open conversation. */
export const selectChatDraft = (s: State) => draftFor(s.chatDrafts, s.conversation?.id);

/** Set the unsent message of one conversation (an edit while no conversation is shown has nowhere to go). */
export function setChatDraft(conversationId: string | null | undefined, text: string) {
  if (!conversationId) return;
  const drafts = getState().chatDrafts;
  const next = withDraft(drafts, conversationId, text);
  if (next !== drafts) setState({ chatDrafts: next });
}

/**
 * An answer typed to a waiting question and not sent becomes the open conversation's unsent message when the project
 * is left: the request stops and the question comes back as not answered, so this is where it can be recovered (#1471).
 */
export function keepUnsentAnswer() {
  const s = getState();
  if (!s.chatAnswer.text.trim()) return;
  // Only an answer to the question still waiting in the open conversation: one typed to a question since answered
  // (by a choice, say) or asked in another thread is not the author's to recover here.
  const here = shownRun(s);
  const asking = waitingQuestion(s.conversation, here?.runId ?? null, here?.status ?? null);
  const mine = !!s.conversation && !!asking && s.chatAnswer.key === `${asking.runId}:${asking.question.id}`;
  setState({
    chatAnswer: { key: '', text: '' },
    chatAnswersAside: {},
    ...(mine ? { chatDrafts: keepAnswer(s.chatDrafts, s.conversation!.id, s.chatAnswer.text) } : {})
  });
}

/** The images attached to the open conversation's unsent message. */
export const selectChatImages = (s: State) => imagesFor(s.chatImages, s.conversation?.id);

/**
 * Attach a library image to the AI message being written, and show it there. It goes to the open conversation of
 * the project it was chosen in; while a question waits, the message (and its images) waits beside it.
 */
export function attachToChat(opening: string, assetId: string) {
  const s = getState();
  // No AI column to attach to while AI features are off (#3385).
  if (s.snapshot?.workspaceKey !== opening || s.settings?.ai?.enabled === false) return;
  const asset = s.snapshot.state.assets.assets[assetId];
  if (asset?.kind !== 'image') return toast('That image is no longer in Assets.', 'info');
  if (!s.conversation) return toast('The AI conversation is still loading. Try again in a moment.', 'info');
  const r = attachImage(s.chatImages, s.conversation.id, assetId);
  if (r.outcome === 'full') toast('A message can carry up to 4 images. Remove one from the message first.', 'info');
  else if (r.outcome === 'already')
    toast(`${(typeof asset.name === 'string' && asset.name.trim()) || 'This image'} is already in your message.`, 'info');
  setState({ chatImages: r.images, aiOpen: true });
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus());
}

/**
 * A new ID for the same draft, whether picked up in the switcher, restored on opening, or carried to
 * a fresh conversation. The text, attachments, mode and recipient must all change hands together.
 */
export function carryChatDraft(from: string, to: string, model?: ChatModel | null) {
  const s = getState();
  const scope = s.conversation?.id === from ? s.chatContextEnabled : s.chatDraftScopes[from];
  return {
    chatDrafts: moveDraft(s.chatDrafts, from, to),
    chatDraftSettings: moveDraftSettings(s.chatDraftSettings, from, to),
    ...(scope ? { chatContextEnabled: scope } : {}),
    chatImages: moveImages(s.chatImages, from, to),
    chatTextFiles: moveTextFiles(s.chatTextFiles, from, to),
    chatScreenshots: moveScreenshots(s.chatScreenshots, from, to),
    chatCopiedComponent: moveAttachedCopy(s.chatCopiedComponent, from, to),
    chatModels: carryPick(s.chatModels, from, to, model)
  };
}

/** Save drafts and the open conversation to the project they belong to, as they change. */
export function persistChatState(s: State, prev: State) {
  // A queued follow-up is saved as part of its conversation's draft (#1998): closed or reloaded before it is sent, it
  // comes back in the box.
  const was = keptWithQueue(
    prev.chatDrafts,
    prev.chatImages,
    prev.chatTextFiles,
    prev.chatQueue,
    prev.snapshot?.workspaceKey,
    prev.chatScreenshots,
    prev.chatDraftSettings
  );
  const now = keptWithQueue(
    s.chatDrafts,
    s.chatImages,
    s.chatTextFiles,
    s.chatQueue,
    s.snapshot?.workspaceKey,
    s.chatScreenshots,
    s.chatDraftSettings
  );
  const out = chatStatePatch(
    {
      key: prev.snapshot?.workspaceKey ?? null,
      drafts: was.drafts,
      preferences: was.preferences,
      images: was.images,
      files: was.files,
      shots: was.shots,
      conversationId: prev.conversation?.id ?? null,
      grants: prev.chatSiteGrants
    },
    {
      key: s.snapshot?.workspaceKey ?? null,
      drafts: now.drafts,
      preferences: now.preferences,
      images: now.images,
      files: now.files,
      shots: now.shots,
      conversationId: s.conversation?.id ?? null,
      grants: s.chatSiteGrants
    }
  );
  if (out) void api.project.saveLocalState(out.patch, out.key);
}
