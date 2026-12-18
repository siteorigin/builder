/**
 * The real orchestrator, session and tools driven by the local adapter over HTTP. Proves the constrained-JSON
 * path gets the same scope checks, validation, rollback and undo as any other provider.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ProviderId } from '@shared/api';
import type { ElementRef, InstanceNode } from '@shared/types';
import { createStarterState, type StarterId } from '@catalogue/starters';
import { LIMITS, Orchestrator } from '@agent/orchestrator';
import { LocalAdapter, openLocalAdapter, type LocalAdapterOptions, type LocalEndpoint } from '@agent/local';
import { DEFAULT_LOCAL_PROFILE, type LocalModelProfile } from '@agent/models';
import { findForbiddenShapes } from '@agent/strict-schema';
import Ajv2020 from 'ajv/dist/2020.js';
import { FOCUSED_WINDOW_TOKENS, toolsForRun } from '@agent/tools';
import { contextVerdict, estimateRequestTokens, estimateTokens } from '@agent/budget';
import { pageGlance, pageGlanceChars } from '@agent/context';
import { applyOperations } from '@pipeline/apply';
import { COMPONENT_BLUEPRINTS } from '@agent/examples';
import { UPSERT_BRIEF } from '@agent/macros';
import type { CanonicalItem, ToolDefinition } from '@agent/types';
import type { ChatRecord, ChatRecorder } from '@agent/learning';
import { withoutDescriptions } from '@agent/wire-schema';
import { ProjectSession } from '../../src/main/project/session';
import { READ_HELP, SEARCH_HELP, type HelpLibrary } from '@agent/help-tools';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_BUNDLE } from './helpers/help-bundle';
import { registerSecondTheme } from './second-theme';
import { withManaged } from './fixtures/component-contract-designs';
import { addEntryList } from './fixtures/entry-list-design';
import {
  closedPort,
  envelopeReply,
  MockOpenAIServer,
  renderStrictTemplate,
  sseChunk,
  textReply,
  toolCallReply
} from './mock-openai-server';

// Only Foundation ships, so the brand tool's theme switch (and the room its grammar needs) is measured against a second theme.
await registerSecondTheme();

let server: MockOpenAIServer;
const dirs: string[] = [];
const removing: Array<Promise<unknown>> = [];
beforeEach(async () => {
  server = await new MockOpenAIServer().start();
});
afterEach(async () => {
  await server.stop();
  // Removed off the main thread, while the next test runs: a project's generated site is many files.
  for (const d of dirs.splice(0)) removing.push(rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined));
});
afterAll(() => Promise.all(removing.splice(0)));

/** Resolves once `orch` says it has no request left (onBusyChange), or at once when it has none now. */
function idleWaiter() {
  const waiting: Array<() => void> = [];
  return {
    onBusyChange: (busy: boolean) => {
      if (!busy) waiting.splice(0).forEach((done) => done());
    },
    idle: (orch: Orchestrator) => (orch.busy ? new Promise<void>((done) => waiting.push(done)) : Promise.resolve())
  };
}

/** `managed`: sections of the starter that are the managed designs of their contracts (fixtures/component-contract-designs). */
async function setup(
  endpoint: Partial<LocalEndpoint> = {},
  opts: LocalAdapterOptions = {},
  codeEnabled = true,
  provider: ProviderId = 'local',
  starter: StarterId = 'business',
  discover = false,
  managed: string[] = [],
  help?: ConstructorParameters<typeof Orchestrator>[0]['help'],
  learning?: ChatRecorder
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-local-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, withManaged(createStarterState(starter, 'Test', false), ...managed));
  const adapter = new LocalAdapter({ baseURL: server.baseURL, model: 'test-model', ...endpoint }, opts);
  const events: AiEvent[] = [];
  const waiter = idleWaiter();
  const orch = new Orchestrator({
    session: () => session,
    // `discover`: the app's own factory, which reads the server's model and loaded size before the run.
    adapter: async (signal) => {
      if (!discover) return { adapter, model: 'test-model', provider };
      const opened = await openLocalAdapter({ baseURL: server.baseURL, model: '', ...endpoint }, { signal });
      return 'error' in opened ? opened : { ...opened, provider: 'local' };
    },
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: waiter.onBusyChange,
    codeEnabled: async () => codeEnabled,
    ...(help ? { help } : {}),
    ...(learning ? { learning: () => learning } : {})
  });
  const header = session.state.site.shell.header.rootIds[0];
  const run = async (
    text: string,
    selection: ElementRef | null = null,
    selectionLabel: string | null = null,
    mode?: ChatContext['mode'],
    component?: { id: string; name: string },
    scope?: ChatContext['scope']
  ) => {
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection,
      selectionLabel,
      viewport: 1280,
      ...(mode ? { mode } : {}),
      ...(component ? { component } : {}),
      ...(scope ? { scope } : {})
    };
    const r = await orch.send(text, ctx);
    expect(r.ok).toBe(true);
    await waiter.idle(orch);
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    return { runId: r.runId!, result: msg?.result };
  };
  return { session, run, header, events, orch, idle: () => waiter.idle(orch) };
}

const setHeaderName = (header: string, name: string, revision = 0) => ({
  expectedRevision: revision,
  operations: [{ type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header, prop: 'siteName', value: name }]
});
const rename = (siteName: string) => ({ siteName });
/** A small site run's brand tool comes once it asks for it (#5496): the step before a rename. */
const brandGroup = () => envelopeReply('request_tools', { groups: ['brand'] }, 'Getting the brand tool');
const brandGroupCall = () => toolCallReply('request_tools', { groups: ['brand'] }, { id: 'call_brand' });
const headerName = (session: ProjectSession, header: string) =>
  (session.state.site.shell.header.nodes[header] as { props: Record<string, unknown> }).props.siteName;
const toolResults = () =>
  server.requests
    .filter((r) => r.method === 'POST')
    .flatMap((r) => r.body.messages as Array<{ role: string; content: string }>)
    .filter((m) => m.role === 'user');

/** llama.cpp's refusal of a prompt longer than the context it loaded. */
const llamaOverflow = (prompt: number, ctx: number) => ({
  status: 400,
  body: JSON.stringify({
    error: {
      code: 400,
      message: `request (${prompt} tokens) exceeds the available context size (${ctx} tokens), try increasing it`,
      type: 'exceed_context_size_error',
      n_prompt_tokens: prompt,
      n_ctx: ctx
    }
  })
});

