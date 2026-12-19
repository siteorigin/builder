/**
 * The routing policy (#3866): which tier takes a request and where a failing attempt escalates, from the tiers offered
 * and the request's facts alone, never its words.
 */
import { describe, expect, it } from 'vitest';
import type { ChatContext } from '@shared/api';
import { chooseRoute, offeredTiers, type RouteOptions } from '@agent/routing';
import {
  compactLocalProfile,
  routeFacts,
  SMALL_ATTACHED_CHARS,
  SMALL_SELECTIONS,
  SYNTHESIS_BRANCHES,
  type RouteFacts
} from '@shared/chat-route';
import { PROVIDER_MODELS } from '@agent/models';
import type { Recipient } from '@shared/turn-model';

const LOCAL: Recipient = { provider: 'local', model: 'siteorigin-qwen3.5-2b', onDevice: 'local-2b' };
const HOSTED: Recipient = { provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a3b' };
const FRONTIER: Recipient = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
const ALL: RouteOptions = { local: LOCAL, hosted: HOSTED, frontier: FRONTIER };

it('carries the installed editor’s thinking preference only on the local tier', () => {
  const tiers = { on: true, local: 'local-2b', frontier: { provider: 'anthropic', model: FRONTIER.model, key: true } } as const;
  const normal = offeredTiers(tiers);
  expect(normal.local).toEqual(LOCAL);
  const thinking = { ...LOCAL, deviceThinking: true };
  expect(offeredTiers({ ...tiers, editorThinking: true })).toEqual({ ...normal, local: thinking });
  expect(offeredTiers({ ...tiers, editorThinking: false })).toEqual(normal);
  expect(offeredTiers({ ...tiers, editorThinking: true, offline: true })).toMatchObject({ local: thinking, hosted: null, frontier: null });
  expect(offeredTiers({ ...tiers, editorThinking: true, local: null }).local).toBeNull();
});

const facts = (f: Partial<RouteFacts> = {}): RouteFacts => ({
  mode: 'edit',
  reach: 'page',
  selections: 0,
  build: false,
  code: false,
  continuesLowerTier: false,
  attachedChars: 0,
  pictures: false,
  branches: 0,
  ...f
});
const tiers = (f: Partial<RouteFacts>, options: RouteOptions = ALL) => {
  const r = chooseRoute(facts(f), options);
  return r && { start: r.start.tier, escalate: r.escalate?.tier ?? null, reason: r.reason };
};

describe('chooseRoute', () => {
  it('sends a bounded edit of a selection to the fine-tuned local model, escalating to the frontier', () => {
    expect(tiers({ reach: 'selection', selections: 1 })).toEqual({ start: 'local', escalate: 'frontier', reason: 'selection' });
    expect(chooseRoute(facts({ reach: 'selection', selections: 1 }), ALL)?.start.recipient).toBe(LOCAL);
  });

  it('sends page-sized work to the free hosted tier', () => {
    expect(tiers({ reach: 'page' })).toEqual({ start: 'hosted', escalate: 'frontier', reason: 'page' });
    // Many layers selected together, or a long attached file, is more than the smallest model is given.
    expect(tiers({ reach: 'selection', selections: SMALL_SELECTIONS + 1 })).toMatchObject({ start: 'hosted' });
    expect(tiers({ reach: 'selection', selections: 1, attachedChars: SMALL_ATTACHED_CHARS + 1 })).toMatchObject({ start: 'hosted' });
  });

  it('sends whole-site, component, code and continued work to the frontier model first, which never escalates', () => {
    expect(tiers({ reach: 'site' })).toEqual({ start: 'frontier', escalate: null, reason: 'whole-site' });
    expect(tiers({ build: true })).toEqual({ start: 'frontier', escalate: null, reason: 'build' });
    expect(tiers({ code: true })).toEqual({ start: 'frontier', escalate: null, reason: 'code' });
    expect(tiers({ reach: 'selection', selections: 1, continuesLowerTier: true })).toEqual({
      start: 'frontier',
      escalate: null,
      reason: 'continue'
    });
  });

  it('keeps complex work on the free tier when no frontier model is offered, with nowhere to escalate', () => {
    expect(tiers({ reach: 'site' }, { ...ALL, frontier: null })).toEqual({ start: 'hosted', escalate: null, reason: 'whole-site' });
  });

  it('escalates the local model to the free tier when there is no frontier model', () => {
    expect(tiers({ reach: 'selection', selections: 1 }, { ...ALL, frontier: null })).toEqual({
      start: 'local',
      escalate: 'hosted',
      reason: 'selection'
    });
  });

  it('gives way to the next tier when one is not offered', () => {
    expect(tiers({ reach: 'selection', selections: 1 }, { ...ALL, local: null })).toMatchObject({ start: 'hosted', escalate: 'frontier' });
    expect(tiers({ reach: 'page' }, { local: null, hosted: null, frontier: FRONTIER })).toEqual({
      start: 'frontier',
      escalate: null,
      reason: 'page'
    });
    expect(chooseRoute(facts(), { local: null, hosted: null, frontier: null })).toBeNull();
  });

  it('keeps a question on the smaller tiers and never escalates it', () => {
    expect(tiers({ mode: 'ask', reach: 'selection', selections: 1 })).toEqual({ start: 'local', escalate: null, reason: 'question' });
    expect(tiers({ mode: 'ask', reach: 'site' })).toEqual({ start: 'hosted', escalate: null, reason: 'question' });
  });
});

describe('a local model whose profile is native and compact (#5501)', () => {
  const COMPACT: RouteOptions = { ...ALL, localCompact: true };

  it('is declared for each of SiteOrigin Studio’s own students, and never without one', () => {
    for (const student of ['local-2b', 'local-0.8b', 'local-4b'] as const)
      expect(offeredTiers({ on: true, local: student, frontier: { provider: null, model: null, key: false } }).localCompact).toBe(true);
    expect(offeredTiers({ on: true, local: null, frontier: { provider: null, model: null, key: false } })).not.toHaveProperty(
      'localCompact'
    );
  });

  it('is native tool calls with the compact tool set, and nothing less', () => {
    expect(compactLocalProfile({ toolCalling: 'native', toolSelection: 'compact' })).toBe(true);
    expect(compactLocalProfile({ toolCalling: 'constrained-json', toolSelection: 'compact' })).toBe(false);
    expect(compactLocalProfile({ toolCalling: 'native', toolSelection: 'progressive' })).toBe(false);
    expect(compactLocalProfile({ toolCalling: 'native' })).toBe(false);
    expect(compactLocalProfile(null)).toBe(false);
  });

  it('takes a bounded question first at any reach, which never escalates', () => {
    for (const reach of ['selection', 'page', 'site'] as const)
      expect(tiers({ mode: 'ask', reach, selections: reach === 'selection' ? 1 : 0 }, COMPACT)).toEqual({
        start: 'local',
        escalate: null,
        reason: 'question'
      });
  });

  it('takes one page’s edit first, escalating to the frontier, or to the free tier without one', () => {
    expect(tiers({ reach: 'page' }, COMPACT)).toEqual({ start: 'local', escalate: 'frontier', reason: 'page' });
    expect(tiers({ reach: 'page' }, { ...COMPACT, frontier: null })).toEqual({ start: 'local', escalate: 'hosted', reason: 'page' });
    expect(tiers({ reach: 'page', selections: SMALL_SELECTIONS, attachedChars: SMALL_ATTACHED_CHARS }, COMPACT)).toMatchObject({
      start: 'local'
    });
  });

  it('leaves to the larger tiers a question or page past its bounds, or one that names a branch', () => {
    for (const mode of ['ask', 'edit'] as const) {
      // A long message counts with its attachments: more than the smallest model is given to read.
      expect(tiers({ mode, reach: 'page', messageChars: SMALL_ATTACHED_CHARS + 1 }, COMPACT)).toMatchObject({ start: 'hosted' });
      expect(tiers({ mode, reach: 'page', messageChars: SMALL_ATTACHED_CHARS - 10, attachedChars: 11 }, COMPACT)).toMatchObject({
        start: 'hosted'
      });
      expect(tiers({ mode, reach: 'page', messageChars: SMALL_ATTACHED_CHARS }, COMPACT)).toMatchObject({ start: 'local' });
      expect(tiers({ mode, reach: 'page', attachedChars: SMALL_ATTACHED_CHARS + 1 }, COMPACT)).toMatchObject({ start: 'hosted' });
      expect(tiers({ mode, reach: 'page', selections: SMALL_SELECTIONS + 1 }, COMPACT)).toMatchObject({ start: 'hosted' });
      expect(tiers({ mode, reach: 'page', branches: 1 }, COMPACT)).toMatchObject({ start: 'hosted' });
      expect(tiers({ mode, reach: 'page', pictures: true }, COMPACT)).toMatchObject({ start: 'frontier' });
    }
  });

  it('changes nothing for whole-site, component, code, continued or combined work', () => {
    expect(tiers({ reach: 'site' }, COMPACT)).toEqual({ start: 'frontier', escalate: null, reason: 'whole-site' });
    expect(tiers({ build: true }, COMPACT)).toMatchObject({ start: 'frontier', reason: 'build' });
    expect(tiers({ code: true }, COMPACT)).toMatchObject({ start: 'frontier', reason: 'code' });
    expect(tiers({ continuesLowerTier: true }, COMPACT)).toMatchObject({ start: 'frontier', reason: 'continue' });
    expect(tiers({ branches: SYNTHESIS_BRANCHES }, COMPACT)).toMatchObject({ start: 'frontier', reason: 'synthesis' });
  });

  it('reads the message’s length from what the editor sends, leaving a small selection’s routing as it was', () => {
    const base = { pageId: 'p1', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 } as ChatContext;
    const opts = { codeComponent: false, continuesLowerTier: false };
    expect(routeFacts(base, { ...opts, text: 'x'.repeat(42) }).messageChars).toBe(42);
    expect(routeFacts(base, opts).messageChars).toBe(0);
    expect(tiers({ reach: 'selection', selections: 1, messageChars: SMALL_ATTACHED_CHARS * 2 }, COMPACT)).toMatchObject({ start: 'local' });
  });

  it('gives way to the free tier when the local model is not there, whatever the flag says', () => {
    expect(tiers({ reach: 'page' }, { ...COMPACT, local: null })).toEqual({ start: 'hosted', escalate: 'frontier', reason: 'page' });
    expect(tiers({ mode: 'ask', reach: 'site' }, { ...COMPACT, local: null })).toMatchObject({ start: 'hosted' });
  });
});

describe('a request that names design branches (#5178)', () => {
  it('never starts on the smallest model once it names a branch, even for a small selection edit or a question', () => {
    expect(tiers({ reach: 'selection', selections: 1, branches: 1 })).toEqual({
      start: 'hosted',
      escalate: 'frontier',
      reason: 'selection'
    });
    expect(tiers({ mode: 'ask', reach: 'selection', selections: 1, branches: 1 })).toEqual({
      start: 'hosted',
      escalate: null,
      reason: 'question'
    });
  });

  it('goes to the frontier model before the local one when the free tier is not offered', () => {
    expect(tiers({ reach: 'selection', selections: 1, branches: 1 }, { ...ALL, hosted: null })).toEqual({
      start: 'frontier',
      escalate: null,
      reason: 'selection'
    });
    expect(tiers({ reach: 'page', branches: 1 }, { ...ALL, hosted: null, frontier: null })).toEqual({
      start: 'local',
      escalate: null,
      reason: 'page'
    });
  });

  it('sends combining several branches to the frontier model first, as synthesis', () => {
    expect(tiers({ reach: 'selection', selections: 1, branches: SYNTHESIS_BRANCHES })).toEqual({
      start: 'frontier',
      escalate: null,
      reason: 'synthesis'
    });
    expect(tiers({ reach: 'page', branches: 3 })).toEqual({ start: 'frontier', escalate: null, reason: 'synthesis' });
  });

  it('falls back to the free tier without a frontier model, and to the local model alone when it is all there is', () => {
    expect(tiers({ reach: 'page', branches: 2 }, { ...ALL, frontier: null })).toEqual({
      start: 'hosted',
      escalate: null,
      reason: 'synthesis'
    });
    expect(tiers({ reach: 'selection', selections: 1, branches: 2 }, { local: LOCAL, hosted: null, frontier: null })).toEqual({
      start: 'local',
      escalate: null,
      reason: 'synthesis'
    });
    expect(tiers({ reach: 'page', branches: 2 }, { local: null, hosted: null, frontier: null })).toBeNull();
  });
});

describe('offeredTiers', () => {
  const on = (
    local: 'local-0.8b' | 'local-2b' | 'local-4b' | null,
    frontier: { provider: 'openai' | 'anthropic' | null; model: unknown; key: boolean }
  ) => offeredTiers({ on: true, local, frontier });
  const none = { provider: null, model: null, key: false };

  it('offers only a loaded SiteOrigin Studio model, never a chosen server or a filename', () => {
    expect(on('local-2b', none).local).toEqual(LOCAL);
    expect(on('local-0.8b', none).local).toEqual({ provider: 'local', model: 'siteorigin-qwen3.5-0.8b', onDevice: 'local-0.8b' });
    for (const other of [
      null,
      'siteorigin-qwen3.5-2b',
      'Qwen/Qwen3.5-0.8B',
      'siteorigin-qwen3.5-2b.Q4_K_M.gguf',
      { model: 'siteorigin-qwen3.5-2b', server: 'http://127.0.0.1:8080/v1' },
      { model: 'siteorigin-qwen3.5-2b', server: 'http://10.0.0.5:8080/v1' }
    ]) {
      expect(on(other as never, none).local).toBeNull();
    }
  });

  it('offers only the model on this computer while the computer is offline (#5178)', () => {
    const local = 'local-2b';
    const frontier = { provider: 'anthropic' as const, model: 'claude-sonnet-5-5', key: true };
    expect(offeredTiers({ on: true, offline: true, local, frontier })).toEqual({
      local: LOCAL,
      localCompact: true,
      hosted: null,
      frontier: null,
      offline: true
    });
    // So a request combining two branches starts on it, rather than on a tier that can't be reached.
    const offline = offeredTiers({ on: true, offline: true, local, frontier });
    expect(tiers({ reach: 'page', branches: 2 }, offline)).toMatchObject({ start: 'local', reason: 'synthesis' });
    expect(offeredTiers({ on: true, offline: false, local, frontier }).frontier).not.toBeNull();
    // With no model on this computer, nothing: never the free tier, which can't be reached either.
    const none = offeredTiers({ on: true, offline: true, local: null, frontier });
    expect(none).toEqual({ local: null, hosted: null, frontier: null, offline: true });
    expect(chooseRoute(facts({ reach: 'page' }), none)).toBeNull();
  });

  it('offers the frontier only when Settings choose one for routing and its provider has a key', () => {
    expect(on(null, { provider: 'anthropic', model: 'claude-sonnet-5-5', key: true }).frontier).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5'
    });
    expect(on(null, { provider: 'anthropic', model: 'claude-sonnet-5-5', key: false }).frontier).toBeNull();
    expect(on(null, { provider: null, model: 'claude-sonnet-5-5', key: true }).frontier).toBeNull();
    // A model that is not text, as a hand-edited file may hold, is the provider's first.
    expect(on(null, { provider: 'openai', model: 7, key: true }).frontier).toEqual({
      provider: 'openai',
      model: PROVIDER_MODELS.openai[0].id
    });
  });

  it('offers the free tier whenever AI is on, and nothing when it is off', () => {
    expect(on(null, none).hosted).toMatchObject({ provider: 'siteorigin' });
    expect(offeredTiers({ on: false, local: 'local-2b', frontier: { provider: 'openai', model: 'x', key: true } })).toEqual({
      local: null,
      hosted: null,
      frontier: null
    });
  });
});

