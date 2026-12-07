/**
 * The routing policy (#3866): which tier takes a request and where a failing attempt escalates, from the tiers offered
 * and the request's facts alone, never its words.
 */
import { describe, expect, it } from 'vitest';
import type { ChatContext } from '@shared/api';
import {
  chooseRoute,
  offeredTiers,
  routeFacts,
  SMALL_ATTACHED_CHARS,
  SMALL_SELECTIONS,
  type RouteFacts,
  type RouteOptions
} from '@agent/routing';
import { PROVIDER_MODELS } from '@agent/models';
import type { Recipient } from '@shared/turn-model';

const LOCAL: Recipient = { provider: 'local', model: 'siteorigin-builder-2b', localServer: 'http://127.0.0.1:8080/v1' };
const HOSTED: Recipient = { provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a4b' };
const FRONTIER: Recipient = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
const ALL: RouteOptions = { local: LOCAL, hosted: HOSTED, frontier: FRONTIER };

const facts = (f: Partial<RouteFacts> = {}): RouteFacts => ({
  mode: 'edit',
  reach: 'page',
  selections: 0,
  build: false,
  code: false,
  continuesLowerTier: false,
  attachedChars: 0,
  pictures: false,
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

describe('offeredTiers', () => {
  const FINE_TUNED = [{ match: /builder-2b/, profile: { prompt: 'minimal' as const } }];
  const on = (
    local: { model: string | null; server: string | null },
    frontier: { provider: 'openai' | 'anthropic' | null; model: unknown; key: boolean }
  ) => offeredTiers({ on: true, local, frontier }, FINE_TUNED);
  const here = 'http://127.0.0.1:8080/v1';
  const none = { provider: null, model: null, key: false };

  it('offers a local model only when it is fine-tuned for Builder and served on this computer', () => {
    expect(on({ model: 'builder-2b', server: here }, none).local).toEqual({ provider: 'local', model: 'builder-2b', localServer: here });
    // A general model gets the whole prompt, so it is no tier of its own.
    expect(on({ model: 'qwen3.5-4b', server: here }, none).local).toBeNull();
    // A server on another machine is not this computer.
    expect(on({ model: 'builder-2b', server: 'http://10.0.0.5:8080/v1' }, none).local).toBeNull();
    expect(on({ model: null, server: here }, none).local).toBeNull();
    // The shipped profiles name no fine-tuned model yet.
    expect(offeredTiers({ on: true, local: { model: 'builder-2b', server: here }, frontier: none }).local).toBeNull();
  });

  it('offers the frontier only when Settings choose one for routing and its provider has a key', () => {
    expect(on({ model: null, server: null }, { provider: 'anthropic', model: 'claude-sonnet-5-5', key: true }).frontier).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5'
    });
    expect(on({ model: null, server: null }, { provider: 'anthropic', model: 'claude-sonnet-5-5', key: false }).frontier).toBeNull();
    expect(on({ model: null, server: null }, { provider: null, model: 'claude-sonnet-5-5', key: true }).frontier).toBeNull();
    // A model that is not text, as a hand-edited file may hold, is the provider's first.
    expect(on({ model: null, server: null }, { provider: 'openai', model: 7, key: true }).frontier).toEqual({
      provider: 'openai',
      model: PROVIDER_MODELS.openai[0].id
    });
  });

  it('offers the free tier whenever AI is on, and nothing when it is off', () => {
    expect(on({ model: null, server: null }, none).hosted).toMatchObject({ provider: 'siteorigin' });
    expect(
      offeredTiers(
        { on: false, local: { model: 'builder-2b', server: here }, frontier: { provider: 'openai', model: 'x', key: true } },
        FINE_TUNED
      )
    ).toEqual({ local: null, hosted: null, frontier: null });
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
});
