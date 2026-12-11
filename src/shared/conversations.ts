/**
 * AI conversations as the author finds them again (issue 235): the title each one goes by, what the list shows to
 * tell similar ones apart, the order it lists them in, and the search that finds one by its title, by anything
 * the author asked in it, or by what the assistant answered and changed.
 */
import type { ChatMessage, Conversation, ConversationLineage, ConversationSummary } from './api';
import { plainMentions } from './chat-mentions';
import { DIRECTION_ID } from './design-directions';

/** A conversation's title before its first message. */
export const NEW_CONVERSATION = 'New conversation';
/** The longest title a conversation takes, whether the author names it or it is taken from the first request. */
export const TITLE_MAX = 80;
/** How much of the first request an unnamed conversation's title shows. */
const AUTO_TITLE_CHARS = 60;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The title a conversation takes from its first request: that request on one line, cut at the end of a word with an
 * ellipsis when it is longer than the title shows. A long word running past the cut is kept whole while the title
 * still fits; only a single word longer than any title (a long link, say) is cut inside it.
 */
export function autoTitle(text: string): string {
  const line = oneLine(text);
  const chars = Array.from(line);
  if (chars.length <= AUTO_TITLE_CHARS) return line;
  let end = AUTO_TITLE_CHARS;
  // Back to the last word that ends by the cut, unless that would keep less than half the room.
  const space = chars.lastIndexOf(' ', AUTO_TITLE_CHARS);
  if (space >= AUTO_TITLE_CHARS / 2) end = space;
  else {
    // On to the end of the word the cut falls in, when it ends in time for the ellipsis.
    let next = AUTO_TITLE_CHARS;
    while (next < chars.length && chars[next] !== ' ') next++;
    // Room for the ellipsis, unless the request ends with that word.
    if (next < TITLE_MAX || (next === chars.length && next <= TITLE_MAX)) end = next;
  }
  const cut = chars
    .slice(0, end)
    .join('')
    .replace(/[\s,;:.!?\-–—]+$/u, '');
  return end < chars.length ? `${cut}…` : cut;
}

/** A title the author typed, on one line, or null when nothing is left of it or it is too long. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = oneLine(raw.normalize('NFC'));
  if (!t || Array.from(t).length > TITLE_MAX) return null;
  return t;
}

/** The requests the author wrote in a conversation, in order, as stored text. */
export function promptsOf(messages: ChatMessage[]): string[] {
  return messages.filter((m) => m?.role === 'user' && typeof m.text === 'string' && m.text.trim()).map((m) => m.text);
}

/**
 * How many of a fork's requests it took from the conversation it was forked from (#5433): those in its messages up to
 * and including `throughMessageId`, which are its parent's. None when that message isn't among them.
 */
export function inheritedPromptCount(messages: ChatMessage[], throughMessageId: string): number {
  const at = messages.findIndex((m) => m?.id === throughMessageId);
  return at < 0 ? 0 : promptsOf(messages.slice(0, at + 1)).length;
}

/** What the assistant said in a conversation, in order: each reply and each run's result summary. */
export function repliesOf(messages: ChatMessage[]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m?.role !== 'assistant') continue;
    if (typeof m.text === 'string' && m.text.trim()) out.push(m.text);
    const summary = m.result?.summary;
    if (typeof summary === 'string' && summary.trim() && summary !== m.text) out.push(summary);
  }
  return out;
}

/** The label of every change the assistant recorded in a conversation, in order. */
export function changesOf(messages: ChatMessage[]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m?.role !== 'assistant' || !Array.isArray(m.result?.changes)) continue;
    for (const c of m.result.changes) if (typeof c?.label === 'string' && c.label.trim()) out.push(c.label);
  }
  return out;
}

/** The title a stored conversation goes by: the one it was saved with (named by the author or by its first request). */
export function storedTitle(c: Pick<Conversation, 'title'>): string {
  return (typeof c.title === 'string' && c.title) || NEW_CONVERSATION;
}

/** When a conversation was last added to: its newest message, or when it was started. */
export function lastActivity(c: Pick<Conversation, 'createdAt' | 'messages'>): string {
  let latest = typeof c.createdAt === 'string' ? c.createdAt : '';
  for (const m of Array.isArray(c.messages) ? c.messages : []) {
    if (typeof m?.time === 'string' && !Number.isNaN(Date.parse(m.time)) && m.time > latest) latest = m.time;
  }
  return latest;
}

/** A stored conversation's ID: the name of its file. */
export const CONVERSATION_ID = /^c_[a-z0-9]+$/;

const isConversationId = (v: unknown): v is string => typeof v === 'string' && CONVERSATION_ID.test(v);

