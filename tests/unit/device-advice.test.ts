/** Real editor and on-device wire, with CPU-only scripted generation and no network. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { studentModel, type LocalStudent } from '@shared/ai-students';
import { type ChatContext, type ChatQuestion } from '@shared/api';
import { ASTRA } from '@shared/frontier-endpoint';
import { readRecipient, readTurnModel } from '@shared/turn-model';
import { CONSULT_SYSTEM, askConsultant, consultItems, type FrontierLevel } from '@agent/frontier-consult';
import { deviceCapabilities, type DeviceInput } from '@agent/on-device';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { DeviceModels } from '../../src/main/on-device';
import { bindDeviceAdviser } from '../../src/main/device-advice';
import { stateToDocs } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const local = (target: LocalStudent) => ({ provider: 'local' as const, onDevice: target, model: studentModel(target) });
const design = 'Design a new landing page for our community theatre, with a hero, schedule and two contrasting sections.';
const question = 'Which responsive layout would keep the schedule readable on phones?';
const tokens = 'siteorigin/tokens.json';
const approved = 'Send to OpenAI';
const advice = 'Use a single schedule column at phone widths.';
const call = (name: string, args: object, id = name): ModelEvent => ({
  type: 'done',
  text: '',
  stopReason: 'tool_use',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const consult = (index = 0, files = [tokens]) =>
  call('consult_frontier', { question: index === 0 ? question : question + ' Option ' + index, files }, 'advice' + index);
const done = (text: string): ModelEvent => ({ type: 'done', text, stopReason: 'end', toolCalls: [] });

async function run(
  level?: FrontierLevel,
  opts: {
    target?: LocalStudent;
    text?: string;
    context?: Partial<ChatContext>;
    calls?: ModelEvent[];
    answer?: string;
    offline?: boolean;
    unavailable?: boolean;
    component?: 'compare' | 'skip' | 'ignore-placement' | 'tokens-only' | 'minimal' | 'followup';
    revoke?: 'approval' | 'open';
    failed?: boolean;
    reopen?: boolean;
  } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-device-advice-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const target = opts.target ?? 'local-2b';
  const device = new DeviceModels();
  const prompts: DeviceInput[] = [];
  const requests: CanonicalModelRequest[] = [];
  const confirmations: ChatQuestion[] = [];
  const reopened: boolean[] = [];
  const calls = [...(opts.calls ?? [call('read_project', {}), consult()])];
  if (opts.component) {
    const page = session.state.pages[session.state.site.homePageId];
    const first = page.nodes[page.rootIds[0]];
    if (first.kind !== 'instance') throw new Error('The business starter needs a placed design for this test.');
    const definitionId = first.definitionId;
    calls.length = 0;
    if (opts.component !== 'skip') calls.push(call('search_components', { query: 'hero' }));
    const definition = 'siteorigin/components/' + definitionId + '/component.json';
    calls.push(
      call('read_component', {
        definitionId,
        ...(opts.component === 'ignore-placement' ? {} : { placement: page.rootIds[0] }),
        structure: true
      }),
      consult(
        0,
        opts.component === 'tokens-only'
          ? [tokens]
          : opts.component === 'minimal'
            ? [definition]
            : [tokens, ...(opts.component === 'ignore-placement' ? [] : ['siteorigin/pages/' + page.id + '.json']), definition]
      )
    );
    if (opts.component === 'followup') calls.push(consult(1, []));
  }
  const unload = device.attach({
    target,
    windowTokens: 16_384,
    editorPrompt: 'brief',
    async *generate(input) {
      prompts.push(structuredClone(input));
      yield calls.shift() ?? done('No changes.');
    }
  });
  let allowed = !opts.unavailable;
  const adviser: AgentModelAdapter = {
    capabilities: () => deviceCapabilities(),
    async *streamTurn(req) {
      requests.push(structuredClone(req));
      if (opts.failed) yield { type: 'error', code: 'unknown', message: 'Adviser unavailable' };
      else yield done(advice);
    }
  };
  const open = vi.fn(async () => {
    if (opts.revoke === 'open') allowed = false;
    return { provider: 'openai' as const, model: ASTRA.model, adapter: adviser };
  });
  const deviceAdviser = vi.fn(async () => (allowed ? { open, available: async () => allowed } : null));
  const teacherOpener = vi.fn(async () => ({ error: 'Teacher access is separate.' }));
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => device.forChat(target, studentModel(target)),
    offline: () => !!opts.offline,
    consultant: teacherOpener,
    deviceAdviser,
    projectFiles: stateToDocs,
    emit(event) {
      if (event.kind !== 'message') return;
      const q = event.message?.questions?.at(-1);
      const id = q?.id;
      if (!q || !id || q.answered || confirmations.some((c) => c.id === id)) return;
      confirmations.push(q);
      if (opts.revoke === 'approval') allowed = false;
      const review = async () => {
        if (opts.reopen) {
          const current = orch.conversation!;
          const preview = q.detail;
          const views = [
            await orch.shownConversation(),
            (await orch.readConversation(current.id, { forDisplay: true })).conversation,
            await orch.openConversation(current.id),
            (await orch.loadConversations()).active
          ];
          for (const view of views) reopened.push(!!preview && view?.messages.at(-1)?.questions?.at(-1)?.detail === preview);
          reopened.push(current.messages.at(-1)?.questions?.at(-1)?.detail !== preview);
          const branch = await orch.readConversation(current.id);
          reopened.push(branch.conversation.messages.at(-1)?.questions?.at(-1)?.detail !== preview);
        }
        if (opts.answer === 'stop') await orch.stopRun(event.runId);
        else orch.answer(event.runId, id, opts.answer ?? approved);
      };
      queueMicrotask(() => void review());
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => {}
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...opts.context
  };
  const sent = await orch.send(opts.text ?? design, ctx, undefined, { ...local(target), ...(level && { deviceAdvice: level }) });
  expect(sent.ok).toBe(true);
  while (orch.busy) await new Promise((resolve) => setTimeout(resolve, 5));
  unload();
  const messages = orch.conversation!.messages;
  expect(teacherOpener).not.toHaveBeenCalled();
  return { requests, confirmations, reopened, prompts, open, deviceAdviser, messages, docs: stateToDocs(session.state) };
}

const offered = (prompt: DeviceInput) => prompt.tools.some((t) => t.function.name === 'consult_frontier');

describe('binding advice to installed weights and a saved key', () => {
  const target = 'local-2b';
  const adapter: AgentModelAdapter = {
    capabilities: () => deviceCapabilities(),
    async *streamTurn() {
      yield done('Unused.');
    }
  };
  const device = { ...local(target), adapter };
  const editor = { target, ownsChatAdapter: (candidate: AgentModelAdapter) => candidate === adapter } as const;

  it.each([true, false])('binds advice to the installed load with thinking %s, and expires it on reload', async (thinking) => {
    const loaded = new DeviceModels();
    const load = () =>
      loaded.attach({
        target,
        windowTokens: 24576,
        outputTokens: 1024,
        thinkingTokens: 512,
        canDescribeImages: true,
        async *generate() {
          yield done('Unused.');
        }
      });
    const detach = load();
    const request = vi.fn(async () => new Response(null, { status: 400 }));
    const deps = {
      editor: loaded,
      allowed: () => true,
      readKey: async () => ({ key: 'fixture-only', source: 'stored' as const }),
      fetch: request
    };
    const current = loaded.forChat(target, device.model, thinking);
    if ('error' in current) throw new Error(current.error);
    const grant = await bindDeviceAdviser(current, deps);
    expect(await grant?.available()).toBe(true);
    for (const other of [loaded.describer()!.adapter, { ...current.adapter }])
      expect(await bindDeviceAdviser({ ...current, adapter: other }, deps)).toBeNull();
    const signal = new AbortController().signal;
    const opened = await grant?.open(signal);
    if (!opened || 'error' in opened) throw new Error('Expected a bound advice transport');
    const detachNew = load();
    detach();
    expect(await grant?.available()).toBe(false);
    expect((await askConsultant(opened.adapter, opened.model, question, [], signal)).ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(await bindDeviceAdviser(current, deps)).toBeNull();
    detachNew();
  });

  it('does not offer a bundled model, environment override, unreadable key or offline session', async () => {
    const readKey = vi.fn(async () => ({ key: 'test', source: 'environment' as const }));
    const deps = { editor, readKey, allowed: () => true };
    expect(await bindDeviceAdviser({ ...device, adapter: { ...adapter } }, deps)).toBeNull();
    expect(await bindDeviceAdviser(device, { ...deps, allowed: () => false })).toBeNull();
    expect(readKey).not.toHaveBeenCalled();
    expect(await bindDeviceAdviser(device, deps)).toBeNull();
    readKey.mockRejectedValueOnce(new Error('Locked'));
    expect(await bindDeviceAdviser(device, deps)).toBeNull();
  });

  it.each(['key', 'network', 'model', 'none'])('rechecks at transport time after a change to %s', async (change) => {
    let available = true;
    let loaded = adapter;
    let key = 'fixture-only';
    const requests: unknown[] = [];
    const grant = await bindDeviceAdviser(device, {
      editor: { target, ownsChatAdapter: (candidate) => candidate === loaded },
      readKey: async () => ({ key, source: 'stored' }),
      allowed: () => available,
      fetch: async (url, init) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
      }
    });
    const signal = new AbortController().signal;
    const opened = await grant?.open(signal);
    if (!opened || 'error' in opened) throw new Error('An installed model with the saved fixture key should open.');
    if (change === 'network') available = false;
    if (change === 'key') key = 'changed';
    if (change === 'model') loaded = { ...adapter };
    expect((await askConsultant(opened.adapter, opened.model, question, [], signal)).ok).toBe(false);
    expect(requests).toHaveLength(change === 'none' ? 1 : 0);
    if (change === 'none')
      expect(requests[0]).toMatchObject({
        url: 'https://api.openai.com/v1/responses',
        body: {
          model: ASTRA.model,
          store: false,
          input: [
            { role: 'developer', content: CONSULT_SYSTEM },
            { role: 'user', content: question }
          ]
        }
      });
  });
});

describe('one-message design advice on an installed editor model', () => {
  it('admits a known level only on a direct device recipient and never reloads it from a turn', () => {
    const intended = { ...local('local-2b'), deviceAdvice: 'low' };
    const read = (value: unknown) => readRecipient(value, { allowOnDevice: true });
    expect(read(intended)).toEqual(intended);
    expect(read({ ...intended, deviceAdvice: true })).toBeNull();
    expect(read({ ...intended, routed: true })).toBeNull();
    expect(read({ ...intended, onDevice: undefined })).toBeNull();
    expect(readRecipient(intended)).toBeNull();
    expect(readTurnModel({ ...intended, id: intended.model })).not.toHaveProperty('deviceAdvice');
  });

  it.each(['local-0.8b', 'local-2b'] as const)('shows the exact outgoing payload and sends just it once at low on %s', async (target) => {
    const r = await run('low', { target, calls: [call('read_project', {}), consult(), consult(1)] });
    expect(offered(r.prompts[0])).toBe(true);
    expect(r.prompts[0].messages[0].content).toContain('consult_frontier');
    expect(r.prompts[0].messages[0].content).toContain('At most one question.');
    expect(r.confirmations).toHaveLength(1);
    const preview = r.confirmations[0];
    expect(preview).toMatchObject({ own: true, choices: ['Keep local', approved] });
    expect(preview.text).toMatch(/OpenAI.*saved.*key/i);
    const payload = consultItems(question, [{ path: tokens, text: r.docs.get(tokens)! }]);
    expect(preview.detail).toContain((payload[0] as { text: string }).text);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]).toMatchObject({ model: ASTRA.model, items: payload, system: CONSULT_SYSTEM, tools: [], once: true });
    expect(r.prompts.some((p) => p.messages.some((m) => m.role === 'tool' && m.content.includes(advice)))).toBe(true);
    expect(offered(r.prompts.at(-1)!)).toBe(false);
    expect(r.messages.at(-1)?.model?.onDevice).toBe(target);
    expect(r.messages.at(-1)?.questions?.[0].detail).not.toContain(r.docs.get(tokens)!);
    expect(JSON.stringify(r.messages)).not.toContain('deviceAdvice');
  });

  it('requires fresh approval each time and stops at three even if a fourth call is emitted', async () => {
    const r = await run('high', { calls: [call('read_project', {}), consult(), consult(1), consult(2), consult(3)] });
    expect(r.confirmations).toHaveLength(3);
    expect(r.requests).toHaveLength(3);
  });

  it('shows the exact review again after reopening but never stores its full files on the message', async () => {
    const r = await run('low', { reopen: true, answer: 'Keep local' });
    expect(r.reopened).toEqual([true, true, true, true, true, true]);
    expect(r.requests).toHaveLength(0);
    expect(r.messages.at(-1)?.questions?.at(-1)?.detail).not.toContain(r.docs.get(tokens)!);
  });

  it('never pays twice for the same design question', async () => {
    const r = await run('high', { calls: [call('read_project', {}), consult(), consult()] });
    expect(r.confirmations).toHaveLength(1);
    expect(r.requests).toHaveLength(1);
  });

  it('checks an actual comparison and prior placement read before sharing a component, its page and tokens', async () => {
    const text = 'Create a new reusable component for performances with a responsive ticket schedule.';
    const blocked = await run('low', { text, component: 'skip' });
    expect(blocked.confirmations).toHaveLength(0);
    const r = await run('low', { text, component: 'compare' });
    expect(r.requests).toHaveLength(1);
    const content = r.requests[0].items[0];
    expect(content.kind === 'user' && content.text).toMatch(/tokens\.json[\s\S]+pages\/.+\.json[\s\S]+components\/.+\/component\.json/);
  });

  it.each(['ignore-placement', 'tokens-only'] as const)(
    'keeps an incomplete initial component comparison local (%s)',
    async (component) => {
      const text = 'Create a new reusable component for performances with a responsive ticket schedule.';
      const result = await run('low', { text, component });
      expect(result.prompts.some(offered)).toBe(true);
      expect(result.confirmations).toHaveLength(0);
      expect(result.requests).toHaveLength(0);
      expect(result.open).not.toHaveBeenCalled();
      const receipt = result.prompts.at(-1)?.messages.at(-1)?.content;
      expect(receipt).toContain(component === 'ignore-placement' ? 'placement' : 'component.json');
    }
  );
  it('keeps pages optional and lets a follow-up ask a narrower question', async () => {
    const text = 'Create a new reusable component for performances with a responsive ticket schedule.';
    const minimal = await run('low', { text, component: 'minimal' });
    expect(minimal.requests).toHaveLength(1);
    const actual = minimal.requests[0].items[0];
    expect(actual.kind === 'user' && actual.text).toContain('component.json');
    expect(actual.kind === 'user' && actual.text).not.toContain('siteorigin/pages/');
    const follow = await run('high', { text, component: 'followup' });
    expect(follow.confirmations).toHaveLength(2);
    expect(follow.requests).toHaveLength(2);
  });

  it.each(['Keep local', 'yes', 'stop'])('sends nothing after %s, even if another call follows', async (answer) => {
    const r = await run('high', { answer, calls: [call('read_project', {}), consult(), consult(1)] });
    expect(r.confirmations).toHaveLength(1);
    expect(r.open).not.toHaveBeenCalled();
    expect(r.requests).toHaveLength(0);
  });

  it.each(['approval', 'open'] as const)('checks permission again after %s', async (revoke) => {
    const r = await run('low', { revoke });
    expect(r.confirmations).toHaveLength(1);
    expect(r.requests).toHaveLength(0);
  });

  it.each([
    ['low', 'Please add a reusable team block. Leave the existing banner exactly as it is.'],
    ['low', 'Sur la page Contact, pourriez-vous créer un bloc réutilisable « Horaires » ?'],
    ['low', "I'd like a page called “More space for artists” with prices and a photo essay."],
    ['high', 'Quiero una página nueva llamada “Contacto” para los clientes internacionales.'],
    ['high', 'Please redesign the “Make space for music” section so the dates stand out.']
  ] as const)('recognizes an open %s design decision and still requires permission (%s)', async (level, text) => {
    const component = text.includes('reusable') || text.includes('réutilisable');
    const r = await run(level, { text, ...(component ? { component: 'compare' as const } : {}), answer: 'Keep local' });
    expect(offered(r.prompts[0])).toBe(true);
    expect(r.confirmations).toHaveLength(1);
    expect(r.requests).toHaveLength(0);
  });

  it.each([
    ['low', 'Please redesign the “Make space for music” section.'],
    ['high', 'Add the tickets page to the menu.'],
    ['high', 'I want a link to the tickets page.'],
    ['high', "I'd like the Home page to use another address."],
    ['high', 'Quiero mover la página de inicio.'],
    ['high', 'Quiero sacar el equipo a una página propia.'],
    ['high', 'Change the heading to “Design a new page for us”.'],
    ['high', 'Create a reusable banner identical to the current one.'],
    ['high', 'Añade un enlace a la página de servicios.'],
    ['high', 'Ajoutez un bouton sur la page Contact.']
  ] as const)('keeps %s advice out of routine or quoted tasks (%s)', async (level, text) => {
    const r = await run(level, { text, calls: [] });
    expect(r.prompts.some(offered)).toBe(false);
    expect(r.deviceAdviser).not.toHaveBeenCalled();
  });

  it('does not retry or hand the edit off when the adviser fails', async () => {
    const r = await run('high', { failed: true, calls: [call('read_project', {}), consult(), consult(1)] });
    expect(r.requests).toHaveLength(1);
    expect(r.confirmations).toHaveLength(1);
    expect(r.messages.at(-1)?.model?.onDevice).toBe('local-2b');
  });

  it('leaves off, offline, Ask, routine work and missing-key requests entirely local', async () => {
    for (const r of [
      await run(),
      await run('high', { offline: true }),
      await run('high', { context: { mode: 'ask' } }),
      await run('high', { text: 'Change the title of the home page to The Playhouse.' }),
      await run('high', { text: 'Make the title bigger on the home page.' }),
      await run('high', { text: 'Design the landing page exactly like the first example.' }),
      await run('high', { unavailable: true })
    ]) {
      expect(r.prompts.length).toBeGreaterThan(0);
      expect(r.prompts.some(offered)).toBe(false);
      expect(r.prompts[0].messages[0].content).not.toContain('consult_frontier');
      expect(r.confirmations).toHaveLength(0);
      expect(r.requests).toHaveLength(0);
    }
  });

  it('requires prior design evidence and refuses site settings even on a whole-site request', async () => {
    const r = await run('high', { calls: [consult(), call('read_project', {}), consult(1, ['siteorigin/site.json'])] });
    expect(offered(r.prompts[0])).toBe(true);
    expect(r.confirmations).toHaveLength(0);
    expect(r.requests).toHaveLength(0);
  });
});
