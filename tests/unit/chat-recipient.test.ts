/**
 * Where the next AI message goes, and what it carries (issue #86): the next-message selector is told apart from the
 * model a turn went to, and a message to a model that has not seen the conversation's recent messages says so.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage, ProviderStatus } from '@shared/api';
import type { TurnModel } from '@shared/turn-model';
import { REPLAYED_MESSAGES } from '@shared/turn-model';
import { SUMMARY_TURNS } from '@shared/earlier-summary';
import {
  chatNotice,
  messageRecipient,
  modelLines,
  nextRecipient,
  recipientText,
  sameRecipient,
  switchNotice,
  switchNoticeText,
  turnRecipient
} from '../../src/renderer/src/lib/chatRecipient';

const t = '2026-11-24T09:00:00.000Z';
const A: TurnModel = { provider: 'local', id: 'studio-a', label: 'studio-a' };
const B: TurnModel = { provider: 'local', id: 'studio-b', label: 'studio-b' };
const SOL: TurnModel = { provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' };
const SONNET: TurnModel = { provider: 'anthropic', id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' };

let n = 0;
/** One request and its turn, handled by `model` (none: the turn never reached a model, or predates the stamp). */
const exchange = (model?: unknown, extra: Partial<ChatMessage> = {}): ChatMessage[] => {
  n++;
  return [
    { id: `u${n}`, role: 'user', text: `note ${n}`, time: t },
    {
      id: `a${n}`,
      role: 'assistant',
      text: '',
      time: t,
      runId: `run_${n}`,
      ...(model !== undefined ? { model: model as TurnModel } : {}),
      result: { status: 'no-changes', summary: 'Done.', changes: [], validation: [], canUndo: false },
      ...extra
    }
  ];
};

const openai: Pick<ProviderStatus, 'id' | 'models'> = { id: 'openai', models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] };
const anthropic: Pick<ProviderStatus, 'id' | 'models'> = {
  id: 'anthropic',
  models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }]
};
const local: Pick<ProviderStatus, 'id' | 'models'> = { id: 'local', models: [] };
const models = (m: Partial<Record<'openai' | 'anthropic' | 'local', string>>) => ({
  openai: 'gpt-6.2-sol',
  anthropic: 'claude-sonnet-5-5',
  local: '',
  ...m
});
const toLocal = (id: string) => nextRecipient(local, models({ local: id }))!;

