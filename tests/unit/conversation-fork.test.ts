/**
 * Forking a conversation, worked out from its transcript alone (#5166): which messages the fork takes, where it came
 * from, its title, and the compactions and summary it keeps, so forks from one reply replay the same conversation.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '@shared/api';
import { forkOf, forkTitle, readForkOptions } from '@shared/conversation-fork';
import { readLineage, summarize, TITLE_MAX } from '@shared/conversations';
import { planReplay } from '@shared/earlier-summary';
import { IPC } from '@shared/ipc-contract';
import { REPLAYED_MESSAGES } from '@shared/turn-model';

const T = '2026-12-01T09:00:00.000Z';
const ask = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'user', text, time: T, ...extra });
const reply = (id: string, text = 'Done.', extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  text,
  time: T,
  runId: `run_${id}`,
  result: { status: 'completed', summary: text, changes: [], validation: [], canUndo: false },
  ...extra
});
/** A turn still running: its reply has no result yet. */
const running = (id: string): ChatMessage => ({ id, role: 'assistant', text: 'Working…', time: T, runId: `run_${id}`, activities: [] });
const at = { id: 'c_fork', createdAt: '2026-12-09T10:00:00.000Z' };

/** A conversation of `n` exchanges, each request long enough that older ones leave the replayed window. */
function long(n: number, extra: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c_parent',
    title: 'Homepage ideas',
    createdAt: T,
    messages: Array.from({ length: n }, (_, i) => [
      ask(`m_u${i}`, `Request ${i}: ${'words '.repeat(30)}`),
      reply(`m_a${i}`, `Reply ${i}`)
    ]).flat(),
    ...extra
  };
}

describe('the messages a fork takes', () => {
  it('takes every message up to the latest settled reply, exactly, and leaves a running turn behind', () => {
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Homepage ideas',
      createdAt: T,
      messages: [
        ask('m_1', 'Warm hero'),
        reply('m_2'),
        ask('m_3', 'Now the footer'),
        reply('m_4'),
        ask('m_5', 'And the menu'),
        running('m_6')
      ]
    };
    const fork = forkOf(parent, at);
    expect(fork.messages).toEqual(parent.messages.slice(0, 4));
    // A copy: changing the fork changes nothing of its parent.
    expect(fork.messages[0]).not.toBe(parent.messages[0]);
    expect(fork).toMatchObject({ id: 'c_fork', createdAt: at.createdAt, title: 'Fork of Homepage ideas' });
    expect(fork.named).toBeUndefined();
    expect(fork.lineage).toEqual({
      rootId: 'c_parent',
      parentId: 'c_parent',
      parentTitle: 'Homepage ideas',
      throughMessageId: 'm_4',
      turnNumber: 2,
      ancestorIds: []
    });
  });

  it('leaves behind a question still waiting for its answer and a request with no reply, and keeps a finished turn’s unanswered one', () => {
    const question = { id: 'q_1', text: 'Which colour?', choices: ['Red', 'Blue'] };
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Colours',
      createdAt: T,
      messages: [
        ask('m_1', 'Pick a colour'),
        // It ended without the question being answered: settled, and kept as it is.
        reply('m_2', 'Stopped.', { questions: [question] as ChatMessage['questions'] }),
        ask('m_3', 'Try again'),
        // Still waiting for the answer: no result yet.
        { ...running('m_4'), questions: [question] as ChatMessage['questions'] },
        ask('m_5', 'Hello?')
      ]
    };
    const fork = forkOf(parent, at);
    expect(fork.messages).toEqual(parent.messages.slice(0, 2));
    expect(fork.messages[1].questions).toEqual([question]);
    expect(fork.lineage).toMatchObject({ throughMessageId: 'm_2', turnNumber: 1 });
  });

  it('forks through an earlier reply, counting settled replies from 1, a failed one and a collaborator’s among them', () => {
    const guest = { name: 'Sam', id: 'g_1' };
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Homepage ideas',
      createdAt: T,
      messages: [
        ask('m_1', 'Warm hero'),
        reply('m_2', 'Failed.', { result: { status: 'failed', summary: 'Failed.', changes: [], validation: [], canUndo: false } }),
        ask('m_3', 'Guest asks', { guest }),
        reply('m_4', 'For the guest', { guest }),
        ask('m_5', 'Cooler hero'),
        reply('m_6')
      ]
    };
    const fork = forkOf(parent, { ...at, throughMessageId: 'm_4' });
    expect(fork.messages).toEqual(parent.messages.slice(0, 4));
    expect(fork.messages[2].guest).toEqual(guest);
    expect(fork.lineage).toMatchObject({ throughMessageId: 'm_4', turnNumber: 2 });
    expect(forkOf(parent, { ...at, throughMessageId: 'm_2' }).lineage?.turnNumber).toBe(1);
  });

  it('refuses a request, a reply still running, a message it doesn’t have, and a conversation with no settled reply', () => {
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Homepage ideas',
      createdAt: T,
      messages: [ask('m_1', 'Warm hero'), reply('m_2'), ask('m_3', 'More'), running('m_4')]
    };
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_1' })).toThrow(
      /forked from one of the assistant’s replies, not from a request/
    );
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_4' })).toThrow(/hasn’t finished yet/);
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_gone' })).toThrow(/no longer in the conversation/);
    const first: Conversation = { ...parent, messages: [ask('m_1', 'Warm hero'), running('m_2')] };
    expect(() => forkOf(first, at)).toThrow(/no finished reply in this conversation to fork from yet/);
    expect(() => forkOf({ ...parent, messages: [] }, at)).toThrow(/no finished reply/);
  });
});

