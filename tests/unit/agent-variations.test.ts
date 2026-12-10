/**
 * Try variations (#5176): one request tried as two or three variations, each in a conversation of its own forked from
 * the one it was asked in, each request working on a draft of its conversation's design with an isolated preview of
 * its own. Hosted ones go at once, side by side, while the author goes on editing the site; each kept variation moves
 * only its own branch's head, and one stopped leaves nothing behind.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type OrchestratorDeps } from '@agent/orchestrator';
import { MAX_VARIATIONS_AT_ONCE } from '@agent/run-scheduler';
import type { AgentModelAdapter, ModelEvent } from '@agent/types';
import type { InstanceNode, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { DraftSession } from '../../src/main/project/isolated-draft';
import { variationRunHost } from '../../src/main/variation-host';

class Gate {
  reached = false;
  private open!: () => void;
  readonly passed = new Promise<void>((r) => (this.open = r));
  release() {
    this.open();
  }
}
type Step = ModelEvent | Gate;

/** Replays scripted turns, one per model call, each step an event or a gate to wait at. */
class ScriptAdapter implements AgentModelAdapter {
  constructor(private turns: Step[][]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(_req: unknown, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const turn = this.turns.shift() ?? done('Done.');
    for (const step of turn) {
      if (step instanceof Gate) {
        step.reached = true;
        await Promise.race([step.passed, new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }))]);
      } else if (!signal.aborted) yield step;
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
    }
  }
}

const done = (whole: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text: whole, toolCalls: [] }];
const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 1000; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const hero = (s: ProjectState) => {
  const home = s.pages[s.site.homePageId];
  return Object.values(home.nodes).find((n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string')!;
};

/** A request's turn: wait at `gate`, then set the home page's hero heading to `heading` on a draft at revision 1. */
function takes(state: ProjectState, heading: string, gate: Gate | null) {
  const home = state.site.homePageId;
  return new ScriptAdapter([
    [
      ...(gate ? [gate] : []),
      ...call('c1', 'apply_operations', {
        expectedRevision: 1,
        scope: { kind: 'page', targetIds: [home] },
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: hero(state).id, prop: 'heading', value: heading }
        ]
      })
    ],
    done(`Set the heading to ${heading}.`)
  ]);
}

/** A project, an orchestrator for it whose variations work on drafts, and what each draft's host was asked. */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'so-variations-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Variations', false));
  sessions.push(session);
  const adapters: AgentModelAdapter[] = [];
  const events: AiEvent[] = [];
  const disposed: string[] = [];
  const prepared: Array<{ key: string; heading: unknown; conversationId: string }> = [];
  const released: string[] = [];
  const measured: Array<{ conversationId: string; heading: unknown }> = [];
  let pages = 0;
  /** Set to hold a variation's draft from being made (its request admitted) until it resolves. */
  const ctl: {
    hold: ((conversationId: string) => Promise<void>) | null;
    /** Preparations to fail, as one asked for while the preview server is down. */
    failing: number;
    /** Pages whose files went with a preview server that restarted. */
    gone: Set<string>;
  } = { hold: null, failing: 0, gone: new Set() };
  const deps: OrchestratorDeps = {
    session: () => session,
    adapter: async () => ({ adapter: adapters.shift()!, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(structuredClone(e)),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined,
    variation: async (rs, conversationId) => {
      expect(rs).toBe(session);
      if (ctl.hold) await ctl.hold(conversationId);
      const seed = await session.draftSeed(conversationId);
      if (!seed.ok) return { error: seed.message };
      const draft = new DraftSession(session, conversationId, seed);
      const made = variationRunHost(draft, {
        compile: async () => [],
        prepare: async (state) => {
          if (ctl.failing > 0) {
            ctl.failing--;
            return { ok: false, message: 'The preview is not running.' };
          }
          const key = `page${++pages}`;
          prepared.push({ key, heading: hero(state).props.heading, conversationId });
          return { ok: true, key, path: `/__component/${key}/` };
        },
        release: async (key) => void released.push(key),
        prepared: (key) => !released.includes(key) && !ctl.gone.has(key),
        previewUrl: () => 'http://preview.test',
        inspect: async (req, _signal, target) => {
          // Measured against the draft's site, at its own page: never the canvas's.
          expect(target.pageUrl('/')).toMatch(/^http:\/\/preview\.test\/__component\/page\d+\/$/);
          // A page whose files went with a restarted server is not there to measure.
          const key = /\/__component\/(page\d+)\//.exec(target.pageUrl('/')!)?.[1];
          if (key && ctl.gone.has(key)) return { error: 'That page is not on the preview server.' };
          measured.push({ conversationId, heading: hero(target.state()!).props.heading });
          return { pageId: req.pageId, issues: [], checks: {} };
        },
        live: () => true
      });
      return {
        host: made.host,
        // Heard once it has let go of everything.
        dispose: async () => {
          await made.dispose();
          disposed.push(conversationId);
        }
      };
    }
  };
  const orch = new Orchestrator(deps);
  const ctx = (): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'page'
  });
  const statuses = (runId: string) => events.filter((e) => e.runId === runId && e.kind === 'status');
  const headingOf = async (conversationId: string) => {
    const seed = await session.draftSeed(conversationId);
    if (!seed.ok) throw new Error(seed.message);
    session.unpinDesign(seed.pin);
    return hero(seed.state).props.heading;
  };
  return { dir, session, orch, adapters, events, disposed, prepared, released, measured, ctx, statuses, headingOf, ctl };
}