describe('orchestrator with constrained JSON', () => {
  it('shows how to finish immediately after a successful selection edit, never after an error', async () => {
    const { session, run } = await setup();
    const home = session.state.pages[session.state.site.homePageId];
    server.script(
      envelopeReply('update_selected_props', { props: { unknown: 'No' } }),
      envelopeReply('update_selected_props', { props: { heading: 'Rooms with character' } }),
      envelopeReply('finish', { message: 'Updated the heading.' })
    );
    const { result } = await run('Change the heading.', {
      owner: { kind: 'page', id: home.id },
      instancePath: [],
      nodeId: home.rootIds[0]
    });
    expect(result?.status).toBe('completed');
    const inputs = toolResults().map((m) => m.content);
    expect(inputs.find((s) => s.startsWith('Error from update_selected_props'))).not.toContain('"tool":"finish"');
    expect(inputs.at(-1)).toContain('"action":{"tool":"finish","args":{"message":"<summary>"}}');
  });

  it('runs read, edit and finish as one undoable step', async () => {
    const { session, run, header } = await setup();
    const before = headerName(session, header);
    server.script(
      envelopeReply('read_project', {}, 'Reading the project'),
      brandGroup(),
      envelopeReply('update_site_brand', rename('Harbor Coffee'), 'Renaming the site'),
      envelopeReply('finish', { message: 'Renamed the site to Harbor Coffee.' })
    );
    const { runId, result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({ status: 'completed', summary: 'Renamed the site to Harbor Coffee.', canUndo: true });
    expect(headerName(session, header)).toBe('Harbor Coffee');
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(headerName(session, header)).toBe(before);
  });

  it('applies a structured value sent in the encoded form', async () => {
    // The assistant edits a design drawn from data everywhere, so the grid is the managed design of its contract.
    const { session, events, orch, idle } = await setup({}, {}, true, 'local', 'business', false, ['features.grid']);
    // A component edited everywhere gets the general edit tool on a small model once the author lets it change more.
    const home = session.state.pages[session.state.site.homePageId];
    const grid = home.rootIds
      .map((id) => home.nodes[id] as unknown as { id: string; definitionId: string })
      .find((n) => session.state.components[n.definitionId]?.componentId === 'features.grid')!;
    const made = await session.apply(
      { operations: [{ type: 'component.makeUnique', owner: { kind: 'page', id: home.id }, nodeId: grid.id, name: 'Studio cards' }] },
      { label: 'Make unique', source: 'user' }
    );
    expect(made.ok).toBe(true);
    const id = (made.results![0] as { definitionId: string }).definitionId;
    const items = [{ id: 'i_one', icon: 'leaf', title: 'Services', description: 'What we do.' }];
    const args = {
      expectedRevision: session.revision,
      operations: [{ type: 'component.setPropDefault', definitionId: id, prop: 'items', value: { $json: JSON.stringify(items) } }]
    };
    server.script(
      envelopeReply('request_clarification', {
        question: 'Setting the cards every placement starts with needs more. Go ahead?',
        widenScope: true
      }),
      envelopeReply('apply_operations', args),
      envelopeReply('finish', { message: 'Set the default cards.' })
    );
    const sent = await orch.send('Start every placement with a Services card', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      component: { id, name: 'Studio cards' }
    });
    await expect.poll(() => events.some((e) => e.message?.questions?.length), { timeout: 5000, interval: 5 }).toBe(true);
    const q = events.find((e) => e.message?.questions?.length)!.message!.questions![0];
    expect(orch.answer(sent.runId!, q.id!, q.choices![0])).toBe(true);
    await idle();
    const result = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result;
    expect(result?.status).toBe('completed');
    const def = session.state.components[id].properties.items as unknown as { default: Array<Record<string, unknown>> };
    expect(def.default).toEqual([expect.objectContaining({ icon: 'leaf', title: 'Services', description: 'What we do.' })]);
  });

  it('builds a rich component and places it in one call without Developer mode, repairs it from the path it was refused with, and undoes it in one step (#359)', async () => {
    const { session, run } = await setup({}, {}, false);
    const home = session.state.site.homePageId;
    const blueprint = COMPONENT_BLUEPRINTS.find((b) => b.id === 'card-grid')!.args;
    const title = blueprint.nodes!.findIndex((n) => n.id === 'title');
    // The first call binds each card's title to a field the list does not have.
    const nodes = blueprint.nodes!.map((n, i) => (i === title ? { ...n, text: { $item: 'heading' } } : n));
    // The model asks for the component tool first (#3863), whatever words the request used.
    server.script(
      envelopeReply('request_tools', { groups: ['components'] }, 'Getting the component tool'),
      envelopeReply(
        'upsert_managed_component',
        { ...blueprint, name: 'Studio cards', nodes, placeOnPage: { pageId: '/', index: 0 } },
        'Building the cards'
      ),
      envelopeReply(
        'upsert_managed_component',
        { name: 'Studio cards', repair: true, nodes: [blueprint.nodes![title]] },
        'Fixing the card title'
      ),
      envelopeReply('finish', { message: 'Made Studio cards and put it first on the home page.' })
    );
    const before = session.historyInfo().entries.length;
    const { runId, result } = await run('Create a component of service cards and put it on the home page');
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    // Once asked for, the grammar holds the tool, with nothing it would have to send as encoded JSON, and the request
    // carries a worked call of it to follow.
    const [asking, first] = server.requests.filter((r) => r.method === 'POST').map((r) => r.body);
    expect(JSON.stringify(asking.response_format)).not.toContain('"upsert_managed_component"');
    expect(findForbiddenShapes(first.response_format.json_schema.schema)).toEqual([]);
    expect(JSON.stringify(first.response_format)).toContain('"upsert_managed_component"');
    expect(first.messages[0].content).toContain('- upsert_managed_component {');
    expect(JSON.stringify(first.messages)).toContain('componentBlueprints');
    // Refused with the path of the one bad binding, and repaired from that node alone.
    expect(toolResults().some((m) => m.content.includes(`nodes[${title}].text`) && m.content.includes('no field \\"heading\\"'))).toBe(
      true
    );
    const def = Object.values(session.state.components).find((d) => d.name === 'Studio cards')!;
    expect(def).toMatchObject({ kind: 'managed', owner: 'project' });
    expect(def.tree!.nodes.title).toMatchObject({ text: { $item: 'title' } });
    expect(Object.keys(def.properties)).toEqual(['heading', 'headingLevel', 'cards']);
    expect(Object.keys(def.parts)).toEqual(expect.arrayContaining(['root', 'card']));
    expect(Object.keys(def.variantAxes!.tone.options)).toEqual(['default', 'muted', 'inverse']);
    expect(session.state.pages[home].nodes[session.state.pages[home].rootIds[0]]).toMatchObject({ kind: 'instance', definitionId: def.id });
    expect(session.historyInfo().entries.length).toBe(before + 1);
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(session.state.components[def.id]).toBeUndefined();
  });

  it('rebuilds a component it reads whole, without Developer mode, keeping what its placement holds (#359)', async () => {
    const { session, run } = await setup({}, {}, false);
    const home = session.state.site.homePageId;
    const blueprint = COMPONENT_BLUEPRINTS.find((b) => b.id === 'card-grid')!.args;
    server.script(
      envelopeReply('request_tools', { groups: ['components'] }),
      envelopeReply('upsert_managed_component', { ...blueprint, name: 'Studio cards', placeOnPage: { pageId: home } }),
      envelopeReply('finish', { message: 'Made Studio cards.' })
    );
    await run('Create a component of service cards on the home page');
    const def = Object.values(session.state.components).find((d) => d.name === 'Studio cards')!;
    const placed = session.state.pages[home].rootIds.at(-1)!;
    const edit = await session.apply(
      {
        operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: placed, prop: 'heading', value: 'How we help' }]
      },
      { label: 'Edit', source: 'user' }
    );
    expect(edit.ok).toBe(true);
    server.requests.length = 0;
    // The rebuild adds a short label under each title.
    const fields = [
      ...(blueprint.properties![2] as { fields: unknown[] }).fields,
      { type: 'string', name: 'label', label: 'Label', default: '' }
    ];
    const nodes = blueprint.nodes!.map((n) => (n.id === 'card' ? { ...n, children: ['icon', 'title', 'label', 'text'] } : n));
    nodes.push({ kind: 'text', id: 'label', tag: 'p', text: { $item: 'label' }, when: { $item: 'label' } } as never);
    const properties = blueprint.properties!.map((p) => (p.name === 'cards' ? { ...p, fields } : p));
    server.script(
      envelopeReply('request_tools', { groups: ['components'] }),
      envelopeReply('read_component', { definitionId: def.id, structure: true }, 'Reading the design'),
      envelopeReply(
        'upsert_managed_component',
        { ...blueprint, definitionId: def.id, name: 'Studio cards', properties, nodes },
        'Adding a label'
      ),
      envelopeReply('finish', { message: 'Added a label to each card.' })
    );
    const { runId, result } = await run('Update the Studio cards component: add a short label under each card title');
    expect(result?.status).toBe('completed');
    // The design was read whole: its structure, with the node IDs the rebuild names again, once it asked for the tools.
    const first = server.requests.filter((r) => r.method === 'POST')[1].body;
    expect(JSON.stringify(first.response_format)).toContain('"structure"');
    expect(toolResults().some((m) => m.content.startsWith('Result of read_component') && m.content.includes('"card"'))).toBe(true);
    const rebuilt = session.state.components[def.id];
    expect(rebuilt.tree!.nodes.label).toMatchObject({ text: { $item: 'label' } });
    expect((rebuilt.properties.cards as { fields: Record<string, unknown> }).fields).toHaveProperty('label');
    // The placement keeps its own heading through the rebuild, and one undo takes the rebuild back.
    expect((session.state.pages[home].nodes[placed] as InstanceNode).props.heading).toBe('How we help');
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(session.state.components[def.id].tree!.nodes.label).toBeUndefined();
    expect((session.state.pages[home].nodes[placed] as InstanceNode).props.heading).toBe('How we help');
  });

  it('sends a component request to a model whose known window holds it as it is sent: tools as signatures, not schemas (#359)', async () => {
    const window = 12_288;
    const { run } = await setup({}, { context: { windowTokens: window, server: 'ollama' } }, false);
    server.script(
      envelopeReply('request_tools', { groups: ['components'] }),
      envelopeReply('finish', { message: 'Which content should each card hold?' })
    );
    const { result } = await run('Create a component of service cards');
    expect(result?.status).toBe('no-changes');
    // Measured once the model has asked for it (#3863).
    const body = server.requests.filter((r) => r.method === 'POST')[1].body;
    expect(JSON.stringify(body.response_format)).toContain('"upsert_managed_component"');
    // What the model reads, with its reply, fits the window; the schemas alone, counted as a native request's, would not.
    const tools = toolsForRun({
      state: createStarterState('business', 'Test', false),
      selection: null,
      capabilities: { toolCalling: 'constrained-json', contextWindowTokens: window },
      codeEnabled: false,
      definitionOps: true,
      componentRequest: true
    }).tools;
    const prompt = estimateTokens((body.messages as Array<{ content: string }>).map((m) => m.content).join(''));
    expect(prompt + body.max_tokens).toBeLessThanOrEqual(window);
    expect(estimateRequestTokens(body.messages[0].content, tools, [])).toBeGreaterThan(window - body.max_tokens);
  });

  it('still enforces the selection scope', async () => {
    const { session, run, header } = await setup();
    const before = headerName(session, header);
    const home = session.state.pages[session.state.site.homePageId];
    const section = home.rootIds[0];
    // A nested selection is the case the small tools cannot cover, so the general edit tool is offered.
    server.script(
      envelopeReply('apply_operations', setHeaderName(header, 'Out of scope')),
      envelopeReply('finish', { message: 'I could not change that.' })
    );
    const { result } = await run(
      'Rename the site',
      { owner: { kind: 'page', id: home.id }, instancePath: [section, 'n_inner'], nodeId: 'n_inner' },
      'Hero'
    );
    expect(result?.status).toBe('no-changes');
    expect(headerName(session, header)).toBe(before);
    expect(toolResults().some((m) => m.content.includes('Error from apply_operations') && m.content.includes('SCOPE_MISMATCH'))).toBe(true);
  });

  it('still validates values, and feeds the error back to the model', async () => {
    const { session, run, header } = await setup();
    const before = headerName(session, header);
    server.script(
      brandGroup(),
      envelopeReply('update_site_brand', { siteName: 'Nope', headingFont: 'Comic Sans' }),
      envelopeReply('finish', { message: 'That font is not available.' })
    );
    const { result } = await run('Rename the site');
    expect(result?.status).toBe('no-changes');
    expect(headerName(session, header)).toBe(before);
    expect(toolResults().some((m) => m.content.includes('Error from update_site_brand'))).toBe(true);
  });

  it('rejects a tool the run does not offer', async () => {
    const { run } = await setup();
    server.script(envelopeReply('run_shell', { command: 'cat ~/.ssh/id_rsa' }), envelopeReply('finish', { message: 'I cannot do that.' }));
    const { result } = await run('Read my keys');
    expect(result?.status).toBe('no-changes');
    expect(toolResults().some((m) => m.content.includes('Unknown tool'))).toBe(true);
  });

  it('applies nothing from a truncated reply and asks for smaller steps', async () => {
    const { session, run, header } = await setup();
    const whole = JSON.stringify({ brief_status: 'Working', action: { tool: 'update_site_brand', args: rename('Cut off') } });
    server.script(
      brandGroup(),
      textReply(whole.slice(0, whole.length - 20), { finish: 'length' }),
      envelopeReply('update_site_brand', rename('Whole')),
      envelopeReply('finish', { message: 'Renamed.' })
    );
    const { result } = await run('Rename the site');
    expect(result?.status).toBe('completed');
    expect(headerName(session, header)).toBe('Whole');
    expect(toolResults().some((m) => m.content.includes('reached the output limit'))).toBe(true);
  });

  it('validates arguments against the tool schema before anything changes', async () => {
    const { session, run } = await setup();
    server.script(
      brandGroup(),
      envelopeReply('update_site_brand', { siteName: 5 }),
      envelopeReply('finish', { message: 'Could not apply that.' })
    );
    const { result } = await run('Rename the site');
    expect(result?.status).toBe('no-changes');
    expect(session.revision).toBe(0);
    expect(toolResults().some((m) => m.content.includes('Error from update_site_brand') && m.content.includes('siteName'))).toBe(true);
  });

  it('refuses a real tool that this run does not offer', async () => {
    const { run } = await setup({}, {}, false);
    server.script(
      envelopeReply('read_source', { definitionId: 'foundation.hero.split' }),
      envelopeReply('finish', { message: 'Not available.' })
    );
    await run('Show me the source');
    expect(toolResults().some((m) => m.content.includes('Error from read_source') && m.content.includes('Unknown tool'))).toBe(true);
  });

  it('applies nothing from a complete action that was still cut off', async () => {
    const { session, run, header } = await setup();
    server.script(
      brandGroup(),
      envelopeReply('update_site_brand', rename('Cut off'), 'Working', { finish: 'length' }),
      envelopeReply('finish', { message: 'Stopped.' })
    );
    await run('Rename the site');
    expect(session.revision).toBe(0);
    expect(headerName(session, header)).not.toBe('Cut off');
  });

  it('survives arguments that are valid JSON but not an object', async () => {
    const { run } = await setup({ toolMode: 'native' });
    server.script(
      toolCallReply('read_page', 'null'),
      toolCallReply('apply_operations', '{"operations":{}}'),
      textReply('I could not do that.')
    );
    const { result } = await run('Read the page');
    expect(result?.status).toBe('no-changes');
  });

  it('rolls an edit back when the model stalls later in the run', async () => {
    const { session, run, header } = await setup({}, { firstTokenTimeoutMs: 80, idleTimeoutMs: 80 });
    const before = headerName(session, header);
    server.script(brandGroup(), envelopeReply('update_site_brand', rename('Half done')), {
      frames: [sseChunk({ role: 'assistant' }), sseChunk({ content: 'x' })],
      stallAfter: 1
    });
    const { result } = await run('Rename the site');
    expect(result?.status).toBe('failed');
    expect(result?.error).toMatch(/did not start responding/);
    expect(headerName(session, header)).toBe(before);
  });

  it('ends a reply that streams without end at the time limit, keeping the valid work so far', async () => {
    const limit = LIMITS.localActiveMs;
    LIMITS.localActiveMs = 700;
    try {
      // A silent server would trip the idle timeout long before the limit; this one keeps sending real content.
      const { session, run, header } = await setup({}, { firstTokenTimeoutMs: 300, idleTimeoutMs: 300 });
      const before = headerName(session, header);
      // The run's clock stands still until the endless reply is asked for, then runs at its own pace: the limit is all
      // the endless reply's, never eaten by the first turn's work (applying and checking the rename), which takes as
      // long as a loaded runner makes it and could otherwise use up the limit before the endless reply was asked for.
      const realNow = Date.now.bind(Date);
      const from = realNow();
      let asked: number | null = null;
      vi.spyOn(Date, 'now').mockImplementation(() => (asked === null ? from : realNow() - (asked - from)));
      server.script(brandGroup(), envelopeReply('update_site_brand', rename('Harbor Coffee'), 'Renaming the site'), () => {
        asked = realNow();
        return { frames: [sseChunk({ role: 'assistant' })], endless: { frame: sseChunk({ content: ' and more' }), everyMs: 20 } };
      });
      const { runId, result } = await run('Rename the site, then keep going');
      expect(result).toMatchObject({ status: 'partial', canUndo: true, incomplete: true, error: 'time limit' });
      expect(result?.summary).toMatch(/time limit/);
      expect(headerName(session, header)).toBe('Harbor Coffee');
      // The cut reply's connection closes as the abort reaches the socket, which a loaded runner can take a moment over.
      await expect.poll(() => server.disconnects, { timeout: 10_000 }).toBe(1);
      expect(server.requests.filter((r) => r.method === 'POST')).toHaveLength(3);
      expect((await session.undoGroup(runId)).ok).toBe(true);
      expect(headerName(session, header)).toBe(before);
    } finally {
      vi.restoreAllMocks();
      LIMITS.localActiveMs = limit;
    }
  });

  it('gives a local model its own, longer time limit than a cloud one', async () => {
    const cloud = LIMITS.activeMs;
    LIMITS.activeMs = 150;
    try {
      // Slower than the cloud limit allows, as a local model reading a long prompt is.
      const slow = { ...envelopeReply('finish', { message: 'Nothing to change.' }), delayMs: 400 };
      const local = await setup();
      server.script(slow);
      expect((await local.run('Hello')).result).toMatchObject({ status: 'no-changes', summary: 'Nothing to change.' });
      const asCloud = await setup({}, {}, true, 'openai');
      server.script(slow);
      expect((await asCloud.run('Hello')).result).toMatchObject({ status: 'failed', error: 'time limit' });
    } finally {
      LIMITS.activeMs = cloud;
    }
    expect(LIMITS).toMatchObject({ activeMs: 10 * 60_000, localActiveMs: 30 * 60_000 });
  });
});

describe('orchestrator with native tool calls', () => {
  it('applies each edit even when the server repeats its tool call ID', async () => {
    const { session, run, header } = await setup({ toolMode: 'native' });
    server.script(
      brandGroupCall(),
      toolCallReply('update_site_brand', rename('First'), { id: 'call_0' }),
      toolCallReply('update_site_brand', rename('Second'), { id: 'call_0' }),
      textReply('Renamed twice.')
    );
    const { result } = await run('Rename the site twice');
    expect(result?.status).toBe('completed');
    expect(headerName(session, header)).toBe('Second');
    expect(session.revision).toBe(2);
  });

  it('asks a strict chat template for smaller steps after a cut-off reply that followed a tool result', async () => {
    const { session, run, header } = await setup({ toolMode: 'native' });
    server.script(
      brandGroupCall(),
      toolCallReply('update_site_brand', rename('Harbor Coffee')),
      textReply('Now the pages', { finish: 'length' }),
      textReply('Renamed the site.')
    );
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({ status: 'completed', summary: 'Renamed the site.' });
    expect(headerName(session, header)).toBe('Harbor Coffee');
    const sent = server.requests.filter((r) => r.method === 'POST').map((r) => r.body.messages);
    expect(sent).toHaveLength(4);
    for (const messages of sent) renderStrictTemplate(messages);
    expect(sent[3].map((m: { role: string }) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'tool',
      'assistant',
      'user'
    ]);
    // The cut-off reply is never replayed: a short bridge stands between the result and the request for smaller steps.
    expect(sent[3][6]).toEqual({ role: 'assistant', content: 'I have read the results.' });
    expect(JSON.stringify(sent[3])).not.toContain('Now the pages');
    expect(sent[3].at(-1).content).toMatch(/^Your last response reached the output limit.*smaller steps/s);
  });

  it('recovers from malformed fragmented arguments', async () => {
    const { session, run, header } = await setup({ toolMode: 'native' });
    server.script(
      brandGroupCall(),
      toolCallReply('update_site_brand', '{"siteName": "unterminated'),
      toolCallReply('update_site_brand', rename('Fixed')),
      textReply('Renamed.')
    );
    const { result } = await run('Rename the site');
    expect(result?.status).toBe('completed');
    expect(headerName(session, header)).toBe('Fixed');
  });
});