describe('what a fork replays', () => {
  it('keeps the compactions made within its messages and builds the summary they give, whatever its parent stored', () => {
    const parent = long(12);
    const [early, late] = [parent.messages[5].id, parent.messages[17].id];
    parent.compactions = [
      { throughId: early, time: T },
      { throughId: late, time: T }
    ];
    // The parent's summary, stored at its latest request, covers messages past the fork point.
    const author = parent.messages;
    parent.earlierSummary = planReplay(author, undefined, parent.compactions).summary!;
    expect(parent.earlierSummary.covered).toBeGreaterThan(10);

    const through = parent.messages[9].id;
    const fork = forkOf(parent, { ...at, throughMessageId: through });
    expect(fork.messages).toHaveLength(10);
    expect(fork.compactions).toEqual([{ throughId: early, time: T }]);
    const prefix = parent.messages.slice(0, 10);
    expect(fork.earlierSummary).toEqual(planReplay(prefix, undefined, [{ throughId: early, time: T }]).summary);
    expect(fork.earlierSummary!.covered).toBe(6);
    // The next request in the fork takes its stored summary as it is: the same one built from its messages alone.
    expect(planReplay(fork.messages, fork.earlierSummary, fork.compactions)).toEqual(planReplay(prefix, undefined, fork.compactions));

    // A second fork from the same reply stores the same bytes: only its ID, time and title are its own.
    const sibling = forkOf(parent, { id: 'c_sibling', createdAt: '2026-12-09T11:00:00.000Z', throughMessageId: through, title: 'Cooler' });
    const replayed = (c: Conversation) => JSON.stringify([c.messages, c.compactions, c.earlierSummary, c.lineage]);
    expect(replayed(sibling)).toBe(replayed(fork));
  });

  it('summarizes the author’s own turns only, as a request does, and with no compaction or long history stores none', () => {
    const guest = { name: 'Sam', id: 'g_1' };
    const parent = long(REPLAYED_MESSAGES);
    parent.messages.splice(2, 0, ask('m_gu', 'Guest asks', { guest }), reply('m_ga', 'For the guest', { guest }));
    const fork = forkOf(parent, at);
    expect(fork.messages).toHaveLength(parent.messages.length);
    expect(fork.earlierSummary).toEqual(planReplay(parent.messages.filter((m) => !m.guest)).summary);
    expect(JSON.stringify(fork.earlierSummary)).not.toContain('Guest asks');

    const short = forkOf(long(2), at);
    expect(short.earlierSummary).toBeUndefined();
    expect(short.compactions).toBeUndefined();
  });
});

