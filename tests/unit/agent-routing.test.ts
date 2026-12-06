/**
 * The routing policy (#3866): which tier takes a request and where a failing attempt escalates, from the tiers offered
 * and the request's facts alone, never its words.
 */
import { describe, expect, it } from 'vitest';
import type { ChatContext } from '@shared/api';
import { chooseRoute, routeFacts, SMALL_ATTACHED_CHARS, SMALL_SELECTIONS, type RouteFacts, type RouteOptions } from '@agent/routing';
import type { Recipient } from '@shared/turn-model';

const LOCAL: Recipient = { provider: 'local', model: 'siteorigin-builder-2b', localServer: 'http://127.0.0.1:8080/v1' };
const HOSTED: Recipient = { provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a4b' };
const FRONTIER: Recipient = { provider: 'anthropic', model: 'claude-sonnet-5-5' };
const ALL: RouteOptions = { local: LOCAL, hosted: HOSTED, frontier: FRONTIER };

const facts = (f: Partial<RouteFacts> = {}): RouteFacts => ({ mode: 'edit', reach: 'page', selections: 0, build: false, code: false, continuesLowerTier: false, attachedChars: 0, ...f });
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
    expect(tiers({ reach: 'selection', selections: 1, continuesLowerTier: true })).toEqual({ start: 'frontier', escalate: null, reason: 'continue' });
  });

  it('keeps complex work on the free tier when no frontier model is offered, with nowhere to escalate', () => {
    expect(tiers({ reach: 'site' }, { ...ALL, frontier: null })).toEqual({ start: 'hosted', escalate: null, reason: 'whole-site' });
  });

  it('escalates the local model to the free tier when there is no frontier model', () => {
    expect(tiers({ reach: 'selection', selections: 1 }, { ...ALL, frontier: null })).toEqual({ start: 'local', escalate: 'hosted', reason: 'selection' });
  });

  it('gives way to the next tier when one is not offered', () => {
    expect(tiers({ reach: 'selection', selections: 1 }, { ...ALL, local: null })).toMatchObject({ start: 'hosted', escalate: 'frontier' });
    expect(tiers({ reach: 'page' }, { local: null, hosted: null, frontier: FRONTIER })).toEqual({ start: 'frontier', escalate: null, reason: 'page' });
    expect(chooseRoute(facts(), { local: null, hosted: null, frontier: null })).toBeNull();
  });

  it('keeps a question on the smaller tiers and never escalates it', () => {
    expect(tiers({ mode: 'ask', reach: 'selection', selections: 1 })).toEqual({ start: 'local', escalate: null, reason: 'question' });
    expect(tiers({ mode: 'ask', reach: 'site' })).toEqual({ start: 'hosted', escalate: null, reason: 'question' });
  });
});

describe('routeFacts', () => {
  const ctx = (c: Partial<ChatContext>): ChatContext => ({ pageId: 'p1', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, ...c });
  const one = { owner: { kind: 'page' as const, id: 'p1' }, nodeId: 'n1', instancePath: [] };

  it('reads how far the request reaches from what the editor sent', () => {
    expect(routeFacts(ctx({ scope: 'selection', selection: one }), { codeComponent: false, continuesLowerTier: false })).toMatchObject({ reach: 'selection', selections: 1 });
    expect(routeFacts(ctx({ scope: 'selection', selection: one, additionalSelections: [one, one] }), { codeComponent: false, continuesLowerTier: false })).toMatchObject({ selections: 3 });
    expect(routeFacts(ctx({ scope: 'page' }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('page');
    expect(routeFacts(ctx({ scope: 'site' }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    expect(routeFacts(ctx({ seo: { view: 'overview' } }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    expect(routeFacts(ctx({ post: { collectionId: 'c', entryId: 'e', title: 'T' } }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('page');
    expect(routeFacts(ctx({ component: { id: 'd', name: 'Card' } }), { codeComponent: true, continuesLowerTier: false })).toMatchObject({ reach: 'page', code: true });
    // Sent before a scope could be chosen: the selection when there is one, else the whole site.
    expect(routeFacts(ctx({ selection: one }), { codeComponent: false, continuesLowerTier: false }).reach).toBe('selection');
    expect(routeFacts(ctx({}), { codeComponent: false, continuesLowerTier: false }).reach).toBe('site');
    // A question with nothing chosen reads the page.
    expect(routeFacts(ctx({ mode: 'ask' }), { codeComponent: false, continuesLowerTier: false })).toMatchObject({ mode: 'ask', reach: 'page' });
  });

  it('reads building, attached text and continuation', () => {
    expect(routeFacts(ctx({ task: 'component' }), { codeComponent: false, continuesLowerTier: false }).build).toBe(true);
    expect(routeFacts(ctx({ task: 'rebuild', rebuild: { definitionId: 'd', name: 'Hero' } }), { codeComponent: false, continuesLowerTier: false }).build).toBe(true);
    expect(routeFacts(ctx({ textFiles: [{ id: 'tf_1', name: 'a.txt', text: 'abc' }, { id: 'tf_2', name: 'b.txt', text: 'de' }] }), { codeComponent: false, continuesLowerTier: false }).attachedChars).toBe(5);
    expect(routeFacts(ctx({}), { codeComponent: false, continuesLowerTier: true }).continuesLowerTier).toBe(true);
  });

});
