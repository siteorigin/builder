import { lineRange } from '@shared/chat-mentions';
import { codeChipWords, codeHandoffProblem, type CodeSelection } from './chatCode';
import { draftFor } from './chatDrafts';
import { waitingQuestion } from './chatQuestions';
import { aiChatOffered, aiChatUnavailable } from './remote-session';
import { getState, setState, toast } from '../store';

/**
 * Code handed from the code editor to the AI chat (#4545): the lines selected, as the editor holds them, written into the
 * open conversation's unsent message at its caret as a chip for their file and one for the lines themselves. Nothing
 * is sent, and nothing already written is replaced.
 */

/** A request for the composer to take the words of a selection at its caret (see Chat), and whether to take focus. */
export interface ChatCodeAdd {
  workspaceKey: string;
  conversationId: string;
  words: string;
  /** Focus the box now; false while a dialog over the editor still has to close (see ChatCodeFocus). */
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
        sel.startLine === sel.endLine
          ? `Line ${sel.startLine} of ${sel.path} is in your AI message, ready when you close the code editor.`
          : `Lines ${lineRange(sel.startLine, sel.endLine)} of ${sel.path} are in your AI message, ready when you close the code editor.`,
        'info'
      );
  });
  return true;
}
