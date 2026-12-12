import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../src/shared/api';
import { createStarterState } from '../../src/catalogue/starters';
import {
  dispatched,
  enqueue,
  keptWithQueue,
  pauseQueue,
  pauseQueuesAfter,
  queuedContext,
  queueFor,
  queuedStep,
  queuedTarget,
  routingFrontier,
  sameDestination,
  steerRefusal,
  updateQueued,
  withQueue,
  type ConversationQueue,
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
  text: 'Now the footer',
  context: { pageId: 'home', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, scope: 'page' },
  recipient: { provider: 'openai', id: 'gpt-6.2-sol' },
  ...q
});
/** A conversation's queue waiting for `run_1`, with `items` (one message by default). */
const line = (q: Partial<ConversationQueue> = {}): ConversationQueue => ({
  workspaceKey: 'w1',
  conversationId: 'c1',
  afterRunId: 'run_1',
  items: [queued()],
  ...q
});
const at = { workspaceKey: 'w1', conversationId: 'c1', afterRunId: 'run_1', asked: 0 };

describe('queued follow-up messages (#1998, #4540)', () => {
  it('keeps each conversation’s follow-ups in the order queued, and changes only one still queued', () => {
    const a = queued();
    const b = queued({ id: 'q2', text: 'And the header' });
    let queue = enqueue(enqueue({}, at, a), { ...at, afterRunId: 'run_later', asked: 3 }, b);
    // The second joins the first, which keeps the request it waits for.
    expect(queueFor(queue, 'c1')).toEqual({ ...at, items: [a, b] });
    expect(queueFor(queue, 'c2')).toBeNull();
    expect(queueFor(queue, null)).toBeNull();
    // A message no longer queued is not changed by what was meant for it.
    expect(updateQueued(queue, 'c1', 'other', { editing: true })).toBe(queue);
    queue = updateQueued(queue, 'c1', 'q2', { editing: true });
    expect(queueFor(queue, 'c1')?.items[1].editing).toBe(true);
    // Taken out, the rest stay in order; the last taken out takes the conversation's queue with it.
    expect(queueFor(updateQueued(queue, 'c1', 'q1', null), 'c1')?.items.map((i) => i.id)).toEqual(['q2']);
    expect(queueFor(updateQueued(updateQueued(queue, 'c1', 'q1', null), 'c1', 'q2', null), 'c1')).toBeNull();
    expect(withQueue(queue, 'c2', null)).toBe(queue);
    // An inherited name is never a conversation.
    expect(queueFor({}, 'constructor')).toBeNull();
    // Each conversation keeps its own.
    const other = queued({ id: 'q3' });
    const both = enqueue(enqueue({}, at, a), { ...at, conversationId: 'c2' }, other);
    expect([queueFor(both, 'c1')?.items, queueFor(both, 'c2')?.items]).toEqual([[a], [other]]);
    // Another opening's queue is not joined: this one's starts afresh.
    expect(queueFor(enqueue(both, { ...at, workspaceKey: 'w2' }, b), 'c1')).toEqual({ ...at, workspaceKey: 'w2', items: [b] });
  });

  it('pauses with the reason it was first given, and joins a paused queue without resuming it', () => {
    // Queued behind a request being stopped: paused from the start.
    const stopped = enqueue({}, { ...at, paused: 'You stopped the request before it.' }, queued());
    expect(queueFor(stopped, 'c1')?.paused).toBe('You stopped the request before it.');
    expect(queueFor(pauseQueue(stopped, 'c1', 'Other'), 'c1')?.paused).toBe('You stopped the request before it.');
    const joined = enqueue(stopped, at, queued({ id: 'q2' }));
    expect(queueFor(joined, 'c1')).toMatchObject({ paused: 'You stopped the request before it.', afterRunId: 'run_1' });
    expect(pauseQueue({}, 'c1', 'x')).toEqual({});
    // Stop pauses only the queues waiting for the request stopped.
    const two = { c1: line(), c2: line({ conversationId: 'c2', afterRunId: 'run_2' }) };
    const after = pauseQueuesAfter(two, 'run_1', 'Stopped.');
    expect([after.c1.paused, after.c2.paused]).toEqual(['Stopped.', undefined]);
    expect(pauseQueuesAfter(after, 'run_1', 'Again.')).toBe(after);
  });

  it('sends the next one after the one just sent, once that request has ended cleanly', () => {
    const a = queued();
    const b = queued({ id: 'q2', text: 'And the header' });
    // Started: out of the queue, and the next waits for its request, from its start.
    const queue = dispatched({ c1: line({ items: [a, b], asked: 2, sending: 'q1' }) }, 'c1', 'q1', 'run_2');
    expect(queue.c1).toEqual({ ...at, afterRunId: 'run_2', asked: 0, items: [b] });
    // Its request has not ended: the next waits; once it has, cleanly and with nothing running, it goes.
    expect(queuedStep(queue.c1, { result: result() }, false)).toEqual({ kind: 'wait' });
    expect(queuedStep(queue.c1, {}, true)).toEqual({ kind: 'wait' });
    expect(queuedStep(queue.c1, { result: result() }, true)).toEqual({ kind: 'send' });
    // A pause that came while it was on its way stays (the author left the conversation), and so does Stop pressed
    // for the request it started.
    const left = dispatched({ c1: line({ items: [a, b], paused: 'You left.', sending: 'q1' }) }, 'c1', 'q1', 'run_2');
    expect(left.c1).toMatchObject({ paused: 'You left.', afterRunId: 'run_2', items: [b] });
    expect(left.c1.sending).toBeUndefined();
    expect(dispatched({ c1: line({ items: [a, b] }) }, 'c1', 'q1', 'run_2', 'Stopped.').c1.paused).toBe('Stopped.');
    // The last one sent leaves no queue behind.
    expect(dispatched({ c1: line() }, 'c1', 'q1', 'run_2')).toEqual({});
  });

  it('sends after a request that ended cleanly, once the app is idle', () => {
    expect(queuedStep(line(), { result: result() }, true)).toEqual({ kind: 'send' });
    expect(queuedStep(line(), { result: result({ status: 'no-changes', canUndo: false }) }, true)).toEqual({ kind: 'send' });
    // Its checks all passed.
    expect(
      queuedStep(
        line(),
        { result: result({ checks: [{ status: 'pass', text: 'Fits the screen' }], validation: ['Fits the screen'] }) },
        true
      )
    ).toEqual({ kind: 'send' });
    // The project is still held by the request (its end not yet heard), or another send is under way.
    expect(queuedStep(line(), { result: result() }, false)).toEqual({ kind: 'wait' });
  });

  it('waits for the request’s own result: its status alone says nothing about its checks', () => {
    expect(queuedStep(line(), undefined, true)).toEqual({ kind: 'wait' });
    expect(queuedStep(line(), {}, true)).toEqual({ kind: 'wait' });
  });

  it('pauses the queue for the author whenever the request did not simply finish', () => {
    const hold = (r: Partial<Result>) => queuedStep(line(), { result: result(r) }, true);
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
    // Paused even while the app is not idle yet: the result already says so.
    expect(queuedStep(line(), { result: result({ status: 'cancelled' }) }, false)).toMatchObject({ kind: 'hold' });
  });

  it('pauses as soon as the request asks a question, and after the question is answered and the request finishes', () => {
    const question = { id: 'q_1', text: 'Which tone?', choices: [] };
    // Waiting on the answer: no result yet.
    expect(queuedStep(line(), { questions: [question] }, false)).toEqual({ kind: 'hold', reason: 'The AI asked you something first.' });
    // Answered, and finished cleanly: what the author meant to say next may have changed.
    expect(queuedStep(line(), { questions: [{ ...question, answered: 'Calm' }], result: result() }, true)).toMatchObject({
      kind: 'hold'
    });
    // A question asked and answered before the message was queued was seen already.
    expect(queuedStep(line({ asked: 1 }), { questions: [{ ...question, answered: 'Calm' }], result: result() }, true)).toEqual({
      kind: 'send'
    });
    expect(
      queuedStep(
        line({ asked: 1 }),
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

  it('never sends or pauses again a paused queue, one with a message on its way, or one with a message going back into the box', () => {
    for (const q of [
      line({ paused: 'The request before it was stopped.' }),
      line({ sending: 'q1' }),
      line({ items: [queued({ editing: true })] }),
      line({ items: [queued(), queued({ id: 'q2', editing: true })] }),
      line({ items: [] })
    ]) {
      expect(queuedStep(q, { result: result() }, true)).toEqual({ kind: 'wait' });
      if (!q.items.some((i) => i.editing)) expect(queuedStep(q, { result: result({ status: 'failed' }) }, true)).toEqual({ kind: 'wait' });
    }
  });

  it('sends only words, as the kind of request running, into it (#4540)', () => {
    const page = queued().context;
    expect(steerRefusal(page, 'edit')).toBeNull();
    expect(steerRefusal({ ...page, mode: 'ask' }, 'ask')).toBeNull();
    expect(steerRefusal({ ...page, mode: 'ask' }, 'edit')).toBe('It is a question, and the request running is an edit.');
    expect(steerRefusal(page, 'ask')).toBe('It is an edit, and the request running is a question.');
    const attached = 'It has attachments, which go with a request of their own.';
    expect(steerRefusal({ ...page, assetIds: ['a1'] }, 'edit')).toBe(attached);
    expect(steerRefusal({ ...page, textFiles: [{ id: 't1', name: 'a.txt', text: 'x' }] }, 'edit')).toBe(attached);
    expect(steerRefusal({ ...page, assetIds: [] }, 'edit')).toBeNull();
  });

  it('sends into the request only a message about what it is about, whatever width or label it was written with (#4540)', () => {
    const page = queued().context;
    const heading = { owner: { kind: 'page' as const, id: 'home' }, instancePath: [], nodeId: 'n_heading' };
    const running = { ...page, selection: heading, selectionLabel: 'Heading' };
    expect(steerRefusal({ ...running, viewport: 390, selectionLabel: 'Title' }, 'edit', running)).toBeNull();
    // Unknown, it is not compared.
    expect(steerRefusal(page, 'edit', null)).toBeNull();
    // Another page's heading, or the page without it: it goes with what it was written for.
    const about = { ...running, pageId: 'about', pageTitle: 'About' };
    expect(steerRefusal(about, 'edit', running)).toBe('It is about About → Heading, and the request running is about Home → Heading.');
    expect(steerRefusal(page, 'edit', running)).toBe('It is about Home, and the request running is about Home → Heading.');
    // Two elements with the same label are still two.
    expect(steerRefusal({ ...running, selection: { ...heading, nodeId: 'n_other' } }, 'edit', running)).toBe(
      'It is about something other than what the request running is about.'
    );
    const post = { ...page, post: { collectionId: 'blog', entryId: 'p1', title: 'Launch' } };
    expect(steerRefusal({ ...post, post: { ...post.post, entryId: 'p2', title: 'Recap' } }, 'edit', post)).toBe(
      'It is about Recap, and the request running is about Launch.'
    );
    // Another card of the same repeated list, or another part of the same element, is another target.
    const card = { ...running, selection: { ...heading, itemPath: ['i1'] } };
    expect(steerRefusal(card, 'edit', running)).toBe('It is about something other than what the request running is about.');
    expect(steerRefusal({ ...running, selection: { ...heading, itemPath: ['i2'] } }, 'edit', card)).not.toBeNull();
    expect(steerRefusal({ ...running, selection: { ...heading, partId: 'title' } }, 'edit', running)).not.toBeNull();
    expect(steerRefusal({ ...card, viewport: 390 }, 'edit', card)).toBeNull();
    // A whole-site edit may change anything, from whichever page either was written on.
    const site = { ...page, scope: 'site' as const };
    expect(steerRefusal({ ...about, scope: 'site' }, 'edit', site)).toBeNull();
    const listing = { ...site, listing: { collectionId: 'people', name: 'People' } };
    expect(steerRefusal({ ...site, listing: { collectionId: 'people', name: 'Team' } }, 'edit', listing)).toBeNull();
    expect(steerRefusal({ ...site, listing: { collectionId: 'services', name: 'Services' } }, 'edit', listing)).not.toBeNull();
    expect(steerRefusal(site, 'edit', listing)).not.toBeNull();
    // From an SEO archive, the same archive whatever it is called by now.
    const news = { ...site, seo: { view: 'archive' as const, collectionId: 'blog', term: { taxonomy: 'tag', id: 't1' }, title: 'News' } };
    expect(steerRefusal({ ...news, seo: { ...news.seo, title: 'Updates' } }, 'edit', news)).toBeNull();
    expect(steerRefusal({ ...news, seo: { ...news.seo, term: { taxonomy: 'tag', id: 't2' } } }, 'edit', news)).not.toBeNull();
    // From a post, it is still from that post: "this post" means the one it was written from.
    const fromPost = { ...post, scope: 'site' as const };
    expect(steerRefusal(fromPost, 'edit', fromPost)).toBeNull();
    expect(steerRefusal({ ...fromPost, post: { ...post.post, entryId: 'p2', title: 'Recap' } }, 'edit', fromPost)).toBe(
      'It is about something other than what the request running is about.'
    );
    expect(steerRefusal(running, 'edit', site)).toBe('It is about Home → Heading, and the request running is about the whole site.');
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

  it('holds a pinned follow-up when the weights or destination change, including servers offering the same ID', () => {
    const device = { provider: 'local', id: 'siteorigin-qwen3.5-2b', onDevice: 'local-2b' } as const;
    const followup = queued({ recipient: device });
    expect(sameDestination(followup, { ...device })).toBe(true);
    expect(sameDestination(followup, null)).toBe(false);
    expect(sameDestination(followup, { provider: 'local', id: device.id })).toBe(false);
    expect(sameDestination(followup, { provider: 'local', id: device.id, localServer: 'http://a/v1' })).toBe(false);
    expect(sameDestination(followup, { ...device, id: 'siteorigin-qwen3.5-0.8b', onDevice: 'local-0.8b' })).toBe(false);
  });

  it('goes by itself from a chat that routes only while routing could send it where it could when queued (#3866)', () => {
    const free = { provider: 'siteorigin' as const, id: 'siteorigin-qwen4-35b-a3b' };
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
    expect(queuedContext(queued({ context: page }), state)).toEqual({ ctx: page });
    // Its element removed by that request: held, saying which.
    const gone = {
      ...page,
      scope: 'selection' as const,
      selection: { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: 'no-such-node' },
      selectionLabel: 'Heading'
    };
    expect(queuedContext(queued({ context: gone }), state)).toEqual({
      error: 'Heading is no longer in the site. Choose what to change, then edit it and send it.'
    });
    expect(queuedContext(queued({ context: { ...page, pageId: 'p_gone', pageTitle: 'About' } }), state)).toEqual({
      error: 'About is no longer in the site. Choose what to change, then edit it and send it.'
    });
    expect(queuedContext(queued({ context: { ...page, assetIds: ['a_gone'] } }), state)).toMatchObject({
      error: expect.stringContaining('no longer in Assets')
    });
  });

  it('is saved with its conversation’s draft, so a project closed before it is sent brings it back in the box', () => {
    const file = { id: 'tf_1', name: 'copy.txt', text: 'Words' };
    const q = queued({ text: 'Now the footer', context: { ...queued().context, assetIds: ['img1'], textFiles: [file] } });
    const queue = { c1: line({ items: [q] }) };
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
    const full = { c1: line({ items: [queued({ context: { ...queued().context, assetIds: ['a', 'b', 'c'] } })] }) };
    const over = keptWithQueue({ c1: 'Next' }, { c1: ['d', 'e'] }, { c1: [file] }, full, 'w1');
    expect(over).toEqual({
      drafts: { c1: 'Now the footer\n(Attach again: 3 images. The queued messages came back as one, which can’t carry them all.)\n\nNext' },
      images: { c1: ['d', 'e'] },
      files: { c1: [file] },
      shots: {}
    });
    // With nothing typed since, the box comes back with the queued message alone.
    expect(keptWithQueue({}, {}, {}, queue, 'w1').drafts).toEqual({ c1: 'Now the footer' });
  });

  it('brings every queued message back, oldest first, with the attachments of each that still fits (#4540)', () => {
    const several = {
      c1: line({
        items: [
          queued({ text: 'First', context: { ...queued().context, assetIds: ['a', 'b'] } }),
          queued({ id: 'q2', text: '  ', context: { ...queued().context, assetIds: ['c'] } }),
          queued({ id: 'q3', text: 'Third', context: { ...queued().context, assetIds: ['b', 'd'] } })
        ]
      })
    };
    const kept = keptWithQueue({ c1: 'Mine' }, { c1: ['e'] }, {}, several, 'w1');
    // Up to four images in one message: the draft's own and the first two messages' fit; the third's new one does not,
    // and is named for the author to attach again (one it shares with the first is back already).
    const again = '(Attach again: 1 image. The queued messages came back as one, which can’t carry them all.)';
    expect(kept.drafts).toEqual({ c1: `First\n\nThird\n${again}\n\nMine` });
    expect(kept.images).toEqual({ c1: ['a', 'b', 'c', 'e'] });
    // A message with nothing but attachments that don't fit still says so.
    const file = (n: number) => ({ id: `tf_${n}`, name: `notes-${n}.txt`, text: 'Words' });
    const files = {
      c1: line({
        items: [
          queued({ text: 'Four', context: { ...queued().context, textFiles: [1, 2, 3, 4].map(file) } }),
          queued({ id: 'q2', text: '', context: { ...queued().context, textFiles: [file(5)] } })
        ]
      })
    };
    // One that comes back with a later message is not asked for again.
    const later = {
      c1: line({
        items: [
          queued({ text: 'Both', context: { ...queued().context, assetIds: ['a', 'b'] } }),
          queued({ id: 'q2', text: 'One', context: { ...queued().context, assetIds: ['a'] } })
        ]
      })
    };
    expect(keptWithQueue({}, { c1: ['x', 'y', 'z'] }, {}, later, 'w1')).toMatchObject({
      drafts: { c1: `Both\n${again}\n\nOne` },
      images: { c1: ['a', 'x', 'y', 'z'] }
    });
    expect(keptWithQueue({}, {}, {}, files, 'w1')).toMatchObject({
      drafts: { c1: 'Four\n\n(Attach again: “notes-5.txt”. The queued messages came back as one, which can’t carry them all.)' },
      files: { c1: [1, 2, 3, 4].map(file) }
    });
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