describe('tool selection follows the capability profile', () => {
  const sent = () => server.requests.find((r) => r.method === 'POST')!.body;
  const profile = (over: Partial<LocalModelProfile>): LocalModelProfile => ({ ...DEFAULT_LOCAL_PROFILE, ...over });
  const offered = () => (sent().tools as Array<{ function: { name: string } }>).map((t) => t.function.name);

  it('gives a default profile the small set, as a closed grammar', async () => {
    const { run } = await setup();
    server.script(envelopeReply('finish', { message: 'Nothing to do.' }));
    await run('Hello');
    const schema = sent().response_format.json_schema.schema;
    expect(findForbiddenShapes(schema)).toEqual([]);
    const names = schema.properties.action.anyOf.map((b: { properties: { tool: { enum: string[] } } }) => b.properties.tool.enum[0]);
    expect(names).toContain('upsert_page_with_sections');
    expect(names).not.toContain('apply_operations');
  });

  it('a native profile with a large window keeps the general tools', async () => {
    const { run } = await setup({}, { profile: profile({ toolCalling: 'native', contextWindow: FOCUSED_WINDOW_TOKENS }) });
    server.script(textReply('Nothing to do.'));
    await run('Hello');
    expect(offered()).toContain('apply_operations');
  });

  it('a native profile with a small window gets the small set', async () => {
    const { run } = await setup({}, { profile: profile({ toolCalling: 'native', contextWindow: FOCUSED_WINDOW_TOKENS - 1 }) });
    server.script(textReply('Nothing to do.'));
    await run('Hello');
    expect(offered()).toContain('upsert_page_with_sections');
    expect(offered()).not.toContain('apply_operations');
  });

  it('a constrained profile gets the small set whatever its window', async () => {
    const { run } = await setup({}, { profile: profile({ toolCalling: 'constrained-json', contextWindow: 500_000 }) });
    server.script(envelopeReply('finish', { message: 'Nothing to do.' }));
    await run('Hello');
    expect(JSON.stringify(sent().response_format)).not.toContain('"apply_operations"');
  });
});

