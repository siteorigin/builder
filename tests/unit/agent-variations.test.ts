/**
 * Try variations (#5176): one request tried as two or three variations, each in a conversation of its own forked from
 * the one it was asked in, each request working on a draft of its conversation's design with an isolated preview of
 * its own. Hosted ones go at once, side by side, while the author goes on editing the site; each kept variation moves
 * only its own branch's head, and one stopped leaves nothing behind. A reply's design direction cards (#5179) branch
 * the same way, one card or all of them at once.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type OrchestratorDeps } from '@agent/orchestrator';
import { MAX_VARIATIONS_AT_ONCE } from '@agent/run-scheduler';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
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
async function setup(extra: Partial<OrchestratorDeps> = {}) {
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
  const orch = new Orchestrator({ ...deps, ...extra });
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
    expect(asked[1].result?.summary).toBe('Requested 3 variations. Each has its own chat and design.');
    expect(asked[1].result?.variationIds).toEqual(made.variations!.map((v) => v.conversationId));
    expect((await env.orch.readConversation(parent)).conversation.messages).toEqual(asked);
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
    for (const [i, v] of made.variations!.entries()) {
      const messages = (await env.orch.readConversation(v.conversationId)).conversation.messages;
      expect(messages[1].result?.variationIds).toBeUndefined();
      expect(messages[2].text).toContain(`Variation ${i + 1} of 3.`);
      expect(messages[2].text).toContain('Change only this branch.');
      const ended = messages.at(-1)!;
      expect(ended.result?.status).toBe('completed');
      // A variation's change is its branch's: nothing on the site to undo.
      expect(ended.result?.canUndo).toBe(false);
    }
    // Every draft was let go of once its request ended.
    expect(env.disposed.sort()).toEqual(made.variations!.map((v) => v.conversationId).sort());
  });

  // #5341: Try variations as the project's first request: every variation reads the startup brief, taken once.
  it('gives every variation the startup brief the project kept, taken once for them all', async () => {
    const brief = { purpose: 'A pottery studio in Hobart', visitorGoal: 'Book a class' };
    const taken: unknown[] = [];
    let kept: typeof brief | null = brief;
    const env = await setup({
      takeStartupBrief: (session) => {
        taken.push(session);
        const b = kept;
        kept = null;
        return b;
      }
    });
    const parent = (await env.orch.newConversation()).id;
    const sent: string[] = [];
    for (const i of [1, 2]) {
      const a = takes(env.session.state, `Take ${i}`, null);
      const stream = a.streamTurn.bind(a);
      a.streamTurn = (req, signal) => {
        const user = (req as CanonicalModelRequest).items.filter((it) => it.kind === 'user').at(-1);
        if (user?.kind === 'user') sent.push(user.text);
        return stream(req, signal);
      };
      env.adapters.push(a);
    }
    const made = await env.orch.tryVariations('Use my site brief for the hero', env.ctx(), 2, parent);
    expect(made.variations?.filter((v) => v.runId)).toHaveLength(2);
    await until(() => !env.orch.busy, 'every variation to end');
    expect(taken).toEqual([env.session]);
    // Each variation's first request carries it; their later steps are the same request, so carry it too.
    expect(sent.length).toBeGreaterThanOrEqual(2);
    for (const text of sent) expect(text).toContain('A pottery studio in Hobart');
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

  it('stops a variation and keeps its design so far on its own branch, offering no undo for it (#6943)', async () => {
    const env = await setup();
    const parent = (await env.orch.newConversation()).id;
    const original = hero(env.session.state).props.heading;
    const stuck = new Gate();
    const home = env.session.state.site.homePageId;
    const edit = call('c1', 'apply_operations', {
      expectedRevision: 1,
      scope: { kind: 'page', targetIds: [home] },
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home },
          nodeId: hero(env.session.state).id,
          prop: 'heading',
          value: 'So far'
        }
      ]
    });
    env.adapters.push(new ScriptAdapter([edit, [stuck]]), takes(env.session.state, 'Other', null));
    const [stopped] = (await env.orch.tryVariations('Rewrite the hero', env.ctx(), 2, parent)).variations!;
    await until(() => stuck.reached, 'the variation to change its draft and wait');
    expect(await env.orch.stopRun(stopped.runId!, 'keep')).toEqual({ stopped: true, status: 'partial' });
    await until(() => !env.orch.busy, 'both variations to end');
    const { result } = (await env.orch.readConversation(stopped.conversationId)).conversation.messages.at(-1)!;
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: false });
    expect(result?.summary).toBe(
      'This request was stopped before it finished. The changes so far are checked and kept. Reply "continue" to carry on.'
    );
    expect(await env.headingOf(stopped.conversationId)).toBe('So far');
    expect(hero(env.session.state).props.heading).toBe(original);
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

/** Three distinct directions, as a reply's propose_design_directions gives them (#5179). */
const DIRECTIONS = [
  {
    title: 'Quiet Modernism',
    rationale: 'Calm space lets the studio’s photography lead.',
    palette: [
      { color: '#F4F1EC', name: 'Paper' },
      { color: '#1F2A33', name: 'Ink' }
    ],
    headingFont: 'Inter',
    bodyFont: 'Source Serif 4',
    emphasis: 'A full-width project gallery straight after the hero.'
  },
  {
    title: 'Brutalist Grid',
    rationale: 'Raw concrete tones and a strict grid echo the buildings.',
    palette: [{ color: '#8A8A85', name: 'Concrete' }, { color: '#FF4F00', name: 'Signal' }, { color: '#111111' }],
    headingFont: 'Space Grotesk',
    bodyFont: 'IBM Plex Sans',
    emphasis: 'Dense project index with large numbers, services in a table.'
  },
  {
    title: 'Warm Craft',
    rationale: 'Earthy colours and a serif voice for a hands-on practice.',
    palette: [
      { color: '#B5653A', name: 'Clay' },
      { color: '#F2E6D8', name: 'Linen' }
    ],
    headingFont: 'Fraunces',
    bodyFont: 'Work Sans',
    emphasis: 'Story-led about section first, then process steps.'
  }
];

