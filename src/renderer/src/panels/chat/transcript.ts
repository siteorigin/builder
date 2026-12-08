import { turnQuestions, turnSteers, type ChatMessage, type ChatSteer, type Conversation } from '@shared/api';
import { plainMentions } from '@shared/chat-mentions';
import { readTextFile } from '@shared/chat-text-files';
import { contentSearch } from '@shared/find-content';
import { readCompactions } from '@shared/earlier-summary';
import { summaryNow, turnState, type TurnHistory } from '@shared/turns';
import { summaryOf } from '../../lib/result';

/**
 * The most a copied conversation holds, in UTF-8 bytes, its truncation notice included: well inside what every
 * platform's clipboard and the apps it is pasted into take at once (#4541).
 */
export const CHAT_MARKDOWN_MAX_BYTES = 512 * 1024;

/** Said at the end of a copy that stops short of the whole conversation. */
/** Where the conversation was compacted (#4543), as the log says it. */
export const COMPACTED_NOTE = '_Conversation compacted: the AI hears the messages above as a summary._';
export const TRUNCATED_NOTICE = '_This copy stops here: the rest of the conversation is too long to copy at once._';

const encoder = new TextEncoder();
const bytesOf = (s: string) => encoder.encode(s).length;

/** A name as plain Markdown text on one line: what Markdown would read as formatting, a list number or an entity is escaped. */
const escapeName = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#|~&]/g, (c) => `\\${c}`)
    .replace(/^(\d+)([.)])/, '$1\\$2')
    .replace(/^([-+])(?=\s|$)/, '\\$1');

/** A fence line's marker as CommonMark reads it: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Words with every code fence they leave open closed again, so an unfinished one never takes in what follows it. Read as
 * CommonMark does: a backtick fence's info string holds no backtick (a line of ```code``` is inline code, not a fence),
 * and only the same marker, at least as long and with nothing after it, closes one.
 */
function closeFences(text: string): string {
  let open: string | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    const f = FENCE.exec(line);
    if (!f) continue;
    const [, marker, rest] = f;
    if (!open) {
      if (marker[0] !== '`' || !rest.includes('`')) open = marker;
    } else if (marker[0] === open[0] && marker.length >= open.length && /^[ \t]*$/.test(rest)) open = null;
  }
  return open ? `${text}\n${open}` : text;
}

