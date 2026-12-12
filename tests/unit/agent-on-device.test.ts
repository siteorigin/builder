import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { DeviceModels } from '../../src/main/on-device';
import { deviceCapabilities, type DeviceInput, type LoadedStudent } from '@agent/on-device';
import { Orchestrator } from '@agent/orchestrator';
import { offeredTiers } from '@agent/routing';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import type { AiEvent, ChatContext } from '@shared/api';
import { studentModel, type LocalStudent } from '@shared/ai-students';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { InstanceNode } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { createBundledModel } from '../../src/main/bundled-model';
import { createPersonalizer } from '../../src/main/personalize';
import { resolveStartupModel, type StartupModelDeps } from '../../src/main/startup-chat-model';

const target = 'local-2b';
const model = studentModel(target);
const reply = { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] } as const;
const request: CanonicalModelRequest = {
  model,
  system: 'Builder',
  items: [{ kind: 'user', text: 'Hello' }],
  tools: [],
  maxOutputTokens: 35_000
};
const loaded = (generate: LoadedStudent['generate']): LoadedStudent => ({ target, windowTokens: 16_384, generate });
function open(device: DeviceModels) {
  const opened = device.forChat(target, model);
  if ('error' in opened) throw new Error(opened.error);
  return opened.adapter;
}
async function run(adapter: AgentModelAdapter, req = request, signal = new AbortController().signal) {
  const events: ModelEvent[] = [];
  for await (const event of adapter.streamTurn(req, signal)) events.push(event);
  return events;
}

