/**
 * Finding, naming and removing single AI conversations (#235): titles cut at a word, the list ordered by the latest
 * activity with every request to tell similar ones apart and to search, a name that sticks, and a delete that takes
 * one thread and nothing else (never the site, its undo history, or another conversation).
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent, ChatContext, ChatGeneratedFile, ChatMessage, Conversation } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { mentionToken, plainMentions } from '@shared/chat-mentions';
import { Orchestrator } from '@agent/orchestrator';
import { DESIGN_GOES_NOW, DESIGNS_GO_NOW } from '@agent/orchestrator-conversations';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { autoTitle, byRecentActivity, cleanTitle, matchConversation, storedTitle, summarize, TITLE_MAX } from '@shared/conversations';
import { SMALL_WINDOW_TOKENS } from '@shared/context-usage';
import { estimateRequestTokens } from '@agent/budget';
import { ProjectSession } from '../../src/main/project/session';
import { DESIGN_UNREADABLE } from '../../src/main/project/session-branches';
import { activityHint, activityPhrase, cutFromRequest, matchExcerpt, runLabel } from '../../src/renderer/src/lib/conversations';

describe('conversation titles', () => {
  it('cuts a long first request at the end of a word, never mid-word', () => {
    const brief = 'Redesign the homepage hero for a calmer studio brand with warm photography and a booking button';
    const title = autoTitle(brief);
    expect(title).toBe('Redesign the homepage hero for a calmer studio brand with…');
    expect(brief.startsWith(title.slice(0, -1))).toBe(true);
    expect(autoTitle('Add a contact page')).toBe('Add a contact page');
    expect(autoTitle('  Two\nlines  of\ttext ')).toBe('Two lines of text');
    // A word running past the cut is kept whole while the title still fits; one longer than any title is cut.
    expect(autoTitle(`Use ${'y'.repeat(62)} as the hero link`)).toBe(`Use ${'y'.repeat(62)}…`);
    expect(autoTitle('x'.repeat(100))).toBe(`${'x'.repeat(60)}…`);
    expect(autoTitle('x'.repeat(70))).toBe('x'.repeat(70));
    // A one-word request that fits the longest title exactly is kept whole.
    expect(autoTitle('x'.repeat(TITLE_MAX))).toBe('x'.repeat(TITLE_MAX));
    // Punctuation the cut lands after is dropped before the ellipsis.
    expect(autoTitle(`${'word '.repeat(11)}end, then more words that run on past the cut`)).toBe(`${'word '.repeat(11)}end…`);
    // No dangling punctuation before the ellipsis.
    expect(autoTitle(`${'word '.repeat(10)}end, and then much more text that keeps going past the cut`)).not.toMatch(/[,\s]…$/);
  });

  it('goes by the title it was saved with, and never rebuilds one from its first request (#4312)', () => {
    const opening = 'Interview me about the Contact page so the copy sounds like our studio and not a template';
    const messages = [{ id: 'm_1', role: 'user', text: opening, time: '2026-11-20T09:00:00.000Z' }] as ChatMessage[];
    const stored = (title: string, with_: ChatMessage[]): Pick<Conversation, 'title' | 'messages'> => ({ title, messages: with_ });
    expect(storedTitle(stored(opening.slice(0, 60), messages))).toBe(opening.slice(0, 60));
    expect(storedTitle(stored('Contact interview', messages))).toBe('Contact interview');
    expect(storedTitle(stored('', []))).toBe('New conversation');
    expect(storedTitle(stored('', messages))).toBe('New conversation');
  });

  it('takes a typed name on one line, refusing an empty or overlong one', () => {
    expect(cleanTitle('  Homepage   brief\n')).toBe('Homepage brief');
    expect(cleanTitle('   ')).toBeNull();
    expect(cleanTitle(7)).toBeNull();
    expect(cleanTitle('a'.repeat(TITLE_MAX))).toBe('a'.repeat(TITLE_MAX));
    expect(cleanTitle('a'.repeat(TITLE_MAX + 1))).toBeNull();
    // Counted in characters, and composed: 41 emoji fit, and a decomposed accent comes back composed.
    expect(cleanTitle('🏺'.repeat(41))).toBe('🏺'.repeat(41));
    expect(cleanTitle('Cafe\u0301 brief')).toBe('Café brief');
  });
});

describe('finding a conversation', () => {
  const conv = (id: string, title: string, prompts: string[], updatedAt = '2026-11-20T09:00:00.000Z') => ({
    id,
    title,
    createdAt: '2026-11-20T08:00:00.000Z',
    updatedAt,
    prompts,
    replies: [] as string[],
    changes: [] as string[]
  });

  it('matches every word in its title or in anything the author asked, ignoring case and accents', () => {
    const keeper = conv('c_a', 'Homepage brief', [
      'Design the homepage for Café Lumière',
      'Make the hero photo warmer and add a terracotta accent'
    ]);
    expect(matchConversation(keeper, 'brief')).toMatchObject({ in: 'title', text: 'Homepage brief' });
    const found = matchConversation(keeper, 'TERRACOTTA accent');
    expect(found).toMatchObject({ in: 'prompt', text: 'Make the hero photo warmer and add a terracotta accent' });
    expect(found!.text.slice(found!.start, found!.end)).toBe('terracotta accent');
    // Words from different requests still find it, together.
    expect(matchConversation(keeper, 'lumiere warmer')).not.toBeNull();
    const accented = matchConversation(keeper, 'cafe lumiere');
    expect(accented!.text.slice(accented!.start, accented!.end)).toBe('Café Lumière');
    expect(matchConversation(keeper, 'terracotta navy')).toBeNull();
    expect(matchConversation(keeper, '   ')).toBeNull();
  });

  it('finds a word in the assistant’s reply, its result summary or a change label, after the title and requests', () => {
    const c = {
      title: 'DNS help',
      prompts: ['How do I point my domain?'],
      replies: ['Add a CNAME record for www pointing at the host.'],
      changes: ['Added the Pricing Table component']
    };
    const reply = matchConversation(c, 'cname')!;
    expect(reply.in).toBe('reply');
    expect(reply.text.slice(reply.start, reply.end)).toBe('CNAME');
    const change = matchConversation(c, 'pricing TABLE')!;
    expect(change.in).toBe('change');
    expect(change.text.slice(change.start, change.end)).toBe('Pricing Table');
    // The title or a request wins when it holds the phrase too.
    expect(matchConversation(c, 'domain')!.in).toBe('prompt');
    expect(matchConversation(c, 'dns')!.in).toBe('title');
    // Words may be split across a request and a reply.
    expect(matchConversation(c, 'domain cname')).not.toBeNull();
    // A query split across the title and a reply shows the reply, which the title alone would not explain.
    const split = matchConversation({ title: 'Homepage', prompts: [], replies: ['Add a CNAME record'], changes: [] }, 'homepage cname')!;
    expect(split.in).toBe('reply');
    expect(matchConversation({ title: 'x', prompts: [], replies: ['Die Maßnahmen'], changes: [] }, 'MASSNAHMEN')!.in).toBe('reply');
    expect(matchConversation(c, 'nothing here')).toBeNull();
    // Accents fold in a reply too.
    expect(matchConversation({ title: 'x', prompts: [], replies: ['Un café chaud'], changes: [] }, 'cafe')!.in).toBe('reply');
  });

  it('summarizes the replies, result summaries and change labels of assistant messages only', () => {
    const at = '2026-11-25T10:00:00.000Z';
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', text: 'Make a hero', time: at },
      {
        id: '2',
        role: 'assistant',
        text: 'Done, the hero is in.',
        time: at,
        result: {
          status: 'completed',
          summary: 'Built a hero',
          changes: [{ label: 'Added Hero section' }],
          validation: [],
          canUndo: true
        } as ChatMessage['result']
      }
    ];
    const s = summarize({ id: 'a', title: 't', createdAt: at, messages } as unknown as Conversation);
    expect(s.prompts).toEqual(['Make a hero']);
    expect(s.replies).toEqual(['Done, the hero is in.', 'Built a hero']);
    expect(s.changes).toEqual(['Added Hero section']);
  });

  it('reads each @mention as its name, never its token, in what the list shows and searches', () => {
    const at = '2026-11-25T10:00:00.000Z';
    const posts = mentionToken({ kind: 'collection', collectionId: 'posts', label: 'Policy Briefings' });
    const lanes = mentionToken({ kind: 'page', pageId: 'pg_8swgtvf1', label: 'Protected Lanes' });
    const request = `Summarise ${posts} for the readers of the page we keep about our streets, then link ${lanes}`;
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', text: request, time: at },
      {
        id: '2',
        role: 'assistant',
        text: `Linked ${lanes}.`,
        time: at,
        result: {
          status: 'completed',
          summary: `Summarised ${posts}`,
          changes: [{ label: `Linked ${lanes}` }],
          validation: [],
          canUndo: true
        } as ChatMessage['result']
      }
    ];
    const s = summarize({ id: 'a', title: autoTitle(plainMentions(request)), createdAt: at, messages } as Conversation);
    const plain = 'Summarise @Policy Briefings for the readers of the page we keep about our streets, then link @Protected Lanes';
    expect(s.prompts).toEqual([plain]);
    expect(s.replies).toEqual(['Linked @Protected Lanes.', 'Summarised @Policy Briefings']);
    expect(s.changes).toEqual(['Linked @Protected Lanes']);
    // The title cut from the request is still its beginning, which is what lets the list show the request whole.
    expect(s.title.endsWith('…')).toBe(true);
    expect(cutFromRequest(s)).toBe(true);
    // A name the author gave is theirs, even when it reads like a cut of the request.
    expect(cutFromRequest({ ...s, named: true })).toBe(false);
    // A search finds the name shown, not the IDs behind it.
    expect(matchConversation(s, 'protected lanes')!.text).toBe(plain);
    expect(matchConversation(s, 'pg_8swgtvf1')).toBeNull();
    expect(matchConversation(s, 'collection:posts')).toBeNull();
  });

  it('reads a request ending in an ellipsis of its own as whole, not cut', () => {
    const at = '2026-11-25T10:00:00.000Z';
    const text = `${mentionToken({ kind: 'collection', collectionId: 'posts', label: 'Policy Briefings' })}…`;
    const s = summarize({
      id: 'a',
      title: autoTitle(plainMentions(text)),
      createdAt: at,
      messages: [{ id: '1', role: 'user', text, time: at }]
    } as Conversation);
    expect(s.title).toBe('@Policy Briefings…');
    expect(s.prompts).toEqual(['@Policy Briefings…']);
    expect(cutFromRequest(s)).toBe(false);
  });

  it('marks a match as written: a decomposed accent, a ligature and a final sigma', () => {
    const decomposed = 'Cafe\u0301 opening hours';
    const m = matchConversation({ title: 'x', prompts: [decomposed] }, 'café opening')!;
    expect(decomposed.slice(m.start, m.end)).toBe(decomposed.slice(0, 'Cafe\u0301 opening'.length));
    // A match ending on a letter takes its accent along.
    const end = matchConversation({ title: 'x', prompts: [decomposed] }, 'cafe')!;
    expect(decomposed.slice(end.start, end.end)).toBe('Cafe\u0301');
    const lig = matchConversation({ title: 'Our o\uFB03ce', prompts: [] }, 'f')!;
    expect(lig.end).toBeGreaterThan(lig.start);
    expect('Our o\uFB03ce'.slice(lig.start, lig.end)).toBe('\uFB03');
    // Part of a ligature carrying an accent takes the accent too.
    const ligAccent = matchConversation({ title: 'o\uFB03\u0301', prompts: [] }, 'f')!;
    expect('o\uFB03\u0301'.slice(ligAccent.start, ligAccent.end)).toBe('\uFB03\u0301');
    expect(matchConversation({ title: 'ΚΑΦΕΣ', prompts: [] }, 'καφες')).not.toBeNull();
    // Words found nowhere in the title, requests, replies or changes match nothing.
    expect(matchConversation({ title: 'Homepage', prompts: ['Write a brief'] }, 'terracotta')).toBeNull();
  });

  it('lists the conversation continued most recently first, then the one started later', () => {
    const list = [
      conv('c_old', 'Started first, continued today', [], '2026-11-25T10:00:00.000Z'),
      conv('c_new', 'Started later, idle since', [], '2026-11-22T10:00:00.000Z')
    ];
    expect(
      [...list]
        .reverse()
        .sort(byRecentActivity)
        .map((c) => c.id)
    ).toEqual(['c_old', 'c_new']);
    const tie = [
      { ...conv('c_a', 'A', [], '2026-11-22T10:00:00.000Z'), createdAt: '2026-11-20T08:00:00.000Z' },
      { ...conv('c_b', 'B', [], '2026-11-22T10:00:00.000Z'), createdAt: '2026-11-21T08:00:00.000Z' }
    ];
    expect(tie.sort(byRecentActivity).map((c) => c.id)).toEqual(['c_b', 'c_a']);
  });

  it('summarizes a stored conversation by its latest message and every request', () => {
    const c: Conversation = {
      id: 'c_s',
      title: 'First',
      createdAt: '2026-11-20T08:00:00.000Z',
      messages: [
        { id: 'm_1', role: 'user', text: 'First', time: '2026-11-20T08:00:00.000Z' },
        { id: 'm_2', role: 'assistant', text: 'Done', time: '2026-11-20T08:00:05.000Z' },
        { id: 'm_3', role: 'user', text: '', time: '2026-11-21T08:00:00.000Z' },
        { id: 'm_4', role: 'user', text: 'Second', time: '2026-11-24T08:00:00.000Z' },
        // The reply is the latest activity, and a time that can't be read is not.
        { id: 'm_5', role: 'assistant', text: 'Done', time: '2026-11-24T08:00:09.000Z' },
        { id: 'm_6', role: 'assistant', text: 'Odd', time: 'yesterday-ish' }
      ]
    };
    expect(summarize(c)).toEqual({
      id: 'c_s',
      title: 'First',
      createdAt: c.createdAt,
      updatedAt: '2026-11-24T08:00:09.000Z',
      prompts: ['First', 'Second'],
      replies: ['Done', 'Done', 'Odd'],
      changes: []
    });
  });

  it('counts the requests a fork took from its parent, so the list shows its own and search still reads them all (#5433)', () => {
    const lineage = {
      rootId: 'c_root',
      parentId: 'c_mid',
      parentTitle: 'Bakery',
      throughMessageId: 'm_4',
      // Not the count of requests it took: a reply's number says nothing of the requests before it.
      turnNumber: 5,
      ancestorIds: ['c_root']
    };
    const at = (n: number) => `2026-11-20T08:00:0${n}.000Z`;
    const fork: Conversation = {
      id: 'c_f',
      title: 'Bakery',
      createdAt: at(0),
      lineage,
      messages: [
        // Taken from its parent, a blank request among them that no list counts.
        { id: 'm_1', role: 'user', text: 'Make a bakery site', time: at(1) },
        { id: 'm_2', role: 'assistant', text: 'Done', time: at(2) },
        { id: 'm_3', role: 'user', text: ' ', time: at(3) },
        // The same request asked twice counts twice.
        { id: 'm_3b', role: 'user', text: 'Make a bakery site', time: at(3) },
        { id: 'm_4', role: 'assistant', text: 'Done again', time: at(4) },
        // Its own.
        { id: 'm_5', role: 'user', text: 'Try a coastal palette', time: at(5) },
        { id: 'm_6', role: 'assistant', text: 'Coastal now', time: at(6) }
      ]
    };
    const s = summarize(fork);
    expect(s.prompts).toEqual(['Make a bakery site', 'Make a bakery site', 'Try a coastal palette']);
    expect(s.inherited).toBe(2);
    expect(s.prompts.slice(s.inherited)).toEqual(['Try a coastal palette']);
    // What it took from its parent is still found.
    expect(matchConversation(s, 'bakery site')?.in).toBe('prompt');
    // Fresh from its parent: every request is its parent's.
    const fresh = summarize({ ...fork, messages: fork.messages.slice(0, 5) });
    expect(fresh.inherited).toBe(fresh.prompts.length);
    expect(fresh.inherited).toBe(2);
    // A fork of the family's first conversation, with no ancestors before its parent, counts the same.
    expect(summarize({ ...fork, lineage: { ...lineage, parentId: 'c_root', ancestorIds: [] } }).inherited).toBe(2);
    // A reply it no longer holds (a damaged record) takes nothing for inherited; one never forked has none.
    expect(summarize({ ...fork, lineage: { ...lineage, throughMessageId: 'm_gone' } }).inherited).toBeUndefined();
    expect(summarize({ ...fork, lineage: undefined }).inherited).toBeUndefined();
  });
});

describe('how the list words a conversation', () => {
  const now = new Date(2026, 10, 25, 16, 30);
  it('says the time of day for today, so a day’s conversations read apart, and a date before that', () => {
    const today = activityHint(new Date(2026, 10, 25, 9, 5).toISOString(), now, 'en-GB');
    expect(today).toBe('9:05');
    expect(activityHint(new Date(2026, 10, 25, 14, 40).toISOString(), now, 'en-GB')).not.toBe(today);
    expect(activityHint(new Date(2026, 10, 24, 23, 0).toISOString(), now, 'en-GB')).toBe('Yesterday');
    expect(activityHint(new Date(2026, 10, 20, 12, 0).toISOString(), now, 'en-GB')).toBe('20 Nov');
    expect(activityHint(new Date(2025, 10, 20, 12, 0).toISOString(), now, 'en-GB')).toBe('20 Nov 2025');
    expect(activityHint('not a date', now)).toBe('');
    expect(activityPhrase('not a date', now)).toBe('');
    expect(activityPhrase(new Date(2026, 10, 25, 9, 5).toISOString(), now, 'en-GB')).toBe('today at 9:05');
    expect(activityPhrase(new Date(2026, 10, 24, 9, 5).toISOString(), now, 'en-GB')).toBe('yesterday');
    expect(activityPhrase(new Date(2026, 10, 20, 9, 5).toISOString(), now, 'en-GB')).toBe('on 20 Nov');
  });

  it('shows a match deep in a long request where it is, with a few words either side', () => {
    const text = `${'Start with a long opening about the studio and its classes. '.repeat(4)}Then add a terracotta accent to the hero.\nKeep the rest.`;
    const m = matchConversation({ title: 'Homepage', prompts: [text] }, 'terracotta accent')!;
    const x = matchExcerpt(m, 30);
    expect(x.hit).toBe('terracotta accent');
    expect(x.before.startsWith('…')).toBe(true);
    expect(x.before.endsWith('add a ')).toBe(true);
    expect(x.after).toBe(' to the hero. Keep the rest.');
    // A match at the start has nothing cut before it.
    const first = matchExcerpt(matchConversation({ title: 'x', prompts: ['Terracotta everywhere, please'] }, 'terracotta')!);
    expect(first).toEqual({ before: '', hit: 'Terracotta', after: ' everywhere, please' });
    // A long tail is cut at a word, with an ellipsis.
    const tail = matchExcerpt(
      matchConversation({ title: 'x', prompts: [`Terracotta ${'and more words '.repeat(10)}`] }, 'terracotta')!,
      20
    );
    expect(tail.after.endsWith('…')).toBe(true);
    expect(tail.after.length).toBeLessThan(25);
  });
});

/** Each model turn answers at once, unless the test holds it at its gate. */
class Adapter implements AgentModelAdapter {
  hold = false;
  /** A held turn that fails, once released, the way a provider that refuses the key does. */
  fail = false;
  /** Turns answered as written, before any default one. */
  script: ModelEvent[][] = [];
  /** Every request the model was sent, in order. */
  seen: CanonicalModelRequest[] = [];
  private gates: Array<() => void> = [];
  /** The model's context window. */
  window = 100000;
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: this.window,
      maxOutputTokens: 32000
    };
  }
  get waiting() {
    return this.gates.length > 0;
  }
  release() {
    this.gates.splice(0).forEach((r) => r());
  }
  async *streamTurn(request: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.seen.push(request);
    const scripted = this.script.shift();
    if (scripted) return yield* scripted;
    yield { type: 'text', delta: 'Done.' };
    if (this.hold) await new Promise<void>((r) => this.gates.push(r));
    if (this.fail) return yield { type: 'error', code: 'auth', message: 'The API key was refused.' };
    yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
  }
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'so-conversations-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('blank', 'Studio', false));
  sessions.push(session);
  const adapter = new Adapter();
  const events: AiEvent[] = [];
  /** The share of the window at which a request compacts its conversation first, as Settings has it (#4543). */
  const settings = { autoCompact: null as number | 'off' | null };
  const make = () =>
    new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
      autoCompact: async () => settings.autoCompact,
      emit: (e: AiEvent) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: () => undefined
    });
  const orch = make();
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const chatDir = join(dir, '.siteorigin', 'sessions', 'chat');
  const file = (id: string) => join(chatDir, `${id}.json`);
  const stored = (id: string) => JSON.parse(readFileSync(file(id), 'utf8')) as Conversation;
  /** Send a request in the open conversation and wait for it to end and be saved. */
  const ask = async (text: string, o = orch) => {
    const conv = (await o.loadConversations()).active;
    const r = await o.send(text, ctx, conv.id);
    expect(r).toMatchObject({ ok: true });
    await until(() => !o.busy, 'the request to finish');
    await until(
      () =>
        existsSync(file(conv.id)) &&
        stored(conv.id)
          .messages.filter((m) => m.role === 'user')
          .at(-1)?.text === text,
      'the transcript to be saved'
    );
    return conv.id;
  };
  /** A conversation as an earlier session left it on disk. */
  const write = (c: Conversation) => {
    mkdirSync(chatDir, { recursive: true });
    writeFileSync(file(c.id), JSON.stringify(c));
  };
  return { dir, session, adapter, orch, make, ctx, file, stored, ask, write, chatDir, settings, events };
}