/** What was attached to a request, by name: library images, documents and fonts, text files, and a copied component. */
export function attachmentNames(m: ChatMessage): string[] {
  // As the conversation shows them (Messages.tsx): a picture without its asset is not one.
  const images = Array.isArray(m.images)
    ? m.images.flatMap((i) => (typeof i?.assetId === 'string' && typeof i.name === 'string' ? [i.name] : []))
    : [];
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

/** Lines as a block quote, each one marked, so none of them (a fence, a heading) can step out of it. */
const quoted = (text: string) =>
  closeFences(text.trim())
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');

/**
 * A turn as a section of the copy: what the assistant said (its result's words once it ended, what it has written so
 * far while it runs), with the questions it asked on the way and their answers. Its steps, checks and tool output stay
 * out: the copy is the dialogue.
 */
function replySection(m: ChatMessage, history: TurnHistory | null | undefined): string {
  const turn = m.result && typeof m.result.summary === 'string' ? turnState(m, history) : null;
  const words = (turn ? summaryOf({ ...turn.result, summary: summaryNow(turn) }) : typeof m.text === 'string' ? m.text : '').trim();
  // What the author sent into it as it ran (#4540) sits where the model heard it, among the questions; one it never
  // heard comes last, and says so.
  const steers = turnSteers(m);
  const added = (s: ChatSteer) => quoted(`**${s.heard ? 'You added' : 'You added, not picked up'}:** ${plainMentions(s.text).trim()}`);
  const addedAt = (from: number, to = from) =>
    steers.filter((s) => s.heard && (typeof s.asked === 'number' ? s.asked : 0) >= from && (s.asked ?? 0) <= to).map(added);
  const questions = turnQuestions(m);
  const asked = questions.flatMap((q, i) => [
    ...addedAt(i),
    ...(typeof q?.text === 'string'
      ? [
          `${quoted(`**Question:** ${q.text}`)}\n>\n${quoted(`**Answer:** ${typeof q.answered === 'string' ? q.answered : 'Not answered'}`)}`
        ]
      : [])
  ]);
  const parts = ['## Assistant', ...asked, ...addedAt(questions.length, Infinity), ...steers.filter((s) => !s.heard).map(added)];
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

/** A cut taken back to the last space in it, when there is one, so it never ends mid-word. */
function atWord(cut: string): string {
  for (let i = cut.length - 1; i > 0; i--) if (/\s/.test(cut[i])) return cut.slice(0, i).trimEnd();
  return cut;
}

/**
 * The conversation as Markdown for the clipboard: its title, then each request and reply in order under its own
 * heading, with attachments by name. A conversation longer than `maxBytes` keeps whole sections from the start, cut
 * into the first that does not fit when enough room is left, and ends with a notice that it stops short. What it
 * returns is never longer than `maxBytes`.
 */
export function transcriptMarkdown(
  conversation: Pick<Conversation, 'title' | 'messages'> & Partial<Pick<Conversation, 'compactions'>>,
  history?: TurnHistory | null,
  maxBytes = CHAT_MARKDOWN_MAX_BYTES
): { markdown: string; truncated: boolean } {
  const title = typeof conversation.title === 'string' && conversation.title.trim() ? conversation.title : 'AI conversation';
  const sections = [`# ${escapeName(title)}`];
  // Where it was compacted (#4543), marked as the log marks it.
  const compactedAfter = new Set(readCompactions(conversation.compactions).map((c) => c.throughId));
  for (const m of Array.isArray(conversation.messages) ? conversation.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') sections.push(requestSection(m));
    else if (m.role === 'assistant') {
      const s = replySection(m, history);
      // A turn that has said nothing yet adds only its heading: it is left out until it has words.
      if (s !== '## Assistant') sections.push(s);
    }
    if (compactedAfter.has(m.id)) sections.push(COMPACTED_NOTE);
  }
  const whole = `${sections.join('\n\n')}\n`;
  if (bytesOf(whole) <= maxBytes) return { markdown: whole, truncated: false };
  const tail = `\n\n---\n\n${TRUNCATED_NOTICE}\n`;
  const room = maxBytes - bytesOf(tail);
  // Too little room for even the notice: nothing is copied, and the copy says it stopped short.
  if (room < 0) return { markdown: '', truncated: true };
  let out = '';
  for (const s of sections) {
    const next = out ? `${out}\n\n${s}` : s;
    if (bytesOf(next) <= room) {
      out = next;
      continue;
    }
    // The section that does not fit is cut, when what is left is worth keeping, with any fence it opened closed after
    // it; the closing fence's own room is made by taking the cut back until the whole fits.
    const sep = out ? '\n\n' : '';
    let left = room - bytesOf(out) - bytesOf(sep);
    // Only when enough is left to be worth keeping; a long closing fence then takes its room from the cut.
    if (left <= 256) break;
    while (left > 0) {
      const words = atWord(prefixWithin(s, left));
      const cut = closeFences(words);
      const over = bytesOf(out + sep + cut) - room;
      if (over <= 0) {
        out = `${out}${sep}${cut}`;
        break;
      }
      // Next time, at least a word shorter than this cut: never the same cut again.
      left = Math.min(left, bytesOf(words)) - over;
    }
    break;
  }
  return { markdown: `${out}${tail}`, truncated: true };
}

/** Where a search finds the words in a run of text, as [start, end) offsets: case and accents ignored, as Find does. */
export function transcriptMatcher(query: string): ((text: string) => Iterable<[number, number]>) | null {
  return query.trim() ? contentSearch(query) : null;
}

/**
 * Markdown's markup taken out of words, so a search finds what the reader sees ("**billing** [address](…)"). An
 * underscore inside a word stays (snake_case shows it); one at a word's edge marks emphasis and goes.
 */
export function plainMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|\*|~~|`+)/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_+(?=\S)/gmu, '$1')
    .replace(/(?<=\S)_+(?=[^\p{L}\p{N}_]|$)/gmu, '')
    .replace(/^ {0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '');
}
