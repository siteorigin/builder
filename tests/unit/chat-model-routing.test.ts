/**
 * Automatic routing as a chat's choice (#3866): the pick kept for a conversation, the model a chat uses now, the default
 * for new chats, and what making either the default saves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ProviderStatus } from '@shared/api';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { modelPickerRows } from '../../src/renderer/src/lib/modelPicker';
import {
  carryPick,
  chatAi,
  chatModelFor,
  deviceChat,
  defaultChatModel,
  defaultPatch,
  ROUTED_CHAT,
  sameChatModel,
  deviceThinkingFor,
  storedPick,
  storePick
} from '../../src/renderer/src/lib/chatModel';

const status = (id: ProviderStatus['id'], models: ProviderStatus['models'] = []): ProviderStatus => ({
  id,
  label: id,
  configured: true,
  source: 'stored',
  storage: 'local-file',
  models
});
const PROVIDERS = [
  status('siteorigin', [{ id: SITEORIGIN_AI_MODEL.id, label: 'Qwen' }]),
  status('openai', [{ id: 'gpt-a', label: 'GPT A' }])
];
const ai = (routing: 'automatic' | 'fixed') => ({
  provider: 'openai' as const,
  models: { siteorigin: SITEORIGIN_AI_MODEL.id, openai: 'gpt-a', anthropic: '', local: '' },
  routing,
  local: { baseURL: 'http://127.0.0.1:1234/v1' }
});
const turn = (model: Record<string, unknown>, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: `m${Math.random()}`, role: 'assistant', text: 'Done.', time: '', model, ...extra }) as unknown as ChatMessage;
const ROUTED = { provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id, routed: true };

describe('a chat that routes automatically', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v)
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses the shared Thinking preference for a downloaded model in fixed and automatic chats', () => {
    storePick('one', deviceChat('local-2b'));
    storePick('two', ROUTED_CHAT);
    expect(storedPick('one')).toStrictEqual(deviceChat('local-2b'));
    expect(storedPick('two')).toStrictEqual(ROUTED_CHAT);
    for (const size of ['local-2b', 'local-0.8b', 'local-4b'] as const) {
      for (const model of [deviceChat(size), ROUTED_CHAT]) {
        expect(deviceThinkingFor(model, size)).toBe(true);
        expect(deviceThinkingFor(model, size, false)).toBe(false);
        expect(deviceThinkingFor(model, size, true)).toBe(true);
        expect(deviceThinkingFor(model, null)).toBeNull();
      }
      expect(deviceThinkingFor({ provider: 'local', id: deviceChat(size).id }, size)).toBeNull();
      expect(deviceThinkingFor({ provider: 'siteorigin', id: null }, size)).toBeNull();
    }
    expect(deviceThinkingFor(deviceChat('local-2b'), 'local-0.8b')).toBeNull();
    vi.stubGlobal('localStorage', undefined);
    expect(deviceThinkingFor(ROUTED_CHAT, 'local-2b', false)).toBe(false);
    expect(deviceThinkingFor(deviceChat('local-2b'), 'local-2b')).toBe(true);
  });

  it('keeps a loaded model pinned across a restart, Start fresh, and a change of server', () => {
    const active = deviceChat('local-2b');
    const settings = ai('automatic');
    storePick('first', active);
    expect(storedPick('first')).toEqual(active);
    const copied = carryPick({}, 'first', 'fresh');
    expect(copied.fresh).toEqual(active);
    expect(storedPick('fresh')).toEqual(active);
    expect(sameChatModel(active, { provider: 'local', id: active.id })).toBe(false);
    expect(sameChatModel(active, deviceChat('local-0.8b'))).toBe(false);
    expect(chatModelFor(settings, [], [], active)).toEqual(active);
    expect(chatModelFor(settings, PROVIDERS, [turn({ ...active, label: 'Studio One 2B' })], undefined)).toEqual(active);
    expect(chatModelFor(settings, PROVIDERS, [turn({ ...active, tier: 'local' })], undefined)).toEqual(ROUTED);
    expect(chatAi(settings, active)).toEqual(settings);
    expect(defaultPatch(active, settings)).toEqual({});
    const rows = modelPickerRows([...PROVIDERS, status('local')], settings, { state: 'listed', ok: false, models: [] }, false, 'selected');
    expect(rows.some((r) => 'checked' in r && r.checked)).toBe(false);
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'setup', label: 'Local model server' }));
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'routing', description: expect.stringContaining('local or hosted') }));
  });

  it('uses an installed editor only for a fixed offline default and clears it on an explicit provider change', () => {
    const setup = { ...ai('fixed'), editorModel: 'local-2b' as const };
    expect(defaultChatModel(setup)).toEqual(deviceChat('local-2b'));
    expect(chatModelFor(setup, PROVIDERS, [], undefined)).toEqual(deviceChat('local-2b'));
    expect(defaultChatModel({ ...setup, routing: 'automatic' })).toEqual(ROUTED);
    expect(defaultPatch({ provider: 'openai', id: 'gpt-a' }, setup)).toEqual({
      ai: { provider: 'openai', models: { openai: 'gpt-a' }, editorModel: null }
    });
    expect(defaultPatch({ provider: 'local', id: 'm' }, setup)).toMatchObject({ ai: { provider: 'local', editorModel: null } });
    expect(chatModelFor(setup, PROVIDERS, [turn({ ...deviceChat('local-0.8b') })], undefined)).toEqual(deviceChat('local-0.8b'));
  });

  it('keeps Automatic as the conversation’s pick across a restart', () => {
    storePick('c1', { ...ROUTED_CHAT });
    expect(storedPick('c1')).toEqual(ROUTED);
    // A routed pick names the free tier, but is not that model picked by hand.
    storePick('c2', { provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id });
    expect(storedPick('c2')).toEqual({ provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id });
    expect(sameChatModel(storedPick('c1'), storedPick('c2'))).toBe(false);
    expect(sameChatModel(storedPick('c1'), { ...ROUTED_CHAT })).toBe(true);
  });

  it('starts new chats routing when Settings turn it on, and with the default model otherwise', () => {
    expect(defaultChatModel(ai('automatic'))).toEqual(ROUTED);
    expect(defaultChatModel(ai('fixed'))).toEqual({ provider: 'openai', id: 'gpt-a' });
    expect(chatModelFor(ai('automatic'), PROVIDERS, [], undefined)).toEqual(ROUTED);
  });

  it('keeps a chat’s own pick, whichever way Settings route new chats', () => {
    expect(chatModelFor(ai('fixed'), PROVIDERS, [], { ...ROUTED_CHAT })).toEqual(ROUTED);
    expect(chatModelFor(ai('automatic'), PROVIDERS, [], { provider: 'openai', id: 'gpt-a' })).toEqual({ provider: 'openai', id: 'gpt-a' });
  });

  it('goes on routing after a routed turn, and keeps a chat’s earlier model when routing is turned on later', () => {
    // A routed turn names the tier it went to: the chat keeps routing, even after routing is turned off for new chats.
    for (const tier of ['frontier', 'hosted', 'local'])
      expect(
        chatModelFor(
          ai('fixed'),
          PROVIDERS,
          [
            turn({
              provider: tier === 'frontier' ? 'openai' : tier === 'hosted' ? 'siteorigin' : 'local',
              id: tier === 'frontier' ? 'gpt-a' : 'm',
              tier
            })
          ],
          undefined
        )
      ).toEqual(ROUTED);
    // A live-session guest's routed turn says nothing about the author's chat.
    expect(
      chatModelFor(
        ai('fixed'),
        PROVIDERS,
        [turn({ provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id, tier: 'hosted' }, { guest: { name: 'Sam', id: 'g1' } })],
        undefined
      )
    ).toEqual({ provider: 'openai', id: 'gpt-a' });
    // A turn sent to one model keeps the chat on it.
    expect(chatModelFor(ai('automatic'), PROVIDERS, [turn({ provider: 'openai', id: 'gpt-a' })], undefined)).toEqual({
      provider: 'openai',
      id: 'gpt-a'
    });
  });

  it('saves Automatic as the default, and turns it off when a model is made the default', () => {
    expect(defaultPatch({ ...ROUTED_CHAT }, ai('fixed'))).toEqual({ ai: { routing: 'automatic' } });
    expect(defaultPatch({ provider: 'openai', id: 'gpt-a' }, ai('automatic'))).toEqual({
      ai: { provider: 'openai', models: { openai: 'gpt-a' }, routing: 'fixed' }
    });
    expect(defaultPatch({ provider: 'openai', id: 'gpt-a' }, ai('fixed'))).toEqual({
      ai: { provider: 'openai', models: { openai: 'gpt-a' } }
    });
    expect(defaultPatch({ provider: 'local', id: 'm' }, ai('automatic'))).toEqual({
      ai: { provider: 'local', local: { modelsByServer: { 'http://127.0.0.1:1234/v1': 'm' } }, routing: 'fixed' }
    });
    expect(defaultPatch({ provider: 'local', id: 'm' }, ai('fixed'))).toEqual({
      ai: { provider: 'local', local: { modelsByServer: { 'http://127.0.0.1:1234/v1': 'm' } } }
    });
  });
});