/** Where a stored conversation was forked from (#5166) when that reads in full, or null: a damaged record is none. */
export function readLineage(raw: unknown): ConversationLineage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const l = raw as Record<string, unknown>;
  if (!isConversationId(l.rootId) || !isConversationId(l.parentId) || typeof l.parentTitle !== 'string') return null;
  if (typeof l.throughMessageId !== 'string' || !l.throughMessageId) return null;
  if (typeof l.turnNumber !== 'number' || !Number.isSafeInteger(l.turnNumber) || l.turnNumber < 1) return null;
  if (!Array.isArray(l.ancestorIds) || !l.ancestorIds.every(isConversationId)) return null;
  return {
    rootId: l.rootId,
    parentId: l.parentId,
    parentTitle: storedTitle({ title: l.parentTitle }),
    throughMessageId: l.throughMessageId,
    turnNumber: l.turnNumber,
    ancestorIds: [...l.ancestorIds],
    ...(typeof l.directionId === 'string' && DIRECTION_ID.test(l.directionId) ? { directionId: l.directionId } : {})
  };
}

/** What the list shows and searches of a stored conversation: each `@` mention as the name it shows, never its token. */
export function summarize(c: Conversation): ConversationSummary {
  const plain = (texts: string[]) => texts.map(plainMentions);
  const lineage = readLineage(c.lineage);
  const inherited = lineage ? inheritedPromptCount(c.messages, lineage.throughMessageId) : 0;
  return {
    id: c.id,
    title: storedTitle(c),
    createdAt: c.createdAt,
    updatedAt: lastActivity(c),
    prompts: plain(promptsOf(c.messages)),
    replies: plain(repliesOf(c.messages)),
    changes: plain(changesOf(c.messages)),
    ...(c.named ? { named: true } : {}),
    ...(lineage ? { lineage } : {}),
    ...(inherited ? { inherited } : {})
  };
}

/** Newest activity first; two with the same time, the one started later first. */
export function byRecentActivity(a: ConversationSummary, b: ConversationSummary): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
}

/**
 * Text folded for a search, with where each folded character came from in the original (the start and the end of
 * that character): case and accents never stop a match ("cafe" finds "Café", "ος" finds "ΟΣ"), and a match can
 * still be marked in the text as written, a ligature ("ﬃ") whole.
 */
function fold(text: string): { folded: string; from: number[]; to: number[] } {
  let folded = '';
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  // How many folded units the last character that kept any made: a mark after it belongs to all of them.
  let last = 0;
  for (const ch of text) {
    const f = ch.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/ß/g, 'ss');
    for (let k = 0; k < f.length; k++) (from.push(i), to.push(i + ch.length));
    // A mark that folds away (a decomposed accent) belongs to the letter before it, so a match takes it along.
    if (!f) for (let k = to.length - last; k < to.length; k++) to[k] = i + ch.length;
    else last = f.length;
    folded += f;
    i += ch.length;
  }
  return { folded, from, to };
}

/** The words of a search, folded; empty when there is nothing to search for. */
export function searchWords(query: string): string[] {
  return oneLine(query)
    .split(' ')
    .map((w) => fold(w).folded)
    .filter(Boolean);
}

/** Where a search matched: the text it matched in, and the span to mark, in that text's own characters. */
export interface ConversationMatch {
  /** 'title', or the request, reply or change label it matched in. */
  in: 'title' | 'prompt' | 'reply' | 'change';
  text: string;
  start: number;
  end: number;
}

/**
 * Whether a conversation answers a search: every word is in its title, in something the author asked in it, or
 * in what the assistant answered or changed. The match returned is the first text holding the whole phrase, else the
 * first holding the first word, titles and requests before replies and change labels, so the list can show where it
 * was found when the title alone would not explain it.
 */
export function matchConversation(
  c: Pick<ConversationSummary, 'title' | 'prompts'> & Partial<Pick<ConversationSummary, 'replies' | 'changes'>>,
  query: string
): ConversationMatch | null {
  const words = searchWords(query);
  if (!words.length) return null;
  const texts: Array<{ in: ConversationMatch['in']; text: string; f: ReturnType<typeof fold> }> = [
    { in: 'title', text: c.title, f: fold(c.title) },
    ...c.prompts.map((p) => ({ in: 'prompt' as const, text: p, f: fold(p) })),
    ...(c.replies ?? []).map((p) => ({ in: 'reply' as const, text: p, f: fold(p) })),
    ...(c.changes ?? []).map((p) => ({ in: 'change' as const, text: p, f: fold(p) }))
  ];
  if (!words.every((w) => texts.some((t) => t.f.folded.includes(w)))) return null;
  const phrase = words.join(' ');
  const find = (needle: string) => {
    for (const t of texts) {
      const flat = t.f.folded.replace(/\s/g, ' ');
      const at = flat.indexOf(needle);
      if (at >= 0) return { in: t.in, text: t.text, start: t.f.from[at], end: t.f.to[at + needle.length - 1] };
    }
    return null;
  };
  // No text holds the whole phrase: the title alone would not explain the row, so show a word found beyond it first.
  const beyond = (needle: string) => {
    for (const t of texts.slice(1)) {
      const at = t.f.folded.replace(/\s/g, ' ').indexOf(needle);
      if (at >= 0) return { in: t.in, text: t.text, start: t.f.from[at], end: t.f.to[at + needle.length - 1] };
    }
    return null;
  };
  const whole = find(phrase);
  if (whole) return whole;
  const inTitle = words.every((w) => texts[0].f.folded.includes(w));
  return (inTitle ? null : words.map(beyond).find(Boolean)) ?? find(words[0]);
}
