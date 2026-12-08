import {
  codeMention,
  fileMention,
  lineRange,
  MAX_CODE_CHARS,
  MAX_CODE_DRAFT_CHARS,
  MAX_MENTIONS,
  mentionSpans,
  mentionToken,
  messageMentions
} from '@shared/chat-mentions';
import { draftFor } from './chatDrafts';
import { waitingQuestion } from './chatQuestions';
import { aiChatOffered, aiChatUnavailable } from './remote-session';
import { getState, setState, toast } from '../store';

/**
 * Code handed from the code editor to the AI chat (#4545): the lines selected, as the editor holds them, written into the
 * open conversation's unsent message at its caret as a chip for their file and one for the lines themselves. Nothing
 * is sent, and nothing already written is replaced.
 */

/** Lines selected in the code editor: the project path of their file, their range from 1, and their exact text. */
export interface CodeSelection {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
}

/** The words the composer is given for a selection: its file's chip, then the lines' chip. */
export const codeChipWords = (sel: CodeSelection): string =>
  `${mentionToken(fileMention(sel.path))} ${mentionToken(codeMention(sel.path, sel.startLine, sel.endLine, sel.code))}`;

/** The most the words put in around a selection's chips can add: a space each side. */
const SPACING = 2;

/**
 * Why a selection can't go into a draft, in words for a toast, or null when it can: never cut to fit, so the message
 * says exactly what was selected or nothing of it.
 */
export function codeHandoffProblem(draft: string, sel: CodeSelection): string | null {
  if (!sel.code) return 'Select some code first, then add it to the chat.';
  const lines = sel.endLine - sel.startLine + 1;
  if (sel.code.length > MAX_CODE_CHARS)
    return `That selection is too long to add to the chat: ${sel.code.length.toLocaleString('en-US')} characters, over the ${MAX_CODE_CHARS.toLocaleString('en-US')} one piece of code can be. Select fewer than its ${lines.toLocaleString('en-US')} lines.`;
  const words = codeChipWords(sel);
  if (draft.length + words.length + SPACING > MAX_CODE_DRAFT_CHARS)
    return `Your message has no room for that code: a message with code from the editor can be up to ${MAX_CODE_DRAFT_CHARS.toLocaleString('en-US')} characters. Select less code, or remove some from your message.`;
  if (messageMentions(`${draft} ${words}`).length > MAX_MENTIONS)
    return `A message can name up to ${MAX_MENTIONS} items with @, files and code among them. Remove some from your message first.`;
  return null;
}

/** Whether a message carries code from the code editor and is longer than such a message can be (checked as it is sent). */
export const codeDraftTooLong = (text: string): boolean =>
  text.length > MAX_CODE_DRAFT_CHARS && mentionSpans(text).some((s) => s.mention.kind === 'code');

/** What a toast says of a message too long for the code it carries. */
export const CODE_DRAFT_TOO_LONG = `A message with code from the code editor can be up to ${MAX_CODE_DRAFT_CHARS.toLocaleString('en-US')} characters. Remove some code or words, then try again.`;

/** A request for the composer to take the words of a selection at its caret (see Chat), and whether to take focus. */
export interface ChatCodeAdd {
  workspaceKey: string;
  conversationId: string;
  words: string;
  /** Focus the box now; false while a dialog over the editor still has to close (see `focusAfter`). */
  focus: boolean;
  at: number;
}

/** A request for the composer to take focus once nothing covers it, after code was added from a dialog (see Chat). */
export interface ChatCodeFocus {
  workspaceKey: string;
  conversationId: string;
  at: number;
}

/** How long a focus request waits for the dialog over the composer to go: past this the author has moved on. */
export const CODE_FOCUS_WAIT_MS = 3000;

/**
 * Add the lines selected in the code editor to the AI chat's unsent message, at its caret. `leave`, for an editor in a
 * dialog over the chat, closes that dialog through its own way of closing (which asks about unsaved changes first), and
 * says whether it closed: the composer takes focus once it has, and otherwise the code stays in the message and a toast
 * says where it is. Says why when the code can't be added. True when it was.
 */
export function addCodeToChat(sel: CodeSelection, leave?: (after: (left: boolean) => void) => void): boolean {
  const s = getState();
  // With AI features off (#3385) there is no chat to add to; a guest without the AI view is told why (#2778).
  const unavailable = aiChatUnavailable(s);
  if (unavailable) return (toast(unavailable, 'info'), false);
  if (!aiChatOffered(s)) return (toast('Turn on AI features in Settings to add code to a chat.', 'info'), false);
  const workspaceKey = s.snapshot?.workspaceKey;
  const conversation = s.conversation;
  if (!workspaceKey || !conversation) return (toast('The AI chat is still opening. Try again in a moment.', 'info'), false);
  if (waitingQuestion(conversation, s.activeRunId, s.runStatus))
    return (toast('Answer the AI’s question first, then add the code to your next message.', 'error'), false);
  const problem = codeHandoffProblem(draftFor(s.chatDrafts, conversation.id), sel);
  if (problem) return (toast(problem, 'error'), false);
  setState({
    aiOpen: true,
    chatCodeAdd: { workspaceKey, conversationId: conversation.id, words: codeChipWords(sel), focus: !leave, at: Date.now() }
  });
  leave?.((left) => {
    if (left) setState({ chatCodeFocus: { workspaceKey, conversationId: conversation.id, at: Date.now() } });
    else
      toast(
        `Lines ${lineRange(sel.startLine, sel.endLine)} of ${sel.path} are in your AI message, ready when you close the code editor.`,
        'info'
      );
  });
  return true;
}

/**
 * Where a selection's words go in the box (`text` being what it shows, `caret` where its caret was, null for its end),
 * and the words either side that keep them apart from what is written there: a space before unless the caret follows a
 * space or a line's start, and one after unless a space follows.
 */
export function codeInsertSpacing(text: string, caret: number | null): { at: number; before: string; after: string } {
  const at = caret === null || caret < 0 || caret > text.length ? text.length : caret;
  return {
    at,
    before: at > 0 && !/\s/.test(text[at - 1]) ? ' ' : '',
    after: at < text.length && /\s/.test(text[at]) ? '' : ' '
  };
}