describe('a request that shows canvas screenshots (#4538)', () => {
  it('starts on the frontier model, which can see them, even for a small selection edit or a question', () => {
    expect(tiers({ reach: 'selection', selections: 1, pictures: true })).toMatchObject({ start: 'frontier', escalate: null });
    expect(tiers({ mode: 'ask', pictures: true })).toMatchObject({ start: 'frontier' });
    // With no frontier model, the request still goes where it can, whose model then says it can't read pictures.
    expect(tiers({ reach: 'selection', selections: 1, pictures: true }, { ...ALL, frontier: null })).toMatchObject({ start: 'hosted' });
  });

  it('is read from the screenshots the editor sent', () => {
    const base = { pageId: 'p1', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 } as ChatContext;
    const shot = {
      id: 's_abcdefgh',
      mediaType: 'image/png' as const,
      width: 10,
      height: 10,
      viewport: { width: 1280, height: 800, breakpoint: 'desktop' as const },
      region: { x: 0, y: 0, width: 10, height: 10 },
      capturedAt: ''
    };
    const opts = { codeComponent: false, continuesLowerTier: false };
    expect(routeFacts({ ...base, screenshots: [shot] }, opts).pictures).toBe(true);
    expect(routeFacts(base, opts).pictures).toBe(false);
    expect(routeFacts({ ...base, screenshots: [] }, opts).pictures).toBe(false);
  });
});