describe('Builder’s own model loader', () => {
  it('feeds parsed argument objects to the native template without coercing their contents', async () => {
    const device = new DeviceModels();
    const bodies: DeviceInput[] = [];
    device.attach(
      loaded(async function* (body) {
        bodies.push(body);
        yield { ...reply, toolCalls: [] };
      })
    );
    const args = { operations: [{ text: '00123', visible: false, order: 1 }], source: '{"raw":true}' };
    const call = { name: 'apply_operations', id: 'change', arguments: JSON.stringify(args) };
    const chat: CanonicalModelRequest = {
      ...request,
      items: [
        ...request.items,
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', name: call.name, callId: call.id, content: '{"ok":true}', isError: false }
      ]
    };
    expect(await run(open(device), chat)).toEqual([reply]);
    expect(bodies[0].messages.slice(-2)).toEqual([
      { role: 'assistant', content: '', tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: args } }] },
      { role: 'tool', name: call.name, tool_call_id: call.id, content: '{"ok":true}' }
    ]);
    call.arguments = '[]';
    expect(await run(open(device), chat)).toMatchObject([{ type: 'error', malformed: true }]);
    expect(bodies).toHaveLength(1);
  });

  it('never exposes part of a malformed or cut-off batch to the editor', async () => {
    const device = new DeviceModels();
    const call = { name: 'set_selected_text', id: 'edit', arguments: '{"text":"Hello"}' };
    const incomplete = { ...call, id: 'second', arguments: '{"text":' };
    let output: ModelEvent = { ...reply, stopReason: 'tool_use', toolCalls: [] };
    device.attach(
      loaded(async function* () {
        yield output;
      })
    );
    const adapter = open(device);
    for (const calls of [
      [],
      [call, incomplete],
      [call, call],
      [{ ...call, id: ' ' }],
      [{ ...call, name: '' }],
      [{ ...call, arguments: 'null' }]
    ]) {
      output = { ...reply, stopReason: 'tool_use', toolCalls: calls };
      expect(await run(adapter)).toMatchObject([{ type: 'error', code: 'invalid_request', malformed: true }]);
    }
    output = { ...reply, stopReason: 'max_tokens', toolCalls: [call, incomplete] };
    expect(await run(adapter)).toEqual([{ ...reply, stopReason: 'max_tokens', toolCalls: [] }]);
  });

  it('uses the loaded generation in Welcome and Personalize and never contacts a compatible server', async () => {
    const device = new DeviceModels();
    const bundled = createBundledModel();
    bundled.attach(device);
    const heard: string[] = [];
    bundled.subscribe((status) => heard.push(status.state));
    const deps: StartupModelDeps = {
      bundled,
      routes: async () =>
        offeredTiers({ on: true, local: device.target, offline: true, frontier: { provider: null, key: false, model: null } }),
      routing: async () => 'automatic',
      defaultRecipient: vi.fn(),
      offline: () => true,
      open: vi.fn(),
      localServer: vi.fn()
    };
    const signal = new AbortController().signal;
    expect(await resolveStartupModel('bundled', deps, signal)).toHaveProperty('error');
    const draft = { eyebrow: 'Daily roast', heading: 'Fresh coffee', lead: 'We roast coffee for cafés.', primaryLabel: 'Order beans' };
    const bodies: DeviceInput[] = [];
    const release = device.attach(
      loaded(async function* generate(body) {
        bodies.push(body);
        yield { ...reply, toolCalls: [], text: JSON.stringify(draft) };
      })
    );
    const gen = bundled.generation();
    for (const choice of [undefined, 'bundled', 'automatic'] as const) {
      expect(await resolveStartupModel(choice, deps, signal)).toMatchObject({
        generation: gen,
        model: { source: 'bundled', id: model, label: 'Qwen3.5 2B', vision: false, leavesComputer: false }
      });
    }
    const p = createPersonalizer({ model: bundled, aiOn: () => true });
    const session = { state: createStarterState('business', 'Coffee', false), revision: 3, readOnly: null };
    const req = { requestId: 'r1', opening: 'w', revision: 3, doing: 'We roast coffee for cafés', next: 'Order beans' };
    expect(await p.draft(session, req, () => true)).toMatchObject({ ok: true, draft, revision: 3 });
    expect(bodies[0].tools).toEqual([]);
    release();
    expect(bundled.generation()).toBeGreaterThan(gen);
    expect(await p.draft(session, req, () => true)).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(await resolveStartupModel('automatic', deps, signal)).toHaveProperty('error');
    expect(heard).toEqual(['ready', 'unavailable']);
    expect(bodies).toHaveLength(1);
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.localServer).not.toHaveBeenCalled();
  });

  it('offers the loaded weights only, respects their window and sends native messages', async () => {
    const device = new DeviceModels();
    expect(device.target).toBeNull();
    expect(device.forChat(target, model)).toHaveProperty('error');
    expect(() => deviceCapabilities(0)).toThrow();
    expect(deviceCapabilities(1_000_000)).toMatchObject({ maxOutputTokens: 32_768, contextWindowTokens: 262_144 });
    const bodies: DeviceInput[] = [];
    const release = device.attach(
      loaded(async function* generate(body) {
        bodies.push(body);
        yield { ...reply, toolCalls: [] };
      })
    );
    expect(device.target).toBe(target);
    expect(device.forChat('local-0.8b', model)).toHaveProperty('error');
    expect(device.forChat(target, null)).toHaveProperty('error');
    const adapter = open(device);
    expect(adapter.capabilities()).toMatchObject({
      contextWindowTokens: 16_384,
      toolCalling: 'native',
      prompt: 'minimal',
      toolSelection: 'compact'
    });
    expect(await run(adapter)).toEqual([reply]);
    expect(bodies).toEqual([
      {
        messages: [
          { role: 'system', content: 'Builder' },
          { role: 'user', content: 'Hello' }
        ],
        tools: [],
        maxOutputTokens: 16_384
      }
    ]);
    expect(await run(adapter, { ...request, maxOutputTokens: 100 })).toEqual([reply]);
    expect(bodies[1].maxOutputTokens).toBe(100);
    expect(await run(adapter, { ...request, model: 'another' })).toMatchObject([{ type: 'error', code: 'unreachable' }]);
    expect(
      await run(adapter, { ...request, items: [{ kind: 'user', text: 'Look', images: [{ mediaType: 'image/png', data: 'test' }] }] })
    ).toMatchObject([{ type: 'error', noVision: true }]);
    release();
    expect(device.target).toBeNull();
    expect(await run(adapter)).toMatchObject([{ type: 'error', code: 'unreachable' }]);
    expect(bodies).toHaveLength(2);
  });

  it('counts the templated input and tools before allocating the reply on a small device', async () => {
    const device = new DeviceModels();
    const outputs: number[] = [];
    const count = vi.fn().mockResolvedValueOnce(2_128).mockResolvedValueOnce(4_096).mockResolvedValueOnce(15_900).mockResolvedValue(-1);
    device.attach({
      target,
      windowTokens: 16_384,
      countInputTokens: count,
      async *generate(input) {
        outputs.push(input.maxOutputTokens);
        yield { ...reply, toolCalls: [] };
      }
    });
    const adapter = open(device);
    const tool = { name: 'read_page', description: 'Read a page.', parameters: { type: 'object' } };
    const chat = { ...request, tools: [tool] };
    expect(await run(adapter, chat)).toEqual([reply]);
    expect(count.mock.calls[0][0]).toEqual({
      messages: [
        { role: 'system', content: 'Builder' },
        { role: 'user', content: 'Hello' }
      ],
      tools: [{ type: 'function', function: tool }]
    });
    expect(await run(adapter, { ...chat, maxOutputTokens: 500 })).toEqual([reply]);
    expect(await run(adapter, chat)).toMatchObject([
      { type: 'error', code: 'invalid_request', context: { windowTokens: 16_384, promptTokens: 15_900 } }
    ]);
    expect(await run(adapter, chat)).toMatchObject([{ type: 'error', message: expect.stringMatching(/token count/) }]);
    expect(outputs).toEqual([14_256, 500]);
  });

  it('never starts inference on weights released while counting the prompt', async () => {
    const device = new DeviceModels();
    let counting: AbortSignal | undefined;
    const generate = vi.fn(async function* () {
      yield { ...reply, toolCalls: [] };
    });
    const release = device.attach({
      target,
      windowTokens: 16_384,
      async countInputTokens(_, signal) {
        counting = signal;
        release();
        return 120;
      },
      generate
    });
    expect(await run(open(device))).toMatchObject([{ type: 'error', code: 'unreachable' }]);
    expect(counting?.aborted).toBe(true);
    expect(generate).not.toHaveBeenCalled();
  });

  it('cancels old generations on replacement, including reloading the same weights', async () => {
    const device = new DeviceModels();
    let oldSignal: AbortSignal | undefined;
    const release = device.attach(
      loaded(async function* generate(_, signal) {
        oldSignal = signal;
        yield { type: 'text', delta: 'old' };
        yield { ...reply, toolCalls: [] };
      })
    );
    const old = open(device).streamTurn(request, new AbortController().signal)[Symbol.asyncIterator]();
    expect((await old.next()).value).toEqual({ type: 'text', delta: 'old' });
    const current = device.attach(
      loaded(async function* generate() {
        yield { ...reply, toolCalls: [] };
      })
    );
    release();
    expect(oldSignal?.aborted).toBe(true);
    expect((await old.next()).value).toMatchObject({ type: 'error', code: 'unreachable' });
    expect(await run(open(device))).toEqual([reply]);
    current();
    expect(device.target).toBeNull();
  });

  it('stops for the author and reports a failed or incomplete generation', async () => {
    const device = new DeviceModels();
    const controller = new AbortController();
    const generated = vi.fn();
    device.attach(
      loaded(async function* generate(_, signal) {
        generated();
        controller.abort();
        if (signal.aborted) yield { ...reply, toolCalls: [] };
      })
    );
    expect(await run(open(device), request, controller.signal)).toEqual([]);
    expect(await run(open(device), request, controller.signal)).toEqual([]);
    expect(generated).toHaveBeenCalledTimes(1);
    device.attach(
      loaded(async function* generate() {
        yield { type: 'text', delta: 'before error' };
        throw new Error('Inference failed');
      })
    );
    expect((await run(open(device))).at(-1)).toMatchObject({ type: 'error', message: 'Inference failed' });
    device.attach(
      loaded(async function* generate() {
        yield { type: 'text', delta: 'unfinished' };
      })
    );
    expect((await run(open(device))).at(-1)).toMatchObject({ type: 'error' });
  });

  const students = ['local-0.8b', 'local-2b'] as const;
  const failures = students.flatMap((student) => [
    { student, reason: 'unavailable' },
    { student, reason: 'context' }
  ]);
  it.each(failures)(
    'keeps a failed pinned $student turn off every other provider, even when online ($reason)',
    async ({ student, reason }) => {
      const dir = mkdtempSync(join(tmpdir(), 'so-pin-'));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
      const device = new DeviceModels();
      const pinned = { provider: 'local', model: studentModel(student), onDevice: student };
      const before = structuredClone(session.state);
      device.attach({
        target: student,
        windowTokens: 16_384,
        ...(reason === 'context' ? { countInputTokens: () => 16_380 } : {}),
        async *generate() {
          yield { type: 'error', code: 'unreachable', message: 'Generation unavailable' };
        }
      });
      const events: AiEvent[] = [];
      const routes = vi.fn(async () =>
        offeredTiers({ on: true, local: student, frontier: { provider: 'openai', model: null, key: true } })
      );
      const adapter = vi.fn(async () => device.forChat(student, pinned.model));
      let done!: () => void;
      const idle = new Promise<void>((resolve) => {
        done = resolve;
      });
      const orch = new Orchestrator({
        session: () => session,
        routes,
        adapter,
        emit: (event) => events.push(event),
        compileAll: async () => [],
        onBusyChange: (busy) => {
          if (!busy) done();
        }
      });
      const sent = await orch.send(
        'Create a new page.',
        {
          pageId: session.state.site.homePageId,
          pageTitle: 'Home',
          viewport: 1280,
          scope: 'site',
          selectionLabel: null,
          selection: null
        },
        undefined,
        pinned
      );
      expect(sent.ok).toBe(true);
      await idle;
      expect(routes).not.toHaveBeenCalled();
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(adapter).toHaveBeenCalledWith(expect.anything(), pinned);
      const last = events.findLast((e) => e.kind === 'message' && e.message?.result);
      expect(last).toMatchObject({ message: { result: { status: 'failed' }, model: { onDevice: student, id: pinned.model } } });
      if (reason === 'context') {
        const result = last?.kind === 'message' ? last.message?.result : undefined;
        expect(result?.summary).toContain('choose a model with more room from the chat menu');
        expect(result?.repair).toBeUndefined();
      }
      expect(session.state).toEqual(before);
    }
  );

  async function offlineEditor(student: LocalStudent, online = false) {
    const dir = mkdtempSync(join(tmpdir(), 'so-device-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const id = session.state.site.homePageId;
    const device = new DeviceModels();
    const bodies: DeviceInput[] = [];
    const send = async (
      text: string,
      context: Partial<ChatContext>,
      calls: Array<{ id: string; name: string; args: object }>,
      status: 'completed' | 'no-changes' = 'completed'
    ) => {
      device.attach({
        target: student,
        windowTokens: student === 'local-0.8b' ? 12_288 : 16_384,
        async *generate(body) {
          const action = calls[bodies.length];
          bodies.push(body);
          if (action)
            yield {
              type: 'done',
              stopReason: 'tool_use',
              text: '',
              toolCalls: [{ id: action.id, name: action.name, arguments: JSON.stringify(action.args) }]
            };
          else yield { ...reply, toolCalls: [] };
        }
      });
      const events: AiEvent[] = [];
      let done!: () => void;
      const idle = new Promise<void>((resolve) => {
        done = resolve;
      });
      const describer = vi.fn();
      const orch = new Orchestrator({
        session: () => session,
        routes: async () =>
          offeredTiers({ on: true, local: device.target, offline: !online, frontier: { provider: 'openai', model: null, key: true } }),
        offline: () => !online,
        adapter: async (_signal, want) => {
          if (!want?.onDevice) throw new Error('Unexpected provider');
          return device.forChat(want.onDevice, want.model);
        },
        describer,
        emit: (event) => events.push(event),
        compileAll: async () => [],
        inspectLayout: async () => ({ issues: [] }),
        onBusyChange: (busy) => {
          if (!busy) done();
        }
      });
      const sent = await orch.send(
        text,
        { pageId: id, pageTitle: 'Home', viewport: 1280, scope: 'site', selectionLabel: null, selection: null, ...context },
        undefined,
        { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id, routed: true }
      );
      expect(sent.ok, JSON.stringify(sent)).toBe(true);
      await idle;
      const turn = events.findLast((event) => event.kind === 'message' && event.message?.result);
      expect(turn).toMatchObject({
        message: { result: { status }, model: { provider: 'local', id: studentModel(student), tier: 'local' } }
      });
      expect(describer).not.toHaveBeenCalled();
      return { bodies, undo: () => orch.undoTurn(sent.runId!) };
    };
    return { session, id, send };
  }

  it.each(students)('routes an offline selection edit through %s and undoes it as one step', async (student) => {
    const { session, id, send } = await offlineEditor(student);
    const hero = () =>
      Object.values(session.state.pages[id].nodes).find(
        (n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string'
      )!;
    const original = hero().props.heading;
    const title = 'Rooms with character';
    const { bodies, undo } = await send(
      'Set the heading to “Rooms with character”.',
      { scope: 'selection', selectionLabel: 'Hero', selection: { owner: { kind: 'page', id }, nodeId: hero().id, instancePath: [] } },
      [{ id: 'text', name: 'set_selected_text', args: { field: 'heading', text: title } }]
    );
    expect(bodies).toHaveLength(2);
    const names = bodies[0].tools.map((t) => t.function.name);
    expect(names).toContain('set_selected_text');
    expect(names).not.toContain('apply_operations');
    expect(bodies[1].messages.at(-1)).toMatchObject({ role: 'tool', name: 'set_selected_text', tool_call_id: 'text' });
    expect(hero().props.heading).toBe(title);
    expect((await undo()).ok).toBe(true);
    expect(hero().props.heading).toBe(original);
  });

  it.each(students)('adds a page and a menu link offline through %s within its device allocation', async (student) => {
    const { session, send } = await offlineEditor(student);
    const before = structuredClone(session.state);
    const { bodies, undo } = await send('Add Services and link it from the header.', { scope: 'site' }, [
      { id: 'more', name: 'request_tools', args: { groups: ['page_options'] } },
      {
        id: 'page',
        name: 'upsert_page_with_sections',
        args: {
          slug: 'services',
          title: 'Services',
          addToHeaderNav: true,
          sections: [
            { componentId: 'intro.page', props: { heading: 'What we do', lead: 'Space planning and interior design.' } },
            { componentId: 'cta.banner', props: { heading: 'Ready to talk?', primaryLabel: 'Call us', primaryLink: '/contact/' } }
          ]
        }
      }
    ]);
    expect(bodies).toHaveLength(3);
    const pageTool = (body: DeviceInput) => body.tools.find((t) => t.function.name === 'upsert_page_with_sections')!.function.parameters;
    expect(pageTool(bodies[0])).not.toHaveProperty('properties.addToHeaderNav');
    expect(pageTool(bodies[1])).toHaveProperty('properties.addToHeaderNav');
    expect(bodies[1].messages.at(-1)).toMatchObject({ role: 'tool', name: 'request_tools', tool_call_id: 'more' });
    expect(bodies[2].messages.at(-1)).toMatchObject({ role: 'tool', name: 'upsert_page_with_sections', tool_call_id: 'page' });
    const page = Object.values(session.state.pages).find((p) => p.route === '/services/');
    expect(page?.rootIds).toHaveLength(2);
    expect(JSON.stringify(session.state.site.shell.header)).toContain(page!.id);
    expect((await undo()).ok).toBe(true);
    expect(session.state).toEqual(before);
  });

  it.each(students)(
    'takes a question and one page’s edit through %s first while the larger tiers are online too (#5501)',
    async (student) => {
      // The adapter opens only the student: a request routed anywhere else would fail to open.
      const question = await offlineEditor(student, true);
      const asked = await question.send('What does the home page say?', { mode: 'ask', scope: undefined }, [], 'no-changes');
      expect(asked.bodies).toHaveLength(1);
      const page = await offlineEditor(student, true);
      const edited = await page.send('Tidy up this page.', { scope: 'page', pageId: page.id }, [], 'no-changes');
      expect(edited.bodies).toHaveLength(1);
    }
  );
});
