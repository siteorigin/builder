/**
 * Forking an AI conversation (#5166): a new conversation that starts as an exact copy of another up to one of its
 * settled replies, so the author can try something else from there while the original goes on. Worked out from the
 * transcript alone. The copied messages keep their IDs and order, the compactions within them are kept, and the
 * summary of the older ones is the one the transcript gives, so two forks from the same reply replay the same
 * conversation to the model, byte for byte, and a model server can reuse what it worked out for it.
 */
import type { ChatMessage, Conversation, ConversationLineage, ForkConversationOptions } from './api';
import { cleanTitle, readLineage, storedTitle, TITLE_MAX } from './conversations';
import { planReplay, readCompactions } from './earlier-summary';

/** How a fork's title begins when the author gives it no name. */
const FORK_PREFIX = 'Fork of ';

/** A reply whose turn has ended, however it ended: only these can be forked from. One still running has no result. */
function settledReply(m: unknown): m is ChatMessage {
  if (!m || typeof m !== 'object') return false;
  const { role, result } = m as Partial<ChatMessage>;
  return role === 'assistant' && !!result && typeof result === 'object' && typeof result.status === 'string';
}

/** The title a fork takes when the author gives it no name: its parent's, said to be a fork, never "Fork of Fork of". */
export function forkTitle(parentTitle: string): string {
  const base = parentTitle.replace(/^(?:Fork of(?:\s+|$))+/u, '');
  // A parent called nothing but "Fork of" lends its name as it is.
  if (!base) return parentTitle;
  const chars = Array.from(`${FORK_PREFIX}${base}`);
  if (chars.length <= TITLE_MAX) return chars.join('');
  return `${chars
    .slice(0, TITLE_MAX - 1)
    .join('')
    .replace(/[\s,;:.!?\-–—]+$/u, '')}…`;
}

/** What a fork asks for, read from what the editor sent: anything not a string is refused. */
export function readForkOptions(raw: unknown): ForkConversationOptions {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The fork asked for could not be read.');
  const { throughMessageId, title, requireDesign } = raw as ForkConversationOptions;
  if (throughMessageId !== undefined && (typeof throughMessageId !== 'string' || !throughMessageId))
    throw new Error('The fork asked for could not be read.');
  if (title !== undefined && typeof title !== 'string') throw new Error('The fork asked for could not be read.');
  if (requireDesign !== undefined && typeof requireDesign !== 'boolean') throw new Error('The fork asked for could not be read.');
  return {
    ...(throughMessageId !== undefined ? { throughMessageId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(requireDesign ? { requireDesign } : {})
  };
}

/**
 * The settled replies of `messages` a fork can be taken through, oldest first, each with its run (the turn whose design
 * it left): the last is the latest, which forks from the design the conversation has now.
 */
export function settledReplies(raw: unknown): Array<{ id: string; runId?: string }> {
  return (Array.isArray(raw) ? raw : [])
    .filter(settledReply)
    .map((m) => ({ id: m.id, ...(typeof m.runId === 'string' ? { runId: m.runId } : {}) }));
}

/**
 * Where a fork of `messages` ends: just after reply `throughMessageId`, or after the latest settled reply without one,
 * with which settled reply that is, counting from 1. Everything after it stays behind: a turn still running, a question
 * still waiting for its answer, a request with no reply. Throws, saying why, when there is nothing to fork from or the
 * reply named is not a settled one.
 */
export function forkPoint(raw: unknown, throughMessageId?: string): string {
  return cut(Array.isArray(raw) ? raw : [], throughMessageId).id;
}

function cut(messages: unknown[], throughMessageId?: string): { at: number; id: string; turnNumber: number } {
  let at = -1;
  let turnNumber = 0;
  for (let i = 0, turn = 0; i < messages.length; i++) {
    if (!settledReply(messages[i])) continue;
    turn++;
    if (throughMessageId !== undefined && (messages[i] as ChatMessage).id !== throughMessageId) continue;
    at = i;
    turnNumber = turn;
    if (throughMessageId !== undefined) break;
  }
  if (at >= 0) return { at, id: (messages[at] as ChatMessage).id, turnNumber };
  if (throughMessageId === undefined) throw new Error('There’s no finished reply in this conversation to fork from yet.');
  const named = messages.find((m) => !!m && typeof m === 'object' && (m as ChatMessage).id === throughMessageId) as ChatMessage | undefined;
  if (!named) throw new Error('That message is no longer in the conversation, so it was not forked.');
  throw new Error(
    named.role === 'assistant'
      ? 'That reply hasn’t finished yet, so the conversation can’t be forked from it.'
      : 'A conversation is forked from one of the assistant’s replies, not from a request.'
  );
}

/**
 * Conversation `source` forked through reply `throughMessageId`, or through its latest settled reply without one (see
 * forkPoint), as a new conversation `id` started at `createdAt`. Throws, saying why, when it can't be forked there, and
 * when the name given can't be a conversation's.
 */
export function forkOf(
  source: Conversation,
  {
    id,
    createdAt,
    throughMessageId,
    title,
    directionId
  }: { id: string; createdAt: string; throughMessageId?: string; title?: string; directionId?: string }
): Conversation {
  const messages: unknown[] = Array.isArray(source.messages) ? source.messages : [];
  const { at, turnNumber } = cut(messages, throughMessageId);
  const named = title?.trim() ? cleanTitle(title) : null;
  if (title?.trim() && !named) throw new Error(`A conversation’s name needs some text, up to ${TITLE_MAX} characters.`);
  const prefix = structuredClone(messages.slice(0, at + 1)) as ChatMessage[];
  const through = prefix[at];
  // The compactions made within the copied messages, as they were made; one made after the fork point stays behind.
  const ids = new Set(prefix.map((m) => (m && typeof m === 'object' ? m.id : undefined)));
  const compactions = structuredClone(readCompactions(source.compactions).filter((c) => ids.has(c.throughId)));
  // Built from the copied messages alone, as the next request builds it: the parent's stored summary may cover
  // messages past the fork point, and the same messages always give the same summary.
  const { summary } = planReplay(
    prefix.filter((m) => !m?.guest),
    undefined,
    compactions
  );
  const parentTitle = storedTitle(source);
  const parent = readLineage(source.lineage);
  const lineage: ConversationLineage = {
    rootId: parent?.rootId ?? source.id,
    parentId: source.id,
    parentTitle,
    throughMessageId: through.id,
    turnNumber,
    ancestorIds: parent ? [parent.parentId, ...parent.ancestorIds] : [],
    // The design direction it was branched for (#5179): its own, never its parent's.
    ...(directionId ? { directionId } : {})
  };
  return {
    id,
    title: named ?? forkTitle(parentTitle),
    ...(named ? { named: true } : {}),
    createdAt,
    messages: prefix,
    ...(summary ? { earlierSummary: summary } : {}),
    ...(compactions.length ? { compactions } : {}),
    lineage
  };
}
