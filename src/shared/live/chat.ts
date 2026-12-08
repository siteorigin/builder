import { MAX_CURSOR_CHAT_CHARS } from './limits';

/**
 * What cursor chat (#4646) never carries: control characters (line breaks and tabs among them, since a remark is one
 * line), and the marks that turn the direction of the text around it, which could make a remark read as something else.
 */
const UNCARRIED = /[\p{Cc}‪-‮⁦-⁩]/gu;

/**
 * A cursor chat remark as it is sent and shown: without what it never carries, and cut to MAX_CURSOR_CHAT_CHARS code
 * units, never through the middle of a character written with two.
 */
export function cleanChatText(text: string): string {
  const clean = text.replace(UNCARRIED, '');
  if (clean.length <= MAX_CURSOR_CHAT_CHARS) return clean;
  let end = MAX_CURSOR_CHAT_CHARS;
  const last = clean.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return clean.slice(0, end);
}