describe('routeFacts', () => {
  const ctx = (c: Partial<ChatContext>): ChatContext => ({
    pageId: 'p1',
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...c
  });
  const one = { owner: { kind: 'page' as const, id: 'p1' }, nodeId: 'n1', instancePath: [] };

  it('reads how far the request reaches from what the editor sent', () => {
    expect(routeFacts(ctx({ scope: 'selection', selection: one }), { codeComponent: false, continuesLowerTier: false })).toMatchObject({
      reach: 'selection',
      selections: 1
    });
    expect(
      routeFacts(ctx({ scope: 'selection', selection: one, additionalSelections: [one, one] }), {
        codeComponent: false,
        continuesLowerTier: false
      })
    ).toMatchObject({ selections: 3 });
    expect(routeFacts(ctx({ scope: 'page' }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('page');
    expect(routeFacts(ctx({ scope: 'site' }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    expect(routeFacts(ctx({ seo: { view: 'overview' } }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    expect(
      routeFacts(ctx({ post: { collectionId: 'c', entryId: 'e', title: 'T' } }), { codeComponent: false, continuesLowerTier: false }).reach
    ).toBe('page');
    expect(routeFacts(ctx({ component: { id: 'd', name: 'Card' } }), { codeComponent: true, continuesLowerTier: false })).toMatchObject({
      reach: 'page',
      code: true
    });
    // Sent before a scope could be chosen: the selection when there is one, else the whole site.
    expect(routeFacts(ctx({ selection: one }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('selection');
    expect(routeFacts(ctx({}), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    // A question with nothing chosen reads the page.
    expect(routeFacts(ctx({ mode: 'ask' }), { codeComponent: false, continuesLowerTier: false })).toMatchObject({
      mode: 'ask',
      reach: 'page'
    });
  });

  it('reads building, attached text and continuation', () => {
    expect(routeFacts(ctx({ task: 'component' }), { codeComponent: false, continuesLowerTier: false }).build).toBe(true);
    expect(
      routeFacts(ctx({ task: 'rebuild', rebuild: { definitionId: 'd', name: 'Hero' } }), {
        codeComponent: false,
        continuesLowerTier: false
      }).build
    ).toBe(true);
    expect(
      routeFacts(
        ctx({
          textFiles: [
            { id: 'tf_1', name: 'a.txt', text: 'abc' },
            { id: 'tf_2', name: 'b.txt', text: 'de' }
          ]
        }),
        { codeComponent: false, continuesLowerTier: false }
      ).attachedChars
    ).toBe(5);
    expect(routeFacts(ctx({}), { codeComponent: false, continuesLowerTier: true }).continuesLowerTier).toBe(true);
  });

  it('counts the designs the request names, each once, the one it is sent in only beside another (#5178)', () => {
    const branch = (id: string) => ({ kind: 'conversation' as const, conversationId: id, label: id });
    const opts = { codeComponent: false, continuesLowerTier: false, conversationId: 'c_here' };
    expect(routeFacts(ctx({}), opts).branches).toBe(0);
    expect(
      routeFacts(ctx({ mentions: [branch('c_a'), { kind: 'page', pageId: 'p1', label: 'Home' }, branch('c_a')] }), opts).branches
    ).toBe(1);
    // Naming only the conversation it is sent in names no other design.
    expect(routeFacts(ctx({ mentions: [branch('c_here'), branch('c_here')] }), opts).branches).toBe(0);
    // The conversation it is sent in, named beside another (typed or pasted, since Combine variations never names it,
    // #5401): two designs, so synthesis.
    const combined = routeFacts(ctx({ scope: 'page', mentions: [branch('c_here'), branch('c_a')] }), opts);
    expect(combined.branches).toBe(2);
    expect(tiers(combined)).toMatchObject({ start: 'frontier', reason: 'synthesis' });
    // Combine variations from the open conversation and one other names only the other: routed from what the message
    // says, as the same mention typed would be, hosted first and the frontier if that fails (#5401).
    const combineOne = routeFacts(ctx({ scope: 'page', mentions: [branch('c_a')] }), opts);
    expect(combineOne.branches).toBe(1);
    expect(tiers(combineOne)).toMatchObject({ start: 'hosted', escalate: 'frontier', reason: 'page' });
    expect(routeFacts(ctx({ mentions: [branch('c_a'), branch('c_b'), branch('c_here')] }), opts).branches).toBe(3);
  });
});