describe('where a fork came from', () => {
  it('a fork of a fork keeps its family and every ancestor, nearest first', () => {
    const child = forkOf(long(3), { ...at, id: 'c_child' });
    const grandchild = forkOf(child, { ...at, id: 'c_grand', throughMessageId: 'm_a1' });
    expect(grandchild.lineage).toEqual({
      rootId: 'c_parent',
      parentId: 'c_child',
      parentTitle: 'Fork of Homepage ideas',
      throughMessageId: 'm_a1',
      turnNumber: 2,
      ancestorIds: ['c_parent']
    });
    expect(grandchild.title).toBe('Fork of Homepage ideas');
    const great = forkOf(grandchild, { ...at, id: 'c_great' });
    expect(great.lineage).toMatchObject({ rootId: 'c_parent', parentId: 'c_grand', ancestorIds: ['c_child', 'c_parent'] });
  });

  it('is listed with the conversation, and a damaged record reads as none', () => {
    const fork = forkOf(long(2), at);
    expect(summarize(fork).lineage).toEqual(fork.lineage);
    expect(summarize(long(2)).lineage).toBeUndefined();
    expect(readLineage({ ...fork.lineage, parentId: '../escape' })).toBeNull();
    expect(readLineage({ ...fork.lineage, turnNumber: 0 })).toBeNull();
    expect(readLineage({ ...fork.lineage, ancestorIds: ['c_ok', 7] })).toBeNull();
    expect(readLineage('c_parent')).toBeNull();
    expect(summarize({ ...fork, lineage: { ...fork.lineage!, rootId: '' } }).lineage).toBeUndefined();
  });

  it('takes the name given, on one line, and refuses one too long; with none, says whose fork it is', () => {
    const named = forkOf(long(2), { ...at, title: '  Cooler\n  palette ' });
    expect(named).toMatchObject({ title: 'Cooler palette', named: true });
    expect(forkOf(long(2), { ...at, title: '   ' })).toMatchObject({ title: 'Fork of Homepage ideas' });
    expect(() => forkOf(long(2), { ...at, title: 'x'.repeat(TITLE_MAX + 1) })).toThrow(/needs some text, up to 80/);

    expect(forkTitle('Fork of Homepage ideas')).toBe('Fork of Homepage ideas');
    const cut = forkTitle(`Plan ${'the gallery '.repeat(7)}`.trim());
    expect(Array.from(cut).length).toBeLessThanOrEqual(TITLE_MAX);
    expect(cut.startsWith('Fork of Plan the gallery')).toBe(true);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('reads what the editor asked for, refusing anything that is not text', () => {
    expect(readForkOptions(undefined)).toEqual({});
    expect(readForkOptions({ throughMessageId: 'm_1', title: 'Cooler' })).toEqual({ throughMessageId: 'm_1', title: 'Cooler' });
    expect(() => readForkOptions({ throughMessageId: '' })).toThrow(/could not be read/);
    expect(() => readForkOptions({ title: 7 })).toThrow(/could not be read/);
    expect(() => readForkOptions(['m_1'])).toThrow(/could not be read/);
  });
});

describe('the fork’s IPC', () => {
  it('ai.forkConversation is answered by main only in the opening it was asked in, never in a read-only view', () => {
    expect(IPC['ai:forkConversation'].api).toBe('ai.forkConversation');
    const main = readFileSync('src/main/index.ts', 'utf8');
    const at = main.indexOf(`handle('ai:forkConversation'`);
    expect(at).toBeGreaterThan(-1);
    const body = main.slice(at, main.indexOf('handle(', at + 1));
    // Refused before it starts in another opening or a read-only view, the store told when the opening ends, and the
    // answer withheld once it has.
    expect(body.indexOf('if (key !== controller.openingKey) throw')).toBeGreaterThan(-1);
    expect(body).toContain('readOnlyReason()');
    expect(body).toMatch(/\.forkConversation\(id, options, \(\) => key === controller\.openingKey\)/);
    expect(body.lastIndexOf('if (key !== controller.openingKey) throw')).toBeGreaterThan(body.indexOf('.forkConversation('));
  });
});