describe('the loaded context window', () => {
  // Ollama's /api/show is a POST too, but no chat.
  const chatPosts = () => server.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/chat/completions'));
  /** The app's own estimate of a native request as it went out. */
  const estimateOf = (body: Record<string, any>) => {
    const tools: ToolDefinition[] = (body.tools ?? []).map((t: { function: ToolDefinition }) => t.function);
    const items = body.messages.slice(1).map((m: { content: string }) => ({ kind: 'user' as const, text: m.content }));
    return estimateRequestTokens(body.messages[0].content, tools, items);
  };

  it('explains a first request the server cannot hold as a setup problem, not a long conversation', async () => {
    const { session, run } = await setup();
    server.script(llamaOverflow(8200, 4096));
    const { result } = await run('Hi');
    expect(result?.status).toBe('failed');
    expect(result?.summary).not.toMatch(/start a new conversation/i);
    expect(result?.summary).toMatch(/4,096-token context/);
    // The server's own count: 8,200 tokens of prompt and a short reply, rounded up to the next 1,024.
    expect(result?.summary).toMatch(/at least 10,240 tokens(?! \(an estimate\))/);
    // The error's shape identifies llama.cpp, so the advice names its setting.
    expect(result?.summary).toMatch(/--ctx-size 32768/);
    // The fix is the server's and its size in Settings, so the card offers them (#83).
    expect(result?.repair).toBe('settings');
    expect(chatPosts()).toHaveLength(1);
    expect(session.revision).toBe(0);
  });

  it("reads the server's loaded size in the app's own factory, and refuses before sending", async () => {
    // A constrained request is counted as it is sent, its tools as signatures: a blank site's "Hi" needs about 4,096.
    server.routes['/api/ps'] = { body: { models: [{ name: 'test-model', model: 'test-model', context_length: 2048 }] } };
    const { run } = await setup({}, {}, true, 'local', 'blank', true);
    const { result } = await run('Hi');
    expect(result?.status).toBe('failed');
    expect(result?.summary).toMatch(/2,048-token context/);
    expect(result?.summary).toMatch(/OLLAMA_CONTEXT_LENGTH/);
    expect(chatPosts()).toHaveLength(0);
  });

  it('ends a run stopped while the server is asked about its model, before anything is locked or sent', async () => {
    server.routes['/api/ps'] = { body: { models: [] }, delayMs: 3000 };
    const { session, run, orch } = await setup({ model: 'test-model' }, {}, true, 'local', 'business', true);
    setTimeout(() => orch.stop(), 100);
    const started = Date.now();
    const { result } = await run('Hi');
    expect(result?.status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(900);
    expect(chatPosts()).toHaveLength(0);
    // Nothing was locked, so the next request starts normally.
    server.routes = {};
    server.script(envelopeReply('finish', { message: 'Hello.' }));
    expect((await run('Hi')).result?.status).toBe('no-changes');
    expect(session.revision).toBe(0);
  });

  it('refuses a blank-site "Hi" before sending it when the known window cannot hold it', async () => {
    const { session, run } = await setup({}, { context: { windowTokens: 2048, server: 'ollama' } }, true, 'local', 'blank');
    const { result } = await run('Hi');
    expect(result?.status).toBe('failed');
    expect(result?.summary).toMatch(/2,048-token context/);
    const minimum = Number(/at least ([\d,]+) tokens \(an estimate\)/.exec(result?.summary ?? '')?.[1].replace(/,/g, ''));
    expect(minimum).toBeGreaterThan(2048);
    expect(minimum % 1024).toBe(0);
    expect(result?.summary).toMatch(/OLLAMA_CONTEXT_LENGTH/);
    expect(result?.summary).not.toMatch(/start a new conversation/i);
    // Ollama would have cut the prompt down without a word, so nothing is sent.
    expect(chatPosts()).toHaveLength(0);
    expect(session.revision).toBe(0);
  });

  it('fits the reply into a small configured window', async () => {
    // Small enough that the reply must shrink to fit beside a code run's small tools (which outgrew 16,384 with the
    // site settings, page settings and page arranging #1950 gave them, 17,408 with request_tools, #2342, and 17,664
    // with the theme's patterns and style variations beside develop's Menu / price list section, and 19,456 with the
    // tools that landed together on 2026-12-07).
    const window = 20_480;
    const { run } = await setup({ contextWindow: window, toolMode: 'native' });
    server.script(textReply('Hello.'));
    const { result } = await run('Hi');
    expect(result?.status, result?.summary).toBe('no-changes');
    const body = chatPosts()[0].body;
    expect(body.max_tokens).toBeLessThan(DEFAULT_LOCAL_PROFILE.maxOutput);
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
    expect(estimateOf(body) + body.max_tokens).toBeLessThanOrEqual(window);
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toContain('apply_source_patch');
  });

  it('fits a code run and its reply into a 13,312-token window', async () => {
    // Small enough that the reply must shrink to fit beside a code run's small tools, with room for them to grow
    // (inspect_layout's refs, #743, took it past 12,288).
    const window = 13_312;
    const { run } = await setup({ contextWindow: window, toolMode: 'native' });
    server.script(textReply('Hello.'));
    const { result } = await run('Hi');
    expect(result?.status).toBe('no-changes');
    const body = chatPosts()[0].body;
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
    expect(estimateOf(body) + body.max_tokens).toBeLessThanOrEqual(window);
  });

  /**
   * A code run's first request as SiteOrigin Studio builds it for a 13,312-token window, untrimmed: the profile guesses that size
   * and nothing sets or reports it, so the request goes out whole, with no refusal and nothing cut to fit.
   */
  const untrimmedCodeRequest = async () => {
    const { run } = await setup({ toolMode: 'native' }, { profile: { ...DEFAULT_LOCAL_PROFILE, contextWindow: 13_312 } });
    server.script(textReply('Hello.'));
    const { result } = await run('Hi');
    return { result, posts: chatPosts() };
  };

  it("sends a code run's whole first request when it only guesses a 13,312-token window", async () => {
    const { result, posts } = await untrimmedCodeRequest();
    expect(result?.status).toBe('no-changes');
    expect(posts).toHaveLength(1);
    expect(posts[0].body.tools.map((t: { function: { name: string } }) => t.function.name)).toContain('apply_source_patch');
  });

  it("keeps a code run's first request for a 13,312-token window within 12,150 tokens", async () => {
    const { posts } = await untrimmedCodeRequest();
    // The request itself stays small: 12,113 tokens measured with the source patch's revision and scope (#740),
    // inspect_layout's refs (#743), and a theme's code patched on a project copy with its properties (#1078).
    expect(estimateOf(posts[0].body)).toBeLessThanOrEqual(12_150);
  });

  it('keeps the full reply budget in a normal larger window', async () => {
    // The profile guesses less, so the full reply depends on the size set in Settings.
    const { run } = await setup(
      { contextWindow: 32_768, toolMode: 'native' },
      { profile: { ...DEFAULT_LOCAL_PROFILE, contextWindow: 8192 } }
    );
    server.script(textReply('Hello.'));
    await run('Hi');
    expect(chatPosts()[0].body.max_tokens).toBe(DEFAULT_LOCAL_PROFILE.maxOutput);
  });

  it('uses a larger window the server reports, capped by the size set in Settings', async () => {
    // Roomy enough for the full tool set and the whole reply.
    const reported = await setup(
      { toolMode: 'native' },
      { context: { windowTokens: 131_072, server: 'lm-studio' }, profile: { ...DEFAULT_LOCAL_PROFILE, contextWindow: 8192 } }
    );
    server.script(textReply('Hello.'));
    await reported.run('Hi');
    expect(chatPosts()[0].body.max_tokens).toBe(DEFAULT_LOCAL_PROFILE.maxOutput);
    server.requests.length = 0;
    // The size set in Settings caps the one the server reports: small enough here that the reply shrinks.
    const { run } = await setup({ contextWindow: 20_480, toolMode: 'native' }, { context: { windowTokens: 65_536, server: 'lm-studio' } });
    server.script(textReply('Hello.'));
    await run('Hi');
    expect(chatPosts()[0].body.max_tokens).toBeLessThan(DEFAULT_LOCAL_PROFILE.maxOutput);
    expect(estimateOf(chatPosts()[0].body) + chatPosts()[0].body.max_tokens).toBeLessThanOrEqual(20_480);
  });

  it('summarises the earlier messages, rather than refusing, when they are what no longer fit', async () => {
    const { run } = await setup({ contextWindow: 24_576, toolMode: 'native' });
    server.script(textReply('x'.repeat(80_000)), textReply('Done.'));
    await run('Hi');
    const { result } = await run('Hi again');
    expect(result?.status).toBe('no-changes');
    expect(chatPosts()).toHaveLength(2);
    // The long reply goes out shortened, in the labelled summary, with the request it answered.
    const sent = (chatPosts()[1].body.messages as Array<{ content: string }>).map((m) => m.content);
    const summary = sent.find((t) => t.startsWith('[Summary of the earlier conversation'));
    expect(summary).toContain('The author asked: "Hi"');
    expect(sent.join('\n')).not.toContain('x'.repeat(1000));
    expect(sent.at(-1)).toContain('Hi again');
  });

  it('summarises the earlier messages when the server count says they do not fit, and asks again', async () => {
    const { run } = await setup({ toolMode: 'native' });
    server.script(textReply('x'.repeat(80_000)));
    await run('Hi');
    // Room for the small tools and the summary (they outgrew 17,408 with the font library's families, #2284, 18,432
    // with the heroes' Heading entrance, #3503, and 19,456 with the crawler policy's groups, #4552).
    server.script(llamaOverflow(30_000, 20_480), textReply('Done.'));
    const { result } = await run('Hi again');
    expect(result?.status).toBe('no-changes');
    const [refused, retried] = chatPosts()
      .slice(1)
      .map((p) => JSON.stringify(p.body.messages));
    expect(chatPosts()).toHaveLength(3);
    expect(refused).toContain('x'.repeat(1000));
    expect(retried).toContain('Summary of the earlier conversation');
    expect(retried).not.toContain('x'.repeat(1000));
  }, 15_000);

  it('summarises the earlier messages when a server refuses them as too long without a count', async () => {
    // No size is known, before or after: only the refusal itself says the earlier messages must shrink.
    const { run } = await setup({ toolMode: 'native' });
    server.script(textReply('x'.repeat(20_000)));
    await run('Hi');
    server.script({ status: 400, body: JSON.stringify({ error: { message: 'prompt is too long' } }) }, textReply('Done.'));
    const { result } = await run('Hi again');
    expect(result?.status).toBe('no-changes');
    const [refused, retried] = chatPosts()
      .slice(1)
      .map((p) => JSON.stringify(p.body.messages));
    expect(chatPosts()).toHaveLength(3);
    expect(refused).toContain('x'.repeat(1000));
    expect(retried).toContain('Summary of the earlier conversation');
    expect(retried).not.toContain('x'.repeat(1000));
  }, 15_000);

  it('keeps the valid work when the context fills up after a change', async () => {
    const { session, run, header } = await setup();
    server.script(brandGroup(), envelopeReply('update_site_brand', rename('Kept')), llamaOverflow(9000, 8192));
    const { result } = await run('Rename the site');
    expect(result).toMatchObject({ status: 'partial', incomplete: true, canUndo: true });
    expect(headerName(session, header)).toBe('Kept');
  });

  it('summarises a long earlier reply before giving up the general tools, and offers the small ones when the request itself needs it', async () => {
    // Measure both requests for this project, then replay a conversation that leaves room for one but not the other.
    const measure = async (window: number) => {
      const { run } = await setup({ contextWindow: window, toolMode: 'native' });
      server.script(textReply('ok'));
      await run('Hi');
      const body = chatPosts().at(-1)!.body;
      return { estimate: estimateOf(body), names: (body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name) };
    };
    const general = await measure(FOCUSED_WINDOW_TOKENS);
    const focused = await measure(FOCUSED_WINDOW_TOKENS - 1);
    expect(general.names).toContain('apply_operations');
    expect(focused.names).not.toContain('apply_operations');
    expect(general.estimate - focused.estimate).toBeGreaterThan(2000);
    const history = FOCUSED_WINDOW_TOKENS - 1024 - Math.round((general.estimate + focused.estimate) / 2);

    const toolNames = (body: Record<string, any>) => (body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    // A long earlier reply is summarised, and the request keeps the general tools.
    let before = chatPosts().length;
    const replayed = await setup({ contextWindow: FOCUSED_WINDOW_TOKENS, toolMode: 'native' });
    server.script(textReply('x'.repeat(history * 4)), textReply('Done.'));
    await replayed.run('Hi');
    expect((await replayed.run('Hi')).result?.status).toBe('no-changes');
    let sent = chatPosts().slice(before);
    expect(sent).toHaveLength(2);
    expect(toolNames(sent[1].body)).toContain('apply_operations');
    expect(JSON.stringify(sent[1].body.messages)).toContain('Summary of the earlier conversation');
    // A request whose own message leaves room only for the small tools is offered those, and an earlier exchange
    // that fits beside them is not summarised away.
    before = chatPosts().length;
    const { run } = await setup({ contextWindow: FOCUSED_WINDOW_TOKENS, toolMode: 'native' });
    server.script(textReply('Noted.'), textReply('Done.'));
    await run('Keep it warm, no blue.');
    const { result } = await run('x'.repeat(history * 4));
    expect(result?.status).toBe('no-changes');
    sent = chatPosts().slice(before);
    expect(sent).toHaveLength(2);
    expect(toolNames(sent[1].body)).not.toContain('apply_operations');
    const kept = (sent[1].body.messages as Array<{ content: string }>).map((m) => m.content);
    expect(kept).toContain('Keep it warm, no blue.');
    expect(kept.join('\n')).not.toContain('Summary of the earlier conversation');
    // Five full runs, a long replayed history and a long request: slower than most under a loaded machine.
  }, 40_000);

  it('tries the small tools once when the server refuses the first request a known window was thought to hold', async () => {
    const { run } = await setup({ contextWindow: FOCUSED_WINDOW_TOKENS, toolMode: 'native' });
    server.script(llamaOverflow(FOCUSED_WINDOW_TOKENS + 500, FOCUSED_WINDOW_TOKENS), textReply('Done.'));
    const { result } = await run('Hi');
    expect(result?.status).toBe('no-changes');
    const names = (i: number) => (chatPosts()[i].body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(chatPosts()).toHaveLength(2);
    expect(names(0)).toContain('apply_operations');
    expect(names(1)).not.toContain('apply_operations');
  });

  it('sends a refused question again only with its smaller tools, never unchanged', async () => {
    const { run } = await setup({ contextWindow: FOCUSED_WINDOW_TOKENS, toolMode: 'native' });
    const tooLong = { status: 400, body: JSON.stringify({ error: { message: 'prompt is too long' } }) };
    server.script(tooLong, tooLong);
    const { result } = await run('What is on this page?', null, null, 'ask');
    expect(result?.status).toBe('failed');
    // A small model's question measures whole pages and validates with the two document profiles (#1409): smaller.
    expect(chatPosts()).toHaveLength(2);
    const [first, second] = chatPosts().map(
      (p) => p.body.tools as Array<{ function: { name: string; parameters: { properties: Record<string, { enum?: string[] }> } } }>
    );
    expect(JSON.stringify(second).length).toBeLessThan(JSON.stringify(first).length);
    // The same tools, both checks among them, only in their smaller shapes.
    expect(second.map((t) => t.function.name)).toEqual(first.map((t) => t.function.name));
    const fn = (tools: typeof first, name: string) => tools.find((t) => t.function.name === name)!.function.parameters.properties;
    expect([Object.keys(fn(first, 'inspect_layout')).includes('refs'), Object.keys(fn(second, 'inspect_layout')).includes('refs')]).toEqual(
      [true, false]
    );
    expect(fn(second, 'validate_project').profile.enum).toEqual(['schema', 'component']);
    expect(Object.keys(fn(second, 'validate_project'))).toEqual(['profile']);
    const prompts = chatPosts().map((post) => (post.body.messages as Array<{ content: string }>)[0].content);
    expect(prompts[0]).toContain('profile "project"');
    expect(prompts[1]).not.toContain('profile "project"');
  });

  it('keeps the tools a run started with when the server reports a smaller window part way through', async () => {
    const { run } = await setup({ toolMode: 'native' }, { context: { windowTokens: 200_000 } }, true, 'local', 'blank');
    const vllm = JSON.stringify({
      code: 400,
      message:
        "This model's maximum context length is 95900 tokens. However, you requested 97592 tokens (89400 in the messages, 8192 in the completion)."
    });
    server.script({ frames: [`error: ${vllm}\n\n`] }, toolCallReply('search_assets', {}), textReply('Done.'));
    const { result } = await run('What do I have?');
    expect(result?.status).toBe('no-changes');
    const names = (i: number) => (chatPosts()[i].body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(chatPosts().map((p) => p.body.max_tokens)).toEqual([8192, 6500, expect.any(Number)]);
    // 95,900 is below the size where the small set takes over (FOCUSED_WINDOW_TOKENS, 96,000) and above what a code run's full set and a short read take, but the run already offered apply_operations.
    expect(names(0)).toContain('apply_operations');
    expect(names(2)).toContain('apply_operations');
  });

  it('does not ask a server again when there are no smaller tools to offer', async () => {
    const { run } = await setup(
      { toolMode: 'native' },
      { profile: { ...DEFAULT_LOCAL_PROFILE, toolCalling: 'native', contextWindow: 4096 } }
    );
    server.script(llamaOverflow(9000, 4096));
    const { result } = await run('Hi');
    expect(result?.status).toBe('failed');
    expect(chatPosts()).toHaveLength(1);
  });
});

describe('why a request does not fit', () => {
  const user = (chars: number): CanonicalItem => ({ kind: 'user', text: 'u'.repeat(chars) });
  const said = (chars: number): CanonicalItem => ({ kind: 'assistant', text: 'a'.repeat(chars), toolCalls: [] });
  const result = (chars: number): CanonicalItem => ({ kind: 'tool_result', callId: 'c', name: 'read_page', content: 'r'.repeat(chars) });
  const base = { system: 's'.repeat(4000), tools: [] as ToolDefinition[], maxOutputTokens: 8192 };

  it('counts text outside ASCII as a token a character, so it cannot slip past a window it overflows', () => {
    expect(estimateRequestTokens('', [], [user(4000)])).toBe(1000);
    const han: CanonicalItem = { kind: 'user', text: '漢'.repeat(4000) };
    expect(estimateRequestTokens('', [], [han])).toBe(4000);
    expect(estimateRequestTokens('', [], [{ kind: 'user', text: 'ひらがな한국어' }])).toBe(7);
    // Accented Latin, smart punctuation and emoji keep the usual rate.
    expect(estimateRequestTokens('', [], [{ kind: 'user', text: 'é—“😀'.repeat(200) }])).toBe(250);
    const v = contextVerdict({
      ...base,
      system: '',
      items: [han],
      current: han,
      windowTokens: 4096,
      maxOutputTokens: 8192,
      rejected: false
    });
    expect(v.kind).toBe('setup');
  });

  it('takes the minimum from the server count of the prompt, not from the window it refused', () => {
    const current = user(20_000);
    // A reply that did not fit beside a 6,000-token prompt says nothing about the prompt itself.
    const v = contextVerdict({
      ...base,
      items: [current],
      current,
      windowTokens: 8192,
      reported: { windowTokens: 8192, promptTokens: 7000 },
      rejected: true
    });
    // 7,000 counted plus a 1,024-token reply, not the 6,000 the app estimates nor the window it refused.
    expect(v.minimumTokens).toBe(8192);
    expect(v.estimated).toBe(false);
  });

  it('does not tell a model it never heard about to start a new conversation', () => {
    const current = user(400);
    const v = contextVerdict({ ...base, items: [user(8), said(400), current], current, reported: {}, rejected: true });
    expect(v.kind).toBe('unclear');
    // Refused with nothing before it, the message alone is too much, whatever the size.
    expect(contextVerdict({ ...base, items: [current], current, reported: {}, rejected: true }).kind).toBe('setup');
  });

  it("blames the run's own reads, not a short history, when they are what fill the window", () => {
    const current = user(4000);
    const v = contextVerdict({
      ...base,
      items: [user(400), said(400), current, said(40), result(24_000)],
      current,
      windowTokens: 8192,
      rejected: false
    });
    expect(v.kind).toBe('run');
    const long = contextVerdict({ ...base, items: [user(400), said(30_000), current], current, windowTokens: 8192, rejected: false });
    expect(long.kind).toBe('conversation');
  });

  it('marks a minimum projected from a count that included earlier messages as an estimate', () => {
    const current = user(16_000);
    // 1,000 + 10,000 + 4,000 estimated, as the server counted: this message alone still needs over 6,000.
    const v = contextVerdict({
      ...base,
      items: [said(40_000), current],
      current,
      windowTokens: 4096,
      reported: { windowTokens: 4096, promptTokens: 30_000 },
      rejected: true
    });
    expect(v.kind).toBe('setup');
    expect(v.estimated).toBe(true);
    // The server counted twice the estimate, so this message's 5,000 estimated tokens are taken as 10,000.
    expect(v.minimumTokens).toBe(11_264);
  });
});

describe('what a constrained local run sends first (#364)', () => {
  /**
   * UTF-8 bytes of `messages` + `response_format` in the first request, for the business starter. The baselines are
   * what develop sent before #364 (pretty-printed context, full schema, TypeScript-style signatures and every
   * tool's long description). The budgets hold today's sizes with a little room: a change that grows a prompt past
   * one should be a deliberate decision.
   *
   * The SEO audit (#593) is one: audit_seo is offered to every run that may read the whole site, and costs each its
   * `audit` bytes (its grammar branch, its signature and brief, and the search settings the project summary now says
   * the site and its pages have; a page run starts with the compact summary, which has none). Their budgets make room
   * for it, and everything else they send still has to be a quarter smaller than before #364.
   *
   * Keeping pasted copy as written (#515) is another: every edit run is told to keep the copy the user supplies, and
   * a run with the page tool reads in its brief how a pasted draft becomes the page's sections and when the sections
   * already there go, and that the theme's guidance is for the copy it writes. Their `copy` bytes are made room for in
   * the same way.
   */
  /** What audit_seo adds to a run that offers it, with a little room. */
  const AUDIT_BYTES = 850;
  /** What validate_project and a whole-page inspect_layout add to a question (#1409), its prompt's line on them included, with a little room. */
  const ASK_CHECKS_BYTES = 1_200;
  /**
   * See-through colors and backdrop blur (#353) are another: a run that styles its selection takes a color token's
   * strength in its grammar, and its brief says how to use it with backdrop blur, about 160 bytes. Their budgets make
   * room for it the same way.
   */
  const FROSTED_BYTES = 170;
  const PAGE_AUDIT_BYTES = 650;
  /** The supplied-copy rule every edit run is given (45 bytes), and with the page tool its brief's rules (328 more). */
  const COPY_BYTES = 50;
  const PAGE_COPY_BYTES = COPY_BYTES + 335;
  /**
   * Writing search and AI-agent settings (#598) is another: a site run, which has no apply_operations on a small model,
   * gets update_page_seo and update_site_seo (their grammar branches and signatures), the page tool takes a page's
   * search title, link preview image, noindex and canonical address, and the instructions carry one line of SEO
   * guidance: 4,176 bytes measured on the site runs. A page run gets update_page_seo for its own page and the same
   * line: 1,198 bytes. Their `seo` bytes, each with a little room, are made room for in the same way.
   */
  const SEO_BYTES = 4_250;
  const PAGE_SEO_BYTES = 1_250;
  /**
   * Switching the theme from the brand tool (#391) is another: a site run's update_site_brand takes a `theme` among the
   * other shipped themes in its grammar and signature, and its brief says it switches the whole design and keeps the
   * content: 115 bytes measured on the site runs with a second theme to switch to. Made room for the same way.
   */
  const THEME_BYTES = 130;
  /**
   * Deleting a section but keeping what it holds (#656) is another: a page run's apply_operations takes
   * node.removeKeepContent in its grammar, and its brief names it beside node.remove and node.move, 179 bytes measured
   * on the page run. Made room for the same way.
   */
  const KEEP_BYTES = 190;
  /**
   * Re-coloring the whole site from the brand (#357) is another: a site run's update_site_brand takes a `paletteMood`
   * among four moods in its grammar, and its brief says it re-colors the site from the brand (or the current one) and
   * keeps an accent sent with it: 214 bytes measured on the site runs. Made room for the same way.
   */
  const PALETTE_BYTES = 220;
  /**
   * Container width scopes (#667) are another: a run that styles its selection takes cq-narrow, cq-medium and cq-wide
   * among its scopes, in its grammar and its signature, 62 bytes measured on the section and part runs. Their budgets
   * make room for it the same way.
   */
  const CONTAINER_BYTES = 70;
  /**
   * A source patch names the revision it was read at and the scope it asks for (#740): the two fields in the patch tool's
   * grammar and its signature, and its brief names the revision beside the hash, 398 bytes measured on the site run with
   * code. Made room for the same way.
   */
  const SOURCE_BYTES = 410;
  /**
   * Checking chosen elements (#743) is another: a site or page run's inspect_layout takes refs, the elements a
   * finding names, in its grammar and its signature, and its brief says what comes back: 427 bytes measured on the
   * site runs and 380 on the page run. Made room for the same way.
   */
  const REFS_BYTES = 430;
  /**
   * A new component asked for in page scope (#1143) is another: a page run is told to ask to widen for one, and with
   * Developer mode off what code needs, 88 bytes measured on the page run. Made room for the same way.
   */
  const WIDEN_BYTES = 90;
  /**
   * A grid item's column start (#1136): a run that styles its selection takes columnStart among its properties, in its
   * grammar and its signature, and its brief says what it takes, 61 bytes measured on the section and part runs.
   */
  const START_BYTES = 70;
  /**
   * A theme's code changed on a project copy (#1078) is another: a code run's read_source and apply_source_patch say
   * how a theme's code is copied, and the patch takes the component's properties (bound to the hash they were read at)
   * with its code, in its grammar and its signature, 649 bytes measured on the site (code) run. Made room for the same way.
   */
  const THEME_CODE_BYTES = 650;
  /**
   * What a run that searches the library is told of each asset's uses and of unusedOnly (#2022), 70 bytes measured on
   * the section run. Made room for the same way.
   */
  const ASSET_USES_BYTES = 70;
  /**
   * A clarification choice that says what it entails (#2537): request_clarification takes each choice as a label or
   * { label, description }, in its grammar, its signature and its brief, 261 bytes measured on the section run.
   */
  const CHOICES_BYTES = 270;
  /**
   * A Hero's two buttons as parts of their own (#2892): the section run's style tool names them in its part list and
   * its schema, 50 bytes measured on the section run.
   */
  const BUTTON_PARTS_BYTES = 50;
  /**
   * The Split hero's Proportions (5-7, 6-6, 7-5 or 4-8 columns of the site's grid) and its Copy and Image container
   * parts (#4903): the section run's style tool names them in its part list and its schema, 201 bytes measured on the
   * section run.
   */
  const SPLIT_HERO_GRID_BYTES = 210;
  /**
   * request_tools (#2342): the groups of tools a request may ask for in any language, in a small model's grammar, its
   * signature and its brief, 608 bytes measured on the section run; and the domains a small model asks for itself
   * (#3863), Undo and Redo and find and replace on that run, 50 more.
   */
  const REQUEST_TOOLS_BYTES = 670;
  /**
   * The selected Hero's Heading entrance (#3503): its value in the selection and its choices in the grammar, 100 bytes
   * measured on the section run.
   */
  const HEADING_ENTRANCE_BYTES = 100;
  /**
   * The motion style the site takes from its theme (#3510): the site's style with its source, and the selected section's
   * entrance now coming from it, 55 bytes measured on the section run.
   */
  const THEME_MOTION_BYTES = 60;
  /**
   * Parallax (#3494): one more style property, named in the style tool's grammar and its brief, 20 bytes measured on
   * the section run.
   */
  const PARALLAX_BYTES = 20;
  /**
   * The four offsets, float and clear in the style tools in place of one offset (#4604): their names, 64 bytes measured
   * on the section run and 65 on the part run. Made room for the same way.
   */
  const POSITION_BYTES = 65;
  const BUDGETS = {
    // The site runs offer every catalogue section to insert, so a new section (the Carousel's ~830 bytes) grows them.
    // They also start with the open page's sections (#513): about 1 KB for the starter's eight-section home page.
    site: {
      code: false,
      baseline: 42_641,
      budget: 32_400 + AUDIT_BYTES + PAGE_COPY_BYTES + SEO_BYTES + THEME_BYTES + PALETTE_BYTES + REFS_BYTES,
      audit: AUDIT_BYTES,
      frosted: 0,
      copy: PAGE_COPY_BYTES,
      seo: SEO_BYTES,
      background: 0,
      theme: THEME_BYTES,
      keep: 0,
      palette: PALETTE_BYTES,
      container: 0,
      refs: REFS_BYTES,
      source: 0,
      grid: 0,
      easing: 0,
      widen: 0,
      start: 0,
      themeCode: 0,
      uses: 0,
      choices: 0,
      parts: 0,
      tools: 0,
      entrance: 0,
      parallax: 0,
      effects: 0
    },
    'site (code)': {
      code: true,
      baseline: 44_027,
      budget:
        33_700 + AUDIT_BYTES + PAGE_COPY_BYTES + SEO_BYTES + THEME_BYTES + PALETTE_BYTES + REFS_BYTES + SOURCE_BYTES + THEME_CODE_BYTES,
      audit: AUDIT_BYTES,
      frosted: 0,
      copy: PAGE_COPY_BYTES,
      seo: SEO_BYTES,
      background: 0,
      theme: THEME_BYTES,
      keep: 0,
      palette: PALETTE_BYTES,
      container: 0,
      refs: REFS_BYTES,
      source: SOURCE_BYTES,
      grid: 0,
      easing: 0,
      widen: 0,
      start: 0,
      themeCode: THEME_CODE_BYTES,
      uses: 0,
      choices: 0,
      parts: 0,
      tools: 0,
      entrance: 0,
      parallax: 0,
      effects: 0
    },
    // A page run (#513) is measured against the site run it was before it had a scope of its own. It offers the page
    // tool and the few operations that remove, move or set the page's own settings, but nothing site-wide.
    page: {
      code: false,
      baseline: 42_641,
      budget: 31_700 + PAGE_AUDIT_BYTES + PAGE_COPY_BYTES + PAGE_SEO_BYTES + KEEP_BYTES + REFS_BYTES + WIDEN_BYTES,
      audit: PAGE_AUDIT_BYTES,
      frosted: 0,
      copy: PAGE_COPY_BYTES,
      seo: PAGE_SEO_BYTES,
      background: 0,
      theme: 0,
      keep: KEEP_BYTES,
      palette: 0,
      container: 0,
      refs: REFS_BYTES,
      source: 0,
      grid: 0,
      easing: 0,
      widen: WIDEN_BYTES,
      start: 0,
      themeCode: 0,
      uses: 0,
      choices: 0,
      parts: 0,
      tools: 0,
      entrance: 0,
      parallax: 0,
      effects: 0
    },
    // A small model's selection style tool offers the core properties alone until the run asks for advanced_styles
    // (#5306): background layers, grid flow and areas, filters and blend modes, outlines, corners, pointers, font features,
    // clip shapes, row sizes, text columns, transforms, text effects and transitions no longer take room in the first
    // request of the section and part runs.
    section: {
      code: false,
      baseline: 12_723,
      budget:
        9_700 +
        ASSET_USES_BYTES +
        CHOICES_BYTES +
        FROSTED_BYTES +
        COPY_BYTES +
        CONTAINER_BYTES +
        START_BYTES +
        BUTTON_PARTS_BYTES +
        SPLIT_HERO_GRID_BYTES +
        REQUEST_TOOLS_BYTES +
        HEADING_ENTRANCE_BYTES +
        PARALLAX_BYTES +
        THEME_MOTION_BYTES +
        POSITION_BYTES,
      audit: 0,
      frosted: FROSTED_BYTES,
      copy: COPY_BYTES,
      seo: 0,
      background: 0,
      theme: 0,
      keep: 0,
      palette: 0,
      container: CONTAINER_BYTES,
      refs: 0,
      source: 0,
      grid: 0,
      easing: 0,
      widen: 0,
      start: START_BYTES,
      themeCode: 0,
      uses: ASSET_USES_BYTES,
      choices: CHOICES_BYTES,
      parts: BUTTON_PARTS_BYTES + SPLIT_HERO_GRID_BYTES,
      tools: REQUEST_TOOLS_BYTES,
      entrance: HEADING_ENTRANCE_BYTES + THEME_MOTION_BYTES,
      parallax: PARALLAX_BYTES,
      effects: 0
    },
    part: {
      code: false,
      baseline: 10_001,
      budget: 7_550 + CHOICES_BYTES + FROSTED_BYTES + COPY_BYTES + CONTAINER_BYTES + START_BYTES + REQUEST_TOOLS_BYTES + POSITION_BYTES,
      audit: 0,
      frosted: FROSTED_BYTES,
      copy: COPY_BYTES,
      seo: 0,
      background: 0,
      theme: 0,
      keep: 0,
      palette: 0,
      container: CONTAINER_BYTES,
      refs: 0,
      source: 0,
      grid: 0,
      easing: 0,
      widen: 0,
      start: START_BYTES,
      themeCode: 0,
      uses: 0,
      choices: CHOICES_BYTES,
      parts: 0,
      tools: REQUEST_TOOLS_BYTES,
      entrance: 0,
      parallax: 0,
      effects: 0
    },
    ask: {
      code: false,
      baseline: 13_138,
      budget: 9_600 + AUDIT_BYTES + ASK_CHECKS_BYTES,
      audit: AUDIT_BYTES,
      frosted: 0,
      copy: 0,
      seo: 0,
      background: 0,
      theme: 0,
      keep: 0,
      palette: 0,
      container: 0,
      refs: 0,
      source: 0,
      grid: 0,
      easing: 0,
      widen: 0,
      start: 0,
      themeCode: 0,
      uses: 0,
      choices: 0,
      parts: 0,
      tools: 0,
      entrance: 0,
      parallax: 0,
      effects: 0
    },
    'ask (code)': {
      code: true,
      baseline: 13_736,
      budget: 10_100 + AUDIT_BYTES + ASK_CHECKS_BYTES,
      audit: AUDIT_BYTES,
      frosted: 0,
      copy: 0,
      seo: 0,
      background: 0,
      theme: 0,
      keep: 0,
      palette: 0,
      container: 0,
      refs: 0,
      source: 0,
      grid: 0,
      easing: 0,
      widen: 0,
      start: 0,
      themeCode: 0,
      uses: 0,
      choices: 0,
      parts: 0,
      tools: 0,
      entrance: 0,
      parallax: 0,
      effects: 0
    }
  } as const;
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');

  /**
   * The first request a constrained run of this kind sends, with the selection it was sent: made once for each kind,
   * for the test of what it sends and the test of its budget. With `groups`, the one after it asks for them with
   * request_tools (#5496).
   */
  const sentFirst = new Map<string, ReturnType<typeof sendFirst>>();
  const firstRequest = (label: string, code: boolean, groups?: string[]) => {
    const key = `${label}:${code}:${(groups ?? []).join(',')}`;
    if (!sentFirst.has(key)) sentFirst.set(key, sendFirst(label, code, groups));
    return sentFirst.get(key)!;
  };
  const sendFirst = async (label: string, code: boolean, groups?: string[]) => {
    const sentBefore = server.requests.length;
    const { session, run } = await setup({ toolMode: 'constrained-json' }, {}, code);
    const home = session.state.pages[session.state.site.homePageId];
    const section = home.nodes[home.rootIds[0]] as { id: string; definitionId: string };
    const def = session.state.components[section.definitionId];
    // The two selections the editor sends: a whole section, and one part of it.
    const selection: ElementRef | null =
      label === 'section'
        ? { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: section.id }
        : label === 'part'
          ? { owner: { kind: 'page', id: home.id }, instancePath: [section.id], nodeId: def.parts.heading.nodeId, partId: 'heading' }
          : null;
    server.script(
      ...(groups ? [envelopeReply('request_tools', { groups }, 'Getting the tools')] : []),
      envelopeReply('finish', { message: 'Done.' })
    );
    await run(
      'Hello',
      selection,
      selection ? 'Hero' : null,
      label.startsWith('ask') ? 'ask' : undefined,
      undefined,
      label === 'page' ? 'page' : undefined
    );
    const body = server.requests.slice(sentBefore).filter((r) => r.method === 'POST')[groups ? 1 : 0]!.body;
    return { body, home, selection };
  };

  const keepsWithinBudget = async (
    label: string,
    {
      code,
      baseline,
      budget,
      audit,
      frosted,
      copy,
      seo,
      background,
      theme,
      keep,
      palette,
      container,
      refs,
      source,
      grid,
      easing,
      widen,
      start,
      themeCode,
      uses,
      choices,
      parts,
      tools,
      entrance,
      parallax,
      effects
    }: (typeof BUDGETS)[keyof typeof BUDGETS]
  ) => {
    const { body } = await firstRequest(label, code);
    const sent = { messages: bytes(body.messages), response_format: bytes(body.response_format) };
    const total = sent.messages + sent.response_format;
    expect(total, JSON.stringify(sent)).toBeLessThanOrEqual(budget);
    expect(
      1 -
        (total -
          audit -
          frosted -
          copy -
          seo -
          background -
          theme -
          keep -
          palette -
          container -
          refs -
          source -
          grid -
          easing -
          widen -
          start -
          themeCode -
          uses -
          choices -
          parts -
          tools -
          entrance -
          parallax -
          effects) /
          baseline,
      JSON.stringify(sent)
    ).toBeGreaterThan(0.24);
  };
  const sendsWhatItNeeds = async (
    label: string,
    { code, audit, seo, background, theme, keep, palette, container, source, grid, start, effects }: (typeof BUDGETS)[keyof typeof BUDGETS]
  ) => {
    const { body: first, home, selection } = await firstRequest(label, code);
    // A small site run's first step offers none of the site's brand or search settings (#5496): they come once it asks
    // for them, and their room is measured there.
    const site = label.startsWith('site');
    if (site)
      for (const name of ['"audit_seo"', '"update_page_seo"', '"update_site_seo"', '"update_site_brand"'])
        expect(JSON.stringify(first.response_format).includes(name), `${label}: ${name}`).toBe(false);
    // The first step itself is still the strict grammar in its compact form.
    expect(first.response_format.type).toBe('json_schema');
    expect(JSON.stringify(first.response_format.json_schema.schema)).not.toContain('"type":"string","enum"');
    expect(findForbiddenShapes(first.response_format.json_schema.schema)).toEqual([]);
    const ask = label.startsWith('ask');
    if (ask) {
      for (const name of ['audit_seo', 'inspect_layout', 'validate_project'])
        expect(JSON.stringify(first.response_format)).not.toContain('"' + name + '"');
      expect(JSON.stringify(first.response_format)).toContain('"read_builder_help"');
    }
    const body = site
      ? (await firstRequest(label, code, ['brand', 'seo'])).body
      : ask
        ? (await firstRequest(label, code, ['seo', 'checks'])).body
        : first;
    if (ask) {
      for (const name of ['inspect_layout', 'validate_project']) expect(JSON.stringify(body.response_format)).toContain('"' + name + '"');
    }
    // The room is made only where the tool is offered.
    expect(JSON.stringify(body.response_format).includes('"audit_seo"'), label).toBe(audit > 0);
    expect(JSON.stringify(body.response_format).includes('"backgroundImage"'), label).toBe(background > 0);
    // Its tiling is in the grammar with it (#1137): the fill and one tile's width.
    for (const id of ['"tile"', '"tileSize"']) expect(JSON.stringify(body.response_format).includes(id), label).toBe(background > 0);
    for (const id of ['"gridAutoFlow"', '"gridAutoRows"']) expect(JSON.stringify(body.response_format).includes(id), label).toBe(grid > 0);
    expect(JSON.stringify(body.response_format).includes('"columnStart"'), label).toBe(start > 0);
    for (const id of ['"outlineOffset"', '"hue-rotate"'])
      expect(JSON.stringify(body.response_format).includes(id), label).toBe(effects > 0);
    for (const scope of ['"cq-narrow"', '"cq-medium"', '"cq-wide"'])
      expect(JSON.stringify(body.response_format).includes(scope), label).toBe(container > 0);
    const actions = (
      body.response_format.json_schema.schema.properties.action.anyOf as Array<{ properties: { tool: { enum: string[] } } }>
    ).flatMap((b) => b.properties.tool.enum);
    expect(actions.includes('update_page_seo'), label).toBe(seo > 0);
    expect(actions.includes('update_site_seo'), label).toBe(label.startsWith('site'));
    expect(actions.includes('apply_source_patch'), label).toBe(source > 0);
    expect(JSON.stringify(body.response_format).includes('"node.removeKeepContent"'), label).toBe(keep > 0);
    // The compact grammar drops the theme field's description, so the brand brief is what says what a switch does.
    expect(JSON.stringify(body.response_format).includes('"theme":{"enum":["modern"]}'), label).toBe(theme > 0);
    expect(JSON.stringify(body.messages).includes('Switch the theme (the whole design; content stays)'), label).toBe(theme > 0);
    expect(JSON.stringify(body.response_format).includes('"paletteMood":{"enum":["neutral","tinted","warm","high-contrast"]}'), label).toBe(
      palette > 0
    );
    expect(
      JSON.stringify(body.messages).includes(
        'paletteMood re-colors the whole site from it, or from the current brand; an accentColor sent stays'
      ),
      label
    ).toBe(palette > 0);
    // Still the strict grammar, in its compact form, and the context unindented, with all it said before.
    expect(body.response_format.type).toBe('json_schema');
    expect(JSON.stringify(body.response_format.json_schema.schema)).not.toContain('"type":"string","enum"');
    expect(findForbiddenShapes(body.response_format.json_schema.schema)).toEqual([]);
    const context = JSON.parse(/<editor_context>\n(\{.*\})\n<\/editor_context>/s.exec(first.messages.at(-1).content)![1]);
    expect(context.selection === null, label).toBe(!selection);
    if (selection) expect(context.selection.currentProps ?? context.selection.node.props).toHaveProperty('heading');
    expect(context.allowedScope, label).toMatch(
      label.startsWith('ask')
        ? /^nothing: this is a read-only question$/
        : label === 'section'
          ? /^only Hero \(.*\) unless the user approves more via request_wider_scope$/
          : label === 'part'
            ? /^only the selected part "heading" of Hero/
            : label === 'page'
              ? /^only the Home page \(page pg_\w+\): its sections and its own settings/
              : /^whole site$/
    );
    // An edit that may change the page starts with its sections; one about a selection starts from the selection.
    expect(Array.isArray(context.currentPage.sections), label).toBe(label === 'page' || label.startsWith('site'));
    if (Array.isArray(context.currentPage.sections))
      expect(context.currentPage.sections.map((x: { id: string }) => x.id)).toEqual(home.rootIds);
    // A question can still be about code; an edit run without code has no code tool to explain.
    expect('customCode' in context, label).toBe(code || label.startsWith('ask'));
  };
  it.each(Object.entries(BUDGETS))('sends the %s run the tools, grammar and context it needs, in their compact form', sendsWhatItNeeds);
  it.each(Object.entries(BUDGETS))('keeps the %s run within its budget', keepsWithinBudget);

  it('makes the same change from a constrained reply as from a native call', async () => {
    const results: unknown[] = [];
    for (const toolMode of ['constrained-json', 'native'] as const) {
      const sentBefore = server.requests.length;
      const { session, run } = await setup({ toolMode });
      const home = session.state.pages[session.state.site.homePageId];
      const ref: ElementRef = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] };
      const args = { props: { heading: 'Sharper', image: { assetId: null, alt: 'A calm room' } }, variants: { tone: 'muted' } };
      server.script(
        ...(toolMode === 'native'
          ? [toolCallReply('update_selected_props', args), textReply('Done.')]
          : [envelopeReply('update_selected_props', args), envelopeReply('finish', { message: 'Done.' })])
      );
      const { result } = await run('Tighten this headline', ref, 'Hero');
      expect(result?.status, toolMode).toBe('completed');
      // Each in its own form: signatures in the prompt and a grammar, or native tools and the toured prompt.
      const first = server.requests.slice(sentBefore).find((r) => r.method === 'POST')!.body;
      if (toolMode === 'native')
        expect([first.tools?.length > 0, first.messages[0].content.includes('- update_selected_props changes its content')]).toEqual([
          true,
          true
        ]);
      else
        expect([first.tools, first.response_format.type, first.messages[0].content.includes('\n- update_selected_props {props:')]).toEqual([
          undefined,
          'json_schema',
          true
        ]);
      const node = session.state.pages[home.id].nodes[home.rootIds[0]] as {
        props: Record<string, unknown>;
        variants?: Record<string, string>;
      };
      results.push({ heading: node.props.heading, image: node.props.image, tone: node.variants?.tone });
    }
    expect(results[0]).toEqual({ heading: 'Sharper', image: { assetId: null, alt: 'A calm room' }, tone: 'muted' });
    expect(results[1]).toEqual(results[0]);
  });

  it("sets a page's search settings and the site's identity and crawler policy from a constrained reply as from a native call (#598)", async () => {
    const results: unknown[] = [];
    const ajv = new Ajv2020({ strict: false });
    const pageArgs = { pageId: '/about/', seoTitle: 'About Riverside', noindex: true, socialImage: '' };
    // Crawlers go as rows, which the grammar can hold and the tool turns into the policy's list by name.
    const siteArgs = {
      baseUrl: 'https://riverside.example',
      identity: { kind: 'Person', name: 'Ana Riverside', sameAs: ['https://github.com/ana-riverside'], geo: null },
      crawlerPolicy: {
        preset: 'custom',
        overrides: [
          { token: 'GPTBot', access: 'disallow' },
          { token: 'ClaudeBot', access: 'allow' }
        ],
        disallowPaths: ['/drafts/'],
        noAiMeta: null
      }
    };
    for (const toolMode of ['constrained-json', 'native'] as const) {
      const sentBefore = server.requests.length;
      const { session, run } = await setup({ toolMode });
      server.script(
        ...(toolMode === 'native'
          ? [
              toolCallReply('request_tools', { groups: ['seo'] }, { id: 'call_seo' }),
              toolCallReply('update_page_seo', pageArgs),
              toolCallReply('update_site_seo', siteArgs),
              textReply('Done.')
            ]
          : [
              envelopeReply('request_tools', { groups: ['seo'] }, 'Getting the search settings tools'),
              envelopeReply('update_page_seo', pageArgs),
              envelopeReply('update_site_seo', siteArgs),
              envelopeReply('finish', { message: 'Done.' })
            ])
      );
      const { result } = await run('Make the site findable');
      expect(result?.status, toolMode).toBe('completed');
      // Each reply is one the model could really have sent: it fits the grammar, or the tool's own schema, as sent in the
      // step after the run asked for the search settings' tools (#5496).
      const first = server.requests.slice(sentBefore).filter((r) => r.method === 'POST')[1]!.body;
      for (const [tool, args] of [
        ['update_page_seo', pageArgs],
        ['update_site_seo', siteArgs]
      ] as const) {
        if (toolMode === 'constrained-json') {
          expect(first.messages[0].content).toContain(`\n- ${tool} {`);
          const fits = ajv.validate(first.response_format.json_schema.schema, { brief_status: 'Working', action: { tool, args } });
          expect(fits, `${tool}: ${JSON.stringify(ajv.errors)}`).toBe(true);
          // Without the tool's own branch the same reply would not fit, so the grammar is what admits it.
          const others = structuredClone(first.response_format.json_schema.schema);
          others.properties.action.anyOf = others.properties.action.anyOf.filter(
            (b: { properties: { tool: { enum: string[] } } }) => !b.properties.tool.enum.includes(tool)
          );
          expect(ajv.validate(others, { brief_status: 'Working', action: { tool, args } }), tool).toBe(false);
        } else {
          const offered = (first.tools as Array<{ function: { name: string; parameters: object } }>).find((t) => t.function.name === tool);
          expect(offered, tool).toBeDefined();
          expect(ajv.validate(offered!.function.parameters, args), `${tool}: ${JSON.stringify(ajv.errors)}`).toBe(true);
        }
      }
      if (toolMode === 'constrained-json') expect(findForbiddenShapes(first.response_format.json_schema.schema)).toEqual([]);
      const site = session.state.site;
      const about = Object.values(session.state.pages).find((pg) => pg.route === '/about/')!;
      results.push({
        page: { title: about.seo.title, noindex: about.seo.noindex },
        baseUrl: site.baseUrl,
        identity: site.identity,
        crawlerPolicy: site.crawlerPolicy,
        revision: session.revision
      });
    }
    expect(results[0]).toEqual({
      page: { title: 'About Riverside', noindex: true },
      baseUrl: 'https://riverside.example',
      identity: { kind: 'Person', name: 'Ana Riverside', sameAs: ['https://github.com/ana-riverside'] },
      crawlerPolicy: { preset: 'custom', overrides: { GPTBot: 'disallow', ClaudeBot: 'allow' }, disallowPaths: ['/drafts/'] },
      revision: 2
    });
    expect(results[1]).toEqual(results[0]);
  });
});

describe("a component's design on a small model (#360)", () => {
  const posts = () => server.requests.filter((r) => r.method === 'POST').map((r) => r.body);
  const grammar = (body: Record<string, any>) => JSON.stringify(body.response_format.json_schema.schema);

  /** The Split hero (the managed design of its contract) copied for editing everywhere, as the editor makes one. */
  async function editEverywhere(session: ProjectSession) {
    const home = session.state.pages[session.state.site.homePageId];
    const made = await session.apply(
      {
        operations: [
          { type: 'component.fork', definitionId: (home.nodes[home.rootIds[0]] as unknown as { definitionId: string }).definitionId }
        ]
      },
      { label: 'Edit everywhere', source: 'user' }
    );
    const id = (made.results![0] as { definitionId: string }).definitionId;
    return { id, owner: { kind: 'component' as const, id } };
  }

  it('adds a property, binds a condition to it, exposes a part and styles a variant option, without apply_operations', async () => {
    const { session, run } = await setup({}, {}, false, 'local', 'business', false, ['hero.split']);
    const { id } = await editEverywhere(session);
    const before = structuredClone(session.state.components[id]);
    server.script(
      envelopeReply('manage_component_prop', {
        change: { action: 'add', prop: 'showButtons', label: 'Show buttons', type: 'boolean', default: true }
      }),
      envelopeReply('bind_definition_field', { nodeId: 'actions', field: 'when', binding: { $prop: 'showButtons' } }),
      envelopeReply('edit_definition_node', { nodeId: 'content', exposeAsPart: { partId: 'copy', label: 'Copy' } }),
      envelopeReply('style_definition_element', {
        partId: 'copy',
        variant: { axis: 'tone', option: 'muted' },
        scope: 'phone',
        styles: [{ property: 'gap', value: { token: 'space.lg' } }]
      }),
      envelopeReply('finish', { message: 'Added a Show buttons switch, a Copy part and a muted phone gap.' })
    );
    const { runId, result } = await run('Let authors hide the buttons, and tighten the copy on muted phones', null, null, undefined, {
      id,
      name: 'Split hero'
    });
    expect(result?.status).toBe('completed');
    expect(toolResults().some((m) => m.content.includes('Error from'))).toBe(false);
    // Every step was held to the small, closed grammar of the design's own tools, rebuilt from the design as it changed.
    const bodies = posts();
    expect(bodies).toHaveLength(5);
    for (const b of bodies) {
      expect(findForbiddenShapes(b.response_format.json_schema.schema)).toEqual([]);
      expect(grammar(b)).not.toContain('apply_operations');
      expect(grammar(b)).toContain('style_definition_element');
    }
    expect(grammar(bodies[0])).not.toContain('"showButtons"');
    expect(grammar(bodies[1])).toContain('"showButtons"');
    expect(grammar(bodies[3])).toContain('"copy"');
    const def = session.state.components[id];
    expect(def.properties.showButtons).toMatchObject({ type: 'boolean', label: 'Show buttons', default: true });
    expect(def.tree!.nodes.actions.when).toEqual({ $prop: 'showButtons' });
    expect(def.parts.copy).toMatchObject({ nodeId: 'content', label: 'Copy' });
    expect(def.variantAxes!.tone.options.muted.styles).toMatchObject({ content: { phone: { gap: { token: 'space.lg' } } } });
    // Only the muted option's rule: the base style and the other options are as they were.
    expect(def.tree!.nodes.content.styles).toEqual(before.tree!.nodes.content.styles);
    expect(def.variantAxes!.tone.options.inverse).toEqual(before.variantAxes!.tone.options.inverse);
    // One undo takes the whole request back.
    expect((await session.undoGroup(runId)).ok).toBe(true);
    expect(session.state.components[id]).toEqual(before);
  });

  it('tells a small model to read shortened text whole before it rewrites it', async () => {
    const { session, run } = await setup({}, {}, false, 'local', 'business', false, ['hero.split']);
    const { id, owner } = await editEverywhere(session);
    const long = `${'Every room is made by hand from local timber and finished with natural oils. '.repeat(5)}The end.`;
    expect(
      (
        await session.apply(
          {
            operations: [
              { type: 'node.setBinding', owner, nodeId: 'lead', field: 'text', binding: null },
              { type: 'node.setContent', owner, nodeId: 'lead', field: 'text', value: long }
            ]
          },
          { label: 'Long lead', source: 'user' }
        )
      ).ok
    ).toBe(true);
    server.script(envelopeReply('finish', { message: 'Nothing to change.' }));
    await run('Fix the typo at the end of the intro', { owner, instancePath: [], nodeId: 'content' }, 'Content', undefined, {
      id,
      name: 'Split hero'
    });
    const first = posts()[0];
    expect(grammar(first)).toContain('inspect_element');
    expect(first.messages[0].content).toContain('read text shown shortened (ending in …) whole with inspect_element');
  });

  it('keeps a node selected in the design to what is inside it', async () => {
    const { session, run } = await setup({}, {}, false, 'local', 'business', false, ['hero.split']);
    const { id, owner } = await editEverywhere(session);
    server.script(
      envelopeReply('manage_component_prop', {
        change: { action: 'add', prop: 'headline', label: 'Headline', type: 'string', default: 'Made by hand' }
      }),
      envelopeReply('bind_definition_field', { nodeId: 'heading', field: 'text', binding: { $prop: 'headline' } }),
      // The text of a bound heading is the default every placement without its own value shows: more than the selection.
      envelopeReply('edit_definition_node', { nodeId: 'heading', content: { text: 'Hello' } }),
      envelopeReply('edit_definition_node', { nodeId: 'content', exposeAsPart: { partId: 'copy', label: 'Copy' } }),
      envelopeReply('style_definition_element', {
        variant: { axis: 'layout', option: 'media-start' },
        scope: 'base',
        styles: [{ property: 'gap', value: { token: 'space.lg' } }]
      }),
      envelopeReply('finish', { message: 'Bound the heading to a new Headline field.' })
    );
    const { result } = await run('Give the heading its own field', { owner, instancePath: [], nodeId: 'content' }, 'Content', undefined, {
      id,
      name: 'Split hero'
    });
    expect(result?.status).toBe('completed');
    const first = posts()[0];
    // The node selected and what is inside it: nothing beside it is offered, and the contract only grows.
    expect(grammar(first)).not.toContain('"media"');
    // The binding is held to the grammar sent after the property was added, which offers it.
    expect(grammar(first)).not.toContain('"headline"');
    expect(grammar(posts()[1])).toContain('"headline"');
    expect(grammar(first)).not.toContain('"remove"');
    expect(grammar(first)).not.toContain('apply_operations');
    // Each later request replays the conversation, so the one refusal is counted once.
    const refused = [
      ...new Set(
        toolResults()
          .filter((m) => m.content.includes('Error from'))
          .map((m) => m.content)
      )
    ];
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/edit_definition_node[\s\S]*SCOPE_MISMATCH[\s\S]*every placement of this component without its own value/);
    const def = session.state.components[id];
    expect((def.tree!.nodes.heading as { text?: unknown }).text).toEqual({ $prop: 'headline' });
    expect(def.properties.headline.default).toBe('Made by hand');
    expect(def.parts.copy.nodeId).toBe('content');
    expect(def.variantAxes!.layout.options['media-start'].styles).toMatchObject({ content: { base: { gap: { token: 'space.lg' } } } });
  });
});

describe('a request that fails on the local setup (#83)', () => {
  const rejected = (message: string) => ({ status: 400, body: JSON.stringify({ error: { message } }) });

  it('says nothing changed and points to AI settings when no server answers, asking it only once', async () => {
    const port = await closedPort();
    let tries = 0;
    const counted: typeof fetch = (...args) => (tries++, fetch(...args));
    const { session, run, header } = await setup({ baseURL: `http://127.0.0.1:${port}/v1` }, { fetch: counted });
    const before = headerName(session, header);
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({ status: 'failed', repair: 'settings', canUndo: false });
    expect(result?.summary).toMatch(
      /^The AI request failed: Could not connect to a model server at .+ Is your local server running\? Nothing in the site was changed\.$/
    );
    // Not retried with backoff: a server that is not running will not start in the meantime.
    expect(tries).toBe(1);
    expect(headerName(session, header)).toBe(before);
  });

  it('does the same for a listed model that rejects the chat request', async () => {
    const { session, run, header } = await setup();
    const before = headerName(session, header);
    // Refused with the compact schema and again with the full one (#364).
    server.script(rejected('studio-b cannot generate chat completions'), rejected('studio-b cannot generate chat completions'));
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({
      status: 'failed',
      repair: 'settings',
      summary: 'The AI request failed: studio-b cannot generate chat completions Nothing in the site was changed.'
    });
    expect(headerName(session, header)).toBe(before);
  });

  it("offers no setup fix for a failure that is the request's own, such as a request too large for the server", async () => {
    const { run } = await setup();
    server.script({ status: 413, body: JSON.stringify({ error: { message: 'Payload too large' } }) });
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({ status: 'failed', summary: 'The AI request failed: Payload too large' });
    expect(result?.repair).toBeUndefined();
  });

  it('says the project was restored when the model failed after changing it', async () => {
    const { session, run, header } = await setup();
    const before = headerName(session, header);
    server.script(
      brandGroup(),
      envelopeReply('update_site_brand', rename('Harbor Coffee'), 'Renaming the site'),
      rejected('the model crashed'),
      rejected('the model crashed')
    );
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({
      status: 'failed',
      repair: 'settings',
      summary: 'The AI request failed: the model crashed The project was restored to how it was before this request.'
    });
    expect(headerName(session, header)).toBe(before);
  });

  it('carries the repair of a setup error found before the request starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-local-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const events: AiEvent[] = [];
    const waiter = idleWaiter();
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ error: 'Connected, but the server has no models loaded.', repair: 'settings' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: waiter.onBusyChange,
      codeEnabled: async () => true
    });
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    expect((await orch.send('Add a page', ctx)).ok).toBe(true);
    await waiter.idle(orch);
    const result = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result;
    expect(result).toMatchObject({
      status: 'failed',
      repair: 'settings',
      summary: 'Connected, but the server has no models loaded. Nothing in the site was changed.'
    });
    // A question could never change anything, so it does not say so.
    expect((await orch.send('Which pages are there?', { ...ctx, mode: 'ask' })).ok).toBe(true);
    await waiter.idle(orch);
    const asked = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result;
    expect(asked).toMatchObject({ status: 'failed', repair: 'settings', summary: 'Connected, but the server has no models loaded.' });
  });
});