describe('the next message recipient', () => {
  it('uses Thinking only when sending directly to the loaded editor, never a hosted model or a server with the same name', () => {
    const enabled = { routed: false, deviceThinking: true };
    for (const onDevice of ['local-0.8b', 'local-2b', 'local-4b'] as const) {
      const id = onDevice === 'local-0.8b' ? 'siteorigin-qwen3.5-0.8b' : 'siteorigin-qwen3.5-2b';
      const next = { provider: 'local' as const, id, label: 'Qwen', onDevice };
      const pinned = { provider: 'local', model: id, onDevice };
      expect(messageRecipient(next, { routed: false })).toStrictEqual(pinned);
      expect(messageRecipient(next, { routed: false, deviceThinking: false })).toStrictEqual(pinned);
      expect(messageRecipient(next, enabled)).toStrictEqual({ ...pinned, deviceThinking: true });
      expect(messageRecipient(toLocal(id), enabled)).toStrictEqual({ provider: 'local', model: id, localServer: null });
      expect(messageRecipient(nextRecipient(local, models({}), id), enabled)).toStrictEqual({
        provider: 'local',
        model: id,
        localServer: null,
        auto: true
      });
    }
    const hosted = nextRecipient(openai, models({}));
    expect(messageRecipient(hosted, enabled)).toStrictEqual({ provider: 'openai', model: 'gpt-6.2-sol' });
    expect(messageRecipient(hosted, { ...enabled, routed: true })).toStrictEqual({
      provider: 'openai',
      model: 'gpt-6.2-sol',
      routed: true
    });
    expect(messageRecipient(null, enabled)).toBeUndefined();
  });

  it('comes from Settings, with the model labelled as Settings list it', () => {
    expect(nextRecipient(openai, models({}))).toEqual({ provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' });
    expect(recipientText(nextRecipient(openai, models({}))!)).toBe('GPT-6.2 Sol (OpenAI)');
    // A custom model ID is shown as typed.
    expect(recipientText(nextRecipient(openai, models({ openai: 'gpt-custom' }))!)).toBe('gpt-custom (OpenAI)');
    expect(recipientText(toLocal('studio-b'))).toBe('studio-b (Local model)');
    // No local model chosen: the server picks its own, which is not known until a turn runs.
    expect(toLocal('')).toEqual({ provider: 'local', id: null, label: "server's model" });
    expect(recipientText(toLocal(''))).toBe("server's model (Local model)");
    expect(nextRecipient(undefined, models({}))).toBeNull();
    expect(recipientText(nextRecipient(anthropic, models({}))!)).toBe('Claude Sonnet 5.5 (Anthropic)');
    // A blank choice is no choice.
    expect(toLocal('   ').id).toBeNull();
  });

  it('explains what follows a request for variations without losing a warning about earlier messages', () => {
    const request = exchange(undefined, {
      result: {
        status: 'completed',
        summary: 'Requested 2 variations.',
        variationIds: ['a', 'b'],
        changes: [],
        validation: [],
        canUndo: false
      }
    });
    const hosted = nextRecipient(openai, models({}));
    expect(switchNoticeText(switchNotice(request, toLocal('studio-a'))!)).toBe(
      'Your next message shares the request for variations with studio-a (Local model).'
    );
    expect(switchNoticeText(switchNotice(request, hosted)!)).toContain('Those messages leave this computer.');
    expect(switchNoticeText(switchNotice([...exchange(A), ...request], hosted)!)).toContain(
      'with studio-a (Local model). Those messages leave this computer.'
    );
    expect(switchNoticeText(switchNotice([...exchange(), ...request], hosted)!)).toContain('recent messages from your conversation');
    expect(switchNoticeText(chatNotice(request, hosted, true)!)).toContain('Automatic routing');
    expect(switchNotice([...request, ...exchange(SOL)], hosted)).toBeNull();
  });

  it('names the model a local server offers first when Settings leave the choice to it', () => {
    // `auto`: the server chose it, so a later turn is told apart from a pick of the same model (#3393).
    expect(nextRecipient(local, models({ local: '' }), 'studio-b')).toEqual({
      provider: 'local',
      id: 'studio-b',
      label: 'studio-b',
      auto: true
    });
    expect(recipientText(nextRecipient(local, models({ local: '' }), 'studio-b')!)).toBe('studio-b (Local model)');
    // Unknown (the server did not answer) or blank: still the server's model.
    expect(nextRecipient(local, models({ local: '' }), null)?.id).toBeNull();
    expect(nextRecipient(local, models({ local: '' }), '  ')?.id).toBeNull();
    // A model chosen in Settings wins, and only a local server is asked.
    expect(nextRecipient(local, models({ local: 'studio-a' }), 'studio-b')?.id).toBe('studio-a');
    expect(nextRecipient(openai, models({}), 'studio-b')?.id).toBe('gpt-6.2-sol');
  });

  it('matches a turn by provider and model ID, and an automatic local pick only another automatic one', () => {
    expect(sameRecipient(A, toLocal('studio-a'))).toBe(true);
    expect(sameRecipient(A, toLocal('studio-b'))).toBe(false);
    // Matched by ID, never by name.
    expect(sameRecipient({ ...A, label: 'studio-b' }, toLocal('studio-b'))).toBe(false);
    expect(sameRecipient(SOL, nextRecipient(openai, models({}))!)).toBe(true);
    expect(sameRecipient(SOL, nextRecipient(anthropic, models({}))!)).toBe(false);
    // The same ID under another provider is another model.
    expect(sameRecipient({ provider: 'local', id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' }, nextRecipient(openai, models({}))!)).toBe(false);
    // An explicit choice changed to "Use the server's model" is a switch; the server picking again is not.
    expect(sameRecipient(A, toLocal(''))).toBe(false);
    expect(sameRecipient({ ...B, auto: true }, toLocal(''))).toBe(true);
    // A turn the server picked studio-b for matches studio-b chosen by name, and nothing else.
    expect(sameRecipient({ ...B, auto: true }, toLocal('studio-b'))).toBe(true);
    expect(sameRecipient({ ...B, auto: true }, toLocal('studio-a'))).toBe(false);
  });

  it('reads a turn model only from an assistant turn, and never a malformed one', () => {
    const [user, turn] = exchange(A);
    expect(turnRecipient(turn)).toEqual(A);
    expect(turnRecipient({ ...user, model: A })).toBeNull();
    expect(turnRecipient(exchange({ provider: 'local', id: '' })[1])).toBeNull();
    expect(turnRecipient(exchange()[1])).toBeNull();
    expect(turnRecipient(null)).toBeNull();
  });
});

describe('the notice between two loopback servers', () => {
  it('names each server when only the port differs', () => {
    const a8080: TurnModel = { ...A, localServer: 'http://127.0.0.1:8080/v1' };
    const next = { ...toLocal('studio-a'), localServer: 'http://127.0.0.1:11434/v1' };
    const notice = switchNotice([...exchange(a8080)], next);
    expect(switchNoticeText(notice!)).toBe(
      'Your next message goes to studio-a (Local model at 127.0.0.1:11434) with recent messages from your conversation with studio-a (Local model at 127.0.0.1:8080).'
    );
  });
});

describe('the notice between loopback servers sharing a host and port', () => {
  it('adds the scheme and path when the host and port alone would not tell them apart', () => {
    const a: TurnModel = { ...A, localServer: 'http://127.0.0.1/v1' };
    const next = { ...toLocal('studio-a'), localServer: 'https://127.0.0.1/v1' };
    expect(switchNoticeText(switchNotice([...exchange(a)], next)!)).toBe(
      'Your next message goes to studio-a (Local model at https://127.0.0.1/v1) with recent messages from your conversation with studio-a (Local model at http://127.0.0.1/v1).'
    );
  });
});

describe('the notice before a message goes to another model', () => {
  it('appears when the conversation so far went to a local model and the next message goes to a hosted one', () => {
    const notice = switchNotice([...exchange(A)], nextRecipient(openai, models({})));
    expect(notice).toMatchObject({ earlier: [A], unknown: false, leavesComputer: true });
    expect(switchNoticeText(notice!)).toBe(
      'Your next message goes to GPT-6.2 Sol (OpenAI) with recent messages from your conversation with studio-a (Local model). Those messages leave this computer.'
    );
  });

  it('appears from hosted to local, and between two local models, without the leaving-this-computer warning', () => {
    const toA = switchNotice([...exchange(SOL)], toLocal('studio-a'));
    expect(toA).toMatchObject({ earlier: [SOL], leavesComputer: false });
    expect(switchNoticeText(toA!)).toBe(
      'Your next message goes to studio-a (Local model) with recent messages from your conversation with GPT-6.2 Sol (OpenAI).'
    );
    expect(switchNotice([...exchange(A)], toLocal('studio-b'))).toMatchObject({ earlier: [A], leavesComputer: false });
    // Hosted to another hosted provider is a switch too.
    expect(switchNotice([...exchange(SOL)], nextRecipient(anthropic, models({})))).toMatchObject({ earlier: [SOL], leavesComputer: false });
  });

  it('appears while a turn is still running with the model the next message no longer goes to', () => {
    const running = exchange(A, { result: undefined });
    expect(switchNotice(running, toLocal('studio-b'))?.earlier).toEqual([A]);
    // The running turn already went to the chosen model: nothing new reaches it.
    expect(switchNotice([...exchange(A), ...exchange(B, { result: undefined })], toLocal('studio-b'))).toBeNull();
  });

  it('is gone once the new model has handled a turn, which carried everything before it', () => {
    expect(switchNotice([...exchange(A), ...exchange(B)], toLocal('studio-b'))).toBeNull();
    // Switching back: only the turns after A's last one are new to A.
    const back = switchNotice([...exchange(A), ...exchange(SONNET), ...exchange(B), ...exchange(B)], toLocal('studio-a'));
    expect(back?.earlier).toEqual([B, SONNET]);
    expect(switchNoticeText(back!)).toContain('from your conversation with studio-b (Local model) and Claude Sonnet 5.5 (Anthropic).');
  });

  it('names each other model once, newest first', () => {
    const notice = switchNotice([...exchange(A), ...exchange(B), ...exchange(A)], nextRecipient(openai, models({})));
    expect(notice?.earlier).toEqual([A, B]);
    expect(switchNoticeText(notice!)).toContain('from your conversation with studio-a (Local model) and studio-b (Local model).');
  });

  it('still warns after a turn its model never answered, which may not have reached it', () => {
    const stopped = { status: 'cancelled' as const, summary: 'Stopped.', changes: [], validation: [], canUndo: false };
    // A local prompt stopped before an answer, then the switch to OpenAI: that prompt was for the local model only.
    const local = switchNotice([...exchange({ ...A, unanswered: true }, { result: stopped })], nextRecipient(openai, models({})));
    expect(local).toMatchObject({ earlier: [{ ...A, unanswered: true }], leavesComputer: true });
    // B was sent A's conversation, but stopped before answering: B may not have it, so the next message to B warns.
    expect(
      switchNotice([...exchange(A), ...exchange({ ...B, unanswered: true }, { result: stopped })], toLocal('studio-b'))?.earlier
    ).toEqual([A]);
    // An unanswered turn for the same model, with nothing else before it, is nothing new.
    expect(switchNotice([...exchange({ ...B, unanswered: true }, { result: stopped })], toLocal('studio-b'))).toBeNull();
    // Once B answers, it has everything before.
    expect(
      switchNotice([...exchange(A), ...exchange({ ...B, unanswered: true }, { result: stopped }), ...exchange(B)], toLocal('studio-b'))
    ).toBeNull();
  });

  it('warns about messages no model is named for: never sent to one, or stored before turns named one', () => {
    const failed = { status: 'failed' as const, summary: 'Could not reach the local server.', changes: [], validation: [], canUndo: false };
    // A note that never reached a model (the local server was down), now going to OpenAI.
    const down = switchNotice([...exchange(SOL), ...exchange(undefined, { result: failed })], nextRecipient(openai, models({})));
    expect(down).toMatchObject({ earlier: [], unknown: true, leavesComputer: true });
    expect(switchNoticeText(down!)).toBe(
      'Your next message goes to GPT-6.2 Sol (OpenAI) with recent messages from your conversation. Those messages leave this computer.'
    );
    // ...and a known earlier model is still named with it.
    expect(switchNotice([...exchange(A), ...exchange(undefined, { result: failed })], nextRecipient(openai, models({})))).toMatchObject({
      earlier: [A],
      unknown: true
    });
    // A conversation from before turns were stamped, reopened: whoever had it, the next model may not.
    expect(switchNotice([...exchange(), ...exchange()], toLocal('studio-a'))).toMatchObject({
      earlier: [],
      unknown: true,
      leavesComputer: false
    });
    // A malformed stamp read back from disk is unknown too.
    expect(switchNotice([...exchange({ provider: 'gemini', id: 'x' })], nextRecipient(openai, models({})))?.unknown).toBe(true);
    // Unknown turns the next model has since answered after are nothing new.
    expect(switchNotice([...exchange(), ...exchange(SOL)], nextRecipient(openai, models({})))).toBeNull();
  });

  it("follows an explicit local model changed to the server's own, but not the server picking again", () => {
    expect(switchNotice([...exchange(A)], toLocal(''))?.earlier).toEqual([A]);
    expect(switchNotice([...exchange({ ...A, auto: true })], toLocal(''))).toBeNull();
  });

  it('follows the server itself switching models once it says which one it runs now', () => {
    const serverNow = (id: string) => nextRecipient(local, models({ local: '' }), id);
    // The server picked studio-a last time and offers studio-b first now: studio-b has not seen the conversation.
    expect(switchNotice([...exchange({ ...A, auto: true })], serverNow('studio-b'))?.earlier).toEqual([{ ...A, auto: true }]);
    expect(switchNotice([...exchange({ ...A, auto: true })], serverNow('studio-a'))).toBeNull();
    // studio-a chosen by name before, and the server's own model is studio-a: the same model, nothing to say.
    expect(switchNotice([...exchange(A)], serverNow('studio-a'))).toBeNull();
  });

  it('warns about leaving this computer for any local turn it carries, not just the newest', () => {
    const notice = switchNotice([...exchange(A), ...exchange(SONNET)], nextRecipient(openai, models({})));
    expect(notice).toMatchObject({ earlier: [SONNET, A], leavesComputer: true });
    expect(switchNotice([...exchange(SONNET)], nextRecipient(openai, models({})))?.leavesComputer).toBe(false);
  });

  it('tells apart models with the same ID at different providers', () => {
    // The same ID and the same name, at two providers: two models.
    const localSol: TurnModel = { provider: 'local', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' };
    expect(switchNotice([...exchange(localSol), ...exchange(SOL)], nextRecipient(anthropic, models({})))?.earlier).toEqual([SOL, localSol]);
  });

  it('counts the messages the next request carries, summarised ones too', () => {
    const old = exchange(A);
    // Enough newer turns, all by the next model, push A's out of the replayed window: the next model has seen it.
    const newer = Array.from({ length: REPLAYED_MESSAGES / 2 }, () => exchange(B)).flat();
    expect(switchNotice([...old, ...newer], toLocal('studio-b'))).toBeNull();
    // A turn before the window still goes out, in the summary, so it is named.
    const unknownNewer = Array.from({ length: REPLAYED_MESSAGES / 2 }, () => exchange()).flat();
    expect(switchNotice([...old, ...unknownNewer], toLocal('studio-b'))?.earlier).toEqual([A]);
    // From one local model to another, nothing leaves the computer.
    expect(switchNotice([...old, ...unknownNewer], toLocal('studio-b'))?.leavesComputer).toBe(false);
    expect(switchNotice([...old, ...unknownNewer.slice(2)], toLocal('studio-b'))?.earlier).toEqual([A]);
    // One so old the summary only counts it is not.
    const many = Array.from({ length: SUMMARY_TURNS + REPLAYED_MESSAGES / 2 }, () => exchange()).flat();
    expect(switchNotice([...old, ...many], toLocal('studio-b'))?.earlier).toEqual([]);
  });

  it('says summarised local turns leave the computer when a hosted model takes over', () => {
    // A local turn, then enough hosted ones to push it out of the replayed window.
    const thread = [...exchange(A), ...Array.from({ length: REPLAYED_MESSAGES / 2 }, () => exchange(SONNET)).flat()];
    const notice = switchNotice(thread, nextRecipient(openai, models({})))!;
    expect(notice.earlier).toEqual([SONNET, A]);
    expect(notice.leavesComputer).toBe(true);
    expect(switchNoticeText(notice)).toContain('Those messages leave this computer.');
  });

  it('is absent with no conversation yet, or no provider chosen', () => {
    expect(switchNotice([], toLocal('studio-b'))).toBeNull();
    expect(switchNotice([...exchange(A)], null)).toBeNull();
    expect(switchNotice([...exchange(A)], toLocal('studio-a'))).toBeNull();
  });
});

describe('the notice in a chat that routes automatically (#3866)', () => {
  const free = nextRecipient({ id: 'siteorigin', models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' }] }, {
    ...models({}),
    siteorigin: 'siteorigin-qwen4-35b-a3b'
  } as never)!;
  const onHere: TurnModel = {
    provider: 'local',
    id: 'builder-2b',
    label: 'builder-2b',
    localServer: 'http://127.0.0.1:8080/v1',
    tier: 'local'
  };

  it('says nothing of a model it has not used lately, which routing may send any request to', () => {
    expect(chatNotice([...exchange({ ...SOL, tier: 'frontier' })], free, true)).toBeNull();
    // Unrouted, the same thread names the switch.
    expect(chatNotice([...exchange({ ...SOL, tier: 'frontier' })], free, false)).not.toBeNull();
  });

  it('still says when recent messages a model on this computer handled may leave it', () => {
    const n = chatNotice([...exchange(onHere)], free, true);
    expect(n).toMatchObject({ routed: true, leavesComputer: true });
    expect(switchNoticeText(n!)).toBe(
      'Automatic routing may send your next message to a hosted model with recent messages from your conversation with builder-2b (Local model). Those messages leave this computer.'
    );
  });

  it('names each loaded model once and warns before routing its recent chat off the computer', () => {
    const small: TurnModel = {
      provider: 'local',
      id: 'siteorigin-qwen3.5-0.8b',
      label: 'Studio One 0.8B',
      tier: 'local',
      onDevice: 'local-0.8b'
    };
    const larger: TurnModel = { ...small, id: 'siteorigin-qwen3.5-2b', label: 'Studio One 2B', onDevice: 'local-2b' };
    const n = chatNotice([...exchange(small), ...exchange(larger), ...exchange(larger)], free, true)!;
    expect(n).toMatchObject({ routed: true, leavesComputer: true });
    expect(switchNoticeText(n)).toBe(
      'Automatic routing may send your next message and recent chat with Studio One 2B and Studio One 0.8B to a hosted model. Those messages leave this computer.'
    );
    expect(switchNoticeText(chatNotice([...exchange(small), ...exchange(onHere)], free, true)!)).toContain('builder-2b (Local model)');
    expect(sameRecipient(larger, toLocal(larger.id))).toBe(false);
  });
});

describe('where a turn says its model under it', () => {
  const next = nextRecipient(openai, models({}), null);

  it('says nothing under a thread that only ever used the model the composer names', () => {
    expect(modelLines([...exchange(SOL), ...exchange(SOL), ...exchange(SOL)], next)).toEqual(new Set());
  });

  it('says it where the thread starts on another model, and on each turn that moves to another', () => {
    const msgs = [...exchange(SONNET), ...exchange(SONNET), ...exchange(SOL), ...exchange(SOL)];
    const ids = msgs.filter((m) => m.role === 'assistant').map((m) => m.id);
    expect(modelLines(msgs, next)).toEqual(new Set([ids[0], ids[2]]));
  });

  it('always says it on a turn that never got an answer, which does not count as the thread moving', () => {
    const msgs = [...exchange(SOL), ...exchange({ ...SONNET, unanswered: true }), ...exchange(SOL)];
    const ids = msgs.filter((m) => m.role === 'assistant').map((m) => m.id);
    expect(modelLines(msgs, next)).toEqual(new Set([ids[1]]));
  });

  it('says it on the first turn when the next model is not known, and skips turns with no model', () => {
    const msgs = [...exchange(), ...exchange(SOL), ...exchange(SOL)];
    const ids = msgs.filter((m) => m.role === 'assistant').map((m) => m.id);
    expect(modelLines(msgs, null)).toEqual(new Set([ids[1]]));
  });

  it('always says it on a turn automatic routing sent, since the next may go to another tier (#3866)', () => {
    const msgs = [
      ...exchange(SOL),
      ...exchange({ ...SOL, tier: 'frontier' }),
      ...exchange({ ...SOL, tier: 'hosted' }),
      ...exchange({ ...A, tier: 'local' })
    ];
    const ids = msgs.filter((m) => m.role === 'assistant').map((m) => m.id);
    // The first turn went to the composer's model unrouted, and says nothing.
    expect(modelLines(msgs, next)).toEqual(new Set(ids.slice(1)));
  });
});

describe('a local provider whose server is on another machine (#2251)', () => {
  const LOOPBACK = 'http://127.0.0.1:8080/v1';
  const REMOTE = 'http://10.0.0.5:8080/v1';
  const OTHER_REMOTE = 'http://10.0.0.6:8080/v1';
  const onHere: TurnModel = { provider: 'local', id: 'qwen2.5-3b-local', label: 'qwen2.5-3b-local', localServer: LOOPBACK };
  const onRemote: TurnModel = { ...onHere, localServer: REMOTE };
  const to = (server: string, id = 'qwen2.5-3b-local') => nextRecipient(local, models({ local: id }), null, server)!;

  it('is named as a remote server, not as a local model', () => {
    expect(to(REMOTE)).toEqual({ provider: 'local', id: 'qwen2.5-3b-local', label: 'qwen2.5-3b-local', localServer: REMOTE });
    expect(recipientText(to(REMOTE))).toBe('qwen2.5-3b-local (Remote server at 10.0.0.5:8080)');
    expect(recipientText(to(LOOPBACK))).toBe('qwen2.5-3b-local (Local model)');
    expect(recipientText(nextRecipient(local, models({ local: '' }), null, REMOTE)!)).toBe(
      "server's model (Remote server at 10.0.0.5:8080)"
    );
    // A hosted provider never carries a server.
    expect(nextRecipient(openai, models({}), null, REMOTE)).toEqual({ provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' });
  });

  it('is another recipient than a server on this computer offering the same model ID', () => {
    expect(sameRecipient(onHere, to(LOOPBACK))).toBe(true);
    expect(sameRecipient(onHere, to(REMOTE))).toBe(false);
    expect(sameRecipient(onRemote, to(OTHER_REMOTE))).toBe(false);
    expect(sameRecipient({ ...onHere, auto: true }, nextRecipient(local, models({ local: '' }), null, REMOTE)!)).toBe(false);
  });

  it('warns that the messages leave this computer when the conversation was with a server on it', () => {
    const notice = switchNotice([...exchange(onHere)], to(REMOTE));
    expect(notice).toMatchObject({ earlier: [onHere], unknown: false, leavesComputer: true });
    expect(switchNoticeText(notice!)).toBe(
      'Your next message goes to qwen2.5-3b-local (Remote server at 10.0.0.5:8080) with recent messages from your conversation with qwen2.5-3b-local (Local model). Those messages leave this computer.'
    );
    // The server picking its own model on the remote machine warns the same.
    expect(
      switchNotice([...exchange({ ...onHere, auto: true })], nextRecipient(local, models({ local: '' }), null, REMOTE))?.leavesComputer
    ).toBe(true);
    // Turns that name no model may have stayed here.
    expect(switchNotice([...exchange()], to(REMOTE))).toMatchObject({ unknown: true, leavesComputer: true });
  });

  it('keeps the warning when a loopback turn sits behind turns on another remote server with the same model', () => {
    const notice = switchNotice([...exchange(onHere), ...exchange(onRemote)], to(OTHER_REMOTE));
    expect(notice).toMatchObject({ earlier: [onRemote, onHere], leavesComputer: true });
  });

  it('says the conversation moves, without the warning, between servers off this computer', () => {
    expect(switchNotice([...exchange(onRemote)], to(OTHER_REMOTE))).toMatchObject({ earlier: [onRemote], leavesComputer: false });
    expect(switchNotice([...exchange(SOL)], to(REMOTE))).toMatchObject({ earlier: [SOL], leavesComputer: false });
    expect(switchNotice([...exchange(onRemote)], to(LOOPBACK))).toMatchObject({ earlier: [onRemote], leavesComputer: false });
    // The remote server has seen the conversation already: nothing to say.
    expect(switchNotice([...exchange(onHere), ...exchange(onRemote)], to(REMOTE))).toBeNull();
  });

  it('is not silenced by a live-session guest turn on the next server, whose request heard none of the conversation', () => {
    const notice = switchNotice([...exchange(onHere), ...exchange(onRemote, { guest: { name: 'Sam', id: 'grant_1' } })], to(REMOTE));
    expect(notice).toMatchObject({ earlier: [onHere], leavesComputer: true });
  });

  it('says the move under the turn that went to another server', () => {
    const [, first] = exchange(onHere);
    const [, second] = exchange(onRemote);
    expect([...modelLines([first, second], to(REMOTE))]).toEqual([first.id, second.id]);
    expect([...modelLines([first, second], to(LOOPBACK))]).toEqual([second.id]);
  });
});
