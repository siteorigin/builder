import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../src/shared/api';
import { createStarterState } from '../../src/catalogue/starters';
import {
  heldReason,
  keptWithQueue,
  queuedContext,
  queuedFor,
  queuedStep,
  queuedTarget,
  routingFrontier,
  sameDestination,
  updateQueued,
  withQueued,
  type QueuedMessage
} from '../../src/renderer/src/lib/chatQueue';

type Result = NonNullable<ChatMessage['result']>;
const result = (r: Partial<Result> = {}): Result => ({
  status: 'completed',
  summary: 'Done.',
  changes: [],
  validation: [],
  canUndo: true,
  ...r
});
const queued = (q: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id: 'q1',
  workspaceKey: 'w1',
  conversationId: 'c1',
  afterRunId: 'run_1',
  text: 'Now the footer',
  context: { pageId: 'home', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, scope: 'page' },
  recipient: { provider: 'openai', id: 'gpt-6.2-sol' },
  ...q
});

describe('queued follow-up messages (#1998)', () => {
  it('keeps one message per conversation, and changes only the one still queued', () => {
    const q = queued();
    let queue = withQueued({}, 'c1', q);
    expect(queuedFor(queue, 'c1')).toBe(q);
    expect(queuedFor(queue, 'c2')).toBeNull();
    expect(queuedFor(queue, null)).toBeNull();
    // A message that has since been replaced is not changed by what was meant for the one before.
    expect(updateQueued(queue, 'c1', 'other', { held: 'x' })).toBe(queue);
    queue = updateQueued(queue, 'c1', 'q1', { held: 'Stopped.' });
    expect(queuedFor(queue, 'c1')?.held).toBe('Stopped.');
    expect(queuedFor(updateQueued(queue, 'c1', 'q1', null), 'c1')).toBeNull();
    expect(withQueued(queue, 'c2', null)).toBe(queue);
    // An inherited name is never a conversation.
    expect(queuedFor({}, 'constructor')).toBeNull();
    // Each conversation keeps its own.
    const other = queued({ id: 'q2', conversationId: 'c2' });
    const both = withQueued(withQueued({}, 'c1', q), 'c2', other);
    expect([queuedFor(both, 'c1'), queuedFor(both, 'c2')]).toEqual([q, other]);
    expect(queuedFor(updateQueued(both, 'c2', 'q2', null), 'c1')).toBe(q);
  });

  it('sends after a request that ended cleanly, once the app is idle', () => {
    expect(queuedStep(queued(), { result: result() }, true)).toEqual({ kind: 'send' });
    expect(queuedStep(queued(), { result: result({ status: 'no-changes', canUndo: false }) }, true)).toEqual({ kind: 'send' });
    // Its checks all passed.
    expect(
      queuedStep(
        queued(),
        { result: result({ checks: [{ status: 'pass', text: 'Fits the screen' }], validation: ['Fits the screen'] }) },
        true
      )
    ).toEqual({ kind: 'send' });
    // The project is still held by the request (its end not yet heard), or another send is under way.
    expect(queuedStep(queued(), { result: result() }, false)).toEqual({ kind: 'wait' });
  });

  it('waits for the request’s own result: its status alone says nothing about its checks', () => {
    expect(queuedStep(queued(), undefined, true)).toEqual({ kind: 'wait' });
    expect(queuedStep(queued(), {}, true)).toEqual({ kind: 'wait' });
  });

  it('holds the message for the author whenever the request did not simply finish', () => {
    const hold = (r: Partial<Result>) => queuedStep(queued(), { result: result(r) }, true);
    expect(hold({ status: 'cancelled', summary: 'Stopped.' })).toEqual({ kind: 'hold', reason: 'The request before it was stopped.' });
    expect(hold({ status: 'failed' })).toMatchObject({ kind: 'hold' });
    expect(hold({ status: 'conflicted' })).toEqual({
      kind: 'hold',
      reason: 'The request before it ran into a file changed outside the app.'
    });
    expect(hold({ status: 'partial', incomplete: true })).toEqual({ kind: 'hold', reason: 'The request before it is not finished.' });
    expect(hold({ status: 'partial' })).toEqual({ kind: 'hold', reason: 'The request before it is not finished.' });
    // A request that made nothing of what was asked is not finished either.
    expect(hold({ status: 'no-changes', incomplete: true })).toMatchObject({ kind: 'hold' });
    expect(hold({ needs: 'developer-mode' })).toMatchObject({ kind: 'hold' });
    expect(hold({ error: 'boom' })).toMatchObject({ kind: 'hold' });
    expect(hold({ checks: [{ status: 'issue', text: 'Wider than the screen' }], validation: ['Wider than the screen'] })).toEqual({
      kind: 'hold',
      reason: 'A check on the request before it needs a look.'
    });
    expect(hold({ checks: [{ status: 'unverified', text: 'Could not check' }], validation: ['Could not check'] })).toMatchObject({
      kind: 'hold'
    });
    // Held even while the app is not idle yet: the result already says so.
    expect(queuedStep(queued(), { result: result({ status: 'cancelled' }) }, false)).toMatchObject({ kind: 'hold' });
  });

  it('holds it as soon as the request asks a question, and after the question is answered and the request finishes', () => {
    const question = { id: 'q_1', text: 'Which tone?', choices: [] };
    // Waiting on the answer: no result yet.
    expect(queuedStep(queued(), { questions: [question] }, false)).toEqual({ kind: 'hold', reason: 'The AI asked you something first.' });
    // Answered, and finished cleanly: what the author meant to say next may have changed.
    expect(queuedStep(queued(), { questions: [{ ...question, answered: 'Calm' }], result: result() }, true)).toMatchObject({
      kind: 'hold'
    });
    expect(heldReason({ question: { text: 'Which tone?', choices: [] }, result: result() })).toBe('The AI asked you something first.');
    // A question asked and answered before the message was queued was seen already.
    expect(queuedStep(queued({ asked: 1 }), { questions: [{ ...question, answered: 'Calm' }], result: result() }, true)).toEqual({
      kind: 'send'
    });
    expect(
      queuedStep(
        queued({ asked: 1 }),
        {
          questions: [
            { ...question, answered: 'Calm' },
            { id: 'q_2', text: 'Which page?', choices: [] }
          ]
        },
        false
      )
    ).toMatchObject({ kind: 'hold' });
  });

  it('never sends or re-holds a message the author holds, one being sent, or one going back into the box', () => {
    for (const q of [queued({ held: 'The request before it was stopped.' }), queued({ sending: true }), queued({ editing: true })]) {
      expect(queuedStep(q, { result: result() }, true)).toEqual({ kind: 'wait' });
      expect(queuedStep(q, { result: result({ status: 'failed' }) }, true)).toEqual({ kind: 'wait' });
    }
  });

  it('goes by itself only to the provider, model and local server it was queued for', () => {
    const q = queued();
    expect(sameDestination(q, { provider: 'openai', id: 'gpt-6.2-sol' })).toBe(true);
    expect(sameDestination(q, { provider: 'openai', id: 'gpt-6.2-astra' })).toBe(false);
    expect(sameDestination(q, { provider: 'anthropic', id: 'gpt-6.2-sol' })).toBe(false);
    expect(sameDestination(q, null)).toBe(false);
    expect(sameDestination(queued({ recipient: null }), { provider: 'openai', id: 'gpt-6.2-sol' })).toBe(false);
    // The same model name on another local server is another model, which has not seen the conversation.
    const local = queued({ recipient: { provider: 'local', id: 'm', localServer: 'http://a/v1' } });
    expect(sameDestination(local, { provider: 'local', id: 'm', localServer: 'http://a/v1' })).toBe(true);
    expect(sameDestination(local, { provider: 'local', id: 'm', localServer: 'http://b/v1' })).toBe(false);
  });

  it('goes by itself from a chat that routes only while routing could send it where it could when queued (#3866)', () => {
    const free = { provider: 'siteorigin' as const, id: 'siteorigin-qwen4-35b-a4b' };
    const routed = queued({ recipient: { ...free, routed: true, frontier: null } });
    expect(sameDestination(routed, { ...free, routed: true, frontier: null })).toBe(true);
    // The free model picked by hand is not Automatic, nor the other way round.
    expect(sameDestination(routed, free)).toBe(false);
    expect(sameDestination(queued({ recipient: free }), { ...free, routed: true, frontier: null })).toBe(false);
    // A paid frontier model routing could use since it was queued holds it for the author: another provider, another
    // model of the same one, or a key added for the one chosen.
    const paid = queued({ recipient: { ...free, routed: true, frontier: 'openai:gpt-a' } });
    expect(sameDestination(routed, { ...free, routed: true, frontier: 'anthropic:claude-a' })).toBe(false);
    expect(sameDestination(paid, { ...free, routed: true, frontier: 'openai:gpt-b' })).toBe(false);
    expect(sameDestination(paid, { ...free, routed: true, frontier: 'openai:gpt-a' })).toBe(true);
  });

  it('names the paid model routing could use: the frontier chosen for it, once its provider has a key (#3866)', () => {
    const ai = { models: { siteorigin: 'x', openai: 'gpt-a', anthropic: 'claude-a', local: '' }, frontier: 'openai' as const };
    expect(routingFrontier(ai, [{ id: 'openai', configured: true }])).toBe('openai:gpt-a');
    expect(routingFrontier(ai, [{ id: 'openai', configured: false }])).toBeNull();
    expect(routingFrontier({ ...ai, frontier: null }, [{ id: 'openai', configured: true }])).toBeNull();
  });

  it('checks its target against the project the request before it left', () => {
    const state = createStarterState('blank', 'Queue', false);
    const home = state.site.homePageId;
    const page = { pageId: home, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, scope: 'page' as const };
    expect(queuedContext(queued({ context: page }), state, 1280)).toEqual({ ctx: page });
    // Its element removed by that request: held, saying which.
    const gone = {
      ...page,
      scope: 'selection' as const,
      selection: { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: 'no-such-node' },
      selectionLabel: 'Heading'
    };
    expect(queuedContext(queued({ context: gone }), state, 1280)).toEqual({
      error: 'Heading is no longer in the site. Choose what to change, then edit it and send it.'
    });
    expect(queuedContext(queued({ context: { ...page, pageId: 'p_gone', pageTitle: 'About' } }), state, 1280)).toEqual({
      error: 'About is no longer in the site. Choose what to change, then edit it and send it.'
    });
    expect(queuedContext(queued({ context: { ...page, assetIds: ['a_gone'] } }), state, 1280)).toMatchObject({
      error: expect.stringContaining('no longer in Assets')
    });
  });

  it('is saved with its conversation’s draft, so a project closed before it is sent brings it back in the box', () => {
    const file = { id: 'tf_1', name: 'copy.txt', text: 'Words' };
    const q = queued({ text: 'Now the footer', context: { ...queued().context, assetIds: ['img1'], textFiles: [file] } });
    const queue = withQueued({}, 'c1', q);
    const drafts = { c1: 'And the header' };
    const kept = keptWithQueue(drafts, { c1: ['img2'] }, {}, queue, 'w1');
    expect(kept.drafts).toEqual({ c1: 'Now the footer\n\nAnd the header' });
    expect(kept.images).toEqual({ c1: ['img1', 'img2'] });
    expect(kept.files).toEqual({ c1: [file] });
    // Worked out once per change: saving compares the lists by identity.
    const images = { c1: ['img2'] };
    const files = {};
    const first = keptWithQueue(drafts, images, files, queue, 'w1');
    expect(keptWithQueue(drafts, images, files, queue, 'w1')).toBe(first);
    // Another opening's queue, or none, leaves the drafts as they are.
    const none = keptWithQueue(drafts, images, {}, queue, 'w2');
    expect([none.drafts, none.images]).toEqual([drafts, images]);
    expect(none.drafts).toBe(drafts);
    expect(keptWithQueue(drafts, images, {}, {}, 'w1').drafts).toBe(drafts);
    // One message cannot carry both drafts' images: the draft keeps its own, and the queued words still come back.
    const full = withQueued({}, 'c1', queued({ context: { ...queued().context, assetIds: ['a', 'b', 'c'] } }));
    const over = keptWithQueue({ c1: 'Next' }, { c1: ['d', 'e'] }, { c1: [file] }, full, 'w1');
    expect(over).toEqual({ drafts: { c1: 'Now the footer\n\nNext' }, images: { c1: ['d', 'e'] }, files: { c1: [file] }, shots: {} });
    // With nothing typed since, the box comes back with the queued message alone.
    expect(keptWithQueue({}, {}, {}, queue, 'w1').drafts).toEqual({ c1: 'Now the footer' });
  });

  it('says what a queued message goes with, Whole site from a post or layout included (#1961)', () => {
    const page = queued().context;
    expect(queuedTarget(page)).toBe('Edit to Home');
    expect(queuedTarget({ ...page, scope: 'site' })).toBe('Edit to the whole site');
    const post = { ...page, scope: undefined, post: { collectionId: 'blog', entryId: 'p1', title: 'Launch' } };
    expect(queuedTarget(post)).toBe('Edit to Launch');
    expect(queuedTarget({ ...post, scope: 'site', assetIds: ['a'] })).toBe('Edit to the whole site, from Launch, with 1 image');
    expect(queuedTarget({ ...post, mode: 'ask' })).toBe('Question about Launch');
  });
});