const thread = (id: string, prompts: Array<[string, string]>): Conversation => ({
  id,
  // As the orchestrator names a conversation by its first request.
  title: autoTitle(prompts[0][0]),
  createdAt: prompts[0][1],
  messages: prompts.flatMap(([text, time], i) => [
    { id: `m_${id}u${i}`, role: 'user' as const, text, time },
    {
      id: `m_${id}a${i}`,
      role: 'assistant' as const,
      text: 'Done.',
      time,
      runId: `run_${id}${i}`,
      result: { status: 'no-changes' as const, summary: 'Done.', changes: [], validation: [], canUndo: false }
    }
  ])
});

/** Hold the orchestrator's queue of conversation file changes until released, so the next ones wait behind it. */
function hold(orch: Orchestrator): () => void {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  void (orch as unknown as { queueFileChange(change: () => Promise<void>): Promise<void> }).queueFileChange(() => held);
  return release;
}

describe('managing conversations (#235)', () => {
  it('lists conversations by their latest activity, so one continued today comes first', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage for the studio', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Design a calm homepage for the bakery', '2026-11-22T09:00:00.000Z']]));
    // Started first, continued last: it leads, and it is the one that opens when none is open yet.
    env.write(
      thread('c_brief0', [
        ['Plan the gallery page', '2026-11-18T09:00:00.000Z'],
        ['Add captions', '2026-11-23T09:00:00.000Z']
      ])
    );
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(['c_brief0', 'c_brief2', 'c_brief1']);
    expect((await env.orch.loadConversations()).active.id).toBe('c_brief0');
    await env.orch.openConversation('c_brief1');
    await env.ask('Make the studio hero warmer');
    const { list } = await env.orch.loadConversations();
    expect(list.map((c) => c.id)).toEqual(['c_brief1', 'c_brief0', 'c_brief2']);
    expect(list[0]).toMatchObject({
      title: 'Design a calm homepage for the studio',
      prompts: ['Design a calm homepage for the studio', 'Make the studio hero warmer']
    });
    expect(Date.parse(list[0].updatedAt)).toBeGreaterThan(Date.parse('2026-11-24T00:00:00.000Z'));
  });

  it('reads back only valid, bounded Help sources from a stored answer, and a fork keeps them (#5815)', async () => {
    const env = await setup();
    const c = thread('c_helpsrc', [['How do I import my old site from WordPress?', '2026-11-20T09:00:00.000Z']]);
    const answer = c.messages[1];
    answer.result!.helpSources = [
      { ref: 'importing.wordpress#existing-project' },
      { ref: 'importing.wordpress#existing-project' },
      { ref: 'javascript:alert(1)' },
      { ref: 'help:importing.wordpress' },
      'importing.wordpress',
      { ref: 'x'.repeat(300) },
      { ref: 'history.versions#saved-versions', label: 'Open anything' },
      { ref: 'importing.wordpress' },
      { ref: 'editing.first-edits' }
    ] as never;
    const other = thread('c_helpbad', [['What is Studio?', '2026-11-21T09:00:00.000Z']]);
    other.messages[1].result!.helpSources = { ref: 'importing.wordpress' } as never;
    // Only an assistant's answer cites Help, whatever role a message claims.
    Object.assign(other.messages[0], {
      role: 'tool',
      result: {
        status: 'completed',
        summary: '',
        changes: [],
        validation: [],
        canUndo: false,
        helpSources: [{ ref: 'importing.wordpress' }]
      }
    });
    env.write(c);
    env.write(other);
    const opened = await env.orch.openConversation('c_helpsrc');
    const cited = [
      { ref: 'importing.wordpress#existing-project' },
      { ref: 'history.versions#saved-versions' },
      { ref: 'importing.wordpress' }
    ];
    expect(opened.messages[1].result?.helpSources).toEqual(cited);
    const fork = await env.orch.forkConversation('c_helpsrc', { throughMessageId: answer.id });
    expect(fork.messages.at(-1)?.result?.helpSources).toEqual(cited);
    expect(env.stored(fork.id).messages.at(-1)?.result?.helpSources).toEqual(cited);
    const bad = await env.orch.openConversation('c_helpbad');
    expect(bad.messages[1].result).not.toHaveProperty('helpSources');
    expect(bad.messages[0].result).not.toHaveProperty('helpSources');
  });

  it('names a new conversation by its first request, cut at a word', async () => {
    const env = await setup();
    const id = await env.ask('Write a homepage design brief for a ceramics studio that sells online and runs weekend workshops');
    expect(env.stored(id).title).toBe('Write a homepage design brief for a ceramics studio that…');
    // The editor's header is told the name with the request, not left on "New conversation" (#4312).
    const named = env.events.filter((e) => e.kind === 'message' && e.title !== undefined);
    expect(named.map((e) => [e.message?.role, e.title])).toEqual([['user', 'Write a homepage design brief for a ceramics studio that…']]);
    await env.ask('Make it shorter');
    expect(env.events.filter((e) => e.kind === 'message' && e.title !== undefined)).toHaveLength(1);
  });

  it('renames the open conversation and another one; the names are kept across a reopen and by later requests', async () => {
    const env = await setup();
    env.write(thread('c_other1', [['Interview me about the Contact page', '2026-11-20T09:00:00.000Z']]));
    await env.orch.newConversation();
    const keeper = await env.ask('Design a calm homepage for the studio');
    const revision = env.session.revision;
    const history = env.session.historyInfo();

    expect(await env.orch.renameConversation(keeper, '  Homepage   keeper ')).toEqual({ id: keeper, title: 'Homepage keeper' });
    expect((await env.orch.loadConversations()).active).toMatchObject({ id: keeper, title: 'Homepage keeper', named: true });
    await until(() => env.stored(keeper).title === 'Homepage keeper', 'the name to be saved');
    expect(env.stored(keeper).named).toBe(true);
    await env.orch.renameConversation('c_other1', 'Contact interview');
    expect(env.stored('c_other1')).toMatchObject({ title: 'Contact interview', named: true });
    // Its messages are as they were.
    expect(env.stored('c_other1').messages.map((m) => m.text)).toEqual(['Interview me about the Contact page', 'Done.']);

    // A later request never renames it.
    await env.ask('Make the hero warmer');
    expect(env.stored(keeper).title).toBe('Homepage keeper');

    const reopened = env.make();
    const { list } = await reopened.loadConversations();
    expect(Object.fromEntries(list.map((c) => [c.id, c.title]))).toEqual({ [keeper]: 'Homepage keeper', c_other1: 'Contact interview' });
    // Even a name that reads like the placeholder is the author's.
    await env.orch.renameConversation(keeper, 'New conversation');
    await env.ask('One more change');
    expect(env.stored(keeper)).toMatchObject({ title: 'New conversation', named: true });
    // Naming touched neither the site nor its undo history (the later requests' designs are kept, #5173).
    expect(env.session.revision).toBe(revision);
    expect(env.session.historyInfo()).toEqual({ ...history, turnStates: expect.any(String) });
  });

  it('refuses an empty name, an unknown conversation and a name for a project open read-only', async () => {
    const env = await setup();
    const id = await env.ask('Design a calm homepage');
    await expect(env.orch.renameConversation(id, '   ')).rejects.toThrow(/needs some text/);
    await expect(env.orch.renameConversation('c_missing1', 'Name')).rejects.toThrow();
    await expect(env.orch.renameConversation('../escape', 'Name')).rejects.toThrow(/Unknown conversation/);
    await expect(env.orch.deleteConversation('../escape')).rejects.toThrow(/Unknown conversation/);
    await expect(env.orch.deleteConversation(7 as unknown as string)).rejects.toThrow(/Unknown conversation/);
    expect(env.stored(id).title).toBe('Design a calm homepage');
    env.session.readOnly = { reason: 'Another app is editing this project.', canUnlock: false } as typeof env.session.readOnly;
    await expect(env.orch.renameConversation(id, 'Keeper')).rejects.toThrow(/Another app/);
    await expect(env.orch.deleteConversation(id)).rejects.toThrow(/Another app/);
    env.session.readOnly = null;
    expect(env.stored(id).title).toBe('Design a calm homepage');
    expect(existsSync(env.file(id))).toBe(true);
  });

  it('deletes only the chosen conversation: the others, the site and its undo history stay', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage for the studio', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Design a calm homepage for the studio shop', '2026-11-21T09:00:00.000Z']]));
    env.write(thread('c_experiment1', [['Interview me about the Contact page', '2026-11-22T09:00:00.000Z']]));
    await env.orch.openConversation('c_brief1');
    const revision = env.session.revision;
    const history = env.session.historyInfo();
    const pages = structuredClone(env.session.state.pages);

    const active = await env.orch.deleteConversation('c_experiment1');
    expect(active.id).toBe('c_brief1');
    expect(readdirSync(env.chatDir).sort()).toEqual(['c_brief1.json', 'c_brief2.json']);
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(['c_brief2', 'c_brief1']);
    await expect(env.orch.openConversation('c_experiment1')).rejects.toThrow();
    expect(env.session.revision).toBe(revision);
    expect(env.session.historyInfo()).toEqual(history);
    expect(env.session.state.pages).toEqual(pages);
  });

  it('deleting the open conversation leaves a new one open; nothing is renamed or deleted while a request runs', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    await env.orch.newConversation();
    const open = await env.ask('Try an interview experiment');
    env.adapter.hold = true;
    const r = await env.orch.send('Keep going', env.ctx, open);
    expect(r.ok).toBe(true);
    await until(() => env.adapter.waiting, 'the request to stream');
    // A request saves its conversation when it ends, so neither it nor another changes meanwhile.
    await expect(env.orch.deleteConversation(open)).rejects.toThrow(/Wait for the AI to finish before deleting/);
    await expect(env.orch.deleteConversation('c_brief1')).rejects.toThrow(/Wait for the AI to finish/);
    await expect(env.orch.renameConversation(open, 'Experiment')).rejects.toThrow(/Wait for the AI to finish before renaming/);
    await expect(env.orch.renameConversation('c_brief1', 'Keeper')).rejects.toThrow(/Wait for the AI to finish/);
    expect(existsSync(env.file('c_brief1'))).toBe(true);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');

    const fresh = await env.orch.deleteConversation(open);
    expect(fresh).toMatchObject({ title: 'New conversation', messages: [] });
    expect(fresh.id).not.toBe(open);
    expect(existsSync(env.file(open))).toBe(false);
    expect(existsSync(env.file('c_brief1'))).toBe(true);
    // A message written in the deleted conversation is not sent into another.
    expect(await env.orch.send('Sent late', env.ctx, open)).toMatchObject({ ok: false });
  });

  it('a delete asked for while a send is starting in that conversation lets no request in, and loses no other thread', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    await env.orch.newConversation();
    const open = await env.ask('Try an interview experiment');
    // The delete is under way (its file change queued) when a message written in that thread arrives.
    const deleting = env.orch.deleteConversation(open);
    expect(await env.orch.send('Sent while deleting', env.ctx, open)).toMatchObject({ ok: false });
    const fresh = await deleting;
    expect(fresh.id).not.toBe(open);
    expect(env.orch.busy).toBe(false);
    expect(existsSync(env.file(open))).toBe(false);
    expect(readdirSync(env.chatDir)).toEqual(['c_brief1.json']);
  });

  it('an open, rename and delete of one thread land in the order asked, so a deleted thread never comes back', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_gone1', [['Interview me about the Contact page', '2026-11-21T09:00:00.000Z']]));
    await env.orch.openConversation('c_brief1');
    // Rename first, then delete, asked for at once: each lands in turn, and the delete is the last word.
    const renamed = env.orch.renameConversation('c_gone1', 'Experiment');
    const deleted = env.orch.deleteConversation('c_gone1');
    await expect(renamed).resolves.toEqual({ id: 'c_gone1', title: 'Experiment' });
    await deleted;
    expect(existsSync(env.file('c_gone1'))).toBe(false);
    // Delete first, then a rename or an open: both find it gone.
    env.write(thread('c_gone2', [['Interview me again', '2026-11-21T09:00:00.000Z']]));
    const del2 = env.orch.deleteConversation('c_gone2');
    await expect(env.orch.renameConversation('c_gone2', 'Back again')).rejects.toThrow(/Unknown conversation/);
    await expect(env.orch.openConversation('c_gone2')).rejects.toThrow();
    await del2;
    expect(existsSync(env.file('c_gone2'))).toBe(false);
    // An open already reading when the delete is asked for: the open is refused, and the thread on screen stays.
    env.write(thread('c_gone3', [['Interview me once more', '2026-11-21T09:00:00.000Z']]));
    const release = hold(env.orch);
    const opening = env.orch.openConversation('c_gone3');
    const del3 = env.orch.deleteConversation('c_gone3');
    release();
    await expect(opening).rejects.toThrow(/deleted/);
    await del3;
    const { active, list } = await env.orch.loadConversations();
    expect(active.id).toBe('c_brief1');
    expect(list.map((c) => c.id)).toEqual(['c_brief1']);
    expect(existsSync(env.file('c_gone3'))).toBe(false);
  });

  it('a name given to the open conversation is saved with its messages, and a later request keeps it', async () => {
    const env = await setup();
    const open = await env.ask('Write an About page');
    await env.orch.renameConversation(open, 'About page');
    expect(env.stored(open)).toMatchObject({ title: 'About page', named: true });
    expect(env.stored(open).messages).toHaveLength(2);
    await env.ask('And a footer');
    expect(env.stored(open)).toMatchObject({ title: 'About page', named: true });
    expect(env.stored(open).messages).toHaveLength(4);
  });

  it('keeps an explicitly named chat across a switch and a restart, even before its first message', async () => {
    const env = await setup();
    const fresh = await env.orch.newConversation();
    expect(existsSync(env.file(fresh.id))).toBe(false);
    await env.orch.renameConversation(fresh.id, 'Footer ideas');
    expect(env.stored(fresh.id)).toMatchObject({ id: fresh.id, title: 'Footer ideas', named: true, messages: [] });
    const other = await env.orch.newConversation();
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual([fresh.id]);
    expect(existsSync(env.file(other.id))).toBe(false);
    const restarted = env.make();
    expect((await restarted.loadConversations()).active).toMatchObject({ id: fresh.id, title: 'Footer ideas', messages: [] });
    await env.ask('Suggest footer links', restarted);
    expect(env.stored(fresh.id)).toMatchObject({ title: 'Footer ideas', named: true });
  });

  it('saves the name even when a new chat is opened while the first rename waits to write', async () => {
    const env = await setup();
    const fresh = await env.orch.newConversation();
    const release = hold(env.orch);
    const renamed = env.orch.renameConversation(fresh.id, 'Early ideas');
    const next = await env.orch.newConversation();
    release();
    await renamed;
    expect((await env.orch.loadConversations()).active.id).toBe(next.id);
    expect(await env.orch.openConversation(fresh.id)).toMatchObject({ id: fresh.id, title: 'Early ideas', named: true, messages: [] });
  });

  it('a delete queued behind a transcript write lands after it, so the deleted file never comes back', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    await env.orch.newConversation();
    const first = await env.ask('Try an interview experiment');
    // The request ends while the queue is held, so its save waits; the author deletes it straight after.
    const release = hold(env.orch);
    expect((await env.orch.send('One more question', env.ctx, first)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the request to finish');
    const deleting = env.orch.deleteConversation(first);
    await new Promise((r) => setTimeout(r, 30));
    // Nothing is removed before the save queued ahead of it has run.
    expect(existsSync(env.file(first))).toBe(true);
    release();
    await deleting;
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(env.file(first))).toBe(false);
    expect((await env.make().loadConversations()).list.map((c) => c.id)).toEqual(['c_brief1']);
  });

  it('a request’s save queued after a rename never writes the old name back, and a failed rename leaves the next one standing', async () => {
    const env = await setup();
    const open = await env.ask('Write an About page');
    // The rename waits its turn; meanwhile a request runs and ends, its save queued behind the rename.
    let release = hold(env.orch);
    const renamed = env.orch.renameConversation(open, 'About page');
    expect((await env.orch.send('And a footer', env.ctx, open)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the request to finish');
    release();
    await renamed;
    // A list read waits its turn behind the request's own save: the file is final after it.
    await env.orch.loadConversations();
    expect(env.stored(open).messages).toHaveLength(4);
    expect(env.stored(open)).toMatchObject({ title: 'About page', named: true });

    // Two renames in a row, the first failing to save: the second is the name, in memory and on disk.
    release = hold(env.orch);
    // Only this conversation's next write fails; the project's own files are written as usual.
    const real = fsPromises.writeFile.bind(fsPromises) as (...a: unknown[]) => Promise<void>;
    let failed = false;
    const write = vi.spyOn(fsPromises, 'writeFile').mockImplementation(((path: unknown, ...rest: unknown[]) => {
      if (failed || !String(path).includes(`${open}.json`)) return real(path, ...rest);
      failed = true;
      return Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }));
    }) as typeof fsPromises.writeFile);
    const first = env.orch.renameConversation(open, 'Failed name');
    const second = env.orch.renameConversation(open, 'Final name');
    release();
    try {
      await expect(first).rejects.toThrow(/ENOSPC/);
      await expect(second).resolves.toEqual({ id: open, title: 'Final name' });
    } finally {
      write.mockRestore();
    }
    expect((await env.orch.loadConversations()).active.title).toBe('Final name');
    expect(env.stored(open).title).toBe('Final name');
  });

  it('a save queued before a rename keeps the name even after switching away, and a rename while a request runs is saved first', async () => {
    const env = await setup();
    const open = await env.ask('Write an About page');
    // Rename queued; a request ends and queues its save; the author starts a new conversation before either runs.
    let release = hold(env.orch);
    const renamed = env.orch.renameConversation(open, 'About page');
    expect((await env.orch.send('And a footer', env.ctx, open)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the request to finish');
    await env.orch.newConversation();
    release();
    await renamed;
    await env.orch.loadConversations();
    expect(env.stored(open)).toMatchObject({ title: 'About page', named: true });
    expect(env.stored(open).messages).toHaveLength(4);

    // Back in it: a rename asked for just before a request starts is written to the saved file when its turn
    // comes, before it is answered, and never with the running request's messages.
    await env.orch.openConversation(open);
    release = hold(env.orch);
    const renaming = env.orch.renameConversation(open, 'About and footer');
    env.adapter.hold = true;
    expect((await env.orch.send('And a contact form', env.ctx, open)).ok).toBe(true);
    await until(() => env.adapter.waiting, 'the request to stream');
    release();
    await renaming;
    expect(env.stored(open)).toMatchObject({ title: 'About and footer', named: true });
    expect(env.stored(open).messages).toHaveLength(4);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    await env.orch.loadConversations();
    expect(env.stored(open)).toMatchObject({ title: 'About and footer', named: true });
    expect(env.stored(open).messages).toHaveLength(6);
  });

  it('a first request that reads “New conversation” stays the title after the next one', async () => {
    const env = await setup();
    const open = await env.ask('New conversation');
    await env.ask('Add a gallery page');
    expect(env.stored(open).title).toBe('New conversation');
    expect(env.stored(open).named).toBeUndefined();
  });

  it('a delete that fails leaves the save queued before it to land, and one already under way refuses a second', async () => {
    const env = await setup();
    const open = await env.ask('Try an interview experiment');
    const release = hold(env.orch);
    expect((await env.orch.send('One more question', env.ctx, open)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the request to finish');
    const rm = vi
      .spyOn(fsPromises, 'rm')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    try {
      const deleting = env.orch.deleteConversation(open);
      await expect(env.orch.deleteConversation(open)).rejects.toThrow(/already being deleted/);
      release();
      await expect(deleting).rejects.toThrow(/EPERM/);
    } finally {
      rm.mockRestore();
    }
    // The request that ended before the delete was asked for reached the disk.
    expect(
      env
        .stored(open)
        .messages.map((m) => m.text)
        .filter((t, i) => i % 2 === 0)
    ).toEqual(['Try an interview experiment', 'One more question']);
  });

  it('a delete that fails leaves the conversation listed, open and saved, and can be tried again', async () => {
    const env = await setup();
    const open = await env.ask('Try an interview experiment');
    const rm = vi
      .spyOn(fsPromises, 'rm')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    try {
      await expect(env.orch.deleteConversation(open)).rejects.toThrow(/EPERM/);
    } finally {
      rm.mockRestore();
    }
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual([open]);
    expect((await env.orch.loadConversations()).active.id).toBe(open);
    // Its next request is saved as usual.
    await env.ask('Keep going');
    expect(env.stored(open).messages).toHaveLength(4);
    await env.orch.deleteConversation(open);
    expect(existsSync(env.file(open))).toBe(false);
  });

  it('nothing is renamed or deleted while the whole history is being cleared', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    await env.orch.openConversation('c_brief1');
    const release = hold(env.orch);
    const clearing = env.orch.clearHistory();
    await expect(env.orch.renameConversation('c_brief1', 'Keeper')).rejects.toThrow(/being cleared/);
    await expect(env.orch.deleteConversation('c_brief1')).rejects.toThrow(/being cleared/);
    release();
    await clearing;
    await new Promise((r) => setTimeout(r, 30));
    // The clear is the last word: no rename brought the thread back.
    expect(existsSync(env.chatDir)).toBe(false);
  });

  it('a rename or delete waiting its turn while the project becomes read-only is refused, and changes nothing', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Design a calm homepage for the shop', '2026-11-21T09:00:00.000Z']]));
    await env.orch.openConversation('c_brief1');
    const before = readFileSync(env.file('c_brief2'), 'utf8');
    const release = hold(env.orch);
    const renamingOpen = env.orch.renameConversation('c_brief1', 'Keeper');
    const renaming = env.orch.renameConversation('c_brief2', 'Shop');
    const deleting = env.orch.deleteConversation('c_brief2');
    env.session.readOnly = { reason: 'Another app is editing this project.', canUnlock: false } as typeof env.session.readOnly;
    release();
    await expect(renamingOpen).rejects.toThrow(/Another app/);
    await expect(renaming).rejects.toThrow(/Another app/);
    await expect(deleting).rejects.toThrow(/Another app/);
    env.session.readOnly = null;
    expect(readFileSync(env.file('c_brief2'), 'utf8')).toBe(before);
    expect((await env.orch.loadConversations()).active.title).toBe('Design a calm homepage');
  });

  it('deleting the conversation whose request edited the site keeps the edit and its step in History, which still undoes', async () => {
    const env = await setup();
    const rename = { type: 'site.update', name: 'Kiln and Clay' };
    env.adapter.script.push(
      [
        {
          type: 'done',
          stopReason: 'tool_use',
          text: '',
          toolCalls: [
            {
              id: 'r1',
              name: 'apply_operations',
              arguments: JSON.stringify({
                expectedRevision: env.session.revision,
                scope: { kind: 'site', targetIds: [] },
                operations: [rename]
              })
            }
          ]
        }
      ],
      [
        { type: 'text', delta: 'Renamed the site.' },
        { type: 'done', stopReason: 'end', text: 'Renamed the site.', toolCalls: [] }
      ]
    );
    const open = await env.ask('Rename the site to Kiln and Clay');
    expect(env.session.state.site.name).toBe('Kiln and Clay');
    const steps = env.session.historyInfo();
    const step = steps.entries.filter((e) => e.applied).at(-1)!;
    expect(step.runId).toBeTruthy();

    const fresh = await env.orch.deleteConversation(open);
    expect(fresh.messages).toEqual([]);
    expect(existsSync(env.file(open))).toBe(false);
    expect(env.session.state.site.name).toBe('Kiln and Clay');
    expect(env.session.historyInfo()).toEqual(steps);
    expect((await env.session.undo()).ok).toBe(true);
    expect(env.session.state.site.name).toBe('Studio');
  });
});