describe('the open page in the first request (#513)', () => {
  it("fits a long page's sections into an eighth of the window, and lists each one it shows whole", () => {
    let state = createStarterState('business', 'Test', false);
    const home = state.site.homePageId;
    // Thirty sections, most with headings longer than a glance shows, in a script that costs about a token a character.
    const heading = '長い見出しの文章'.repeat(10);
    state = applyOperations(
      state,
      Array.from({ length: 22 }, () => ({
        type: 'node.insert' as const,
        owner: { kind: 'page' as const, id: home },
        componentId: 'intro.page',
        props: { heading }
      }))
    ).state;
    const roots = state.pages[home].rootIds;
    expect(roots).toHaveLength(30);
    expect([pageGlanceChars(8192), pageGlanceChars(32_768), pageGlanceChars(400_000)]).toEqual([1024, 4096, 4096]);
    for (const window of [8192, 16_384, 32_768])
      for (const indent of [undefined, 1]) {
        const max = pageGlanceChars(window);
        const g = pageGlance(state, home, max, indent)!;
        const label = `${window} ${indent ?? 'compact'}`;
        expect(JSON.stringify(g, null, indent).length, label).toBeLessThanOrEqual(max);
        const shown = g.sections as Array<{ id: string; componentId: string; text?: string }>;
        // The first sections in order, each with its ID and component, and a count of the rest.
        expect(
          shown.map((x) => x.id),
          label
        ).toEqual(roots.slice(0, shown.length));
        expect(
          shown.every((x) => typeof x.componentId === 'string'),
          label
        ).toBe(true);
        expect(shown.length + ((g.omittedSections as number | undefined) ?? 0), label).toBe(30);
        expect(shown.length, label).toBeLessThanOrEqual(12);
        for (const x of shown) if (x.text) expect(x.text.length, label).toBeLessThanOrEqual(64);
      }
    // Texts go before sections do: the larger window lists twelve, with their words, each cut to 64 characters.
    const wide = pageGlance(state, home, pageGlanceChars(32_768))!;
    const listed = wide.sections as Array<{ text?: string; lists?: Array<{ prop: string; items: number }> }>;
    expect([listed.length, wide.omittedSections]).toEqual([12, 18]);
    expect(listed[0].text).toBe('Calm, considered spaces for everyday life');
    expect(listed[2].lists).toEqual([{ prop: 'items', items: 3 }]);
    const cut = pageGlance(
      applyOperations(state, [{ type: 'node.move', owner: { kind: 'page', id: home }, nodeId: roots.at(-1)!, parentId: null, index: 0 }])
        .state,
      home,
      4096
    )!;
    expect((cut.sections as Array<{ text: string }>)[0].text).toBe(`${heading.slice(0, 63)}…`);
    // Short of room even without words: fewer sections, still in order, and the rest counted.
    const tight = pageGlance(state, home, 400)!;
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(400);
    expect((tight.sections as unknown[]).length).toBeGreaterThan(0);
    expect((tight.sections as unknown[]).length).toBeLessThan(8);
    expect((tight.sections as Array<{ id: string; text?: string }>).every((x, i) => x.id === roots[i] && x.text === undefined)).toBe(true);
    expect(tight.omittedSections).toBe(30 - (tight.sections as unknown[]).length);
    // A list of posts fills itself from the collection: what it stores counts for nothing.
    const withList = structuredClone(state);
    const list = addEntryList(withList);
    const news = applyOperations(withList, [
      { type: 'node.insert', owner: { kind: 'page', id: home }, index: 0, definitionId: list }
    ]).state;
    expect((pageGlance(news, home, 4096)!.sections as Array<{ componentId: string; lists?: unknown }>)[0]).toMatchObject({
      componentId: list
    });
    expect((pageGlance(news, home, 4096)!.sections as Array<{ lists?: unknown }>)[0].lists).toBeUndefined();
    // An empty page says so in a few bytes, and a page that has gone gives nothing.
    const empty = applyOperations(state, [{ type: 'page.create', pageId: 'pg_empty001', title: 'Empty', route: '/empty/' }]).state;
    expect(pageGlance(empty, 'pg_empty001', 1024)).toEqual({ id: 'pg_empty001', title: 'Empty', route: '/empty/', sections: [] });
    expect(pageGlance(state, 'pg_gone', 1024)).toBeNull();
  });

  // Ollama's /api/show is a POST too, but no chat.
  const chatPosts = () => server.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/chat/completions'));
  /** The app's own estimate of a native request as it went out. */
  const estimateOf = (body: Record<string, any>) => {
    const tools: ToolDefinition[] = (body.tools ?? []).map((t: { function: ToolDefinition }) => t.function);
    const items = body.messages.slice(1).map((m: { content: string }) => ({ kind: 'user' as const, text: m.content }));
    return estimateRequestTokens(body.messages[0].content, tools, items);
  };

  /** A page run in this window: answered, within it, and (with `context`) told its scope and page. */
  const sendsPage = async (window: number, context = true) => {
    const before = chatPosts().length;
    const { session, run } = await setup({ contextWindow: window, toolMode: 'native' });
    server.script(textReply('It reads well.'));
    const { result } = await run('What would you change on this page?', null, null, undefined, undefined, 'page');
    expect(result?.status, String(window)).toBe('no-changes');
    const posts = chatPosts().slice(before);
    expect(posts, String(window)).toHaveLength(1);
    const body = posts[0].body;
    expect(estimateOf(body) + body.max_tokens, String(window)).toBeLessThanOrEqual(window);
    expect(body.max_tokens, String(window)).toBeGreaterThanOrEqual(1024);
    if (!context) return;
    const sent = JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(body.messages.at(-1).content)![1]);
    expect(sent.allowedScope, String(window)).toMatch(/^only the Home page/);
    expect(
      sent.currentPage.sections.map((x: { id: string }) => x.id),
      String(window)
    ).toEqual(session.state.pages[session.state.site.homePageId].rootIds);
  };
  /** The page tool of the page run last sent. */
  const pageTool = () =>
    (chatPosts().at(-1)!.body.tools as Array<{ function: ToolDefinition }>).find((t) => t.function.name === 'upsert_page_with_sections')!
      .function;
  it('sends a page run its page, with room to answer, in a 32K window', async () => {
    await sendsPage(32_768);
    // Room enough for each section's own props.
    expect((pageTool().parameters as any).properties.sections.items.oneOf.length).toBeGreaterThan(20);
  });
  // The page tool's compact form (#3862): every section in one shape, its componentId from the catalogue.
  it('answers a page run, with room to answer, in a 12K window', async () => {
    await sendsPage(12_288);
    // With room to spare for the catalogue and the page to grow: about 8,800 tokens on the business starter.
    expect(estimateOf(chatPosts().at(-1)!.body)).toBeLessThanOrEqual(10_240);
    const sections = (pageTool().parameters as any).properties.sections;
    expect(sections.items.oneOf).toBeUndefined();
    expect(sections.items.properties.componentId.enum).toEqual(expect.arrayContaining(['hero.split', 'cta.banner', 'layout.section']));
    expect(sections.description).toMatch(/read_component shows them/);
  });

  it('builds from the compact page tool, refuses a prop the section does not have, and takes the repair', async () => {
    const { session, run } = await setup({ contextWindow: 12_288, toolMode: 'native' });
    const home = session.state.site.homePageId;
    const hero = { componentId: 'hero.split', props: { heading: 'Rooms that work hard and feel calm' } };
    const first = { slug: '/', sections: [hero, { componentId: 'cta.banner', props: { heading: 'Talk to us', notAProp: 'x' } }] };
    // Only the failed section, by its index: the hero comes from the draft the refusal kept.
    const repair = { slug: '/', repair: true, sections: [{ componentId: 'cta.banner', index: 1, props: { heading: 'Talk to us today' } }] };
    server.script(
      toolCallReply('upsert_page_with_sections', first),
      toolCallReply('upsert_page_with_sections', repair),
      textReply('Updated the hero and the closing banner.')
    );
    const { result } = await run(
      'Rewrite the hero heading and change the closing banner to Talk to us today',
      null,
      null,
      undefined,
      undefined,
      'page'
    );
    expect(result?.status, result?.summary).toBe('completed');
    // Both calls are what the compact tool takes.
    const validate = new Ajv2020({ strict: false }).compile(pageTool().parameters);
    for (const args of [first, repair]) expect(validate(args), JSON.stringify(validate.errors)).toBe(true);
    const sent = (chatPosts().at(-1)!.body.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool');
    expect(JSON.parse(sent[0].content)).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    // It names the failed section's index, which the repair sends back.
    expect(sent[0].content).toMatch(/sections\[1\]|"index":\s*1|section 1\b/);
    expect(sent[0].content).toContain('notAProp');
    expect(JSON.parse(sent[1].content)).toMatchObject({ ok: true });
    const page = session.state.pages[home];
    const heading = (componentId: string) => {
      const id = page.rootIds.find(
        (r) => session.state.components[(page.nodes[r] as { definitionId: string }).definitionId]?.componentId === componentId
      )!;
      return (page.nodes[id] as unknown as { props: Record<string, unknown> }).props.heading;
    };
    expect(heading('hero.split')).toBe('Rooms that work hard and feel calm');
    expect(heading('cta.banner')).toBe('Talk to us today');
  });

  // With a brief, the refusal first leaves the brief out, and the request is measured against the 12K window before it
  // goes again: the compact form is what fits then.
  it.each([false, true])(
    'gives a page run the compact page tool once the server says its window is 12K, and answers (brief: %s)',
    async (brief) => {
      // Nothing set or reported, so the run plans for the profile's 32K and sends each section's own props; the server
      // refuses it and names its 12K window, which the compact form fits.
      const { run, session } = await setup(
        { toolMode: 'native' },
        { profile: { ...DEFAULT_LOCAL_PROFILE, toolCalling: 'native', contextWindow: 32_768 } }
      );
      if (brief)
        session.state = {
          ...session.state,
          brief: { schemaVersion: 1, description: 'A calm interiors studio. '.repeat(20), notes: 'Warm, plain words. '.repeat(40) }
        };
      server.script(llamaOverflow(14_600, 12_288), textReply('It reads well.'));
      const { result } = await run('What would you change on this page?', null, null, undefined, undefined, 'page');
      expect(result?.status, result?.summary).toBe('no-changes');
      const [refused, answered] = chatPosts()
        .slice(-2)
        .map(
          (p) =>
            (p.body.tools as Array<{ function: ToolDefinition }>).find((t) => t.function.name === 'upsert_page_with_sections')!.function
              .parameters as any
        );
      expect(refused.properties.sections.items.oneOf.length).toBeGreaterThan(20);
      expect(answered.properties.sections.items.oneOf).toBeUndefined();
      const body = chatPosts().at(-1)!.body;
      expect(estimateOf(body) + body.max_tokens).toBeLessThanOrEqual(12_288);
      expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
    }
  );
});

