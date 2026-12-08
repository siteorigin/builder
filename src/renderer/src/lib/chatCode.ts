import {
  codeMention,
  fileMention,
  MAX_CODE_CHARS,
  MAX_CODE_DRAFT_CHARS,
  MAX_MENTIONS,
  mentionSpans,
  mentionToken,
  messageMentions
} from '@shared/chat-mentions';

/**
 * Code from the code editor in the AI chat's message (#4545): the chips a selection is written in as, what can't go
 * into a message, and where they go in the box. The store's part is in chatCodeHandoff.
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