describe('organizing conversations (#4546)', () => {
  const organized = {
    sections: [{ id: 's_homepage', name: 'Homepage', ids: ['c_brief1'] }],
    inbox: [],
    pinned: ['c_brief1'],
    archived: ['c_brief2']
  };

  it('saves sections, pins and the archive beside the conversations, and lists them with the conversations', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Plan the gallery page', '2026-11-21T09:00:00.000Z']]));
    const first = await env.orch.loadConversations();
    expect(first.organization).toEqual({ sections: [], inbox: [], pinned: [], archived: [] });
    const saved = await env.orch.organizeConversations({ ...organized, junk: true, pinned: ['c_brief1', '../escape'] }, first.revision);
    expect(saved).toEqual({ organization: organized, revision: first.revision + 1 });
    expect(await env.orch.loadConversations()).toMatchObject({ organization: organized, revision: saved.revision });
    // One made from the list read before that save is refused: it would undo it.
    await expect(env.orch.organizeConversations(organized, first.revision)).rejects.toThrow(/changed meanwhile/);
    // Its own file: no conversation's file changes, and it is never listed as a conversation.
    expect(env.stored('c_brief1')).toEqual(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    expect(readdirSync(env.chatDir).sort()).toEqual(['c_brief1.json', 'c_brief2.json', 'organization.json']);
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(['c_brief2', 'c_brief1']);
    // A fresh opening of the project reads it back.
    expect((await env.make().loadConversations()).organization).toEqual(organized);
  });

  it('never writes a conversation deleted ahead of it in the queue back into the organization', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Plan the gallery page', '2026-11-21T09:00:00.000Z']]));
    const { revision } = await env.orch.loadConversations();
    const release = hold(env.orch);
    const deleting = env.orch.deleteConversation('c_brief2');
    // Made from a list that still has the archived thread, and queued behind its delete.
    const stale = {
      sections: [{ id: 's_homepage', name: 'Homepage', ids: ['c_brief1'] }],
      inbox: ['c_brief2'],
      pinned: ['c_brief2', 'c_brief1'],
      archived: ['c_brief2']
    };
    const saving = env.orch.organizeConversations(stale, revision);
    release();
    await deleting;
    // Out of every list: the order of those in no section, the pins and the archive.
    const kept = { ...organized, archived: [] };
    expect((await saving).organization).toEqual(kept);
    expect(JSON.parse(readFileSync(join(env.chatDir, 'organization.json'), 'utf8'))).toEqual(kept);
  });

  it('reads a broken organization file as an empty one', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    writeFileSync(join(env.chatDir, 'organization.json'), '{ not json');
    const { list, organization } = await env.orch.loadConversations();
    expect(list.map((c) => c.id)).toEqual(['c_brief1']);
    expect(organization).toEqual({ sections: [], inbox: [], pinned: [], archived: [] });
  });

  it('organizes while a request runs, and the request’s save never writes over it', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    await env.orch.openConversation('c_brief1');
    env.adapter.hold = true;
    expect(await env.orch.send('Keep going', env.ctx, 'c_brief1')).toMatchObject({ ok: true });
    await until(() => env.adapter.waiting, 'the request to stream');
    await env.orch.organizeConversations({ ...organized, archived: [] }, (await env.orch.loadConversations()).revision);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    await until(() => env.stored('c_brief1').messages.length > 2, 'the transcript to be saved');
    expect((await env.orch.loadConversations()).organization.pinned).toEqual(['c_brief1']);
  });

  it('refuses a read-only project, a clear under way, and never brings back a deleted conversation', async () => {
    const env = await setup();
    env.write(thread('c_brief1', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]));
    env.write(thread('c_brief2', [['Plan the gallery page', '2026-11-21T09:00:00.000Z']]));
    const { revision } = await env.orch.loadConversations();
    env.session.readOnly = { reason: 'Another app is editing this project.', canUnlock: false } as typeof env.session.readOnly;
    await expect(env.orch.organizeConversations(organized, revision)).rejects.toThrow(/Another app/);
    env.session.readOnly = null;
    expect(existsSync(join(env.chatDir, 'organization.json'))).toBe(false);

    await env.orch.deleteConversation('c_brief2');
    const saved = await env.orch.organizeConversations(organized, revision);
    expect(saved.organization.archived).toEqual([]);

    const release = hold(env.orch);
    const clearing = env.orch.clearHistory();
    await expect(env.orch.organizeConversations(organized, saved.revision)).rejects.toThrow(/being cleared/);
    release();
    await clearing;
    // Clear history takes the organization with the conversations.
    expect(existsSync(env.chatDir)).toBe(false);
    expect((await env.orch.loadConversations()).organization.sections).toEqual([]);
    // A list read before the clear can't bring its sections back, even once the clear is done.
    await expect(env.orch.organizeConversations(organized, saved.revision)).rejects.toThrow(/changed meanwhile/);
    expect(existsSync(env.chatDir)).toBe(false);
  });
});