describe('Try variations (#5176)', () => {
  it('tries hosted variations side by side on drafts, while the author goes on editing the site', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const original = hero(env.session.state).props.heading;
    const gates = [new Gate(), new Gate(), new Gate()];
    for (const [i, g] of gates.entries()) env.adapters.push(takes(env.session.state, `Take ${i + 1}`, g));

    const made = await env.orch.tryVariations('Make the hero heading bolder', env.ctx(), 3, parent);
    expect(made).toMatchObject({ ok: true });
    expect(made.variations).toHaveLength(3);
    // The request and a reply saying where the variations are join the conversation it was asked in.
    const asked = made.conversation!.messages;
    expect(asked.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(asked[1].result?.summary).toMatch(/Trying 3 variations/);
    // Each is a conversation of its own, not opened: the author stays where they were.
    expect(env.orch.conversation?.id).toBe(parent);
    expect(new Set(made.variations!.map((v) => v.conversationId)).size).toBe(3);

    // All three go at once: none holds the site, so the author's own edits go on meanwhile.
    expect(MAX_VARIATIONS_AT_ONCE).toBe(3);
    await until(() => gates.every((g) => g.reached), 'every variation to reach its model');
    expect(env.orch.editing).toBe(false);
    for (const v of made.variations!)
      expect(env.statuses(v.runId!).some((e) => e.status === 'preparing' && e.target === 'draft')).toBe(true);
    const renamed = await env.session.apply({ operations: [{ type: 'site.update', name: 'Edited meanwhile' }] }, { label: 'Rename' });
    expect(renamed.ok).toBe(true);

    for (const g of gates) g.release();
    await until(() => !env.orch.busy, 'every variation to end');
    // Each kept its take as its own branch's head; the site, and the conversation they came from, kept theirs.
    const takesKept = await Promise.all(made.variations!.map((v) => env.headingOf(v.conversationId)));
    expect(takesKept.sort()).toEqual(['Take 1', 'Take 2', 'Take 3']);
    expect(hero(env.session.state).props.heading).toBe(original);
    expect(env.session.state.site.name).toBe('Edited meanwhile');
    expect(await env.headingOf(parent)).toBe(original);
    for (const v of made.variations!) {
      const ended = (await env.orch.readConversation(v.conversationId)).conversation.messages.at(-1)!;
      expect(ended.result?.status).toBe('completed');
      // A variation's change is its branch's: nothing on the site to undo.
      expect(ended.result?.canUndo).toBe(false);
    }
    // Every draft was let go of once its request ended.
    expect(env.disposed.sort()).toEqual(made.variations!.map((v) => v.conversationId).sort());
  });

  it('measures a variation’s page from its own draft, on a page of its own, and lets go of it as the draft moves on', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const home = env.session.state.site.homePageId;
    env.adapters.push(
      new ScriptAdapter([
        call('m1', 'inspect_layout', { pageId: home, viewport: 'desktop' }),
        call('c1', 'apply_operations', {
          expectedRevision: 1,
          scope: { kind: 'page', targetIds: [home] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: home },
              nodeId: hero(env.session.state).id,
              prop: 'heading',
              value: 'Measured'
            }
          ]
        }),
        call('m2', 'inspect_layout', { pageId: home, viewport: 'desktop' }),
        done('Measured it.')
      ]),
      takes(env.session.state, 'Second', null)
    );
    const made = await env.orch.tryVariations('Make the hero heading clearer', env.ctx(), 2, parent);
    expect(made.ok).toBe(true);
    await until(() => !env.orch.busy, 'both variations to end');
    const [first] = made.variations!;
    // Measured before and after its change, each time from the draft as it was then: never the site, which kept its heading.
    const headings = env.measured.filter((m) => m.conversationId === first.conversationId).map((m) => m.heading);
    expect(headings[0]).toBe(hero(env.session.state).props.heading);
    expect(headings.at(-1)).toBe('Measured');
    expect(new Set(headings)).toEqual(new Set([hero(env.session.state).props.heading, 'Measured']));
    // Every page prepared for it is gone again.
    expect(env.released.sort()).toEqual(env.prepared.map((p) => p.key).sort());
  });

  it('prepares a variation’s page again after a failed try, and after the preview server restarted', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const home = env.session.state.site.homePageId;
    const measure = (id: string) => call(id, 'inspect_layout', { pageId: home, viewport: 'desktop' });
    const restarted = new Gate();
    env.adapters.push(
      new ScriptAdapter([measure('m1'), measure('m2'), measure('m2b'), [restarted, ...measure('m3')], done('Measured it.')]),
      takes(env.session.state, 'Second', null)
    );
    // The first try finds the preview down.
    env.ctl.failing = 1;
    const made = await env.orch.tryVariations('Check the hero', env.ctx(), 2, parent);
    expect(made.ok).toBe(true);
    const first = made.variations![0].conversationId;
    await until(() => restarted.reached, 'the second measurement');
    const once = env.prepared.length;
    // Measured once it could be prepared (the failure was not kept), then again from the same page, still there.
    expect(env.measured.filter((m) => m.conversationId === first)).toHaveLength(2);
    expect(env.prepared.filter((p) => p.conversationId === first)).toHaveLength(1);
    // The preview server restarts, taking every prepared page with it.
    for (const p of env.prepared) env.ctl.gone.add(p.key);
    restarted.release();
    await until(() => !env.orch.busy, 'both variations to end');
    // Measured again, from a page prepared again.
    expect(env.measured.filter((m) => m.conversationId === first)).toHaveLength(3);
    expect(env.prepared.filter((p) => p.conversationId === first)).toHaveLength(2);
    expect(env.prepared.length).toBeGreaterThan(once);
  });

  it('stops a variation cleanly: its draft goes, its branch and the site stay as they were', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const original = hero(env.session.state).props.heading;
    const home = env.session.state.site.homePageId;
    const stuck = new Gate();
    env.adapters.push(
      new ScriptAdapter([
        call('m1', 'inspect_layout', { pageId: home, viewport: 'desktop' }),
        call('c1', 'apply_operations', {
          expectedRevision: 1,
          scope: { kind: 'page', targetIds: [home] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: home },
              nodeId: hero(env.session.state).id,
              prop: 'heading',
              value: 'Half done'
            }
          ]
        }),
        [stuck]
      ]),
      takes(env.session.state, 'Kept', null)
    );
    const made = await env.orch.tryVariations('Rewrite the hero', env.ctx(), 2, parent);
    const [stopped, kept] = made.variations!;
    await until(() => stuck.reached, 'the first variation to change its draft and wait');
    const before = { revision: env.session.revision, head: env.session.branchHead!(stopped.conversationId) };
    await env.orch.stopRun(stopped.runId!);
    // Stopped means its draft and pages are gone already.
    expect(env.disposed).toContain(stopped.conversationId);
    const itsPages = env.prepared.filter((p) => p.conversationId === stopped.conversationId).map((p) => p.key);
    expect(itsPages.length).toBeGreaterThan(0);
    for (const key of itsPages) expect(env.released).toContain(key);
    await until(() => !env.orch.busy, 'both variations to end');
    const ended = (await env.orch.readConversation(stopped.conversationId)).conversation.messages.at(-1)!;
    expect(ended.result?.status).toBe('cancelled');
    expect(env.session.branchHead!(stopped.conversationId)).toBe(before.head);
    expect(await env.headingOf(stopped.conversationId)).toBe(original);
    expect(env.session.revision).toBe(before.revision);
    expect(hero(env.session.state).props.heading).toBe(original);
    expect(env.disposed).toContain(stopped.conversationId);
    // The other went on, and was kept.
    expect(await env.headingOf(kept.conversationId)).toBe('Kept');
  });

  it('keeps a variation’s design off the site while it is tried: opened, it is read until its request ends', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const gate = new Gate();
    env.adapters.push(takes(env.session.state, 'Tried', gate), takes(env.session.state, 'Other', null));
    const made = await env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    const [tried] = made.variations!;
    await until(() => gate.reached, 'the variation to reach its model');
    const opened = await env.orch.openConversation(tried.conversationId);
    expect(opened.checkout).toEqual({ status: 'blocked', message: expect.stringContaining('still trying this variation') });
    expect(env.session.branchNow()).not.toBe(tried.conversationId);
    gate.release();
    await until(() => !env.orch.busy, 'both variations to end');
    // Ended: opened again, its design goes on the site, with what it kept.
    expect((await env.orch.openConversation(tried.conversationId)).checkout?.status).toBe('applied');
    expect(hero(env.session.state).props.heading).toBe('Tried');
  });

  it('runs an edit in a conversation with its own design on a draft of it while another conversation’s request holds the site', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    env.adapters.push(takes(env.session.state, 'First', null), takes(env.session.state, 'Second', null));
    const made = await env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    await until(() => !env.orch.busy, 'the variations to end');
    const fork = made.variations![0].conversationId;
    // A request in the parent holds the site.
    const holding = new Gate();
    env.adapters.push(new ScriptAdapter([[holding], done('Done.')]));
    expect(await env.orch.send('Tighten the hero', env.ctx(), parent)).toMatchObject({ ok: true });
    await until(() => holding.reached, 'the parent’s request to reach its model');
    expect(env.orch.editing).toBe(true);
    // The variation, opened to be read, is sent an edit: it starts at once, on a draft of its own design.
    expect((await env.orch.openConversation(fork)).checkout?.status).toBe('blocked');
    env.adapters.push(
      new ScriptAdapter([
        call('c1', 'apply_operations', {
          expectedRevision: 1,
          scope: { kind: 'page', targetIds: [env.session.state.site.homePageId] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: env.session.state.site.homePageId },
              nodeId: hero(env.session.state).id,
              prop: 'heading',
              value: 'First, refined'
            }
          ]
        }),
        done('Refined it.')
      ])
    );
    const sent = await env.orch.send('Refine it', env.ctx(), fork);
    expect(sent).toMatchObject({ ok: true });
    await until(
      () => env.statuses(sent.runId!).some((e) => e.kind === 'status' && ['completed', 'failed'].includes(e.status!)),
      'the edit to end'
    );
    expect(env.statuses(sent.runId!).at(-1)?.status).toBe('completed');
    expect(await env.headingOf(fork)).toBe('First, refined');
    expect(env.session.branchNow()).toBe(parent);
    holding.release();
    await until(() => !env.orch.busy, 'the parent’s request to end');
  });

  it('sends an edit in a conversation opened to be read on a draft of its design, with nothing else going', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const gate = new Gate();
    env.adapters.push(takes(env.session.state, 'Tried', gate), takes(env.session.state, 'Other', null));
    const made = await env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    const fork = made.variations![0].conversationId;
    await until(() => gate.reached, 'the variation to reach its model');
    // Opened while it is tried: read, the parent's design left on the site.
    expect((await env.orch.openConversation(fork)).checkout?.status).toBe('blocked');
    gate.release();
    await until(() => !env.orch.busy, 'the variations to end');
    const site = { state: env.session.state, owner: env.session.branchNow() };
    env.adapters.push(takes(env.session.state, 'Tried, refined', null));
    const sent = await env.orch.send('Refine it', env.ctx(), fork);
    expect(sent).toMatchObject({ ok: true });
    await until(() => !env.orch.busy, 'the edit to end');
    expect(env.statuses(sent.runId!).at(-1)?.status).toBe('completed');
    // Kept as the conversation's own design; the site, and whose design it is, never changed.
    expect(await env.headingOf(fork)).toBe('Tried, refined');
    expect(env.session.state).toBe(site.state);
    expect(env.session.branchNow()).toBe(site.owner);
  });

  it('keeps a variation off the site from the moment it is made, before its request is admitted', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    env.adapters.push(takes(env.session.state, 'One', null), takes(env.session.state, 'Two', null));
    let held: string | null = null;
    let admit!: () => void;
    const admitted = new Promise<void>((r) => (admit = r));
    env.ctl.hold = async (id) => {
      if (held) return;
      held = id;
      await admitted;
    };
    const trying = env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    await until(() => held !== null, 'the first variation’s draft to be asked for');
    // The second is made, its request not sent yet: opened now, it is read.
    const list = (await env.orch.loadConversations()).list.map((c) => c.id);
    const waiting = list.find((id) => id !== parent && id !== held)!;
    expect(waiting).toBeDefined();
    expect((await env.orch.openConversation(waiting)).checkout?.status).toBe('blocked');
    expect((await env.orch.openConversation(held!)).checkout?.status).toBe('blocked');
    expect(env.session.branchNow()).toBe(parent);
    // Nor can the author's own request start in it first.
    expect(await env.orch.send('Something else', env.ctx(), held!)).toMatchObject({ ok: false });
    expect(env.session.branchNow()).toBe(parent);
    admit();
    const r = await trying;
    expect(r).toMatchObject({ ok: true });
    expect(r.variations!.every((v) => v.runId)).toBe(true);
    await until(() => !env.orch.busy, 'the variations to end');
    // Opened before its request was admitted, it is the thread its request wrote to: its turn is there, and saved with
    // the next message it is sent.
    const open = env.orch.conversation!;
    expect(open.id).toBe(held);
    const itsRun = r.variations!.find((v) => v.conversationId === held)!.runId;
    const reply = open.messages.at(-1)!;
    expect(reply.runId).toBe(itsRun);
    expect(reply.result?.status).toBe('completed');
  });

  it('brings back no conversation the history was cleared of while the variations were being sent', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    env.adapters.push(takes(env.session.state, 'One', null), takes(env.session.state, 'Two', null));
    let admit!: () => void;
    const admitted = new Promise<void>((r) => (admit = r));
    let asked = false;
    env.ctl.hold = async () => {
      asked = true;
      await admitted;
    };
    const trying = env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    await until(() => asked, 'the first variation’s draft to be asked for');
    await env.orch.clearHistory();
    admit();
    const r = await trying;
    expect(r.ok).toBe(false);
    expect(env.orch.busy).toBe(false);
    expect(existsSync(join(env.dir, '.siteorigin', 'sessions', 'chat', `${parent}.json`))).toBe(false);
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).not.toContain(parent);
  });

  it('sends no variation once the AI is stopped while they are being sent', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    env.adapters.push(takes(env.session.state, 'One', null), takes(env.session.state, 'Two', null));
    let admit!: () => void;
    const admitted = new Promise<void>((r) => (admit = r));
    let asked = false;
    env.ctl.hold = async () => {
      asked = true;
      await admitted;
    };
    const trying = env.orch.tryVariations('Try a new hero', env.ctx(), 2, parent);
    await until(() => asked, 'the first variation’s draft to be asked for');
    env.orch.stop();
    admit();
    const r = await trying;
    expect(r).toMatchObject({ ok: false });
    expect(r.variations?.every((v) => !v.runId)).toBe(true);
    expect(env.orch.busy).toBe(false);
    // The one whose draft was made as the Stop came is let go of; the other was never asked for.
    expect(env.disposed).toHaveLength(1);
    // Each draft made for a request turned away is let go of.
    expect(env.session.branchNow()).toBe(parent);
    expect(r.conversation?.messages.at(-1)?.result?.status).toBe('failed');
  });

  it('refuses what a draft can’t hold, and a count it doesn’t offer', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    expect(await env.orch.tryVariations('Make it bolder', { ...env.ctx(), mode: 'ask' }, 2, parent)).toMatchObject({ ok: false });
    expect(
      await env.orch.tryVariations('Make it bolder', { ...env.ctx(), scope: 'site', component: { id: 'x', name: 'Hero' } }, 2, parent)
    ).toMatchObject({ ok: false, message: expect.stringContaining('page, an element of it or the whole site') });
    expect(await env.orch.tryVariations('Make it bolder', env.ctx(), 4, parent)).toMatchObject({ ok: false });
    expect(await env.orch.tryVariations('Make it bolder', env.ctx(), 1, parent)).toMatchObject({ ok: false });
    expect(await env.orch.tryVariations('Make it bolder', env.ctx(), 2.5, parent)).toMatchObject({ ok: false });
    expect(await env.orch.tryVariations('   ', env.ctx(), 2, parent)).toMatchObject({ ok: false });
    expect(env.orch.conversation?.messages ?? []).toHaveLength(0);
  });
});