describe('a model fine-tuned for SiteOrigin Studio (#3862)', () => {
  const chatPosts = () => server.requests.filter((r) => r.method === 'POST');
  const minimal = { profile: { ...DEFAULT_LOCAL_PROFILE, prompt: 'minimal' as const } };
  /** The first request of a page run on this endpoint and profile, with what it was sent. */
  const pageRun = async (
    endpoint: Partial<LocalEndpoint>,
    opts: LocalAdapterOptions,
    change?: (session: ProjectSession) => void,
    mode?: ChatContext['mode']
  ) => {
    const before = chatPosts().length;
    const { session, run } = await setup(endpoint, opts);
    change?.(session);
    server.script(endpoint.toolMode === 'native' ? textReply('It reads well.') : envelopeReply('finish', { message: 'It reads well.' }));
    const { result } = await run('What would you change on this page?', null, null, mode, undefined, mode === 'ask' ? undefined : 'page');
    expect(result?.status, result?.summary).toBe('no-changes');
    const body = chatPosts()[before].body;
    return { body, session, system: body.messages[0].content as string, user: body.messages.at(-1).content as string };
  };
  const GENERIC = [
    'Theme guidance',
    'SEO: one Heading 1 per page',
    'request_clarification asks the user one question',
    'One request can take many steps'
  ];

  it('sends a page run a few lines of system message, the editor context and its tools, in their short form', async () => {
    const full = await pageRun({ toolMode: 'native', contextWindow: 12_288 }, {});
    const lean = await pageRun({ toolMode: 'native', contextWindow: 12_288 }, minimal);
    expect(estimateTokens(lean.system)).toBeLessThanOrEqual(256);
    expect(lean.system).toContain('samplePrices');
    expect(lean.system).toContain('Mark each example visibly as a sample on the page');
    expect(lean.system).toContain('tell the author to replace them');
    for (const text of GENERIC) {
      expect(full.system).toContain(text);
      expect(lean.system).not.toContain(text);
    }
    expect(lean.system).toMatch(/^You are SiteOrigin Studio's assistant\./);
    expect(lean.system).toContain('allowedScope');
    expect(lean.system).not.toMatch(/Content mode|locked: true|read-only/);
    expect(lean.system).toContain('When the user asks only for advice or ideas, give them in chat and change nothing.');
    // The same state, unindented.
    const context = /<editor_context>\n(.*)\n<\/editor_context>/s.exec(lean.user)![1];
    expect(context).not.toContain('\n');
    expect(JSON.parse(context).allowedScope).toMatch(/^only the Home page/);
    expect(JSON.parse(context).currentPage.sections.map((x: { id: string }) => x.id)).toEqual(
      lean.session.state.pages[lean.session.state.site.homePageId].rootIds
    );
    // The same tools, described in brief.
    const tools = (body: Record<string, any>) => body.tools.map((t: { function: ToolDefinition }) => t.function) as ToolDefinition[];
    expect(tools(lean.body).map((t) => t.name)).toEqual(tools(full.body).map((t) => t.name));
    const upsert = (body: Record<string, any>) => tools(body).find((t) => t.name === 'upsert_page_with_sections')!;
    expect(upsert(lean.body).description.length).toBeLessThan(upsert(full.body).description.length);
    // Each tool's short description where it has one, the full one otherwise.
    expect(upsert(lean.body).description).toBe(UPSERT_BRIEF);
    expect(tools(lean.body).every((t) => t.description.length > 0)).toBe(true);
    expect(tools(lean.body).filter((t, i) => t.description !== tools(full.body)[i].description).length).toBeGreaterThan(3);
    // The same parameters, without their descriptions (#5499): everything a value is checked against stays.
    expect(upsert(lean.body).parameters).toEqual(withoutDescriptions(upsert(full.body).parameters));
    expect(upsert(lean.body).parameters).not.toEqual(upsert(full.body).parameters);
    expect(JSON.stringify(tools(full.body).map((t) => t.parameters))).toContain('"description"');
    // Each project's own IDs differ, so every tool is checked for having no description left.
    for (const t of tools(lean.body)) expect(withoutDescriptions(t.parameters), t.name).toEqual(t.parameters);
    expect(JSON.stringify(lean.body).length).toBeLessThan(JSON.stringify(full.body).length - 4000);
  });

  it('sizes the reply beside the stripped schemas it sends, not the described ones (#5499)', async () => {
    const window = 12_288;
    const full = await pageRun({ toolMode: 'native', contextWindow: window }, {});
    const lean = await pageRun({ toolMode: 'native', contextWindow: window }, minimal);
    const estimate = (body: Record<string, any>) =>
      estimateRequestTokens(
        body.messages[0].content,
        body.tools.map((t: { function: ToolDefinition }) => t.function),
        body.messages.slice(1).map((m: { content: string }) => ({ kind: 'user' as const, text: m.content }))
      );
    const described = new Map(full.body.tools.map((t: { function: ToolDefinition }) => [t.function.name, t.function.parameters]));
    const asDescribed = {
      ...lean.body,
      tools: lean.body.tools.map((t: { function: ToolDefinition }) => ({
        function: { ...t.function, parameters: described.get(t.function.name) ?? t.function.parameters }
      }))
    };
    // The window binds: the reply was made smaller to fit beside the request.
    expect(lean.body.max_tokens).toBeLessThan(DEFAULT_LOCAL_PROFILE.maxOutput);
    expect(estimate(lean.body) + lean.body.max_tokens).toBeLessThanOrEqual(window);
    // Counted with their descriptions, the same tools would have left the reply less room than it was given.
    expect(estimate(asDescribed) + lean.body.max_tokens).toBeGreaterThan(window);
  });

  it('keeps the signatures and the closed grammar of a constrained run', async () => {
    const { body, system } = await pageRun({ toolMode: 'constrained-json' }, minimal);
    const at = system.indexOf('\n- upsert_page_with_sections ');
    expect(at).toBeGreaterThan(0);
    const base = system.slice(0, system.lastIndexOf('\n\n', at));
    const signatures = system.slice(base.length);
    expect(base).toMatch(/^You are SiteOrigin Studio's assistant\./);
    expect(estimateTokens(base)).toBeLessThanOrEqual(256);
    expect(signatures).toMatch(/- upsert_page_with_sections /);
    for (const text of GENERIC) expect(system).not.toContain(text);
    expect(body.response_format.type).toBe('json_schema');
    expect(findForbiddenShapes(body.response_format.json_schema.schema)).toEqual([]);
    expect(JSON.stringify(body.response_format)).toContain('"upsert_page_with_sections"');
  });

  it('says what the project state calls for: Content mode, locked content, the brief and open to-dos', async () => {
    const { system } = await pageRun({ toolMode: 'native', contextWindow: 32_768 }, minimal, (session) => {
      const home = session.state.site.homePageId;
      const locked = applyOperations(session.state, [
        { type: 'node.setLocked', owner: { kind: 'page', id: home }, nodeId: session.state.pages[home].rootIds[0], locked: true }
      ]).state;
      session.state = {
        ...locked,
        manifest: { ...locked.manifest, editingMode: 'content' },
        brief: { schemaVersion: 1, description: 'BRIEF-DESCRIPTION', notes: 'BRIEF-NOTES' },
        tasks: { schemaVersion: 1, items: [{ id: 'task_open001', title: 'TASK-TITLE', done: false }] }
      };
    });
    expect(system).toContain('Content mode is on');
    expect(system).toContain('locked: true');
    expect(system).toContain('BRIEF-DESCRIPTION');
    expect(system).toContain('BRIEF-NOTES');
    expect(system).toContain('TASK-TITLE');
    // Within the short form's size: a few lines, the brief and the to-dos.
    expect(estimateTokens(system)).toBeLessThanOrEqual(640);
  });

  it('tells a question it is read-only, and where it goes', async () => {
    const { system } = await pageRun({ toolMode: 'native', contextWindow: 32_768 }, minimal, undefined, 'ask');
    const { system: general } = await pageRun({ toolMode: 'native', contextWindow: 32_768 }, {}, undefined, 'ask');
    expect(estimateTokens(system)).toBeLessThan(estimateTokens(general) / 2);
    expect(system).toMatch(/^You are SiteOrigin Studio's assistant\./);
    expect(system).toContain('This is a read-only question');
    expect(system).toMatch(/compatible server/);
    expect(system).not.toContain('Finish with one or two plain sentences');
  });
});

describe('Studio Help on a local model held to a grammar (#5810)', () => {
  const EXISTING = 'importing.wordpress#existing-project';
  const library: HelpLibrary = {
    // The section for an open project offered last, so the model picks it from further down than first.
    search: async (query) => {
      const hits = searchHelp(HELP_BUNDLE, query);
      return [...hits.filter((h) => h.ref !== EXISTING), ...hits.filter((h) => h.ref === EXISTING)];
    },
    read: async (ref, locale) => readHelpSection(HELP_BUNDLE.content, ref, locale)
  };
  const posts = () => server.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/chat/completions'));
  /** The result the model was last sent, as the grammar's adapter writes it: "Result of <tool>:", its JSON, then any hint. */
  const lastResult = (req: { body: Record<string, any> }) => {
    const said = String((req.body.messages as Array<{ content: string }>).at(-1)!.content);
    return { said, result: JSON.parse(said.split('\n')[1]) as Record<string, any> };
  };
  /** A reply the grammar the request sent allows, as a server held to it could give. */
  const allowed = (req: { body: Record<string, any> }, tool: string, args: unknown, status: string) => {
    const envelope = { brief_status: status, action: { tool, args } };
    expect(new Ajv2020({ strict: false }).validate(req.body.response_format.json_schema.schema, envelope), JSON.stringify(envelope)).toBe(
      true
    );
    return envelopeReply(tool, args, status);
  };

  it('searches, reads a row past the first and answers in an 8K window, citing the section it read', async () => {
    const window = 8192;
    const { run, session } = await setup({ contextWindow: window }, {}, true, 'local', 'business', false, [], {
      library,
      locale: () => 'en'
    });
    server.script(
      (req) => allowed(req, SEARCH_HELP, { query: 'import wordpress' }, 'Searching'),
      (req) => {
        const { said, result } = lastResult(req);
        // The grammar's way on is to read one of the rows.
        expect(said).toContain(`"tool":"${READ_HELP}"`);
        const rows = result.sections as Array<{ section: string; heading?: string }>;
        const at = rows.findIndex((r) => r.heading === 'Import into this project');
        expect(at).toBeGreaterThan(0);
        return allowed(req, READ_HELP, { section: rows[at].section }, 'Reading');
      },
      (req) => {
        const { said, result } = lastResult(req);
        // A question's request changes nothing, so it is told to answer now.
        expect(said).toContain('Answer from these facts now');
        expect(said).toContain('"tool":"finish"');
        return allowed(req, 'finish', { message: String(result.text).slice(0, 200) }, 'Answering');
      }
    );
    const revision = session.revision;
    const { result } = await run('Hey, how do I import my old site from WordPress?', null, null, 'ask');
    expect(result?.status, result?.summary).toBe('no-changes');
    expect(result?.helpSources).toEqual([{ ref: EXISTING }]);
    expect(session.revision).toBe(revision);
    for (const post of posts()) {
      const grammar = JSON.stringify(post.body.response_format);
      for (const name of [SEARCH_HELP, READ_HELP]) expect(grammar).toContain(`"${name}"`);
      expect(findForbiddenShapes(post.body.response_format.json_schema.schema)).toEqual([]);
      // Room for the reply at every step, beside everything the model reads.
      const read = (post.body.messages as Array<{ content: string }>).map((m) => m.content).join('\n');
      expect(post.body.max_tokens).toBeGreaterThanOrEqual(1024);
      expect(estimateTokens(read) + post.body.max_tokens).toBeLessThanOrEqual(window);
    }
    expect(posts()).toHaveLength(3);
  });

  it('tells an edit that asks how, once it has read Help, to answer only if nothing else was asked, and records its request as sent', async () => {
    const records: ChatRecord[] = [];
    const learning: ChatRecorder = { record: (_id, record) => void records.push(record) };
    const { run, session } = await setup(
      { contextWindow: 32768 },
      {},
      true,
      'local',
      'business',
      false,
      [],
      { library, locale: () => 'en' },
      learning
    );
    server.script(
      (req) => allowed(req, SEARCH_HELP, { query: 'import wordpress' }, 'Searching'),
      (req) => {
        const rows = lastResult(req).result.sections as Array<{ section: string; heading?: string }>;
        const row = rows.find((r) => r.heading === 'Import into this project');
        expect(row).toBeDefined();
        return allowed(req, READ_HELP, { section: row!.section }, 'Reading');
      },
      (req) => {
        const { said, result } = lastResult(req);
        // An edit's request may ask for a change too: it answers now only if the read covers everything asked.
        expect(said).toContain('If that answers everything asked');
        expect(said).toContain('Otherwise do only what is left.');
        expect(said).not.toContain('Answer from these facts now');
        return allowed(req, 'finish', { message: String(result.text).slice(0, 200) }, 'Answering');
      }
    );
    const revision = session.revision;
    // Typed in Edit: Help is offered beside the edit's own tools.
    const { result } = await run('How do I import my old site from WordPress?');
    expect(result?.status, result?.summary).toBe('no-changes');
    expect(result?.helpSources).toEqual([{ ref: EXISTING }]);
    expect(session.revision).toBe(revision);
    expect(posts()).toHaveLength(3);
    // Only the adapter is told the request is an edit's: learning mode keeps the request the run made.
    const requests = records.filter((r) => r.type === 'request');
    expect(requests).toHaveLength(3);
    for (const r of requests) expect(r.request).not.toHaveProperty('edits');
  });
});