describe('a run saves the conversation it was sent in (#1122)', () => {
  /** Another thread made the open one while a request in `first` runs, the way a thread switch mid-run would. */
  const switchMidRun = (env: Awaited<ReturnType<typeof setup>>) => {
    const other = thread('c_other', [['Plan the gallery page', '2026-11-20T09:00:00.000Z']]);
    env.write(other);
    const before = readFileSync(env.file(other.id), 'utf8');
    (env.orch as unknown as { conversation: Conversation }).conversation = structuredClone(other);
    return { id: other.id, before };
  };

  for (const end of ['finishes', 'is stopped', 'fails'] as const) {
    it(`a request that ${end} after the open thread changed saves its turn in its own transcript, and no other`, async () => {
      const env = await setup();
      const first = await env.ask('Write an About page');
      env.adapter.hold = true;
      env.adapter.fail = end === 'fails';
      const r = await env.orch.send('And a footer', env.ctx, first);
      expect(r.ok).toBe(true);
      await until(() => env.adapter.waiting, 'the request to stream');
      const other = switchMidRun(env);
      if (end === 'is stopped') {
        const stopping = env.orch.stopRun(r.runId!);
        env.adapter.release();
        await stopping;
      } else env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      // A list read waits its turn behind the request's own save.
      await env.orch.loadConversations();
      const saved = env.stored(first);
      expect(saved.messages.map((m) => m.text).slice(0, 3)).toEqual(['Write an About page', 'Done.', 'And a footer']);
      expect(saved.messages).toHaveLength(4);
      expect(saved.messages[3]).toMatchObject({
        role: 'assistant',
        runId: r.runId,
        result: { status: { finishes: 'no-changes', 'is stopped': 'cancelled', fails: 'failed' }[end] }
      });
      expect(readFileSync(env.file(other.id), 'utf8')).toBe(other.before);
    });
  }

  it('a request still ending when its project closes writes nothing, into that project or the next', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    const before = readFileSync(env.file(first), 'utf8');
    env.adapter.hold = true;
    expect((await env.orch.send('And a footer', env.ctx, first)).ok).toBe(true);
    await until(() => env.adapter.waiting, 'the request to stream');
    env.orch.reset();
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    await env.orch.loadConversations();
    expect(readFileSync(env.file(first), 'utf8')).toBe(before);
    expect(readdirSync(env.chatDir).filter((f) => f.endsWith('.json'))).toEqual([`${first}.json`]);
  });

  it('a request whose save was still queued when its project closed writes nothing once the queue moves on', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    const before = readFileSync(env.file(first), 'utf8');
    // The request ends while the queue is held, so its save waits; the project closes before its turn comes.
    const release = hold(env.orch);
    expect((await env.orch.send('And a footer', env.ctx, first)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the request to finish');
    const queued = (env.orch as unknown as { saving: Promise<void> }).saving;
    env.orch.reset();
    release();
    await queued;
    expect(readFileSync(env.file(first), 'utf8')).toBe(before);
    expect(readdirSync(env.chatDir)).toEqual([`${first}.json`]);
  });

  it('closing the project stops a running request and waits for its turn to be saved, even behind other writes', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    env.adapter.hold = true;
    const r = await env.orch.send('And a footer', env.ctx, first);
    await until(() => env.adapter.waiting, 'the request to stream');
    // An earlier change to the stored conversations is still under way when the close begins.
    const release = hold(env.orch);
    let closed = false;
    const closing = env.orch.close().then(() => (closed = true));
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to stop');
    // No request starts while the close waits: it would run on past it, unstopped.
    expect(await env.orch.send('And a contact form', env.ctx, first)).toMatchObject({ ok: false, message: 'The project is closing.' });
    await new Promise((r) => setTimeout(r, 30));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(env.stored(first).messages).toHaveLength(4);
    expect(env.stored(first).messages[3]).toMatchObject({ runId: r.runId, result: { status: 'cancelled' } });
    expect(env.orch.conversation).toBeNull();

    // With no request running, the close still waits for a change to the stored conversations under way...
    let release2 = hold(env.orch);
    closed = false;
    const again = env.orch.close().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(closed).toBe(false);
    release2();
    await again;
    // ...but never past its deadline, and one that ended badly never keeps the project from closing.
    await env.orch.openConversation(first);
    release2 = hold(env.orch);
    const failed = Promise.reject(new Error('rollback threw'));
    failed.catch(() => undefined);
    // A request whose end rejects, as a rollback that threw would leave it (#5167: each run's end is its own).
    const runs = (env.orch as unknown as { runs: Map<string, object> }).runs;
    runs.set('run_badly', {
      id: 'run_badly',
      status: 'running',
      mode: 'ask',
      delegation: null,
      learn: null,
      steerable: false,
      pendingQuestion: null,
      conversationId: '',
      abort: new AbortController(),
      ended: failed
    });
    await env.orch.close(20);
    expect(env.orch.conversation).toBeNull();
    runs.delete('run_badly');
    release2();
  });

  it('a write the project’s close overtakes is never moved into place: a request’s save is dropped, a rename refused', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    const before = readFileSync(env.file(first), 'utf8');
    const real = fsPromises.writeFile.bind(fsPromises) as (...a: unknown[]) => Promise<void>;
    const queue = env.orch as unknown as { saving: Promise<void> };
    // The project closes while the next write of this conversation is being written beside its file, once its bytes
    // are down and before it is moved into place. `overtaken` is the queue that write is in.
    let overtaken: Promise<void> | null = null;
    const write = vi.spyOn(fsPromises, 'writeFile').mockImplementation(((path: unknown, ...rest: unknown[]) => {
      if (!String(path).includes(`${first}.json.`)) return real(path, ...rest);
      overtaken = queue.saving;
      return real(path, ...rest).then(() => env.orch.reset());
    }) as typeof fsPromises.writeFile);
    try {
      expect((await env.orch.send('And a footer', env.ctx, first)).ok).toBe(true);
      await until(() => !env.orch.busy && overtaken !== null, 'the request to finish and its save to start');
      await overtaken;
      expect(readFileSync(env.file(first), 'utf8')).toBe(before);
      expect(readdirSync(env.chatDir)).toEqual([`${first}.json`]);

      await env.orch.openConversation(first);
      await expect(env.orch.renameConversation(first, 'About page')).rejects.toThrow(/closed/);
      expect(readFileSync(env.file(first), 'utf8')).toBe(before);
      expect(readdirSync(env.chatDir)).toEqual([`${first}.json`]);
    } finally {
      write.mockRestore();
    }
  });
});

describe('reading a conversation by its ID (#1123)', () => {
  /** Make another thread the open one, the way a thread switch mid-run would. */
  const openOther = (env: Awaited<ReturnType<typeof setup>>) => {
    const other = thread('c_other', [['Plan the gallery page', '2026-11-20T09:00:00.000Z']]);
    env.write(other);
    (env.orch as unknown as { conversation: Conversation }).conversation = structuredClone(other);
    return other.id;
  };
  const said = (c: Conversation) => c.messages.map((m) => `${m.role}: ${m.text}`);

  it('reads a new conversation’s first turn while it runs, before it has a file, without opening it', async () => {
    const env = await setup();
    const id = (await env.orch.loadConversations()).active.id;
    env.adapter.hold = true;
    const r = await env.orch.send('Write an About page', env.ctx, id);
    await until(() => env.adapter.waiting, 'the request to stream');
    expect(existsSync(env.file(id))).toBe(false);
    const other = openOther(env);

    const read = await env.orch.readConversation(id);
    expect(said(read.conversation)).toEqual(['user: Write an About page', 'assistant: Done.']);
    expect(read.conversation.title).toBe('Write an About page');
    expect(read.runs).toEqual([{ runId: r.runId, status: 'running', mode: 'edit', conversationId: id }]);
    // Nothing was opened, and what was read is a copy: changing it changes nothing in main.
    expect(env.orch.conversation?.id).toBe(other);
    read.conversation.messages[1].text = 'Changed';
    expect(said((await env.orch.readConversation(id)).conversation).at(-1)).toBe('assistant: Done.');

    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    // Once it has ended, the run is gone from the read, and its turn's result is in it.
    const after = await env.orch.readConversation(id);
    expect(after.runs).toEqual([]);
    expect(after.conversation.messages[1]).toMatchObject({ runId: r.runId, result: { status: 'no-changes' } });
  });

  it('reads a saved conversation’s newest turn from memory while it runs, not the older file', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    env.adapter.hold = true;
    const r = await env.orch.send('And a footer', env.ctx, first);
    await until(() => env.adapter.waiting, 'the request to stream');
    expect(env.stored(first).messages).toHaveLength(2);
    const read = await env.orch.readConversation(first);
    expect(said(read.conversation)).toEqual(['user: Write an About page', 'assistant: Done.', 'user: And a footer', 'assistant: Done.']);
    expect(read.runs).toEqual([expect.objectContaining({ runId: r.runId, mode: 'edit' })]);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
  });

  it('reads any other conversation from its file, in turn with the changes queued before it, and never opens it', async () => {
    const env = await setup();
    const stored = thread('c_stored', [['Design a calm homepage', '2026-11-20T09:00:00.000Z']]);
    env.write(stored);
    const open = (await env.orch.loadConversations()).active.id;
    expect(open).toBe(stored.id);
    await env.orch.newConversation();
    const fresh = env.orch.conversation!.id;
    // A rename queued before the read is in what it reads.
    await env.orch.renameConversation(stored.id, 'Homepage brief');
    const read = await env.orch.readConversation(stored.id);
    expect(read).toMatchObject({ conversation: { id: stored.id, title: 'Homepage brief' }, runs: [] });
    expect(said(read.conversation)).toEqual(['user: Design a calm homepage', 'assistant: Done.']);
    expect(env.orch.conversation?.id).toBe(fresh);
    // The open conversation is read as it is in memory, though it has no file.
    expect((await env.orch.readConversation(fresh)).conversation.id).toBe(fresh);
    // A conversation with no file is unknown, without saying where it was looked for.
    await expect(env.orch.readConversation('c_missing')).rejects.toThrow(/^Unknown conversation\.$/);
    await expect(env.orch.readConversation('../c_stored')).rejects.toThrow('Unknown conversation.');
    await env.orch.deleteConversation(stored.id);
    await expect(env.orch.readConversation(stored.id)).rejects.toThrow('Unknown conversation.');
  });

  it('refuses a read the project’s close overtook, and never reads a run of an earlier opening as live', async () => {
    const env = await setup();
    const first = await env.ask('Write an About page');
    // Wait for the queue, including its in-memory entry, to settle before holding a file read.
    await env.orch.loadConversations();
    await env.orch.newConversation();
    // The read of its file waits behind a queued change; the project closes and opens again before its turn comes.
    const release = hold(env.orch);
    const reading = env.orch.readConversation(first);
    env.orch.reset();
    release();
    await expect(reading).rejects.toThrow('The project changed');
    // A read that fails after the close (its file gone) says the project changed, not why the earlier one failed.
    await env.orch.openConversation(first);
    await env.orch.newConversation();
    const bytes = readFileSync(env.file(first), 'utf8');
    const release2 = hold(env.orch);
    const failing = env.orch.readConversation(first);
    rmSync(env.file(first));
    env.orch.reset();
    release2();
    await expect(failing).rejects.toThrow('The project changed');
    writeFileSync(env.file(first), bytes);

    // A request still ending from the earlier opening is not this opening's: the same thread reads as its file has it,
    // and the request as filed in none of its threads (it still holds the app until it ends, #5167).
    env.adapter.hold = true;
    await env.orch.openConversation(first);
    const footer = await env.orch.send('And a footer', env.ctx, first);
    expect(footer.ok).toBe(true);
    await until(() => env.adapter.waiting, 'the request to stream');
    env.orch.reset();
    const read = await env.orch.readConversation(first);
    expect(read.runs).toEqual([expect.objectContaining({ runId: footer.runId, conversationId: '' })]);
    expect(read.conversation.messages).toHaveLength(2);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
  });
});

describe('runLabel', () => {
  it('marks only the conversation that owns the active run, by its state', () => {
    expect(runLabel('a', { status: 'running', conversationId: 'a' })).toBe('Working');
    expect(runLabel('a', { status: 'awaiting-input', conversationId: 'a' })).toBe('Needs your answer');
    expect(runLabel('a', { status: 'stopping', conversationId: 'a' })).toBe('Stopping');
    expect(runLabel('b', { status: 'running', conversationId: 'a' })).toBeNull();
    expect(runLabel('a', { status: null, conversationId: null })).toBeNull();
    // Waiting its turn (#5169), with its place in line when known.
    expect(runLabel('a', { status: 'queued', conversationId: 'a', position: 1 })).toBe('Queued, next');
    expect(runLabel('a', { status: 'queued', conversationId: 'a', position: 2 })).toBe('Queued, 2nd in line');
    expect(runLabel('a', { status: 'queued', conversationId: 'a', position: 3 })).toBe('Queued, 3rd in line');
    expect(runLabel('a', { status: 'queued', conversationId: 'a', position: 11 })).toBe('Queued, 11th in line');
    expect(runLabel('a', { status: 'queued', conversationId: 'a', position: 22 })).toBe('Queued, 22nd in line');
    expect(runLabel('a', { status: 'queued', conversationId: 'a' })).toBe('Queued');
    expect(runLabel('b', { status: 'queued', conversationId: 'a', position: 1 })).toBeNull();
    expect([12, 13, 21, 24, 30, 101, 111].map((n) => runLabel('a', { status: 'queued', conversationId: 'a', position: n }))).toEqual([
      'Queued, 12th in line',
      'Queued, 13th in line',
      'Queued, 21st in line',
      'Queued, 24th in line',
      'Queued, 30th in line',
      'Queued, 101st in line',
      'Queued, 111th in line'
    ]);
  });
});

describe('compacting a conversation (#4543)', () => {
  const pasted = (i: number) => `Rewrite section ${i} with this copy: ${'lorem ipsum dolor sit amet '.repeat(60)}end`;
  const said = (r: CanonicalModelRequest) => r.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []));

  it('summarizes the older exchanges for the next request, keeps the newest in full, and saves where', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    const messages = env.stored(id).messages;
    const revision = env.session.revision;

    const r = await env.orch.compactConversation(id);
    expect(r).toMatchObject({ id, compactions: [{ throughId: messages[5].id, time: expect.any(String) }] });
    expect(r.earlierSummary).toMatchObject({ covered: 6, throughId: messages[5].id });
    await until(() => env.stored(id).compactions?.length === 1, 'the compaction to be saved');
    expect(env.stored(id)).toMatchObject({ compactions: r.compactions, earlierSummary: { covered: 6 } });
    // Every message stays in the transcript, and the site is untouched.
    expect(env.stored(id).messages).toEqual(messages);
    expect(env.session.revision).toBe(revision);

    // The next request hears the first three exchanges through the summary, and the fourth in full.
    env.adapter.seen = [];
    await env.ask('Now tighten the headings');
    const first = said(env.adapter.seen[0]);
    expect(first[0]).toContain('Summary of the earlier conversation');
    expect(first).toContain(pasted(3));
    for (const i of [0, 1, 2]) expect(first).not.toContain(pasted(i));
    // Nothing older than that newest exchange is left in full now, so there is nothing more to compact until another follows.
    expect(env.stored(id).compactions).toEqual(r.compactions);

    // Kept across a reopen, and the next compaction adds to it.
    const reopened = env.make();
    expect((await reopened.loadConversations()).active).toMatchObject({ id, compactions: r.compactions });
    const again = await reopened.compactConversation(id);
    expect(again.compactions).toHaveLength(2);
    expect(again.compactions[1].throughId).toBe(env.stored(id).messages[7].id);
  });

  it('refuses while a request runs, with nothing older to compact, and for a conversation that is not open', async () => {
    const env = await setup();
    await env.orch.newConversation();
    const id = await env.ask(pasted(0));
    // One exchange: nothing before it.
    await expect(env.orch.compactConversation(id)).rejects.toThrow(/nothing older/);
    await env.ask(pasted(1));
    await expect(env.orch.compactConversation('c_elsewhere')).rejects.toThrow(/no longer open/);
    await expect(env.orch.compactConversation('../escape')).rejects.toThrow(/Unknown conversation/);
    env.adapter.hold = true;
    expect(await env.orch.send('Keep going', env.ctx, id)).toMatchObject({ ok: true });
    await until(() => env.adapter.waiting, 'the request to stream');
    await expect(env.orch.compactConversation(id)).rejects.toThrow(/Wait for the AI to finish before compacting/);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    expect(env.stored(id).compactions).toBeUndefined();
    // Once it has ended, the exchanges before the newest are compacted.
    expect((await env.orch.compactConversation(id)).compactions).toHaveLength(1);
  });

  it('a request past the share chosen in Settings compacts the conversation before it goes, once it would come out smaller', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    // Under the share: nothing changes.
    env.settings.autoCompact = 99;
    env.adapter.seen = [];
    await env.ask('First follow-up');
    expect(env.stored(id).compactions).toBeUndefined();
    for (const i of [0, 1, 2, 3]) expect(said(env.adapter.seen[0])).toContain(pasted(i));

    // Past it (every request here takes more than a tenth of the fake model's window): the exchanges before the newest
    // earlier one go into the summary before the first step is sent, and the editor hears where.
    env.settings.autoCompact = 10;
    env.adapter.seen = [];
    env.events.length = 0;
    await env.ask('Second follow-up');
    const messages = env.stored(id).messages;
    const newest = messages.length - 4;
    expect(env.stored(id).compactions).toEqual([{ throughId: messages[newest - 1].id, time: expect.any(String) }]);
    const first = said(env.adapter.seen[0]);
    expect(first[0]).toContain('Summary of the earlier conversation');
    for (const i of [0, 1, 2, 3]) expect(first).not.toContain(pasted(i));
    expect(first).toContain('First follow-up');
    expect(env.events.filter((e) => e.kind === 'compacted')).toEqual([
      expect.objectContaining({ conversationId: id, compactions: env.stored(id).compactions })
    ]);
    // A request whose summary would be no shorter leaves it as it is.
    env.events.length = 0;
    await env.ask('Third');
    expect(env.stored(id).compactions).toHaveLength(1);
    expect(env.events.some((e) => e.kind === 'compacted')).toBe(false);
  });

  it('a small window compacts at its default while nothing is chosen in Settings, and never once it is turned off (#5306)', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    const share = (r: CanonicalModelRequest, window: number) => (estimateRequestTokens(r.system, r.tools, r.items, false) / window) * 100;
    // Just over the cutoff, nothing chosen leaves the conversation alone, though the request takes more than the share a
    // small window compacts at.
    env.adapter.window = 17_000;
    env.adapter.seen = [];
    await env.ask('First follow-up');
    expect(share(env.adapter.seen[0], env.adapter.window)).toBeGreaterThan(80);
    expect(env.stored(id).compactions).toBeUndefined();
    // A window of 16K or less: turned off, it is still left alone.
    env.adapter.window = SMALL_WINDOW_TOKENS;
    env.settings.autoCompact = 'off';
    // At 16K the site tool switches to compact section schemas. Add enough copy to cross
    // the same threshold even with those smaller tools, then measure the actual request.
    await env.ask('Second follow-up. Rewrite this copy. ' + '重新编写本段文字。'.repeat(600));
    expect(share(env.adapter.seen.at(-1)!, env.adapter.window)).toBeGreaterThan(80);
    expect(env.stored(id).compactions).toBeUndefined();
    // Nothing chosen, it compacts before the request goes.
    env.settings.autoCompact = null;
    env.adapter.seen = [];
    await env.ask('Third follow-up');
    expect(env.stored(id).compactions).toHaveLength(1);
    expect(said(env.adapter.seen[0])[0]).toContain('Summary of the earlier conversation');
  });

  it('a question in a project open read-only, which keeps no change to its conversations, compacts nothing', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    env.settings.autoCompact = 10;
    env.session.readOnly = { reason: 'Another app is editing this project.', canUnlock: true } as typeof env.session.readOnly;
    env.adapter.seen = [];
    env.events.length = 0;
    expect(await env.orch.send('Read-only question', { ...env.ctx, mode: 'ask' }, id)).toMatchObject({ ok: true });
    await until(() => !env.orch.busy, 'the question to finish');
    expect(env.events.some((e) => e.kind === 'compacted')).toBe(false);
    expect((await env.orch.loadConversations()).active.compactions).toBeUndefined();
    for (const i of [0, 1, 2, 3]) expect(said(env.adapter.seen[0])).toContain(pasted(i));
  });

  it('no request starts while a compaction is being saved, and one whose save is skipped is put back', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 3; i++) id = await env.ask(pasted(i));
    let release = hold(env.orch);
    const compacting = env.orch.compactConversation(id);
    expect(await env.orch.send('Too soon', env.ctx, id)).toMatchObject({ ok: false, message: expect.stringMatching(/being compacted/) });
    await expect(env.orch.compactConversation(id)).rejects.toThrow(/already being compacted/);
    release();
    await compacting;
    expect(env.stored(id).compactions).toHaveLength(1);

    // Deleted before its save's turn came: nothing is compacted, and nothing reports it was.
    await env.ask(pasted(3));
    release = hold(env.orch);
    const gone = env.orch.deleteConversation(id);
    const late = env.orch.compactConversation(id);
    release();
    await expect(late).rejects.toThrow(/not compacted/);
    await gone;
    expect(existsSync(env.file(id))).toBe(false);
  });

  it('a compaction whose save fails leaves the conversation as its file has it', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 3; i++) id = await env.ask(pasted(i));
    const spy = vi.spyOn(fsPromises, 'rename').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    await expect(env.orch.compactConversation(id)).rejects.toThrow(/disk full/);
    spy.mockRestore();
    expect(env.stored(id).compactions).toBeUndefined();
    expect((await env.orch.loadConversations()).active.compactions).toBeUndefined();
    // The next request hears every exchange in full, as before.
    env.adapter.seen = [];
    await env.ask('Next');
    const first = said(env.adapter.seen[0]);
    for (const i of [0, 1, 2]) expect(first).toContain(pasted(i));
  });
});

