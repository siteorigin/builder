/**
 * Forking a conversation, worked out from its transcript alone (#5166): which messages the fork takes, where it came
 * from, its title, and the compactions and summary it keeps, so forks from one reply replay the same conversation.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '@shared/api';
import { forkOf, forkPoint, forkTitle, readForkOptions } from '@shared/conversation-fork';
import { readLineage, summarize, TITLE_MAX } from '@shared/conversations';
import { planReplay } from '@shared/earlier-summary';
import { IPC } from '@shared/ipc-contract';
import { REPLAYED_MESSAGES } from '@shared/turn-model';
import { forkInOpening } from '../../src/main/conversation-fork';
import { mainSource } from './helpers/main-source';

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
    // A copy: changing the fork, however deep, changes nothing of its parent.
    const before = structuredClone(parent);
    fork.messages[1].result!.summary = 'Changed';
    fork.messages[0].text = 'Changed';
    expect(parent).toEqual(before);
    expect(fork).toMatchObject({ id: 'c_fork', createdAt: at.createdAt, title: 'Branch of Homepage ideas' });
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
        // It was stopped before the question was answered: settled, and kept as it is.
        reply('m_2', 'Stopped.', {
          questions: [question] as ChatMessage['questions'],
          result: { status: 'cancelled', summary: 'Stopped.', changes: [], validation: [], canUndo: false }
        }),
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
        // A request that never had a reply, and a reply that can't be read as settled, count as no turn.
        ask('m_0', 'Lost request'),
        { ...running('m_00'), result: { summary: 'No status' } as unknown as ChatMessage['result'] },
        ask('m_1', 'Warm hero'),
        reply('m_2', 'Failed.', { result: { status: 'failed', summary: 'Failed.', changes: [], validation: [], canUndo: false } }),
        ask('m_3', 'Guest asks', { guest }),
        reply('m_4', 'For the guest', { guest }),
        ask('m_5', 'Cooler hero'),
        reply('m_6')
      ]
    };
    const fork = forkOf(parent, { ...at, throughMessageId: 'm_4' });
    expect(fork.messages).toEqual(parent.messages.slice(0, 6));
    expect(fork.messages[4].guest).toEqual(guest);
    expect(fork.lineage).toMatchObject({ throughMessageId: 'm_4', turnNumber: 2 });
    expect(forkOf(parent, { ...at, throughMessageId: 'm_2' }).lineage?.turnNumber).toBe(1);
    expect(forkOf(parent, at).lineage).toMatchObject({ throughMessageId: 'm_6', turnNumber: 3 });
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_00' })).toThrow(/hasn’t finished yet/);
  });

  it('names where a fork of a transcript would end, the latest settled reply without one named', () => {
    const messages = [ask('m_1', 'Warm hero'), reply('m_2'), ask('m_3', 'More'), running('m_4')];
    expect(forkPoint(messages)).toBe('m_2');
    expect(forkPoint(messages, 'm_2')).toBe('m_2');
    expect(() => forkPoint(messages, 'm_4')).toThrow(/hasn’t finished yet/);
    expect(() => forkPoint('not a list')).toThrow(/no finished reply/);
  });

  it('refuses a request, a reply still running, a message it doesn’t have, and a conversation with no settled reply', () => {
    const parent: Conversation = {
      id: 'c_parent',
      title: 'Homepage ideas',
      createdAt: T,
      messages: [ask('m_1', 'Warm hero'), reply('m_2'), ask('m_3', 'More'), running('m_4')]
    };
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_1' })).toThrow('Choose Branch under a finished reply from the assistant.');
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_4' })).toThrow(/hasn’t finished yet/);
    expect(() => forkOf(parent, { ...at, throughMessageId: 'm_gone' })).toThrow(/no longer in the conversation/);
    const first: Conversation = { ...parent, messages: [ask('m_1', 'Warm hero'), running('m_2')] };
    expect(() => forkOf(first, at)).toThrow('There’s no finished reply in this chat yet. Choose Branch after the first reply.');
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

  it('keeps a compaction made exactly at its fork point: the summary takes in every message, and none is replayed in full', () => {
    const parent = long(6);
    const through = parent.messages[7].id;
    parent.compactions = [{ throughId: through, time: T }];
    const fork = forkOf(parent, { ...at, throughMessageId: through });
    expect(fork.compactions).toEqual(parent.compactions);
    expect(fork.earlierSummary).toMatchObject({ covered: 8, throughId: through });
    expect(planReplay(fork.messages, fork.earlierSummary, fork.compactions)).toMatchObject({ start: 8, recent: [] });
  });

  it('never keeps a stored summary its parent’s messages no longer give, even one ending where the fork’s would', () => {
    const parent = long(10);
    const through = parent.messages[15].id;
    const honest = planReplay(parent.messages.slice(0, 16)).summary!;
    expect(honest.covered).toBe(4);
    // Stored by an older build, or edited: it covers the same messages, but says something else of them.
    parent.earlierSummary = { ...honest, turns: honest.turns.map((t) => ({ ...t, asked: 'Something never asked' })) };
    const fork = forkOf(parent, { ...at, throughMessageId: through });
    expect(fork.earlierSummary).toEqual(honest);
    expect(JSON.stringify(fork)).not.toContain('Something never asked');
  });

  it('summarizes the author’s own turns only, as a request does, and with no compaction or long history stores none', () => {
    const guest = { name: 'Sam', id: 'g_1' };
    const parent = long(REPLAYED_MESSAGES);
    parent.messages.splice(2, 0, ask('m_gu', 'Guest asks', { guest }), reply('m_ga', 'For the guest', { guest }));
    const fork = forkOf(parent, at);
    expect(fork.messages).toEqual(parent.messages);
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
      parentTitle: 'Branch of Homepage ideas',
      throughMessageId: 'm_a1',
      turnNumber: 2,
      ancestorIds: ['c_parent']
    });
    expect(grandchild.title).toBe('Branch 2 of Homepage ideas');
    const great = forkOf(grandchild, { ...at, id: 'c_great' });
    expect(great.lineage).toMatchObject({ rootId: 'c_parent', parentId: 'c_grand', ancestorIds: ['c_child', 'c_parent'] });
  });

  it('is listed with the conversation, and a damaged record reads as none', () => {
    const fork = forkOf(long(2), at);
    expect(summarize(fork).lineage).toEqual(fork.lineage);
    expect(summarize(long(2)).lineage).toBeUndefined();
    expect(readLineage({ ...fork.lineage, parentId: '../escape' })).toBeNull();
    expect(readLineage({ ...fork.lineage, turnNumber: 0 })).toBeNull();
    expect(readLineage({ ...fork.lineage, turnNumber: 1.5 })).toBeNull();
    expect(readLineage({ ...fork.lineage, throughMessageId: '' })).toBeNull();
    expect(readLineage({ ...fork.lineage, ancestorIds: ['c_ok', 7] })).toBeNull();
    expect(readLineage('c_parent')).toBeNull();
    expect(summarize({ ...fork, lineage: { ...fork.lineage!, rootId: '' } }).lineage).toBeUndefined();
  });

  it('takes the name given, on one line, and refuses one too long; with none, says whose fork it is', () => {
    const named = forkOf(long(2), { ...at, title: '  Cooler\n  palette ' });
    expect(named).toMatchObject({ title: 'Cooler palette', named: true });
    const blank = forkOf(long(2), { ...at, title: '   ' });
    expect(blank.title).toBe('Branch of Homepage ideas');
    expect(blank.named).toBeUndefined();
    expect(() => forkOf(long(2), { ...at, title: 'x'.repeat(TITLE_MAX + 1) })).toThrow(/needs some text, up to 80/);

    expect(forkTitle('Branch of Homepage ideas')).toBe('Branch 2 of Homepage ideas');
    expect(forkTitle('Branch of Branch of Homepage ideas')).toBe('Branch of Homepage ideas');
    expect(forkTitle('Branch of')).toBe('Branch of Branch of');
    expect(forkTitle('Branch offset ideas')).toBe('Branch of Branch offset ideas');
    const cut = forkTitle(`Plan ${'the gallery '.repeat(7)}`.trim());
    expect(Array.from(cut).length).toBeLessThanOrEqual(TITLE_MAX);
    expect(cut.startsWith('Branch of Plan the gallery')).toBe(true);
    expect(cut.endsWith('…')).toBe(true);
    const title = '🌸'.repeat(TITLE_MAX);
    const first = forkTitle(title);
    const next = forkTitle(title, new Set([first]));
    expect(next).toBe('Branch 2 of ' + '🌸'.repeat(TITLE_MAX - 13) + '…');
    expect(forkTitle('Branch 2 of Homepage ideas', new Set(['Branch of Homepage ideas']))).toBe('Branch 3 of Homepage ideas');
  });

  it('reads what the editor asked for, refusing anything that is not text', () => {
    expect(readForkOptions(undefined)).toEqual({});
    expect(readForkOptions({ throughMessageId: 'm_1', title: 'Cooler' })).toEqual({ throughMessageId: 'm_1', title: 'Cooler' });
    expect(() => readForkOptions({ throughMessageId: '' })).toThrow(/could not be read/);
    expect(() => readForkOptions({ title: 7 })).toThrow(/could not be read/);
    expect(() => readForkOptions({ throughMessageId: 5 })).toThrow(/could not be read/);
    expect(() => readForkOptions(['m_1'])).toThrow(/could not be read/);
  });
});

describe('the fork’s IPC', () => {
  const made = forkOf(long(2), at);
  /** Main as the handler sees it: the opening the editor has now, whether it is read-only, and the store's fork. */
  function main(fork: (current: () => boolean) => Promise<Conversation> = async () => made) {
    const m = {
      key: 'w1' as string | null,
      readOnly: null as string | null,
      calls: 0,
      openingKey: () => m.key,
      readOnlyReason: () => m.readOnly,
      fork: (current: () => boolean) => {
        m.calls++;
        return fork(current);
      }
    };
    return m;
  }

  it('is answered only in the opening it was asked in, and never in a read-only view, without asking the store', async () => {
    expect(IPC['ai:forkConversation'].api).toBe('ai.forkConversation');
    const m = main();
    await expect(forkInOpening('w0', m)).rejects.toThrow('The project changed, so no branch was created.');
    m.key = null;
    await expect(forkInOpening('w1', m)).rejects.toThrow('The project changed, so no branch was created.');
    m.key = 'w1';
    m.readOnly = 'Another app is editing this project.';
    await expect(forkInOpening('w1', m)).rejects.toThrow('Another app is editing this project.');
    expect(m.calls).toBe(0);
    m.readOnly = null;
    await expect(forkInOpening('w1', m)).resolves.toBe(made);
    expect(m.calls).toBe(1);
  });

  it('tells the store when the opening ends, and withholds its answer once it has, made or not', async () => {
    let seen: (() => boolean) | null = null;
    const m = main(async (current) => {
      seen = current;
      expect(current()).toBe(true);
      m.key = 'w2';
      return made;
    });
    // Made as the opening ended: the editor now asking is another opening's, which is not handed it.
    await expect(forkInOpening('w1', m)).rejects.toThrow('The project changed while the branch was being created.');
    expect(seen!()).toBe(false);
    // Refused by the store once the opening ended: an earlier opening's reason is not this one's to hear.
    const failed = main(async () => {
      failed.key = 'w2';
      throw new Error('disk full');
    });
    await expect(forkInOpening('w1', failed)).rejects.toThrow('The project changed, so no branch was created.');
    // Refused while the opening lasts: its own reason.
    const refused = main(async () => {
      throw new Error('That conversation was deleted, so no branch was created.');
    });
    await expect(forkInOpening('w1', refused)).rejects.toThrow(/was deleted/);
  });

  it('is the handler main registers for the channel', () => {
    const src = mainSource();
    expect(src).toContain('registerConversations(whenPrepared(handle, projectAssistant.prepare))');
    const start = src.indexOf(`handle('ai:forkConversation'`);
    const body = src.slice(start, src.indexOf('handle(', start + 1));
    expect(body).toContain('forkInOpening(key, {');
    expect(body).toContain('openingKey: () => controller.openingKey');
    expect(body).toContain('fork: (current) => projectAssistant.ready.forkConversation(id, options, current)');
  });
});
