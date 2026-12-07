import { turnQuestions, type ChatMessage, type Conversation } from '@shared/api';
import { plainMentions } from '@shared/chat-mentions';
import { readTextFile } from '@shared/chat-text-files';
import { contentSearch } from '@shared/find-content';
import { summaryNow, turnState, type TurnHistory } from '@shared/turns';
import { summaryOf } from './turn';

/**
 * The most a copied conversation holds, in UTF-8 bytes, its truncation notice included: well inside what every
 * platform's clipboard and the apps it is pasted into take at once (#4541).
 */
export const CHAT_MARKDOWN_MAX_BYTES = 512 * 1024;

/** Said at the end of a copy that stops short of the whole conversation. */
export const TRUNCATED_NOTICE = '_This copy stops here: the rest of the conversation is too long to copy at once._';

const encoder = new TextEncoder();
const bytesOf = (s: string) => encoder.encode(s).length;

/** A name as plain Markdown text: its characters that Markdown reads as formatting are escaped. */
const escapeName = (s: string) => s.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`).replace(/\s+/g, ' ');

/** Words with every code fence they open closed again, so an unfinished one never takes in what follows it. */
function closeFences(text: string): string {
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence) continue;
    if (!open) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length && !line.trim().slice(fence.length).trim()) open = null;
  }
  return open ? `${text}\n${open}` : text;
}

/** What was attached to a request, by name: library images, documents and fonts, text files, and a copied component. */
export function attachmentNames(m: ChatMessage): string[] {
  const images = Array.isArray(m.images) ? m.images.flatMap((i) => (typeof i?.name === 'string' ? [i.name] : [])) : [];
  const files = Array.isArray(m.context?.textFiles) ? m.context.textFiles.flatMap((f) => readTextFile(f)?.name ?? []) : [];
  const copied = typeof m.context?.copiedComponent?.label === 'string' ? [m.context.copiedComponent.label] : [];
  return [...images, ...files, ...copied];
}

/** A request as a section of the copy: who asked, the words with mentions as `@Name`, and what was attached by name. */
function requestSection(m: ChatMessage): string {
  const who = typeof m.guest?.name === 'string' ? `${escapeName(m.guest.name)} (guest)` : 'You';
  const words = typeof m.text === 'string' ? plainMentions(m.text).trim() : '';
  const attached = attachmentNames(m);
  const parts = [`## ${who}`];
  if (words) parts.push(closeFences(words));
  if (attached.length) parts.push(['Attached:', ...attached.map((n) => `- ${escapeName(n)}`)].join('\n'));
  return parts.join('\n\n');
}

/**
 * A turn as a section of the copy: what the assistant said (its result's words once it ended, what it has written so
 * far while it runs), with the questions it asked on the way and their answers. Its steps, checks and tool output stay
 * out: the copy is the dialogue.
 */
function replySection(m: ChatMessage, history: TurnHistory | null | undefined): string {
  const turn = m.result && typeof m.result.summary === 'string' ? turnState(m, history) : null;
  const words = (turn ? summaryOf({ ...turn.result, summary: summaryNow(turn) }) : typeof m.text === 'string' ? m.text : '').trim();
  const asked = turnQuestions(m).flatMap((q) =>
    typeof q?.text === 'string'
      ? [`> **Question:** ${q.text.trim()}\n>\n> **Answer:** ${typeof q.answered === 'string' ? q.answered.trim() : 'Not answered'}`]
      : []
  );
  const parts = ['## Assistant', ...asked];
  if (words) parts.push(closeFences(words));
  return parts.join('\n\n');
}

/** The longest start of `text` that fits in `bytes` UTF-8 bytes, never half a character. */
function prefixWithin(text: string, bytes: number): string {
  let used = 0;
  let end = 0;
  for (const ch of text) {
    const n = bytesOf(ch);
    if (used + n > bytes) break;
    used += n;
    end += ch.length;
  }
  return text.slice(0, end);
}

/**
 * The conversation as Markdown for the clipboard: its title, then each request and reply in order under its own
 * heading, with attachments by name. A conversation longer than `maxBytes` keeps whole sections from the start, cut
 * into the first that does not fit when enough room is left, and ends with a notice that it stops short.
 */
export function transcriptMarkdown(
  conversation: Pick<Conversation, 'title' | 'messages'>,
  history?: TurnHistory | null,
  maxBytes = CHAT_MARKDOWN_MAX_BYTES
): { markdown: string; truncated: boolean } {
  const title = typeof conversation.title === 'string' && conversation.title.trim() ? conversation.title.trim() : 'AI conversation';
  const sections = [`# ${escapeName(title)}`];
  for (const m of Array.isArray(conversation.messages) ? conversation.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') sections.push(requestSection(m));
    else if (m.role === 'assistant') {
      const s = replySection(m, history);
      // A turn that has said nothing yet adds only its heading: it is left out until it has words.
      if (s !== '## Assistant') sections.push(s);
    }
  }
  const whole = `${sections.join('\n\n')}\n`;
  if (bytesOf(whole) <= maxBytes) return { markdown: whole, truncated: false };
  const tail = `\n\n---\n\n${TRUNCATED_NOTICE}\n`;
  const room = maxBytes - bytesOf(tail);
  let out = '';
  for (const s of sections) {
    const next = out ? `${out}\n\n${s}` : s;
    if (bytesOf(next) <= room) {
      out = next;
      continue;
    }
    // The section that does not fit is cut, when what is left is worth keeping, with any fence it opened closed after it.
    const sep = out ? '\n\n' : '';
    const left = room - bytesOf(out) - bytesOf(sep) - 8;
    if (left > 256) {
      let cut = prefixWithin(s, left).replace(/\s+\S*$/, '');
      cut = closeFences(cut);
      if (bytesOf(out + sep + cut) <= room) out = `${out}${sep}${cut}`;
    }
    break;
  }
  return { markdown: `${out}${tail}`, truncated: true };
}

/** Where a search finds the words in a run of text, as [start, end) offsets: case and accents ignored, as Find does. */
export function transcriptMatcher(query: string): ((text: string) => Iterable<[number, number]>) | null {
  return query.trim() ? contentSearch(query) : null;
}

/** Markdown's markup taken out of words, so a search finds what the reader sees ("**billing** [address](…)"). */
export function plainMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`+)/g, '')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '');
}