describe('forking a conversation (#5166)', () => {
  const CHECKLIST = '# Launch\n\n- [ ] Check links\n';
  const FILE = { id: 'gf_checklist', name: 'checklist.md', format: 'md' as const, bytes: Buffer.byteLength(CHECKLIST) };
  const readOnly = { reason: 'Another app is editing this project.', canUnlock: false } as NonNullable<ProjectSession['readOnly']>;
  const pasted = (i: number) => `Rewrite section ${i} with this copy: ${'lorem ipsum dolor sit amet '.repeat(60)}end`;
  const said = (r: CanonicalModelRequest) => r.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []));
  const three = (id: string) =>
    thread(id, [
      ['Make a launch checklist', '2026-11-20T09:00:00.000Z'],
      ['Make the hero warmer', '2026-11-21T09:00:00.000Z'],
      ['Add a footer', '2026-11-22T09:00:00.000Z']
    ]);
  /** Conversation `c` as an earlier session left it, its first reply having made `files` (#1926), each kept unless `missing`. */
  const withFiles = (
    env: Awaited<ReturnType<typeof setup>>,
    c: Conversation,
    files: ChatGeneratedFile[] = [FILE],
    missing: string[] = []
  ) => {
    c.messages[1].result!.files = files;
    env.write(c);
    mkdirSync(join(env.chatDir, c.id, 'files'), { recursive: true });
    for (const f of files)
      if (!missing.includes(f.id))
        writeFileSync(join(env.chatDir, c.id, 'files', `${f.id}.${f.format}`), f.id === FILE.id ? CHECKLIST : 'x'.repeat(f.bytes));
    return c;
  };

  it('gives branches distinct names even when created together, after reopening and after renaming', async () => {
    const env = await setup();
    env.write(three('c_parent'));
    const parent = 'Make a launch checklist';
    await env.orch.loadConversations();
    const [first, second] = await Promise.all([env.orch.forkConversation('c_parent'), env.orch.forkConversation('c_parent')]);
    expect(first.title).toBe(`Branch of ${parent}`);
    expect(second.title).toBe(`Branch 2 of ${parent}`);

    const reopened = env.make();
    const child = await reopened.forkConversation(second.id);
    expect(child.title).toBe(`Branch 3 of ${parent}`);
    expect(child.lineage?.parentTitle).toBe(second.title);
    await reopened.renameConversation(second.id, 'Coastal');
    expect((await reopened.forkConversation('c_parent', { title: '   ' })).title).toBe(second.title);
    await reopened.deleteConversation(first.id);
    expect((await reopened.forkConversation('c_parent')).title).toBe(first.title);
  });

  it('forks from the latest settled reply: saved at once, with where it came from, and nothing opened', async () => {
    const env = await setup();
    env.write(three('c_parent'));
    env.write(thread('c_other', [['Plan the gallery page', '2026-11-23T09:00:00.000Z']]));
    await env.orch.openConversation('c_other');
    const parent = readFileSync(env.file('c_parent'), 'utf8');

    const fork = await env.orch.forkConversation('c_parent');
    expect(fork.id).toMatch(/^c_[a-z0-9]+$/);
    expect(fork.id).not.toBe('c_parent');
    // Its design state is main's, kept with the project's History (#5168): never in its file.
    const { designState, ...saved } = fork;
    expect(env.stored(fork.id)).toEqual(saved);
    expect(designState).toEqual({ baseStateRef: expect.stringMatching(/^[a-f0-9]{64}$/), headStateRef: designState?.baseStateRef });
    expect(fork.messages).toEqual(env.stored('c_parent').messages);
    expect(fork.title).toBe('Branch of Make a launch checklist');
    expect(Date.parse(fork.createdAt)).toBeGreaterThan(Date.parse('2026-11-23T09:00:00.000Z'));
    expect(fork.lineage).toEqual({
      rootId: 'c_parent',
      parentId: 'c_parent',
      parentTitle: 'Make a launch checklist',
      throughMessageId: 'm_c_parenta2',
      turnNumber: 3,
      ancestorIds: []
    });
    // Nothing was opened, and the parent is as it was.
    expect(env.orch.conversation?.id).toBe('c_other');
    expect(readFileSync(env.file('c_parent'), 'utf8')).toBe(parent);
    const { list } = await env.orch.loadConversations();
    expect(list.find((c) => c.id === fork.id)?.lineage).toEqual(fork.lineage);
    expect(list.find((c) => c.id === 'c_parent')?.lineage).toBeUndefined();

    // Opened, it goes on from there: its next request adds to the fork, never the parent, and keeps where it came from.
    await env.orch.openConversation(fork.id);
    await env.ask('Try a darker palette');
    expect(env.stored(fork.id).messages).toHaveLength(8);
    expect(env.stored(fork.id)).toMatchObject({ title: 'Branch of Make a launch checklist', lineage: fork.lineage });
    expect(readFileSync(env.file('c_parent'), 'utf8')).toBe(parent);
  });

  it('forks through an earlier reply with the name given; a request, or a message it doesn’t have, is refused and saves nothing', async () => {
    const env = await setup();
    env.write(three('c_parent'));
    const fork = await env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta0', title: 'Cooler hero' });
    expect(fork.messages).toEqual(env.stored('c_parent').messages.slice(0, 2));
    expect(fork).toMatchObject({ title: 'Cooler hero', named: true, lineage: { throughMessageId: 'm_c_parenta0', turnNumber: 1 } });
    const second = await env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta1' });
    expect(second.messages).toHaveLength(4);
    expect(second.lineage).toMatchObject({ throughMessageId: 'm_c_parenta1', turnNumber: 2 });

    await expect(env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parentu1' })).rejects.toThrow(
      'Choose Branch under a finished reply from the assistant.'
    );
    await expect(env.orch.forkConversation('c_parent', { throughMessageId: 'm_nope' })).rejects.toThrow(/no longer in the conversation/);
    await expect(env.orch.forkConversation('c_parent', { title: 'x'.repeat(TITLE_MAX + 1) })).rejects.toThrow(/up to 80 characters/);
    await expect(env.orch.forkConversation('c_missing')).rejects.toThrow(/Unknown conversation/);
    await expect(env.orch.forkConversation('../escape')).rejects.toThrow(/Unknown conversation/);
    expect(readdirSync(env.chatDir).filter((f) => f.endsWith('.json'))).toHaveLength(3);
  });

  it('forks while a request runs in that conversation, leaving its running turn behind; a first request still running has nothing to fork', async () => {
    const env = await setup();
    await env.orch.newConversation();
    const id = await env.ask('Write an About page');
    env.adapter.hold = true;
    expect(await env.orch.send('And a footer', env.ctx, id)).toMatchObject({ ok: true });
    await until(() => env.adapter.waiting, 'the request to stream');

    const fork = await env.orch.forkConversation(id);
    expect(fork.messages.map((m) => `${m.role}: ${m.text}`)).toEqual(['user: Write an About page', 'assistant: Done.']);
    expect(env.stored(fork.id).messages).toHaveLength(2);
    // The request goes on in its own conversation, which stays open.
    expect(env.orch.conversation?.id).toBe(id);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    await until(() => env.stored(id).messages.length === 4, 'the parent to be saved');
    expect(env.stored(fork.id).messages).toHaveLength(2);

    // A new conversation's first request, still running in the background, has no settled reply to fork from; another
    // conversation forks meanwhile.
    const fresh = await env.orch.newConversation();
    env.adapter.hold = true;
    expect(await env.orch.send('Plan a gallery', env.ctx, fresh.id)).toMatchObject({ ok: true });
    await until(() => env.adapter.waiting, 'the first request to stream');
    await env.orch.openConversation(id);
    await expect(env.orch.forkConversation(fresh.id)).rejects.toThrow(/no finished reply/);
    expect((await env.orch.forkConversation(id)).messages).toHaveLength(4);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the first request to finish');
    // Every save landed before the folder goes.
    await env.orch.loadConversations();
  });

  it('forks where its conversation stood when asked: a turn running then stays behind however soon it ends, and can’t be named', async () => {
    const env = await setup();
    await env.orch.newConversation();
    const id = await env.ask('Write an About page');
    env.adapter.hold = true;
    expect(await env.orch.send('And a footer', env.ctx, id)).toMatchObject({ ok: true });
    await until(() => env.adapter.waiting, 'the request to stream');
    const runningReply = (await env.orch.readConversation(id)).conversation.messages[3].id;
    await expect(env.orch.forkConversation(id, { throughMessageId: runningReply })).rejects.toThrow(/hasn’t finished yet/);

    // Asked for while the turn runs, it waits its turn behind other changes; the turn ends meanwhile.
    const release = hold(env.orch);
    const forking = env.orch.forkConversation(id);
    env.adapter.release();
    await until(() => !env.orch.busy, 'the request to finish');
    expect((await env.orch.readConversation(id)).conversation.messages[3].result).toBeDefined();
    release();
    const fork = await forking;
    expect(fork.messages.map((m) => m.text)).toEqual(['Write an About page', 'Done.']);
    await until(() => env.stored(id).messages.length === 4, 'the parent to be saved');
    // Asked for now, the turn is settled, and it goes with the fork.
    expect((await env.orch.forkConversation(id)).messages).toHaveLength(4);

    // An idle open conversation too: a request sent after the fork was asked for stays out of it.
    const releaseIdle = hold(env.orch);
    const idle = env.orch.forkConversation(id);
    env.adapter.hold = false;
    expect(await env.orch.send('And a menu', env.ctx, id)).toMatchObject({ ok: true });
    await until(() => !env.orch.busy, 'the third request to finish');
    releaseIdle();
    expect((await idle).messages).toHaveLength(4);
    await until(() => env.stored(id).messages.length === 6, 'the third turn to be saved');
  });

  it('a conversation only on disk when asked for is forked as its file stands then, not as a request since has left it', async () => {
    const env = await setup();
    env.write(three('c_disk'));
    await env.orch.newConversation();
    // Its open is asked for ahead of the fork, and lands first; a request in it then ends before the fork's turn.
    const releaseOpen = hold(env.orch);
    const opening = env.orch.openConversation('c_disk');
    const releaseFork = hold(env.orch);
    const forking = env.orch.forkConversation('c_disk');
    releaseOpen();
    await opening;
    expect(await env.orch.send('Add a menu', env.ctx, 'c_disk')).toMatchObject({ ok: true });
    await until(() => !env.orch.busy, 'the request to finish');
    releaseFork();
    const fork = await forking;
    expect(fork.messages).toEqual(three('c_disk').messages);
    await until(() => env.stored('c_disk').messages.length === 8, 'the request to be saved');
  });

  it('takes its parent’s name as it stands when its turn comes: a rename whose save fails meanwhile is not the name', async () => {
    const env = await setup();
    env.write(three('c_parent'));
    await env.orch.openConversation('c_parent');
    let fail!: () => void;
    const failing = new Promise<void>((r) => (fail = r));
    const spy = vi.spyOn(fsPromises, 'rename').mockImplementationOnce(async () => {
      await failing;
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    });
    try {
      const renaming = env.orch.renameConversation('c_parent', 'Never saved');
      await until(() => spy.mock.calls.length > 0, 'the rename to be written');
      // Asked for while the name is being saved: it waits for the save, and goes by what it leaves.
      const forking = env.orch.forkConversation('c_parent');
      fail();
      await expect(renaming).rejects.toThrow(/disk full/);
      const fork = await forking;
      expect(fork.lineage?.parentTitle).toBe('Make a launch checklist');
      expect(fork.title).toBe('Branch of Make a launch checklist');
    } finally {
      spy.mockRestore();
    }
  });

  it('writes nothing through a link in place of the project’s chat folder', async () => {
    const env = await setup();
    const elsewhere = mkdtempSync(join(tmpdir(), 'so-elsewhere-'));
    dirs.push(elsewhere);
    env.write(three('c_parent'));
    renameSync(env.chatDir, join(elsewhere, 'chat'));
    symlinkSync(join(elsewhere, 'chat'), env.chatDir);
    await expect(env.orch.forkConversation('c_parent')).rejects.toThrow(/not in a plain folder/);
    expect(readdirSync(join(elsewhere, 'chat'))).toEqual(['c_parent.json']);
  });

  it('the files its turns made go with it: still offered once its parent is deleted, which the list says, and it forks again', async () => {
    const env = await setup();
    withFiles(env, three('c_parent'));
    const fork = await env.orch.forkConversation('c_parent');
    const sibling = await env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta1', title: 'Sibling' });
    expect(readFileSync((await env.orch.generatedFile(sibling.id, FILE.id))!.source, 'utf8')).toBe(CHECKLIST);
    // Its own copy, in its own folder.
    expect(readFileSync(join(env.chatDir, fork.id, 'files', 'gf_checklist.md'), 'utf8')).toBe(CHECKLIST);
    await env.orch.deleteConversation('c_parent');
    expect(existsSync(join(env.chatDir, 'c_parent'))).toBe(false);

    // Read again from disk, as the project's next opening reads it: both forks say their parent is gone, and stay one family.
    const later = env.make();
    const { list } = await later.loadConversations();
    expect(list.map((c) => c.id).sort()).toEqual([fork.id, sibling.id].sort());
    expect(list.find((c) => c.id === fork.id)?.lineage).toEqual({ ...fork.lineage, parentDeleted: true });
    expect(list.find((c) => c.id === sibling.id)?.lineage).toEqual({ ...sibling.lineage, parentDeleted: true });
    expect(sibling.lineage?.rootId).toBe(fork.lineage?.rootId);
    await later.deleteConversation(sibling.id);
    const found = await later.generatedFile(fork.id, FILE.id);
    expect(found?.file).toEqual(FILE);
    expect(readFileSync(found!.source, 'utf8')).toBe(CHECKLIST);
    expect((await later.openConversation(fork.id)).messages).toEqual(fork.messages);

    // Forked again, its family and its files carry on.
    const grand = await later.forkConversation(fork.id, { throughMessageId: 'm_c_parenta0' });
    expect(grand.lineage).toEqual({
      rootId: 'c_parent',
      parentId: fork.id,
      parentTitle: fork.title,
      throughMessageId: 'm_c_parenta0',
      turnNumber: 1,
      ancestorIds: ['c_parent']
    });
    expect(readFileSync((await later.generatedFile(grand.id, FILE.id))!.source, 'utf8')).toBe(CHECKLIST);
    expect((await later.loadConversations()).list.find((c) => c.id === grand.id)?.lineage?.parentDeleted).toBeUndefined();

    // Deleting the one between leaves its child whole too, in the same family.
    await later.deleteConversation(fork.id);
    const last = (await later.loadConversations()).list;
    expect(last.map((c) => c.id)).toEqual([grand.id]);
    expect(last[0].lineage).toMatchObject({ rootId: 'c_parent', parentId: fork.id, parentDeleted: true, ancestorIds: ['c_parent'] });
    expect(readFileSync((await later.generatedFile(grand.id, FILE.id))!.source, 'utf8')).toBe(CHECKLIST);
  });

  it('a fork queued ahead of its parent’s delete lands first, with its files; one asked for once the delete is under way is refused', async () => {
    const env = await setup();
    withFiles(env, three('c_parent'));
    const release = hold(env.orch);
    const forking = env.orch.forkConversation('c_parent');
    const deleting = env.orch.deleteConversation('c_parent');
    await expect(env.orch.forkConversation('c_parent')).rejects.toThrow(/Unknown conversation/);
    release();
    const fork = await forking;
    await deleting;
    expect(readdirSync(env.chatDir).sort()).toEqual([fork.id, `${fork.id}.json`].sort());
    expect(readFileSync(join(env.chatDir, fork.id, 'files', 'gf_checklist.md'), 'utf8')).toBe(CHECKLIST);
    expect((await env.make().openConversation(fork.id)).messages).toEqual(fork.messages);
    await expect(env.orch.forkConversation('c_parent')).rejects.toThrow(/Unknown conversation/);
  });

  it('refused in a project open read-only, or once it is while waiting its turn, and once the opening it was asked in ends; nothing is left', async () => {
    const env = await setup();
    withFiles(env, three('c_parent'));
    const left = () => readdirSync(env.chatDir).sort();
    expect(left()).toEqual(['c_parent', 'c_parent.json']);
    env.session.readOnly = readOnly;
    await expect(env.orch.forkConversation('c_parent')).rejects.toThrow(/Another app/);
    env.session.readOnly = null;
    let release = hold(env.orch);
    const queued = env.orch.forkConversation('c_parent');
    env.session.readOnly = readOnly;
    release();
    await expect(queued).rejects.toThrow(/Another app/);
    env.session.readOnly = null;

    // The editor's opening of the project, as main has it: refused once it has ended, when asked or while waiting.
    let current = false;
    await expect(env.orch.forkConversation('c_parent', undefined, () => current)).rejects.toThrow(/project changed/);
    current = true;
    release = hold(env.orch);
    const stale = env.orch.forkConversation('c_parent', undefined, () => current);
    current = false;
    release();
    await expect(stale).rejects.toThrow(/project changed/);

    // Or just before it is put in place, its files copied: they are taken back.
    current = true;
    const write = fsPromises.writeFile.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (...args: Parameters<typeof fsPromises.writeFile>) => {
      if (String(args[0]).endsWith('.tmp')) current = false;
      return write(...args);
    });
    try {
      await expect(env.orch.forkConversation('c_parent', undefined, () => current)).rejects.toThrow(/project changed/);
    } finally {
      spy.mockRestore();
    }
    expect(left()).toEqual(['c_parent', 'c_parent.json']);
  });

  it('refused while the history is cleared or its conversation’s compaction is saved, asked for then or while waiting its turn', async () => {
    const env = await setup();
    env.write(three('c_elsewhere'));
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    const files = () => readdirSync(env.chatDir).sort();
    const before = files();
    let release = hold(env.orch);
    const compacting = env.orch.compactConversation(id);
    await expect(env.orch.forkConversation(id)).rejects.toThrow(/being compacted/);
    // Another conversation's compaction holds no fork of this one up.
    const elsewhere = env.orch.forkConversation('c_elsewhere');
    release();
    await compacting;
    const other = await elsewhere;
    expect(env.stored(other.id).lineage?.parentId).toBe('c_elsewhere');
    rmSync(env.file(other.id));

    // Waiting its turn when a compaction of its conversation starts.
    await env.ask(pasted(4));
    release = hold(env.orch);
    const waiting = env.orch.forkConversation(id);
    const again = env.orch.compactConversation(id);
    release();
    await expect(waiting).rejects.toThrow(/being compacted/);
    await again;
    expect(files()).toEqual(before);

    release = hold(env.orch);
    const queued = env.orch.forkConversation(id);
    const clearing = env.orch.clearHistory();
    await expect(env.orch.forkConversation(id)).rejects.toThrow(/being cleared/);
    // Said first, before anything about the conversation itself.
    const fresh = (env.orch as unknown as { conversation: Conversation }).conversation;
    (env.orch as unknown as { conversation: Conversation }).conversation = { ...fresh, messages: [] };
    await expect(env.orch.forkConversation(fresh.id)).rejects.toThrow(/being cleared/);
    (env.orch as unknown as { conversation: Conversation }).conversation = fresh;
    release();
    await expect(queued).rejects.toThrow(/being cleared/);
    await clearing;
    expect(existsSync(env.chatDir)).toBe(false);
  });

  it('a file that can’t be copied fails the fork, and every copy is taken back', async () => {
    const env = await setup();
    const second = { id: 'gf_listing', name: 'listing.csv', format: 'csv' as const, bytes: 12 };
    withFiles(env, three('c_gone'), [FILE, second], [second.id]);
    await expect(env.orch.forkConversation('c_gone')).rejects.toThrow(/“listing\.csv” this conversation made is no longer available/);
    // One changed since its turn made it is not the file it named.
    withFiles(env, three('c_changed'), [FILE, second]);
    writeFileSync(join(env.chatDir, 'c_changed', 'files', 'gf_listing.csv'), 'x'.repeat(13));
    await expect(env.orch.forkConversation('c_changed')).rejects.toThrow(/no longer available/);
    expect(readdirSync(env.chatDir).sort()).toEqual(['c_changed', 'c_changed.json', 'c_gone', 'c_gone.json']);
  });

  it('forks from one reply replay the same conversation to the model, with the compactions made before it', async () => {
    const env = await setup();
    await env.orch.newConversation();
    let id = '';
    for (let i = 0; i < 4; i++) id = await env.ask(pasted(i));
    await env.orch.compactConversation(id);
    for (let i = 4; i < 6; i++) id = await env.ask(pasted(i));
    await env.orch.compactConversation(id);
    const parent = env.stored(id);
    expect(parent.compactions?.map((c) => c.throughId)).toEqual([parent.messages[5].id, parent.messages[9].id]);

    const through = parent.messages[7].id;
    const a = await env.orch.forkConversation(id, { throughMessageId: through });
    const b = await env.orch.forkConversation(id, { throughMessageId: through, title: 'Second try' });
    expect(a.messages).toEqual(parent.messages.slice(0, 8));
    expect(a.compactions).toEqual(parent.compactions!.slice(0, 1));
    expect(a.earlierSummary).toMatchObject({ covered: 6, throughId: parent.messages[5].id });
    const replayed = (c: Conversation) => JSON.stringify([c.messages, c.compactions, c.earlierSummary]);
    expect(replayed(env.stored(b.id))).toBe(replayed(env.stored(a.id)));

    // Each continued with a request of its own, the model hears the same conversation before it.
    env.adapter.seen = [];
    await env.orch.openConversation(a.id);
    await env.ask('Warmer');
    await env.orch.openConversation(b.id);
    await env.ask('Cooler');
    const before = (r: CanonicalModelRequest, text: string) => {
      const at = r.items.findIndex((i) => i.kind === 'user' && i.text.includes(text));
      expect(at).toBeGreaterThan(0);
      return r.items.slice(0, at);
    };
    const [warmer, cooler] = [before(env.adapter.seen[0], 'Warmer'), before(env.adapter.seen[1], 'Cooler')];
    expect(JSON.stringify(cooler)).toBe(JSON.stringify(warmer));
    // The summary, then the newest exchange in full, the request and its reply.
    expect(warmer.map((i) => i.kind)).toEqual(['user', 'user', 'assistant']);
    expect(JSON.stringify(warmer[1])).toContain(pasted(3));
    expect(JSON.stringify(warmer[2])).toContain('Done.');
    const first = said(env.adapter.seen[0]);
    expect(first[0]).toContain('Summary of the earlier conversation');
    expect(first).toContain(pasted(3));
    for (const i of [0, 1, 2]) expect(first).not.toContain(pasted(i));
  });

  describe('design states (#5168)', () => {
    const history = (dir: string) =>
      JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
        branches?: Record<string, { base: string | null; head: string | null }>;
      };
    /** The site's name in stored design state `ref`. */
    const siteName = (dir: string, ref: string | null) => {
      const blob = (h: string) => readFileSync(join(dir, '.siteorigin', 'history', 'blobs', `${h}.json`), 'utf8');
      const docs = (JSON.parse(blob(ref!)) as { docs: Record<string, string> }).docs;
      return (JSON.parse(blob(docs['siteorigin/site.json'])) as { name: string }).name;
    };
    const rename = async (env: Awaited<ReturnType<typeof setup>>, name: string) =>
      expect((await env.session.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename site' })).ok).toBe(true);
    /** Ask in the open conversation's Ask mode, which changes nothing, and wait for it to be saved. */
    const askOnly = async (env: Awaited<ReturnType<typeof setup>>, text: string) => {
      const conv = (await env.orch.loadConversations()).active;
      expect(await env.orch.send(text, { ...env.ctx, mode: 'ask' }, conv.id)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the question to be answered');
      await until(() => existsSync(env.file(conv.id)) && env.stored(conv.id).messages.at(-2)?.text === text, 'the transcript to be saved');
    };

    it('starts a fork from the latest reply at the site as it stands, and one from an earlier reply where its turn left it', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      await rename(env, 'Renamed between');
      await askOnly(env, 'What does the footer say?');
      await env.ask('Add a footer');
      // Saved after the latest reply: a fork from it starts from the project as it is asked for, not as the reply left it.
      await rename(env, 'Renamed after');
      const replies = env.stored(id).messages.filter((m) => m.role === 'assistant');

      const early = await env.orch.forkConversation(id, { throughMessageId: replies[0].id });
      expect(siteName(env.dir, early.designState!.baseStateRef)).toBe('Studio');
      // A question that changed nothing starts its fork at the site as the question left it.
      const asked = await env.orch.forkConversation(id, { throughMessageId: replies[1].id });
      expect(siteName(env.dir, asked.designState!.baseStateRef)).toBe('Renamed between');
      const latest = await env.orch.forkConversation(id);
      expect(siteName(env.dir, latest.designState!.baseStateRef)).toBe('Renamed after');
      for (const f of [early, asked, latest]) expect(f.designState!.headStateRef).toBe(f.designState!.baseStateRef);

      // The parent, open in the editor, became a branch with its first change; forks of it are branches of their own.
      const branches = history(env.dir).branches!;
      expect(Object.keys(branches).sort()).toEqual([id, early.id, asked.id, latest.id].sort());
      expect(branches[id].base).toBeNull();
      expect(siteName(env.dir, branches[id].head)).toBe('Renamed after');
      expect(branches[early.id]).toEqual({ base: early.designState!.baseStateRef, head: early.designState!.baseStateRef, parent: id });
    });

    it('moves the head of the conversation open in the editor as the author saves, and keeps the others where they were', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      const fork = await env.orch.forkConversation(id);
      await rename(env, 'In the parent');
      let branches = history(env.dir).branches!;
      expect(siteName(env.dir, branches[id].head)).toBe('In the parent');
      expect(branches[fork.id].head).toBe(fork.designState!.baseStateRef);

      await env.orch.openConversation(fork.id);
      await rename(env, 'In the fork');
      branches = history(env.dir).branches!;
      expect(siteName(env.dir, branches[fork.id].head)).toBe('In the fork');
      expect(siteName(env.dir, branches[id].head)).toBe('In the parent');
    });

    it('starts a fork asked for before a save lands without it, and the parent open in the editor takes the save', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      const release = hold(env.orch);
      const forking = env.orch.forkConversation(id);
      await rename(env, 'Saved meanwhile');
      release();
      const fork = await forking;
      expect(siteName(env.dir, fork.designState!.baseStateRef)).toBe('Studio');
      const branches = history(env.dir).branches!;
      expect(siteName(env.dir, branches[id].head)).toBe('Saved meanwhile');
      expect(branches[fork.id].head).toBe(fork.designState!.baseStateRef);
    });

    it('makes a fork from a reply whose turn has aged out, saying its design can’t be rewound there', async () => {
      const env = await setup();
      env.write(three('c_parent'));
      const fork = await env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta0' });
      expect(fork.messages).toHaveLength(2);
      expect(fork.designState).toEqual({ baseStateRef: null, headStateRef: null, unavailable: 'history-pruned' });
      expect(history(env.dir).branches![fork.id]).toEqual({ base: null, head: null });
    });

    it('says which replies can be forked with their design, and refuses one that can’t when asked for it, making nothing (#5173)', async () => {
      const env = await setup();
      env.write(three('c_parent'));
      // Written by an earlier session: no turn of it has a design kept, but its latest reply forks from the site now.
      expect(await env.orch.forkPoints('c_parent')).toEqual({
        latestMessageId: 'm_c_parenta2',
        replies: {
          m_c_parenta0: { available: false, reason: 'history-pruned' },
          m_c_parenta1: { available: false, reason: 'history-pruned' },
          m_c_parenta2: { available: true }
        }
      });
      const before = env.orch.loadConversations().then((r) => r.list.map((c) => c.id));
      await expect(env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta0', requireDesign: true })).rejects.toThrow(
        /no longer kept/
      );
      expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(await before);
      // No branch was recorded for it (no History was written at all).
      const historyFile = join(env.dir, '.siteorigin', 'history', 'history.json');
      expect(existsSync(historyFile) ? (history(env.dir).branches ?? {}) : {}).toEqual({});
      // The latest reply always can.
      const latest = await env.orch.forkConversation('c_parent', { throughMessageId: 'm_c_parenta2', requireDesign: true });
      expect(latest.designState?.baseStateRef).toMatch(/^[a-f0-9]{64}$/);

      await expect(env.orch.forkPoints('c_missing')).rejects.toThrow(/Unknown conversation/);
    });

    it('can fork every reply of a conversation made here from the design its turn left (#5173)', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      await env.ask('Add a footer');
      const replies = env.stored(id).messages.filter((m) => m.role === 'assistant');
      expect(await env.orch.forkPoints(id)).toEqual({
        latestMessageId: replies[1].id,
        replies: { [replies[0].id]: { available: true }, [replies[1].id]: { available: true } }
      });
      const early = await env.orch.forkConversation(id, { throughMessageId: replies[0].id, requireDesign: true });
      expect(early.designState?.baseStateRef).toMatch(/^[a-f0-9]{64}$/);
    });

    it('lists each fork with its design at a glance when asked for designs (#5171), and none otherwise', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      const fork = await env.orch.forkConversation(id);
      await env.orch.openConversation(fork.id);
      const set = await env.session.apply(
        { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#ff3366' }] },
        { label: 'Brand colour' }
      );
      expect(set.ok).toBe(true);

      const plain = await env.orch.loadConversations();
      expect(plain.list.every((c) => c.design === undefined)).toBe(true);
      const { list } = await env.orch.loadConversations({ design: true });
      const row = list.find((c) => c.id === fork.id)!;
      expect(row.design?.colors[0]).toEqual({ id: 'color.brand', value: '#ff3366', changed: true });
      expect(row.design?.counts).toMatchObject({ color: 1, typography: 0, pages: 0, sections: 0 });
      // The parent was never forked from anything: it has no base to compare its head with.
      expect(list.find((c) => c.id === id)!.design).toBeUndefined();
    });

    it('lets go of a deleted conversation’s branch, and of every branch when the history is cleared', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      const fork = await env.orch.forkConversation(id);
      const other = await env.orch.forkConversation(id);
      await env.orch.deleteConversation(fork.id);
      expect(Object.keys(history(env.dir).branches!).sort()).toEqual([id, other.id].sort());
      // The one open in the editor too.
      await env.orch.deleteConversation(id);
      expect(Object.keys(history(env.dir).branches!)).toEqual([other.id]);
      await env.orch.forkConversation(other.id);
      await env.orch.clearHistory();
      expect(history(env.dir).branches).toBeUndefined();
    });

    it('refuses a delete or a clear that would lose a design its question said stays, and keeps everything (#5429)', async () => {
      const env = await setup();
      const id = await env.ask('Make a launch checklist');
      const fork = await env.orch.forkConversation(id);
      const other = await env.orch.forkConversation(id);
      // The open conversation moves on: both forks keep the design it was forked at, off the canvas now.
      await rename(env, 'Moved on');
      expect((await env.session.designsLost([fork.id, other.id])).sort()).toEqual([fork.id, other.id].sort());
      // Each was asked about while the other kept that design, and both are confirmed together: the first goes, and the
      // second, checked once the first's branch has gone, would lose it now.
      const first = env.orch.deleteConversation(fork.id, { designKept: true });
      const second = env.orch.deleteConversation(other.id, { designKept: true });
      await first;
      await expect(second).rejects.toThrow(DESIGN_GOES_NOW);
      expect(existsSync(env.file(other.id))).toBe(true);
      expect(Object.keys(history(env.dir).branches!).sort()).toEqual([id, other.id].sort());
      // A Clear history told of none of it is refused too; told of it, it goes.
      await expect(env.orch.clearHistory({ designsTold: [] })).rejects.toThrow(DESIGNS_GO_NOW);
      expect(existsSync(env.file(other.id))).toBe(true);
      expect(Object.keys(history(env.dir).branches!).sort()).toEqual([id, other.id].sort());
      // Asked again, once told, each goes.
      await env.orch.deleteConversation(other.id);
      expect(Object.keys(history(env.dir).branches!)).toEqual([id]);
      await env.orch.clearHistory({ designsTold: [] });
      expect(history(env.dir).branches).toBeUndefined();
    });

    it('records no branch for a fork that fails, nor for the parent it made one as it was asked for', async () => {
      const env = await setup();
      env.write(three('c_parent'));
      await env.orch.openConversation('c_parent');
      let current = true;
      const release = hold(env.orch);
      const forking = env.orch.forkConversation('c_parent', undefined, () => current);
      // The parent, open in the editor, became a branch as the fork was asked for.
      await until(() => existsSync(join(env.dir, '.siteorigin', 'history', 'history.json')), 'the parent to become a branch');
      expect(Object.keys(history(env.dir).branches!)).toEqual(['c_parent']);
      current = false;
      release();
      await expect(forking).rejects.toThrow('The project changed, so no branch was created.');
      await until(() => history(env.dir).branches === undefined, 'the branch to be let go');
    });
  });

  describe('opening a conversation with its design (#5170)', () => {
    const history = (dir: string) =>
      JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
        branches?: Record<string, { base: string | null; head: string | null }>;
        turnStates?: { runId: string; ref: string }[];
      };
    const siteName = (dir: string, ref: string | null) => {
      const blob = (h: string) => readFileSync(join(dir, '.siteorigin', 'history', 'blobs', `${h}.json`), 'utf8');
      const docs = (JSON.parse(blob(ref!)) as { docs: Record<string, string> }).docs;
      return (JSON.parse(blob(docs['siteorigin/site.json'])) as { name: string }).name;
    };
    const rename = async (env: Awaited<ReturnType<typeof setup>>, name: string) =>
      expect((await env.session.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename site' })).ok).toBe(true);
    /** A conversation and a fork of it whose designs differ: the parent, renamed since, open in the editor. */
    async function diverged() {
      const env = await setup();
      const parent = await env.ask('Make a launch checklist');
      const fork = await env.orch.forkConversation(parent);
      await rename(env, 'In the parent');
      return { ...env, parent, fork: fork.id };
    }

    it('puts each conversation’s design on the site as it opens, from its file or from memory, and says so once', async () => {
      const env = await diverged();
      const opened = await env.orch.openConversation(env.fork);
      expect(opened.checkout).toEqual({ status: 'applied', revision: env.session.revision });
      expect(env.session.state.site.name).toBe('Studio');
      // Said in the answer alone: never kept with the thread, in memory or in its file.
      expect(env.orch.conversation!.checkout).toBeUndefined();
      await rename(env, 'In the fork');

      // The parent is in memory (its request ended in this opening): the same.
      expect((await env.orch.openConversation(env.parent)).checkout).toMatchObject({ status: 'applied' });
      expect(env.session.state.site.name).toBe('In the parent');
      expect(existsSync(env.file(env.parent)) && env.stored(env.parent).checkout).toBe(undefined);
      const branches = history(env.dir).branches!;
      expect(siteName(env.dir, branches[env.fork].head)).toBe('In the fork');
      expect(siteName(env.dir, branches[env.parent].head)).toBe('In the parent');

      // Opened again, or a conversation with the same design: nothing to say, nothing written.
      const revision = env.session.revision;
      const shown = env.orch.conversation;
      expect(await env.orch.openConversation(env.parent)).toBe(shown);
      const twin = await env.orch.forkConversation(env.parent);
      expect((await env.orch.openConversation(twin.id)).checkout).toBeUndefined();
      expect(env.session.revision).toBe(revision);
    });

    it('keeps the design on its branch when returning to a named chat before its first request', async () => {
      const env = await diverged();
      const { id } = await env.orch.newConversation();
      await env.orch.renameConversation(id, 'Header ideas');
      await env.orch.openConversation(env.fork);
      expect(env.session.branchNow()).toBe(env.fork);
      expect(await env.orch.openConversation(id)).toMatchObject({ id, title: 'Header ideas', messages: [] });
      expect(env.session.branchNow()).toBe(env.fork);
      await rename(env, 'Still on the fork');
      await env.orch.openConversation(env.parent);
      await env.orch.openConversation(env.fork);
      expect(env.session.state.site.name).toBe('Still on the fork');
      await env.orch.openConversation(id);
      expect(await env.orch.send('Make it bold', env.ctx, id)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the first request to finish');
      expect(env.session.branchNow()).toBe(id);
    });

    it('opens another conversation to be read while a request holds the site, and loads it once the request has ended', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');

      const read = await env.orch.openConversation(env.fork);
      expect(read.id).toBe(env.fork);
      expect(read.checkout).toEqual({ status: 'blocked', message: expect.stringContaining('still working in “Make a launch checklist”') });
      expect(env.session.state.site.name).toBe('In the parent');
      // The site's saves are still the request's conversation's.
      expect(env.session.branchNow()).toBe(env.parent);
      // Back to the request's own conversation: the site as the request has it.
      expect((await env.orch.openConversation(env.parent)).checkout).toBeUndefined();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');

      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      // Sent in it while another's design holds the site: its design is put there first, and the message waits for a look.
      const sent = await env.orch.send('Make it blue', env.ctx, env.fork);
      expect(sent).toEqual({ ok: false, message: expect.stringContaining('The site now shows this conversation’s design') });
      expect(env.session.state.site.name).toBe('Studio');
      expect(env.session.branchNow()).toBe(env.fork);
      expect((await env.orch.openConversation(env.fork)).checkout).toBeUndefined();
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the request to finish');
    });

    it('queues a request sent in another conversation while one holds the site, and starts it on its own design (#5169)', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      const asked = env.adapter.seen.length;
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');
      // Sent in the fork, opened to be read: it waits its turn, the site still the parent's request's.
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: true });
      expect(env.session.state.site.name).toBe('In the parent');
      expect(env.session.branchNow()).toBe(env.parent);
      expect(env.adapter.seen).toHaveLength(asked);

      // As it starts, the fork's design is put on the site, and the parent's stays its own head.
      env.adapter.release();
      await until(() => env.adapter.seen.length === asked + 1 && env.adapter.waiting, 'the fork’s request to reach the model');
      expect(env.session.state.site.name).toBe('Studio');
      expect(env.session.branchNow()).toBe(env.fork);
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('In the parent');
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'both requests to finish');
      const turn = (await env.orch.readConversation(env.fork)).conversation.messages.at(-1)!;
      expect(turn.result?.status).toBe('no-changes');
    });

    it('starts an edit sent beside another conversation’s question on its own design, and answers a question there as the site is', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      const question = await env.orch.send('What does the hero say?', { ...env.ctx, mode: 'ask' }, env.parent);
      expect(question).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the question to reach the model');
      const asked = env.adapter.seen.length;
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');
      // A question going holds no canvas (#5169): the edit starts at once, on the fork's design.
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: true });
      await until(() => env.adapter.seen.length === asked + 1, 'the edit to reach the model');
      expect(env.session.state.site.name).toBe('Studio');
      expect(env.session.branchNow()).toBe(env.fork);
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'both requests to finish');
      // The question ended with the fork's design on the site: it left nothing of the parent's to fork from.
      expect((history(env.dir).turnStates ?? []).some((t) => t.runId === question.runId)).toBe(false);

      // A collaborator's question, with the parent shown again to be read beside a request: about the preview as it is.
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.fork)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      expect((await env.orch.openConversation(env.parent)).checkout?.status).toBe('blocked');
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      const guest = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
      const revision = env.session.revision;
      const before = env.adapter.seen.length;
      expect(await env.orch.send('What is on this page?', { ...env.ctx, mode: 'ask' }, undefined, undefined, guest)).toMatchObject({
        ok: true
      });
      await until(() => !env.orch.busy, 'the question to finish');
      expect(env.adapter.seen.length).toBe(before + 1);
      expect(env.session.state.site.name).toBe('Studio');
      expect(env.session.revision).toBe(revision);
    });

    it('takes a question sent while a waiting request’s design is being put on the site', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      await env.orch.openConversation(env.fork);
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: true });
      const third = (await env.orch.forkConversation(env.parent)).id;
      expect((await env.orch.openConversation(third)).checkout?.status).toBe('blocked');
      // The fork's design is held on its way to the site as its request starts.
      let gate!: () => void;
      const held = new Promise<void>((r) => (gate = r));
      let starting = false;
      const checkout = env.session.checkoutBranch.bind(env.session);
      vi.spyOn(env.session, 'checkoutBranch').mockImplementation(async (id, ask) => {
        if (ask.sentWith !== undefined) {
          starting = true;
          await held;
        }
        return checkout(id, ask);
      });
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => starting, 'the fork’s request to start');
      const asking = env.orch.send('What changed?', { ...env.ctx, mode: 'ask' }, third);
      gate();
      const answered = await asking;
      expect(answered).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'every request to finish');
      expect(env.session.branchNow()).toBe(env.fork);
      const turn = (await env.orch.readConversation(third)).conversation.messages.find((m) => m.runId === answered.runId);
      expect(turn?.result?.status).toBe('no-changes');
    });

    it('turns a collaborator’s question away when the preview changed while it was sent', async () => {
      const env = await diverged();
      let gate!: () => void;
      const held = new Promise<void>((r) => (gate = r));
      let switching = false;
      const checkout = env.session.checkoutBranch.bind(env.session);
      vi.spyOn(env.session, 'checkoutBranch').mockImplementation(async (id, ask) => {
        switching = true;
        await held;
        return checkout(id, ask);
      });
      const opening = env.orch.openConversation(env.fork);
      await until(() => switching, 'the fork’s design to be on its way');
      const guest = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
      const asking = env.orch.send('What is on this page?', { ...env.ctx, mode: 'ask' }, undefined, undefined, guest);
      gate();
      expect((await opening).checkout?.status).toBe('applied');
      expect(await asking).toEqual({ ok: false, message: expect.stringContaining('design changed') });
    });

    it('starts a request that waited on its conversation’s design when another put the same one there first', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const twin = (await env.orch.forkConversation(env.fork)).id;
      expect((await env.orch.openConversation(env.parent)).checkout?.status).toBe('applied');
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      await env.orch.openConversation(env.fork);
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: true });
      await env.orch.openConversation(twin);
      const sent = await env.orch.send('Make it green', env.ctx, twin);
      expect(sent).toMatchObject({ ok: true });
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'every request to finish');
      // The fork's request put the design they share on the site: the twin's starts on it, and holds it.
      const turn = (await env.orch.readConversation(twin)).conversation.messages.find((m) => m.runId === sent.runId);
      expect(turn?.result?.status).toBe('no-changes');
      expect(env.session.branchNow()).toBe(twin);
      expect(env.session.state.site.name).toBe('Studio');
    });

    it('opens it again to try once more, after the request ends', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe('Studio');
      // Its saves are its own from then.
      expect(env.session.branchNow()).toBe(env.fork);
      await rename(env, 'Retried');
      expect(siteName(env.dir, history(env.dir).branches![env.fork].head)).toBe('Retried');
    });

    /** Hold the next design put on the site just before it lands, until `release`. */
    function holdLanding(env: Awaited<ReturnType<typeof diverged>>) {
      const session = env.session as unknown as { publishing: <T>(fn: () => Promise<T>) => Promise<T> };
      const publishing = session.publishing.bind(session);
      let landing!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((r) => (landing = r));
      const gate = new Promise<void>((r) => (release = r));
      vi.spyOn(session, 'publishing').mockImplementationOnce(async (fn) => {
        landing();
        await gate;
        return publishing(fn);
      });
      return { reached, release };
    }

    it('opens the conversation shown again behind a design still being put on the site, so the site ends with its own', async () => {
      const env = await diverged();
      const held = holdLanding(env);
      const going = env.orch.openConversation(env.fork);
      await held.reached;
      const back = env.orch.openConversation(env.parent);
      held.release();
      // Its design reached the site: it is said so, though the later open then puts the parent's back.
      expect((await going).checkout).toMatchObject({ status: 'applied' });
      expect((await back).checkout).toMatchObject({ status: 'applied' });
      expect(env.session.state.site.name).toBe('In the parent');
      expect(env.session.branchNow()).toBe(env.parent);
      expect(env.orch.conversation?.id).toBe(env.parent);
    });

    it('shows a conversation whose design reached the site as another was asked for, should that one fail (#5403)', async () => {
      const env = await diverged();
      const held = holdLanding(env);
      const going = env.orch.openConversation(env.fork);
      await held.reached;
      // Asked for later, and gone before it is read: the site is left as the fork's open left it.
      const missing = env.orch.openConversation('c_missing');
      held.release();
      await expect(missing).rejects.toThrow();
      expect((await going).checkout).toMatchObject({ status: 'applied' });
      expect(env.session.state.site.name).toBe('Studio');
      expect(env.session.branchNow()).toBe(env.fork);
      expect(env.orch.conversation?.id).toBe(env.fork);
      // What the editor reads to go back to it.
      expect((await env.orch.shownConversation())?.id).toBe(env.fork);
    });

    it('says with what it shows why the site is not its design, while the saves go where that open left them', async () => {
      const env = await diverged();
      // Opened over an edit not saved yet: the fork shows, with the site and its saves kept the parent's.
      const opened = await env.orch.openConversation(env.fork, { keepSite: true });
      expect(opened.checkout?.status).toBe('blocked');
      expect((await env.orch.shownConversation())?.checkout).toEqual(opened.checkout);
      // A save meanwhile, as a request still going in the parent's thread makes, changes none of that.
      await rename(env, 'Changed since');
      expect(env.session.branchNow()).toBe(env.parent);
      expect((await env.orch.shownConversation())?.checkout).toEqual(opened.checkout);
      // The parent deleted, the saves are no conversation's: nothing said holds.
      await env.orch.deleteConversation(env.parent);
      expect(env.session.branchNow()).toBeNull();
      expect(env.orch.conversation?.id).toBe(env.fork);
      expect(await env.orch.shownConversation()).not.toHaveProperty('checkout');
    });

    it('says nothing with what it shows once another conversation shows, or after a design was put on the site', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork, { keepSite: true })).checkout?.status).toBe('blocked');
      await env.orch.openConversation(env.parent);
      expect(await env.orch.shownConversation()).not.toHaveProperty('checkout');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(await env.orch.shownConversation()).not.toHaveProperty('checkout');
    });

    it('says why the site is not its design when the conversation shown, whose design can’t be read, is opened again', async () => {
      const env = await diverged();
      const head = history(env.dir).branches![env.fork].head;
      rmSync(join(env.dir, '.siteorigin', 'history', 'blobs', `${head}.json`));
      (env.session as unknown as { designCache: { clear(): void } }).designCache.clear();
      const first = await env.orch.openConversation(env.fork);
      expect(first.checkout).toEqual({ status: 'unchanged', message: DESIGN_UNREADABLE });
      expect(env.session.branchNow()).toBe(env.fork);
      // Picked again before the editor showed that answer: this one says it too, as shownConversation does.
      expect((await env.orch.openConversation(env.fork)).checkout).toEqual(first.checkout);
      expect((await env.orch.shownConversation())?.checkout).toEqual(first.checkout);
    });

    it('shows an open whose design reached the site after a follow of History showed another, should a later open fail', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      // Undo gives the site, and its saves, back to the parent while the chat still shows the fork.
      expect((await env.session.undo()).ok).toBe(true);
      const held = holdLanding(env);
      const following = env.orch.followSite(env.session, env.parent);
      const going = env.orch.openConversation(env.fork);
      await held.reached;
      // The chat followed the parent before the fork's design landed again.
      expect((await following)?.id).toBe(env.parent);
      const missing = env.orch.openConversation('c_missing');
      held.release();
      await expect(missing).rejects.toThrow();
      expect((await going).checkout).toMatchObject({ status: 'applied' });
      expect(env.session.branchNow()).toBe(env.fork);
      expect(env.orch.conversation?.id).toBe(env.fork);
    });

    it('never shows an open overtaken whose design and saves stayed off the site', async () => {
      const env = await diverged();
      const session = env.session as unknown as { checkoutBranch: (...a: unknown[]) => Promise<unknown> };
      const checkout = session.checkoutBranch.bind(session);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let decided!: () => void;
      const reached = new Promise<void>((r) => (decided = r));
      vi.spyOn(session, 'checkoutBranch').mockImplementationOnce(async (...a: unknown[]) => {
        const r = await checkout(...a);
        decided();
        await gate;
        return r;
      });
      // Asked with an edit not saved yet: the fork's design is left off the site, and the saves stay the parent's.
      const going = env.orch.openConversation(env.fork, { keepSite: true });
      await reached;
      const missing = env.orch.openConversation('c_missing');
      const refused = expect(going).rejects.toThrow('Another conversation was opened meanwhile.');
      release();
      await expect(missing).rejects.toThrow();
      await refused;
      expect(env.session.branchNow()).toBe(env.parent);
      expect(env.orch.conversation?.id).toBe(env.parent);
    });

    it('leaves a new conversation shown over one whose design reached the site as it was asked for', async () => {
      const env = await diverged();
      const held = holdLanding(env);
      const going = env.orch.openConversation(env.fork);
      await held.reached;
      const fresh = await env.orch.newConversation();
      held.release();
      await expect(going).rejects.toThrow('Another conversation was opened meanwhile.');
      // The site keeps the design put there, and its saves stay that conversation's until one is sent in the new one.
      expect(env.orch.conversation?.id).toBe(fresh.id);
      expect(env.session.branchNow()).toBe(env.fork);
    });

    it('never starts a request on a design being put on the site as it is sent', async () => {
      const env = await diverged();
      const held = holdLanding(env);
      const going = env.orch.openConversation(env.fork);
      await held.reached;
      const sent = env.orch.send('Tighten the hero', env.ctx, env.parent);
      held.release();
      expect((await going).checkout?.status).toBe('applied');
      expect(await sent).toEqual({ ok: false, message: expect.stringContaining('no longer open') });
      expect(env.orch.busy).toBe(false);
      expect(env.session.state.site.name).toBe('Studio');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('In the parent');
    });

    it('puts the shown conversation’s design back when it is opened again after Undo took its switch back', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect((await env.session.undo()).ok).toBe(true);
      // The site is the parent's again, and so are its saves; the fork keeps its own design.
      expect(env.session.state.site.name).toBe('In the parent');
      expect(env.session.branchNow()).toBe(env.parent);
      expect(siteName(env.dir, history(env.dir).branches![env.fork].head)).toBe('Studio');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe('Studio');
    });

    /** The chat following what History puts on the site, as main wires it (src/main/index.ts): what it opened. */
    const follow = (env: Awaited<ReturnType<typeof setup>>) => {
      const followed: string[] = [];
      env.session.on(
        'site-conversation',
        (id: string | null) => void env.orch.followSite(env.session, id).then((c) => c && followed.push(c.id))
      );
      return followed;
    };

    it('opens the conversation whose design Undo or Redo of a switch puts back, so the chat and the site agree (#5397)', async () => {
      const env = await diverged();
      const followed = follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(followed).toEqual([]);
      const steps = env.session.historyInfo().entries.length;

      expect((await env.session.undo()).ok).toBe(true);
      await until(() => env.orch.conversation?.id === env.parent, 'the chat to follow Undo');
      expect(followed).toEqual([env.parent]);
      expect([env.session.state.site.name, env.session.branchNow()]).toEqual(['In the parent', env.parent]);
      // Sent in the fork, as a chat still showing it would: it is not open, so nothing is put on the site.
      expect(await env.orch.send('Make it blue', env.ctx, env.fork)).toMatchObject({ ok: false });
      // Sent in the parent, it goes on the site as it is: no design is put back first.
      expect(await env.orch.send('Make it bold', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the request to finish');
      expect(env.session.state.site.name).toBe('In the parent');
      expect(env.session.historyInfo().entries.some((e, i) => i >= steps && /^Switch to/.test(e.label))).toBe(false);
      // The author's saves are the parent's.
      await rename(env, 'Back in the parent');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('Back in the parent');
      expect(siteName(env.dir, history(env.dir).branches![env.fork].head)).toBe('Studio');
    });

    it('opens the conversation a Redo of a switch puts back, with nothing put on the site again', async () => {
      const env = await diverged();
      const followed = follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect((await env.session.undo()).ok).toBe(true);
      await until(() => env.orch.conversation?.id === env.parent, 'the chat to follow Undo');
      const revision = env.session.revision;
      expect((await env.session.redo()).ok).toBe(true);
      await until(() => env.orch.conversation?.id === env.fork, 'the chat to follow Redo');
      expect(followed).toEqual([env.parent, env.fork]);
      expect([env.session.state.site.name, env.session.branchNow(), env.session.revision]).toEqual(['Studio', env.fork, revision + 1]);
      // Opened again, it is the site's already: nothing to do.
      expect((await env.orch.openConversation(env.fork)).checkout).toBeUndefined();
      expect(env.session.revision).toBe(revision + 1);
    });

    it('opens a new conversation when a Redo puts back the design of one deleted since, whose design it is no longer', async () => {
      const env = await diverged();
      const followed = follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect((await env.session.undo()).ok).toBe(true);
      await until(() => env.orch.conversation?.id === env.parent, 'the chat to follow Undo');
      await env.orch.deleteConversation(env.fork);
      expect((await env.session.redo()).ok).toBe(true);
      await until(() => followed.length === 2, 'the chat to follow Redo');
      // No conversation's design is on the site: the chat shows a new one, and the parent no longer claims it.
      const shown = env.orch.conversation!;
      expect([shown.id === env.parent, shown.id === env.fork, shown.messages]).toEqual([false, false, []]);
      expect([env.session.state.site.name, env.session.branchNow()]).toEqual(['Studio', null]);
    });

    it('sends nothing in the conversation the chat showed while it follows an Undo, and never puts its design back', async () => {
      const env = await diverged();
      follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      // The parent's thread is read from its file, which waits here.
      const release = hold(env.orch);
      expect((await env.session.undo()).ok).toBe(true);
      // A message sent in the fork meanwhile, the chat still showing it: refused, the site left as Undo left it.
      const sent = await env.orch.send('Make it blue', env.ctx, env.fork);
      expect(sent).toEqual({ ok: false, message: expect.stringContaining('no longer open') });
      expect([env.session.state.site.name, env.session.branchNow()]).toEqual(['In the parent', env.parent]);
      release();
      await until(() => env.orch.conversation?.id === env.parent, 'the chat to follow Undo');
      expect(env.session.state.site.name).toBe('In the parent');
    });

    it('still follows an Undo when a conversation asked for meanwhile cannot be opened', async () => {
      const env = await diverged();
      const followed = follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const release = hold(env.orch);
      expect((await env.session.undo()).ok).toBe(true);
      const opening = env.orch.openConversation('c_missing');
      release();
      await expect(opening).rejects.toThrow();
      await until(() => env.orch.conversation?.id === env.parent, 'the chat to follow Undo');
      expect(followed).toEqual([env.parent]);
    });

    it('leaves a new conversation with nothing in it shown, taking whichever design Undo puts back', async () => {
      const env = await diverged();
      const followed = follow(env);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const fresh = await env.orch.newConversation();
      expect((await env.session.undo()).ok).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      expect([env.orch.conversation, followed]).toEqual([fresh, []]);
      // Sent in it, it goes on the site as it is.
      expect(await env.orch.send('Make it bold', env.ctx, fresh.id)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the request to finish');
      expect([env.session.state.site.name, env.session.branchNow()]).toEqual(['In the parent', fresh.id]);
    });

    it('refuses an open asked for before the Undo it follows, and shows the editor what main shows once both are done', async () => {
      const env = await diverged();
      follow(env);
      env.write(thread('c_stored', [['Plan the gallery page', '2026-11-18T09:00:00.000Z']]));
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const release = hold(env.orch);
      const opening = env.orch.openConversation('c_stored');
      expect((await env.session.undo()).ok).toBe(true);
      const shown = env.orch.shownConversation();
      release();
      await expect(opening).rejects.toThrow(/opened meanwhile/);
      expect((await shown)?.id).toBe(env.parent);
      expect([env.orch.conversation?.id, env.session.branchNow()]).toEqual([env.parent, env.parent]);
    });

    it('follows a design put back for a conversation deleted since as no conversation’s', async () => {
      const env = await diverged();
      const other = await env.orch.forkConversation(env.parent);
      await env.orch.openConversation(other.id);
      await env.orch.deleteConversation(env.fork);
      // As Retry may report the conversation it finished a switch for, deleted while the save was stopped.
      const shown = await env.orch.followSite(env.session, env.fork);
      expect([shown?.id === other.id, shown?.messages]).toEqual([false, []]);
      expect(env.orch.conversation).toBe(shown);
    });

    it('restores the remembered conversation with the site as it is while the chat follows an Undo as the project opens', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const twin = await env.orch.forkConversation(env.fork);
      // As the project opens again: the conversation continued most recently, the fork's own fork, is picked first.
      const again = env.make();
      expect((await again.loadConversations()).active.id).toBe(twin.id);
      env.session.on('site-conversation', (id: string | null) => void again.followSite(env.session, id));
      const release = hold(again);
      // Undo puts the parent's design back, and the chat follows it while the editor restores the fork it remembers.
      expect((await env.session.undo()).ok).toBe(true);
      const revision = env.session.revision;
      const restoring = again.openConversation(env.fork, { adopt: true });
      release();
      // Shown to be read, as a restore is: the design Undo put back stays, and nothing is written.
      expect((await restoring).checkout).toBeUndefined();
      expect([env.session.state.site.name, env.session.revision, env.session.branchNow()]).toEqual(['In the parent', revision, env.parent]);
    });

    it('answers a restore asked for once the chat has followed an Undo with the followed conversation, opening nothing', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const twin = await env.orch.forkConversation(env.fork);
      const again = env.make();
      expect((await again.loadConversations()).active.id).toBe(twin.id);
      env.session.on('site-conversation', (id: string | null) => void again.followSite(env.session, id));
      expect((await env.session.undo()).ok).toBe(true);
      await until(() => again.conversation?.id === env.parent, 'the chat to follow Undo');
      // The editor restores the fork it remembers, as it read the list before the Undo.
      const revision = env.session.revision;
      expect((await again.openConversation(env.fork, { adopt: true })).id).toBe(env.parent);
      expect([env.session.state.site.name, env.session.revision, env.session.branchNow()]).toEqual(['In the parent', revision, env.parent]);
    });

    it('lets a conversation opened while the chat follows an Undo show, with its design', async () => {
      const env = await diverged();
      const followed = follow(env);
      const other = await env.orch.forkConversation(env.parent);
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      const release = hold(env.orch);
      expect((await env.session.undo()).ok).toBe(true);
      // Asked for after the Undo: it wins over the conversation Undo put back.
      const opening = env.orch.openConversation(other.id);
      release();
      expect((await opening).id).toBe(other.id);
      await new Promise((r) => setTimeout(r, 20));
      // Followed first, as main reads the threads in turn, then opened: the one asked for last is the one shown.
      expect(followed).toEqual([env.parent]);
      expect(env.orch.conversation?.id).toBe(other.id);
      expect(env.session.branchNow()).toBe(other.id);
    });

    it('keeps the site’s saves with its design when the conversation open to be read is deleted', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      await env.orch.deleteConversation(env.fork);
      expect(env.session.branchNow()).toBe(env.parent);
      await rename(env, 'Kept by the parent');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('Kept by the parent');
    });

    it('leaves the site’s saves with no conversation when the one whose design it holds is deleted while another is read', async () => {
      const env = await diverged();
      env.adapter.hold = true;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => env.adapter.waiting, 'the request to reach the model');
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('blocked');
      env.adapter.hold = false;
      env.adapter.release();
      await until(() => !env.orch.busy, 'the request to finish');
      await env.orch.deleteConversation(env.parent);
      // No saved conversation's head moves to a design that is none of theirs, and the deleted one's branch is gone.
      expect(env.session.branchNow()).toBeNull();
      expect(history(env.dir).branches![env.parent]).toBeUndefined();
      const forkHead = history(env.dir).branches![env.fork].head;
      await rename(env, 'Orphaned');
      expect(history(env.dir).branches![env.fork].head).toBe(forkHead);
      // Opened, the fork's own design is put back on the site.
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe('Studio');
    });

    it('starts a request only on the design it was sent with', async () => {
      const env = await diverged();
      const begin = vi.spyOn(env.session, 'beginRun');
      const sent = env.session.checkouts;
      expect(await env.orch.send('Tighten the hero', env.ctx, env.parent)).toMatchObject({ ok: true });
      await until(() => !env.orch.busy, 'the request to finish');
      expect(begin).toHaveBeenCalledWith(expect.any(String), env.parent, sent);
    });

    it('gives the site back when the first request of a new conversation is not sent after all', async () => {
      const env = await diverged();
      await env.orch.newConversation();
      const refused = { guestName: 'Sam', grantId: 'g_1', accept: () => 'Sam’s access was taken away.', check: () => null };
      const sent = await env.orch.send('Add a pricing page', { ...env.ctx, mode: 'edit', scope: 'page' }, undefined, undefined, refused);
      expect(sent).toEqual({ ok: false, message: 'Sam’s access was taken away.' });
      // Nothing was sent in it: the site's saves are the parent's again.
      expect(env.session.branchNow()).toBe(env.parent);
      await rename(env, 'After the refusal');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('After the refusal');
    });

    it('keeps the site, and its saves, with the conversation it came from until something is sent in a new one', async () => {
      const env = await diverged();
      await env.orch.newConversation();
      // Nothing sent in the new one yet: an edit by hand is the parent's, whose design the site still holds.
      await rename(env, 'Before sending');
      expect(env.session.branchNow()).toBe(env.parent);
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('Before sending');
      const fresh = await env.ask('Add a pricing page');
      expect(env.session.branchNow()).toBe(fresh);
      await rename(env, 'After sending');
      expect(siteName(env.dir, history(env.dir).branches![fresh].head)).toBe('After sending');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('Before sending');
      expect((await env.orch.openConversation(env.parent)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe('Before sending');
    });

    it('gives the site’s saves, as the project opens, to the conversation whose design it holds, whichever is shown first', async () => {
      const env = await diverged();
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect((await env.orch.openConversation(env.parent)).checkout?.status).toBe('applied');
      const again = env.make();
      const { active } = await again.loadConversations();
      expect(env.session.branchNow()).toBe(env.parent);
      await rename(env, 'After reopening');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('After reopening');
      expect(siteName(env.dir, history(env.dir).branches![env.fork].head)).toBe('Studio');
      // Shown first without its design on the site, it is put there once opened.
      if (active.id === env.fork) {
        expect((await again.openConversation(env.fork)).checkout?.status).toBe('applied');
        expect(env.session.state.site.name).toBe('Studio');
      }
    });

    it('opens a conversation with the site kept as it is while an edit made on it is not saved (#5403)', async () => {
      // The parent's design is on the site, its saves the parent's.
      const env = await diverged();
      expect(env.session.branchNow()).toBe(env.parent);
      const revision = env.session.revision;
      // Its own design is left off the site, saying why, and the site's saves stay the branch its design is.
      expect((await env.orch.openConversation(env.fork, { keepSite: true })).checkout).toEqual({
        status: 'blocked',
        message: expect.stringContaining('a change of yours is not saved yet')
      });
      expect(env.session.state.site.name).toBe('In the parent');
      expect(env.session.revision).toBe(revision);
      expect(env.session.branchNow()).toBe(env.parent);
      expect(env.orch.conversation?.id).toBe(env.fork);
      // One whose design the site has already is opened to be read: the edit's saves still go to the parent.
      const twin = await env.orch.forkConversation(env.parent);
      expect((await env.orch.openConversation(twin.id, { keepSite: true })).checkout).toEqual({
        status: 'unchanged',
        message: expect.stringContaining('still go to the conversation you came from')
      });
      expect(env.session.branchNow()).toBe(env.parent);
      await rename(env, 'Saved at last');
      expect(siteName(env.dir, history(env.dir).branches![env.parent].head)).toBe('Saved at last');
      // Opened again once it is saved, the design is put there.
      expect((await env.orch.openConversation(env.fork)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe('Studio');
    });

    it('restores the conversation open when the project was last used with the site as it is', async () => {
      const env = await diverged();
      // Changed outside the app while it was closed: the design of no branch.
      expect(
        (await env.session.apply({ operations: [{ type: 'site.update', name: 'Edited outside' }] }, { label: 'Reload', source: 'system' }))
          .ok
      ).toBe(true);
      // As the project opens again: the conversation continued most recently is picked first, then the editor restores
      // the one it had open.
      const again = env.make();
      const { active } = await again.loadConversations();
      const remembered = active.id === env.fork ? env.parent : env.fork;
      const revision = env.session.revision;
      expect((await again.openConversation(remembered, { adopt: true })).checkout).toBeUndefined();
      expect(env.session.state.site.name).toBe('Edited outside');
      expect(env.session.revision).toBe(revision);
      expect(env.session.branchNow()).toBe(remembered);
      // Once restored, adopt is for nothing: the conversation open is answered, and nothing is opened over it (#5397).
      const other = remembered === env.fork ? env.parent : env.fork;
      expect((await again.openConversation(other, { adopt: true })).id).toBe(remembered);
      expect([env.session.state.site.name, env.session.revision]).toEqual(['Edited outside', revision]);
      // An open as any other puts its design on the site.
      expect((await again.openConversation(other)).checkout?.status).toBe('applied');
      expect(env.session.state.site.name).toBe(other === env.fork ? 'Studio' : 'In the parent');
    });
  });
});