describe('Design direction branches (#5179)', () => {
  /** A conversation whose last reply proposed DIRECTIONS: its ID, the reply's, and its cards' IDs. */
  async function proposed(env: Awaited<ReturnType<typeof setup>>) {
    const parent = (await env.orch.newConversation()).id;
    env.adapters.push(new ScriptAdapter([call('p1', 'propose_design_directions', { directions: DIRECTIONS }), done('Three to try.')]));
    const { scope: _scope, ...asked } = env.ctx();
    const sent = await env.orch.send(
      'Give me three distinct visual directions for this architecture studio',
      { ...asked, mode: 'ask' },
      parent
    );
    expect(sent.ok).toBe(true);
    await until(() => !env.orch.busy, 'the question to end');
    const reply = env.orch.conversation!.messages.at(-1)!;
    expect(reply.result?.directions?.map((d) => d.title)).toEqual(DIRECTIONS.map((d) => d.title));
    return { parent, reply: reply.id, ids: reply.result!.directions!.map((d) => d.id) };
  }
  const lineageOf = async (env: Awaited<ReturnType<typeof setup>>, id: string) =>
    (await env.orch.readConversation(id)).conversation.lineage;
  const baseOf = (dir: string, id: string) =>
    (
      JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
        branches: Record<string, { base: string }>;
      }
    ).branches[id]?.base;

  it('branches one card into a variation named after it, and opens that branch again rather than making another', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    const original = hero(env.session.state).props.heading;
    env.adapters.push(takes(env.session.state, 'Quiet take', null));

    const made = await env.orch.branchDirections(parent, reply, [ids[0]]);
    expect(made).toMatchObject({ ok: true, branches: [{ directionId: ids[0], runId: expect.any(String) }] });
    expect(made.message).toBeUndefined();
    const child = made.branches![0].conversationId;
    // The author stays where they were; the branch is tried on a draft of its own.
    expect(env.orch.conversation?.id).toBe(parent);
    expect(env.statuses(made.branches![0].runId!).some((e) => e.status === 'preparing' && e.target === 'draft')).toBe(true);
    await until(() => !env.orch.busy, 'the variation to end');

    const branch = (await env.orch.readConversation(child)).conversation;
    expect(branch.title).toBe('Quiet Modernism');
    expect(branch.lineage).toMatchObject({ parentId: parent, throughMessageId: reply, directionId: ids[0] });
    // Forked through the reply with the cards, which it keeps, then sent the direction's brief as its own request.
    expect(branch.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(branch.messages[1].result?.directions?.map((d) => d.id)).toEqual(ids);
    expect(branch.messages[2].text).toMatch(/^Design direction “Quiet Modernism”/);
    expect(branch.messages[2].text).toContain('Paper (#f4f1ec), Ink (#1f2a33)');
    expect(branch.messages[2].text).toContain('Inter for headings and Source Serif 4 for body text');
    expect(branch.messages[2].context).toMatchObject({ mode: 'edit', scope: 'site', selection: null });
    expect(branch.messages[3].result?.status).toBe('completed');
    // Its take is its branch's alone: the site and the conversation it came from kept theirs.
    expect(await env.headingOf(child)).toBe('Quiet take');
    expect(hero(env.session.state).props.heading).toBe(original);
    expect(await env.headingOf(parent)).toBe(original);

    // Asked again, the card's branch is the one there is: nothing is made or sent.
    const left = env.adapters.length;
    const again = await env.orch.branchDirections(parent, reply, [ids[0]]);
    expect(again).toEqual({ ok: true, branches: [{ directionId: ids[0], conversationId: child, existing: true }] });
    expect(env.adapters.length).toBe(left);
    expect((await env.orch.loadConversations()).list.filter((c) => c.lineage?.directionId === ids[0])).toHaveLength(1);
  });

  it('opens existing directions but never sends a new design brief after the project enters Content mode', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    env.adapters.push(takes(env.session.state, 'Quiet take', null));
    const first = await env.orch.branchDirections(parent, reply, [ids[0]]);
    const child = first.branches![0].conversationId;
    await until(() => !env.orch.busy, 'the first variation to end');
    expect((await env.session.setEditingMode('content')).ok).toBe(true);
    const left = (await env.orch.loadConversations()).list.map((c) => c.id);
    const existing = { directionId: ids[0], conversationId: child, existing: true };
    expect(await env.orch.branchDirections(parent, reply, [ids[0]])).toEqual({ ok: true, branches: [existing] });
    expect(await env.orch.branchDirections(parent, reply, [ids[1]])).toEqual({
      ok: false,
      message: expect.stringContaining('Content mode')
    });
    expect(await env.orch.branchDirections(parent, reply, ids)).toEqual({
      ok: true,
      branches: [existing],
      message: expect.stringContaining('Content mode')
    });
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(left);
    expect(env.orch.busy).toBe(false);
  });

  it('compares all: the branches missing are made from one design, beside the one made before', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    env.adapters.push(takes(env.session.state, 'Quiet take', null));
    const first = (await env.orch.branchDirections(parent, reply, [ids[0]])).branches![0].conversationId;
    await until(() => !env.orch.busy, 'the first variation to end');

    const gates = [new Gate(), new Gate()];
    env.adapters.push(takes(env.session.state, 'Grid take', gates[0]), takes(env.session.state, 'Craft take', gates[1]));
    const all = await env.orch.branchDirections(parent, reply, ids);
    expect(all.ok).toBe(true);
    expect(all.branches!.map((b) => b.directionId)).toEqual(ids);
    expect(all.branches![0]).toEqual({ directionId: ids[0], conversationId: first, existing: true });
    const [, grid, craft] = all.branches!;
    expect(grid.runId && craft.runId).toBeTruthy();
    // Both go at once, beside the author: neither holds the site.
    await until(() => gates.every((g) => g.reached), 'both variations to reach their model');
    expect(env.orch.editing).toBe(false);
    // From one design, the reply's: the same base for both.
    expect(baseOf(env.dir, grid.conversationId)).toBeTruthy();
    expect(baseOf(env.dir, grid.conversationId)).toBe(baseOf(env.dir, craft.conversationId));
    for (const g of gates) g.release();
    await until(() => !env.orch.busy, 'both variations to end');
    expect(await env.headingOf(grid.conversationId)).toBe('Grid take');
    expect(await env.headingOf(craft.conversationId)).toBe('Craft take');
    expect((await lineageOf(env, craft.conversationId))?.directionId).toBe(ids[2]);
  });

  it('makes a card’s branch once when it is asked for twice at once', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    env.adapters.push(takes(env.session.state, 'Quiet take', null), takes(env.session.state, 'Should not run', null));
    const [a, b] = await Promise.all([
      env.orch.branchDirections(parent, reply, [ids[0]]),
      env.orch.branchDirections(parent, reply, [ids[0]])
    ]);
    await until(() => !env.orch.busy, 'the variation to end');
    expect(a.branches![0].runId).toBeTruthy();
    expect(b.branches).toEqual([{ directionId: ids[0], conversationId: a.branches![0].conversationId, existing: true }]);
    expect((await env.orch.loadConversations()).list.filter((c) => c.lineage?.directionId === ids[0])).toHaveLength(1);
    expect(env.adapters).toHaveLength(1);
  });

  it('a fork keeps the cards, and its cards branch from the fork, never finding its parent’s branches', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    env.adapters.push(takes(env.session.state, 'Parent’s take', null));
    const fromParent = (await env.orch.branchDirections(parent, reply, [ids[1]])).branches![0].conversationId;
    await until(() => !env.orch.busy, 'the variation to end');

    const fork = await env.orch.forkConversation(parent, { throughMessageId: reply });
    expect(fork.messages.at(-1)?.result?.directions?.map((d) => d.id)).toEqual(ids);
    await env.orch.openConversation(fork.id);
    env.adapters.push(takes(env.session.state, 'Fork’s take', null));
    const fromFork = await env.orch.branchDirections(fork.id, reply, [ids[1]]);
    await until(() => !env.orch.busy, 'the variation to end');
    expect(fromFork.branches![0]).toMatchObject({ directionId: ids[1], runId: expect.any(String) });
    expect(fromFork.branches![0].conversationId).not.toBe(fromParent);
    expect(await lineageOf(env, fromFork.branches![0].conversationId)).toMatchObject({ parentId: fork.id, directionId: ids[1] });
  });

  /** Sets the hero's heading on the site, as a change made by hand in the conversation holding it. */
  const setHeading = async (env: Awaited<ReturnType<typeof setup>>, heading: string) => {
    const home = env.session.state.site.homePageId;
    const done = await env.session.apply(
      {
        operations: [
          {
            type: 'instance.setProp',
            owner: { kind: 'page', id: home },
            nodeId: hero(env.session.state).id,
            prop: 'heading',
            value: heading
          }
        ]
      },
      { label: 'Heading' }
    );
    expect(done.ok).toBe(true);
  };
  /** A variation's model that changes nothing: its branch keeps the design it started from. */
  const keeps = () => new ScriptAdapter([done('Kept it as it is.')]);

  it('branches an earlier reply’s cards from the design that reply left, not the conversation’s design now', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    const original = hero(env.session.state).props.heading;
    // The conversation goes on: its design changes, and a later reply ends.
    await setHeading(env, 'Later');
    env.adapters.push(new ScriptAdapter([done('You’re welcome.')]));
    const { scope: _scope, ...asked } = env.ctx();
    expect((await env.orch.send('Thanks', { ...asked, mode: 'ask' }, parent)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the later question to end');

    env.adapters.push(keeps());
    const made = await env.orch.branchDirections(parent, reply, [ids[0]]);
    expect(made.branches![0].runId).toBeTruthy();
    await until(() => !env.orch.busy, 'the variation to end');
    expect(await env.headingOf(made.branches![0].conversationId)).toBe(original);
    expect(hero(env.session.state).props.heading).toBe('Later');
  });

  it('branches the rest of a reply’s cards from the design its first branch started from, whatever changed between', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    const original = hero(env.session.state).props.heading;
    env.adapters.push(keeps());
    const first = (await env.orch.branchDirections(parent, reply, [ids[0]])).branches![0].conversationId;
    await until(() => !env.orch.busy, 'the first variation to end');
    // Changed by hand before Compare all directions, with no reply since: the reply is still the latest.
    await setHeading(env, 'Edited meanwhile');

    env.adapters.push(keeps(), keeps());
    const all = await env.orch.branchDirections(parent, reply, ids);
    await until(() => !env.orch.busy, 'both variations to end');
    const [, grid, craft] = all.branches!;
    expect(baseOf(env.dir, grid.conversationId)).toBe(baseOf(env.dir, first));
    expect(baseOf(env.dir, craft.conversationId)).toBe(baseOf(env.dir, first));
    for (const b of all.branches!) expect(await env.headingOf(b.conversationId)).toBe(original);
    expect(hero(env.session.state).props.heading).toBe('Edited meanwhile');
  });

  it('makes each card’s branch once when Branch variation and Compare all directions overlap', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    env.adapters.push(keeps(), keeps(), keeps(), keeps());
    const [one, all] = await Promise.all([
      env.orch.branchDirections(parent, reply, [ids[0]]),
      env.orch.branchDirections(parent, reply, ids)
    ]);
    await until(() => !env.orch.busy, 'the variations to end');
    expect(all.branches![0]).toEqual({ directionId: ids[0], conversationId: one.branches![0].conversationId, existing: true });
    const listed = (await env.orch.loadConversations()).list.filter((c) => !!c.lineage?.directionId);
    expect(listed.map((c) => c.lineage!.directionId).sort()).toEqual([...ids].sort());
    // Three requests, one for each card: the fourth model was never asked.
    expect(env.adapters).toHaveLength(1);
  });

  it('sends its direction to a branch made but never sent it, rather than opening it as it is or making another', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    // Forked for the card, but its request never went (stopped, or turned away, as it was made).
    const unsent = await env.orch.forkConversation(
      parent,
      { throughMessageId: reply, title: DIRECTIONS[0].title },
      undefined,
      undefined,
      ids[0]
    );
    expect(unsent.lineage?.directionId).toBe(ids[0]);
    env.adapters.push(takes(env.session.state, 'Quiet take', null));
    const made = await env.orch.branchDirections(parent, reply, [ids[0]]);
    expect(made).toEqual({ ok: true, branches: [{ directionId: ids[0], conversationId: unsent.id, runId: expect.any(String) }] });
    await until(() => !env.orch.busy, 'the variation to end');
    const branch = (await env.orch.readConversation(unsent.id)).conversation;
    expect(branch.messages[2].text).toMatch(/^Design direction “Quiet Modernism”/);
    expect(await env.headingOf(unsent.id)).toBe('Quiet take');
    expect((await env.orch.loadConversations()).list.filter((c) => c.lineage?.directionId === ids[0])).toHaveLength(1);
  });

  it('never sends a direction into a branch the author has opened and asked in meanwhile', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    const unsent = await env.orch.forkConversation(
      parent,
      { throughMessageId: reply, title: DIRECTIONS[0].title },
      undefined,
      undefined,
      ids[0]
    );
    // Compare all directions waits for its design while the author opens that branch, asks in it, and comes back.
    const held = new Gate();
    const seeding = env.session.directionSeed.bind(env.session);
    env.session.directionSeed = async (...args) => {
      held.reached = true;
      await held.passed;
      return seeding(...args);
    };
    env.adapters.push(new ScriptAdapter([done('Here it is.')]), keeps(), keeps());
    const comparing = env.orch.branchDirections(parent, reply, ids);
    await until(() => held.reached, 'Compare to wait for its design');
    await env.orch.openConversation(unsent.id);
    const { scope: _scope, ...asked } = env.ctx();
    expect((await env.orch.send('What would the footer be?', { ...asked, mode: 'ask' }, unsent.id)).ok).toBe(true);
    await until(() => !env.orch.busy, 'the question in the branch to end');
    await env.orch.openConversation(parent);
    held.release();
    const all = await comparing;
    await until(() => !env.orch.busy, 'the variations to end');
    // That branch is the author's now: given back as it is, its brief never sent over what they asked.
    expect(all.branches![0]).toEqual({ directionId: ids[0], conversationId: unsent.id, existing: true });
    expect(all.branches!.slice(1).every((b) => !!b.runId)).toBe(true);
    const branch = (await env.orch.readConversation(unsent.id)).conversation;
    expect(branch.messages.map((m) => m.text)).not.toContainEqual(expect.stringMatching(/^Design direction/));
    expect(branch.messages.at(-2)?.text).toBe('What would the footer be?');
  });

  it('refuses a card it can’t read, a conversation not open, and new branches while a request runs in it', async () => {
    const env = await setup();
    const { parent, reply, ids } = await proposed(env);
    expect(await env.orch.branchDirections(parent, reply, ['dd_missing0'])).toEqual({
      ok: false,
      message: 'That reply no longer has those design directions.'
    });
    expect(await env.orch.branchDirections(parent, 'm_nope', [ids[0]])).toMatchObject({ ok: false });
    expect(await env.orch.branchDirections(parent, reply, [])).toMatchObject({ ok: false });
    // Three cards at most: a fourth asked for is refused before any is looked for.
    expect(await env.orch.branchDirections(parent, reply, [...ids, 'dd_another'])).toEqual({
      ok: false,
      message: 'Those design directions could not be read. Try again.'
    });
    // A request going in the conversation: its directions wait for it.
    const gate = new Gate();
    env.adapters.push(new ScriptAdapter([[gate, ...done('Thinking.')]]));
    const { scope: _scope, ...asked } = env.ctx();
    expect((await env.orch.send('And what about the footer?', { ...asked, mode: 'ask' }, parent)).ok).toBe(true);
    await until(() => gate.reached, 'the question to reach its model');
    expect(await env.orch.branchDirections(parent, reply, [ids[0]])).toEqual({
      ok: false,
      message: 'The AI is working on a request in this conversation. Try the direction once it finishes.'
    });
    gate.release();
    await until(() => !env.orch.busy, 'the question to end');
    // Another conversation open: these cards are not on screen.
    await env.orch.newConversation();
    expect(await env.orch.branchDirections(parent, reply, [ids[0]])).toEqual({
      ok: false,
      message: 'That conversation is no longer open, so no direction was tried.'
    });
    expect((await env.orch.loadConversations()).list.some((c) => !!c.lineage?.directionId)).toBe(false);
  });
});
