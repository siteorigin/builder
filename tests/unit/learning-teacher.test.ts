import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChatContext, ProviderId } from '@shared/api';
import type { ChatScreenshot } from '@shared/chat-screenshots';
import type { ProjectState } from '@shared/types';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { placeSplitHero } from './fixtures/definition-tools-designs';
import { Orchestrator } from '@agent/orchestrator';
import { siteOriginCapabilities } from '@agent/siteorigin';
import { wireTools } from '@agent/student-wire';
import { exportTeacher } from '@agent/learning-export';
import { applyContextBudget, estimateRequestTokens } from '@agent/budget';
import {
  studentModel,
  teacherCapabilities,
  teacherFor,
  teacherRefusal,
  teacherTools,
  toolsDigest,
  type TeacherTarget
} from '@agent/teacher';
import { DeviceModels } from '../../src/main/on-device';
import { type DeviceInput } from '@agent/on-device';
import { withoutDescriptions } from '@agent/wire-schema';
import { REQUEST_TOOLS_BRIEF, REQUEST_TOOLS_DESCRIPTION, requestToolsTool } from '@agent/tool-groups';
import type { ChatRecord, ChatRecorder } from '@agent/learning';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent, ToolDefinition } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { LearningRecorder, PROJECT_MARKER, openLearning, readLearningConfig, type LearningConfig } from '../../src/main/learning';

type Turn = () => ModelEvent[];

/** Replays scripted turns, as a model with `caps` would be asked them: no provider is reached. */
class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: ModelCapabilities
  ) {}
  capabilities() {
    return this.caps;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn() : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

/** What a frontier model can do, as the cloud adapters report it. */
const FRONTIER: ModelCapabilities = {
  toolCalling: 'native',
  streaming: true,
  strictSchemas: true,
  parallelToolCalls: true,
  contextWindowTokens: 200_000,
  maxOutputTokens: 32_000,
  contextWindowKnown: true,
  vision: true,
  prompt: 'full',
  toolSelection: 'all'
};
/** The same frontier model at the hosted tier's window, sent the full prompt as any frontier model is. */
const FULL_PROGRESSIVE: ModelCapabilities = { ...siteOriginCapabilities(), prompt: 'full' };

const dirs: string[] = [];
const scratch = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const APP = { name: 'SiteOrigin Builder', version: '0.1.0', commit: 'a1b2c3d4e5' };

const lines = (dir: string): Array<ChatRecord & Record<string, any>> =>
  readdirSync(dir)
    .filter((n) => n.endsWith('.jsonl'))
    .sort()
    .flatMap((n) =>
      readFileSync(join(dir, n), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    );

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SHOT: ChatScreenshot = {
  id: 's_oneoneon',
  mediaType: 'image/png',
  width: 400,
  height: 200,
  page: { id: 'p_home', title: 'Home', route: '/' },
  viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
  region: { x: 10, y: 620, width: 400, height: 200 },
  capturedAt: '2026-12-07T00:00:00.000Z'
};

/**
 * One run of `text` on a copy of `state`, sent to `provider` with `caps`, recorded by `learning` when given. With
 * `describer`, the app offers an image describer as the main process does: none for a chat on the hosted tier.
 */
async function runOn(
  state: ProjectState,
  provider: ProviderId,
  caps: ModelCapabilities,
  turns: Turn[],
  text: string,
  opts: {
    learning?: ChatRecorder | null;
    context?: Partial<ChatContext>;
    describer?: boolean;
    before?: (session: ProjectSession) => void;
  } = {}
) {
  const session = await ProjectSession.create(scratch('so-teacher-project'), structuredClone(state));
  opts.before?.(session);
  const adapter = new FakeAdapter(turns, caps);
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: provider === 'siteorigin' ? SITEORIGIN_AI_MODEL.id : 'fake-model', provider }),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    learning: () => opts.learning ?? null,
    ...(opts.describer
      ? {
          describer: async (chat: { provider: ProviderId }) => (chat.provider === 'siteorigin' ? null : 'OpenAI’s light model'),
          describeImage: async () => {
            throw new Error('Nothing is described in these tests.');
          }
        }
      : {})
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...opts.context
  };
  const r = await orch.send(text, ctx);
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  await (opts.learning as LearningRecorder | null | undefined)?.flush();
  return { requests: adapter.requests, outcome: orch.conversation!.messages.at(-1)!.result };
}

const recorder = (dir: string, teacher: TeacherTarget | null) =>
  new LearningRecorder({ dir, labels: {}, app: APP, warn: () => undefined, teacher });

/** The groups request_tools offered. */
const menu = (req: CanonicalModelRequest) =>
  (req.tools.find((t) => t.name === 'request_tools')?.parameters.properties as { groups: { items: { enum: string[] } } } | undefined)
    ?.groups.items.enum ?? [];
const names = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
/** request_tools as `tools` offer it, with its groups parameter. */
const requestTools = (tools: readonly ToolDefinition[]) => {
  const tool = tools.find((t) => t.name === 'request_tools')!;
  return { tool, groups: (tool.parameters.properties as { groups: { description?: string } }).groups };
};
/**
 * Tools as the student is sent them (#5499): each parameter schema without its descriptions. request_tools is left
 * out, as the teacher's names what its groups are for (#5498).
 */
const asStudent = (tools: readonly ToolDefinition[]) =>
  tools.filter((t) => t.name !== 'request_tools').map((t) => ({ ...t, parameters: withoutDescriptions(t.parameters) }));
/** Whether any of the tools' parameter schemas describes itself. */
const described = (tools: readonly ToolDefinition[]) =>
  tools.some((t) => JSON.stringify(withoutDescriptions(t.parameters)) !== JSON.stringify(t.parameters));
const userText = (req: CanonicalModelRequest) => (req.items.find((i) => i.kind === 'user') as { text: string }).text;

const SCRIPT = (): Turn[] => [() => call('t', 'request_tools', { groups: ['collection_schema'] }), () => finish('Done.')];
const REQUEST = 'Add a list of our workshops to the site.';
const MINIMAL_START = "You are SiteOrigin Builder's assistant. <editor_context> shows";

describe('teacher mode on a frontier model (#4919)', () => {
  it.each(['local-2b', 'siteorigin'] as const)('every %s menu choice opens something in the current view on its own', async (target) => {
    const base = createStarterState('business', 'Studio', false);
    placeSplitHero(base);
    const home = base.pages[base.site.homePageId];
    const hero = home.nodes[home.rootIds[0]];
    if (hero.kind !== 'instance') throw new Error('Expected a hero');
    const { state, results } = applyOperations(base, [
      { type: 'component.fork', definitionId: hero.definitionId },
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_hours',
        title: 'Hours',
        publishedAt: '2026-11-02',
        draft: false,
        body: ['Open at 8am.']
      }
    ]);
    const { definitionId } = results[0] as { definitionId: string };
    const contexts: Record<string, Partial<ChatContext>> = {
      site: { scope: 'site' },
      page: { scope: 'page' },
      ask: { mode: 'ask' },
      design: { component: { id: definitionId, name: state.components[definitionId].name } },
      post: { post: { collectionId: 'posts', entryId: 'en_hours', title: 'Hours' } },
      layout: { template: { collectionId: 'posts', name: 'Posts' } }
    };
    for (const [view, context] of Object.entries(contexts)) {
      const dir = join(scratch('so-menu'), 'learning');
      const { requests } = await runOn(state, 'openai', FRONTIER, [() => finish('Ready.')], 'What can I do here?', {
        context,
        learning: recorder(dir, target)
      });
      const first = lines(dir).find((l) => l.type === 'request')!.teacher;
      const options = menu(requests[0]);
      expect(options.length, view).toBeGreaterThan(0);
      expect(first.initialGroupTools, view).toEqual(
        Object.fromEntries(options.map((g) => [g, expect.arrayContaining([expect.any(String)])]))
      );
      if (view === 'ask') expect(Object.values(first.initialGroupTools).flat()).not.toContain('apply_operations');
      if (view === 'design') {
        expect(first.initialGroupTools.checks).toContain('inspect_component');
        expect(first.initialGroupTools.advanced_styles).toEqual([target === 'local-2b' ? 'style_definition_element' : 'apply_operations']);
      }
    }
  });

  it.each(['local-0.8b', 'local-2b'] as const)(
    'exports the exact %s transcript and tools used for an edit and its follow-up',
    async (target) => {
      const dir = join(scratch('so-local-student'), 'learning');
      const state = createStarterState('business', 'Test', false);
      const home = state.pages[state.site.homePageId];
      const context: Partial<ChatContext> = {
        selection: { owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], instancePath: [] },
        selectionLabel: 'Hero'
      };
      const text = 'Set the heading to "Rooms with character".';
      const script = () => [
        () => call('text', 'set_selected_text', { field: 'heading', text: 'Rooms with character' }),
        () => finish('Changed the heading.')
      ];
      const model = studentModel(target);
      const bodies: DeviceInput[] = [];
      const runtime = new DeviceModels();
      runtime.attach({
        target,
        windowTokens: 262_144,
        async *generate(body) {
          bodies.push(body);
          yield* finish('Done.');
        }
      });
      const opened = runtime.forChat(target, model);
      if ('error' in opened) throw new Error(opened.error);
      const { adapter } = opened;
      expect(model).toBe(target === 'local-2b' ? 'siteorigin-qwen3.5-2b' : 'siteorigin-qwen3.5-0.8b');
      expect(adapter.capabilities()).toEqual(teacherCapabilities(target));
      expect(teacherCapabilities(target)).toMatchObject({
        contextWindowTokens: 262_144,
        maxOutputTokens: 32_768,
        vision: false,
        prompt: 'minimal',
        toolSelection: 'compact',
        toolCalling: 'native'
      });
      const student = await runOn(state, 'local', adapter.capabilities(), script(), text, { context });
      const taught = await runOn(state, 'openai', FRONTIER, script(), text, { context, learning: recorder(dir, target) });
      expect(student.outcome?.status).toBe('completed');
      expect(taught.outcome?.status).toBe('completed');
      const recording = { file: 'local.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') };
      const firstGroups = lines(dir).find((l) => l.type === 'request')!.teacher.initialGroupTools;
      expect(firstGroups).toEqual(
        Object.fromEntries(menu(student.requests[0]).map((g) => [g, expect.arrayContaining([expect.any(String)])]))
      );
      const { examples, report, trajectories, routerExamples } = exportTeacher([recording], target);
      expect(report).toMatchObject({ target, studentModel: model, totals: { teacherRequests: 2, exported: 2, rejected: 0 } });
      expect(examples).toHaveLength(2);
      for (const [i, req] of student.requests.entries()) {
        expect(names(req)).toContain('set_selected_text');
        expect(names(req)).not.toContain('apply_operations');
        expect(teacherTools(req.tools, taught.requests[i].tools)).toEqual(taught.requests[i].tools);
        expect(taught.requests[i].maxOutputTokens).toBe(FRONTIER.maxOutputTokens);
        const events = [];
        for await (const event of adapter.streamTurn({ ...req, model }, new AbortController().signal)) events.push(event);
        expect(events.at(-1)).toMatchObject({ type: 'done' });
        expect(examples[i].meta).toMatchObject({ target, studentModel: model, focused: true, toolsDigest: toolsDigest(req.tools) });
        expect(examples[i].messages.slice(0, -1)).toEqual(bodies[i].messages);
        expect(JSON.stringify(examples[i].tools)).toBe(JSON.stringify(bodies[i].tools));
      }
      expect(examples[1].messages.at(-2)).toMatchObject({ role: 'tool', name: 'set_selected_text', tool_call_id: 'text' });
      expect(trajectories).toHaveLength(1);
      expect(trajectories[0].messages).toEqual(examples[1].messages);
      expect(trajectories[0].toolSets[0]).toEqual(bodies[0].tools);
      expect(routerExamples).toMatchObject([
        {
          input: {
            message: text,
            editorContext: expect.objectContaining({ selection: expect.anything() }),
            tools: names(student.requests[0])
          },
          labels: { toolsUsed: ['set_selected_text'], groupsNeeded: [], groupsNeededMinimal: true },
          meta: { studentModel: model }
        }
      ]);
      expect(exportTeacher([recording]).examples).toHaveLength(0);
      expect(exportTeacher([recording], target === 'local-2b' ? 'local-0.8b' : 'local-2b').examples).toHaveLength(0);
      const mixed = { ...recording, jsonl: recording.jsonl.replace('"studentModel":"' + model + '"', '"studentModel":"different"') };
      const refusal = exportTeacher([mixed], target);
      expect(refusal.examples).toHaveLength(0);
      expect(refusal.routerExamples).toHaveLength(0);
      expect(refusal.trajectories).toHaveLength(0);
      expect(refusal.report.rejectedBy.unsupported_teacher_record).toBe(2);
    }
  );

  it('labels a hosted operation by its domain even when one request opens two domains', async () => {
    const dir = join(scratch('so-hosted-router'), 'learning');
    const state = createStarterState('business', 'Test', false);
    const home = state.pages[state.site.homePageId];
    const taught = await runOn(
      state,
      'openai',
      FRONTIER,
      [
        () => call('a', 'request_tools', { groups: ['advanced_styles', 'structure'] }),
        () =>
          call('b', 'apply_operations', {
            expectedRevision: 0,
            scope: { kind: 'site', targetIds: [] },
            operations: [
              {
                type: 'node.setStyle',
                owner: { kind: 'page', id: home.id },
                nodeId: home.rootIds[0],
                scope: 'base',
                property: 'color',
                value: 'red'
              }
            ]
          }),
        () => finish('Set the color.')
      ],
      'Make the first section red.',
      { context: { scope: 'site' }, learning: recorder(dir, 'siteorigin') }
    );
    expect(taught.outcome?.status).toBe('completed');
    const recording = { file: 'hosted.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') };
    const { routerExamples, report } = exportTeacher([recording]);
    expect(routerExamples, JSON.stringify(report)).toMatchObject([
      {
        labels: {
          toolsUsed: ['apply_operations'],
          groupsNeeded: ['advanced_styles'],
          groupsNeededMinimal: true,
          groupsOpened: ['advanced_styles', 'structure']
        }
      }
    ]);
    expect(routerExamples[0].input.groups.find((g) => g.name === 'advanced_styles')?.tools).toContain('apply_operations');
    // The teacher can widen the site's operation schema. It cannot call the selection or Component Studio tools here.
    expect(routerExamples[0].input.groups.find((g) => g.name === 'advanced_styles')?.tools).toEqual(['apply_operations']);
    expect(routerExamples[0].input.groups.find((g) => g.name === 'structure')?.tools).toEqual(['apply_operations']);
  });

  it.each(['local-0.8b', 'local-2b'] as const)('labels a %s follow-up with the group needed for its selection fields', async (target) => {
    const dir = join(scratch('so-local-router'), 'learning');
    const state = createStarterState('business', 'Test', false);
    const home = state.pages[state.site.homePageId];
    const context: Partial<ChatContext> = {
      selection: { owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], instancePath: [] },
      selectionLabel: 'Hero'
    };
    const text = 'Make this an H2.';
    const taught = await runOn(
      state,
      'openai',
      FRONTIER,
      [
        () => call('a', 'request_tools', { groups: ['selection_fields'] }),
        () => call('b', 'update_selected_props', { props: { headingLevel: 'h2' } }),
        () => finish('Changed the heading level.')
      ],
      text,
      { context, learning: recorder(dir, target) }
    );
    expect(taught.outcome?.status).toBe('completed');
    const recording = { file: 'student.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') };
    const { routerExamples, trajectories, examples, report } = exportTeacher([recording], target);
    expect(examples, JSON.stringify(report)).toHaveLength(3);
    expect(routerExamples, JSON.stringify(report)).toMatchObject([
      {
        input: { message: text, tools: names(taught.requests[0]) },
        labels: {
          toolsUsed: ['update_selected_props'],
          groupsNeeded: ['selection_fields'],
          groupsNeededMinimal: true,
          groupsOpened: ['selection_fields']
        },
        meta: { studentModel: studentModel(target) }
      }
    ]);
    expect(routerExamples[0].input.groups.find((g) => g.name === 'selection_fields')?.tools).toEqual([
      'update_selected_props',
      'search_assets',
      'request_clarification'
    ]);
    expect(routerExamples[0].input.groups.find((g) => g.name === 'advanced_styles')?.tools).toEqual(['style_selected_element']);
    expect(trajectories).toHaveLength(1);
    for (const [i, step] of trajectories[0].turns.entries()) {
      expect(trajectories[0].toolSets[step.tools]).toEqual(examples[i].tools);
    }
    expect(trajectories[0].messages.filter((m) => m.role === 'tool').map((m) => m.name)).toEqual([
      'request_tools',
      'update_selected_props'
    ]);
  });
  it('offers the hosted tier exactly what it offers, before and after request_tools, and records the student system message', async () => {
    const state = createStarterState('business', 'Test', false);
    const hostedDir = join(scratch('so-teacher-hosted'), 'learning');
    const teacherDir = join(scratch('so-teacher'), 'learning');
    // The hosted run is recorded by a teacher recorder too: only a frontier model teaches.
    const hosted = (
      await runOn(state, 'siteorigin', siteOriginCapabilities(), SCRIPT(), REQUEST, { learning: recorder(hostedDir, 'siteorigin') })
    ).requests;
    const taught = (await runOn(state, 'openai', FRONTIER, SCRIPT(), REQUEST, { learning: recorder(teacherDir, 'siteorigin') })).requests;
    // Its system message is the teacher's.
    const fullProgressive = (await runOn(state, 'openai', FULL_PROGRESSIVE, SCRIPT(), REQUEST)).requests;
    expect(hosted).toHaveLength(2);
    expect(taught).toHaveLength(2);
    // request_tools opened the group between the two steps: its tools come only with the second.
    expect(menu(hosted[0])).toContain('collection_schema');
    expect(names(hosted[0])).not.toContain('define_collection');
    expect(menu(hosted[1])).not.toContain('collection_schema');
    expect(names(hosted[1])).toContain('define_collection');
    const records = lines(teacherDir).filter((r) => r.type === 'request');
    expect(records).toHaveLength(2);
    for (const i of [0, 1]) {
      const [h, t, record] = [hosted[i], taught[i], records[i]];
      // The same tools, in the same order and words but their parameters' descriptions (#5499) and request_tools
      // (#5498), the same group menu, editor context, history and output cap.
      expect(asStudent(t.tools), `step ${i}`).toEqual(asStudent(h.tools));
      expect(asStudent(h.tools), `step ${i}`).toEqual(h.tools.filter((x) => x.name !== 'request_tools'));
      expect(teacherTools(h.tools, t.tools), `step ${i}`).toEqual(t.tools);
      // The student is sent no parameter descriptions; the teacher is sent them all, as the full profile is.
      expect(described(h.tools), `step ${i}`).toBe(false);
      expect(described(t.tools), `step ${i}`).toBe(true);
      // Each teacher tool's parameters are the full profile's for the same step, descriptions and all: never the
      // student's, nor another step's.
      const reference = new Map(fullProgressive[i].tools.map((x) => [x.name, x.parameters]));
      const shared = t.tools.filter((x) => x.name !== 'request_tools' && reference.has(x.name));
      expect(shared.length, `step ${i}`).toBeGreaterThan(5);
      if (i === 1) expect(shared.map((x) => x.name)).toContain('define_collection');
      // The page tool is the one the student's profile shapes (compact for a minimal-profile model, #5494), so the full
      // profile's differs from it by more than words: the teacher's is the student's own shape, with its descriptions.
      for (const x of shared.filter((y) => y.name !== 'upsert_page_with_sections'))
        expect(x.parameters, `step ${i} ${x.name}`).toEqual(reference.get(x.name));
      expect(names(t), `step ${i}`).toEqual(names(h));
      expect(t.stableTools, `step ${i}`).toEqual(h.stableTools);
      expect(menu(t), `step ${i}`).toEqual(menu(h));
      expect(userText(h)).toContain('<editor_context>');
      expect(t.items, `step ${i}`).toEqual(h.items);
      expect(t.maxOutputTokens, `step ${i}`).toBe(Math.min(FRONTIER.maxOutputTokens, h.maxOutputTokens));
      expect(h.maxOutputTokens, `step ${i}`).toBe(131_072);
      expect(h.maxOutputTokens, `step ${i}`).toBeLessThanOrEqual(SITEORIGIN_AI_MODEL.maxOutput);
      // The teacher is sent the full progressive instructions, never the hosted tier's short ones.
      expect(h.system.startsWith(MINIMAL_START)).toBe(true);
      expect(t.system.startsWith(MINIMAL_START), `step ${i}`).toBe(false);
      expect(t.system, `step ${i}`).toBe(fullProgressive[i].system);
      expect(t.stableSystem, `step ${i}`).toBe(fullProgressive[i].stableSystem);
      // Its record keeps the request as sent, and the student's system message as the hosted tier was sent it.
      expect(record.request.system).toBe(t.system);
      expect(record.request.tools).toEqual(t.tools);
      expect(record.request.items).toEqual(t.items);
      expect(record.student).toEqual({ system: h.system, stableSystem: h.stableSystem, tools: h.tools, toolsDigest: toolsDigest(h.tools) });
      expect(record.teacher).toEqual({
        v: 3,
        target: 'siteorigin',
        studentModel: 'siteorigin-qwen4-35b-a3b',
        toolMode: 'site',
        focused: false,
        groups: i === 0 ? [] : ['collection_schema'],
        operationGroups: expect.objectContaining({ 'node.setStyle': 'advanced_styles', 'node.rename': 'structure' }),
        toolsDigest: toolsDigest(t.tools),
        wordsOpenedGroups: [],
        branchGroups: [],
        viewGroups: [],
        requestedGroups: i === 0 ? [] : ['collection_schema'],
        initialMenu: menu(hosted[0]),
        initialGroupTools: Object.fromEntries(menu(hosted[0]).map((group) => [group, expect.arrayContaining([expect.any(String)])]))
      });
      // The teacher is told what each group it may ask for is for; the student names them alone, in brief.
      const [teacherOffer, studentOffer] = [requestTools(t.tools), requestTools(h.tools)];
      expect(teacherOffer.tool.description).toBe(REQUEST_TOOLS_DESCRIPTION);
      expect(teacherOffer.groups.description).toContain('open_page: go to a page');
      expect(teacherOffer.tool).toEqual(requestToolsTool(menu(h) as never));
      expect(studentOffer.tool.description).toBe(REQUEST_TOOLS_BRIEF);
      expect(studentOffer.groups.description).toBeUndefined();
    }
    // Exported, each step offers exactly the bytes the hosted tier's adapter sends for the same step (#5499).
    const { examples } = exportTeacher([
      { file: 'taught.jsonl', jsonl: readFileSync(join(teacherDir, readdirSync(teacherDir)[0]), 'utf8') }
    ]);
    expect(examples).toHaveLength(2);
    for (const [i, ex] of examples.entries())
      expect(JSON.stringify(ex.tools), `step ${i}`).toBe(JSON.stringify(wireTools(hosted[i].tools)));
    expect(records[0].teacher.toolsDigest).not.toBe(records[1].teacher.toolsDigest);
    expect(records[0].student.toolsDigest).not.toBe(records[0].teacher.toolsDigest);
    // The menu the run started from, on every request of it.
    expect(records[1].teacher.initialMenu).toEqual(menu(hosted[0]));
    expect(records[1].teacher.initialGroupTools).toEqual(records[0].teacher.initialGroupTools);
    // The file says which model it teaches for.
    expect(lines(teacherDir)[0]).toMatchObject({ type: 'header', teacher: 'siteorigin' });
    // The hosted run's own lines are recorded as any run's are.
    for (const r of lines(hostedDir)) {
      expect(r).not.toHaveProperty('student');
      expect(r.type === 'header' || !('teacher' in r)).toBe(true);
    }
  });

  it("answers a question with the hosted tier's tools, no image describer, and the student told where its own request goes", async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-ask'), 'learning');
    const QUESTION = 'Where does this chat send my site, and which pictures are in the library?';
    const ask = { context: { mode: 'ask' as const }, describer: true };
    const [hosted] = (await runOn(state, 'siteorigin', siteOriginCapabilities(), [() => finish('Here.')], QUESTION, ask)).requests;
    const [taught] = (
      await runOn(state, 'openai', FRONTIER, [() => finish('Here.')], QUESTION, { ...ask, learning: recorder(dir, 'siteorigin') })
    ).requests;
    // The same frontier model, recorded without teacher mode, would be offered the describer.
    const [plain] = (await runOn(state, 'openai', FULL_PROGRESSIVE, [() => finish('Here.')], QUESTION, ask)).requests;
    expect(names(plain)).toContain('describe_image');
    expect(names(hosted)).not.toContain('describe_image');
    expect(asStudent(taught.tools)).toEqual(asStudent(hosted.tools));
    expect(teacherTools(hosted.tools, taught.tools)).toEqual(taught.tools);
    expect(described(hosted.tools)).toBe(false);
    expect(taught.items).toEqual(hosted.items);
    const [record] = lines(dir).filter((r) => r.type === 'request');
    expect(record.student.system).toBe(hosted.system);
    expect(record.student.system).toContain('SiteOrigin AI');
    expect(taught.system).toContain('OpenAI');
    expect(record.student.tools).toEqual(hosted.tools);
    expect(record.student.toolsDigest).toBe(toolsDigest(hosted.tools));
    expect(record.teacher).toMatchObject({ toolMode: 'ask', groups: [] });
  });

  it('records the group the SEO view opens as the view’s, not the words’ or the run’s (#5496)', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-view'), 'learning');
    const taught = (
      await runOn(state, 'openai', FRONTIER, [() => finish('Done.')], 'Fix the findings.', {
        learning: recorder(dir, 'siteorigin'),
        context: { scope: 'site', seo: { view: 'overview' } }
      })
    ).requests;
    expect(names(taught[0])).toContain('update_site_seo');
    expect(menu(taught[0])).not.toContain('seo');
    const [record] = lines(dir).filter((r) => r.type === 'request');
    expect(record.teacher).toMatchObject({
      groups: ['seo'],
      wordsOpenedGroups: [],
      branchGroups: [],
      viewGroups: ['seo'],
      requestedGroups: []
    });
  });

  it("opens no group for the author's words, which the teacher asks for itself, and records where each came from (#5498)", async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-words'), 'learning');
    const GO = 'Go to the About page.';
    // The hosted tier is given open_page from the first step for these English words.
    const [hosted] = (await runOn(state, 'siteorigin', siteOriginCapabilities(), [() => finish('There.')], GO)).requests;
    expect(names(hosted)).toContain('open_page');
    expect(menu(hosted)).not.toContain('open_page');
    // The teacher is not: it asks for it, and for the import views, which bring the editor views with them.
    const taught = (
      await runOn(
        state,
        'openai',
        FRONTIER,
        [() => call('t', 'request_tools', { groups: ['open_page', 'import_posts'] }), () => finish('There.')],
        GO,
        { learning: recorder(dir, 'siteorigin') }
      )
    ).requests;
    expect(taught).toHaveLength(2);
    expect(names(taught[0])).not.toContain('open_page');
    expect(menu(taught[0])).toEqual(expect.arrayContaining(['open_page', 'import_posts', 'editor_views']));
    expect(names(taught[1])).toEqual(expect.arrayContaining(['open_page', 'open_in_editor']));
    const records = lines(dir).filter((r) => r.type === 'request');
    expect(records).toHaveLength(2);
    expect(records[0].teacher).toMatchObject({
      groups: [],
      wordsOpenedGroups: [],
      branchGroups: [],
      viewGroups: [],
      requestedGroups: [],
      initialMenu: menu(taught[0])
    });
    const opened = ['editor_views', 'import_posts', 'open_page'];
    expect(records[1].teacher).toMatchObject({
      groups: opened,
      wordsOpenedGroups: [],
      branchGroups: [],
      viewGroups: [],
      requestedGroups: opened,
      initialMenu: menu(taught[0])
    });
    // Each record keeps the student's own tools beside the teacher's.
    for (const [i, r] of records.entries()) {
      expect(r.student.tools.map((t: ToolDefinition) => t.name)).toEqual(names(taught[i]));
      expect(r.student.toolsDigest).toBe(toolsDigest(r.student.tools));
      expect(asStudent(r.student.tools)).toEqual(asStudent(taught[i].tools));
      expect(teacherTools(r.student.tools, taught[i].tools)).toEqual(taught[i].tools);
      expect(described(r.student.tools)).toBe(false);
      // The student's own request_tools: the groups by name alone.
      expect(requestTools(r.student.tools).tool.description).toBe(REQUEST_TOOLS_BRIEF);
      expect(requestTools(r.student.tools).groups.description).toBeUndefined();
      expect(requestTools(taught[i].tools).tool.description).toBe(REQUEST_TOOLS_DESCRIPTION);
    }
  });

  it('refuses a message that shows pictures before the frontier model is sent anything, and records the refusal', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-pictures'), 'learning');
    const { requests, outcome } = await runOn(state, 'openai', FRONTIER, [() => finish('I see it.')], 'Make this part tighter', {
      learning: recorder(dir, 'siteorigin'),
      context: { screenshots: [SHOT] },
      before: (session) => {
        const folder = session.local('sessions', 'chat', 'screenshots');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${SHOT.id}.png`), PNG);
      }
    });
    expect(requests).toEqual([]);
    expect(outcome?.status).toBe('failed');
    const steps = lines(dir).filter((r) => r.type === 'request' || r.type === 'response');
    expect(steps.map((r) => r.type)).toEqual(['request', 'response']);
    expect(steps[0].student.system.startsWith(MINIMAL_START)).toBe(true);
    expect(steps[1].error).toMatchObject({ code: 'invalid_request', noVision: true });
  });

  it('keeps a run recorded without teacher mode as it was', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-plain'), 'learning');
    const { requests: sent } = await runOn(state, 'openai', FRONTIER, SCRIPT(), REQUEST, { learning: recorder(dir, null) });
    const records = lines(dir);
    expect(records[0]).not.toHaveProperty('teacher');
    const requests = records.filter((r) => r.type === 'request');
    expect(requests).toHaveLength(sent.length);
    for (const r of requests)
      expect(Object.keys(r).sort()).toEqual([
        'attempt',
        'call',
        'conversationId',
        'model',
        'provider',
        'request',
        'requestIndex',
        'runId',
        'step',
        'time',
        'type'
      ]);
    for (const r of records) expect(r).not.toHaveProperty('student');
    // The frontier model's own contract: the whole prompt and every tool in its full description.
    expect(sent[0].system.startsWith(MINIMAL_START)).toBe(false);
  });

  it('teaches only on a frontier model', () => {
    expect(teacherFor('siteorigin', 'openai')).toBe('siteorigin');
    expect(teacherFor('siteorigin', 'anthropic')).toBe('siteorigin');
    expect(teacherFor('siteorigin', 'siteorigin')).toBeNull();
    expect(teacherFor('siteorigin', 'local')).toBeNull();
    expect(teacherFor(null, 'openai')).toBeNull();
  });

  it('refuses a request that shows pictures, as the text-only hosted tier does', () => {
    const request: CanonicalModelRequest = {
      model: 'fake-model',
      system: '',
      items: [{ kind: 'user', text: 'Make it like this', images: [{ mediaType: 'image/png', data: 'AAAA' }] }],
      tools: [],
      maxOutputTokens: 100
    };
    expect(teacherRefusal('siteorigin', request)).toMatchObject({ type: 'error', code: 'invalid_request', noVision: true });
    expect(teacherRefusal('siteorigin', { ...request, items: [{ kind: 'user', text: 'Make it blue' }] })).toBeNull();
  });

  it('digests the tools in their order, whatever order their schemas list keys in', () => {
    const a: ToolDefinition = { name: 'a', description: 'A', parameters: { type: 'object', properties: { x: { type: 'string' } } } };
    const b: ToolDefinition = { name: 'b', description: 'B', parameters: { properties: {}, type: 'object' } };
    const reordered: ToolDefinition = { ...a, parameters: { properties: { x: { type: 'string' } }, type: 'object' } };
    // SHA-256 of [["a","A",{"properties":{"x":{"type":"string"}},"type":"object"}],["b","B",{"properties":{},"type":"object"}]].
    expect(toolsDigest([a, b])).toBe('sha256:7d45bca3f75b57e71f62acb0063b4c201d26b3f996a047c72cfe8c92d76e70ca');
    expect(toolsDigest([reordered, b])).toBe(toolsDigest([a, b]));
    expect(toolsDigest([b, a])).not.toBe(toolsDigest([a, b]));
    expect(toolsDigest([{ ...a, description: 'A.' }, b])).not.toBe(toolsDigest([a, b]));
    expect(toolsDigest([{ ...a, parameters: { type: 'object', properties: { x: { type: 'number' } } } }, b])).not.toBe(toolsDigest([a, b]));
    // A brief the request did not send is not part of it.
    expect(toolsDigest([{ ...a, brief: 'short' }, b])).toBe(toolsDigest([a, b]));
  });

  it("fits a teacher's request without the provider data its earlier turns are replayed with", () => {
    const replayed = (): CanonicalItem[] => [
      { kind: 'user', text: 'Hi' },
      {
        kind: 'assistant',
        text: 'Hello',
        toolCalls: [{ id: 'c1', name: 'get_page', arguments: '{"pageId":"p_home"}' }],
        providerData: [{ type: 'reasoning', encrypted_content: 'x'.repeat(60_000) }]
      },
      { kind: 'user', text: 'And now?' }
    ];
    const items = replayed();
    expect(estimateRequestTokens('', [], items)).toBeGreaterThan(15_000);
    expect(estimateRequestTokens('', [], items, false, false, false)).toBe(
      estimateRequestTokens('', [], [items[0], { ...items[1], providerData: undefined } as CanonicalItem, items[2]])
    );
    // In a 12,000-token window (11,000 for the request) the replayed reasoning overflows; counted as its target's adapter
    // sends the turn, it fits.
    const capabilities = { contextWindowTokens: 12_000, maxOutputTokens: 1_000 };
    const fit = (replay?: boolean) =>
      applyContextBudget(replayed(), {
        system: '',
        tools: [],
        capabilities,
        isMutation: () => false,
        ...(replay === undefined ? {} : { replay })
      });
    expect(fit().overflow).toBe(true);
    expect(fit(false).overflow).toBe(false);
  });
});

describe('teacher mode at launch (#4919)', () => {
  const on = { SITEORIGIN_LEARNING: '1' };
  const SWITCH = '--learning-teacher=siteorigin';

  function launch(env: Record<string, string>, argv: string[], automated: boolean, defaultDir = '/data/learning', ordinary?: string[]) {
    const said: Array<[string, string]> = [];
    const recorder = openLearning({
      env,
      argv: ['electron', '.', ...argv],
      automated,
      defaultDir,
      ordinary,
      app: APP,
      log: (level, message) => said.push([level, message])
    });
    return { recorder, said };
  }

  it('never records an automated launch that does not ask for teacher mode on its command line, whatever it inherits', async () => {
    const root = scratch('so-teacher-inherited');
    const dir = join(root, 'records');
    // A shell that exports every learning variable, even one naming a teacher, passes none of them on as a request.
    for (const value of ['1', 'true', 'yes', 'on']) {
      const env = { SITEORIGIN_LEARNING: value, SITEORIGIN_LEARNING_DIR: dir, SITEORIGIN_LEARNING_TEACHER: 'siteorigin' };
      const { recorder, said } = launch(env, [], true);
      expect(recorder, value).toBeNull();
      expect(said).toEqual([]);
    }
    // A chat in such a launch writes no file anywhere.
    const { recorder } = launch({ ...on, SITEORIGIN_LEARNING_DIR: dir }, [], true);
    await runOn(createStarterState('business', 'Test', false), 'openai', FRONTIER, [() => finish('Hello.')], 'Say hello', {
      learning: recorder
    });
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    // The same environment records a launch by hand, as before.
    expect(launch({ ...on, SITEORIGIN_LEARNING_DIR: dir }, [], false).recorder).toMatchObject({ dir: resolve(dir), teacher: null });
  });

  it('records a launch that asks for teacher mode, automated or not, to the folder it names', async () => {
    const dir = join(scratch('so-teacher-launch'), 'records');
    const env = { ...on, SITEORIGIN_LEARNING_DIR: dir, SITEORIGIN_LEARNING_LABELS: 'run=1' };
    for (const automated of [true, false]) {
      expect(readLearningConfig(env, '/data/learning', { automated, argv: [SWITCH] })).toEqual({
        dir: resolve(dir),
        labels: { run: '1' },
        problems: [],
        teacher: 'siteorigin'
      } satisfies LearningConfig);
      const { recorder, said } = launch(env, [SWITCH], automated);
      expect(recorder).toMatchObject({ dir: resolve(dir), teacher: 'siteorigin' });
      expect(said).toEqual([['start', expect.stringContaining('in teacher mode')]]);
    }
    // Its chats on a frontier model are recorded as a teacher's.
    const { recorder } = launch(env, [SWITCH], true);
    await runOn(createStarterState('business', 'Test', false), 'openai', FRONTIER, [() => finish('Hello.')], 'Say hello', {
      learning: recorder
    });
    const records = lines(dir);
    expect(records[0]).toMatchObject({ type: 'header', teacher: 'siteorigin', labels: { run: '1' } });
    expect(records.find((r) => r.type === 'request')).toHaveProperty('teacher.target', 'siteorigin');
  });

  it('refuses teacher mode it cannot have, rather than recording chats some other way', () => {
    const project = scratch('so-teacher-in-project');
    writeFileSync(join(project, PROJECT_MARKER), '{}');
    mkdirSync(join(project, 'records'));
    const linked = join(scratch('so-teacher-link'), 'records');
    symlinkSync(join(project, 'records'), linked);
    const outside = scratch('so-teacher-outside');
    const ordinary = join(scratch('so-teacher-userdata'), 'learning');
    mkdirSync(ordinary);
    const ordinaryLink = join(scratch('so-teacher-ordinary-link'), 'records');
    symlinkSync(ordinary, ordinaryLink);
    const cases: Array<[Record<string, string>, string[], string]> = [
      [{ SITEORIGIN_LEARNING_DIR: outside }, [SWITCH], 'SITEORIGIN_LEARNING=1'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: outside }, ['--learning-teacher=gpt'], '"gpt"'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: outside }, ['--learning-teacher'], 'names no model'],
      [on, [SWITCH], 'SITEORIGIN_LEARNING_DIR'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: join(project, 'records') }, [SWITCH], 'inside the project'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: linked }, [SWITCH], 'inside the project'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: ordinary }, [SWITCH], 'ordinary recordings'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: join(ordinary, 'teacher') }, [SWITCH], 'ordinary recordings'],
      [{ ...on, SITEORIGIN_LEARNING_DIR: ordinaryLink }, [SWITCH], 'ordinary recordings']
    ];
    for (const [env, argv, why] of cases)
      for (const automated of [true, false]) {
        const { recorder, said } = launch(env, argv, automated, ordinary);
        expect(recorder, `${JSON.stringify(env)} ${argv.join(' ')}`).toBeNull();
        expect(said).toEqual([['warn', expect.stringContaining(why)]]);
        expect(said[0][1]).toContain('Learning mode is off.');
      }
  });

  it('reads the switch only among the switches, never in what follows --', () => {
    const env = { ...on, SITEORIGIN_LEARNING_DIR: join(scratch('so-teacher-dashes'), 'records') };
    // A folder named like the switch, opened after --, is not a request to record.
    const named = launch(env, ['--', SWITCH], true);
    expect(named.recorder).toBeNull();
    expect(named.said).toEqual([]);
    // Nor can it take back a switch given before it.
    expect(launch(env, [SWITCH, '--', '--learning-teacher=gpt'], true).recorder).toMatchObject({ teacher: 'siteorigin' });
  });

  it("refuses the person's own profile's folder while a test launch names another profile", () => {
    const own = join(scratch('so-teacher-own-profile'), 'learning');
    const test = join(scratch('so-teacher-test-profile'), 'learning');
    for (const dir of [own, join(own, 'teacher')])
      for (const automated of [true, false]) {
        const { recorder, said } = launch({ ...on, SITEORIGIN_LEARNING_DIR: dir }, [SWITCH], automated, test, [own]);
        expect(recorder).toBeNull();
        expect(said).toEqual([['warn', expect.stringContaining(`ordinary recordings go to, ${own}`)]]);
      }
    expect(
      launch({ ...on, SITEORIGIN_LEARNING_DIR: join(scratch('so-teacher-elsewhere'), 'records') }, [SWITCH], true, test, [own]).recorder
    ).toMatchObject({
      teacher: 'siteorigin'
    });
  });

  it('refuses the default folder spelled in other case where the file system ignores case, before either exists', () => {
    const parent = scratch('so-teacher-case');
    for (const upper of [join(parent, 'Learning'), join(parent, 'LEARNING', 'teacher')]) {
      const { recorder } = launch({ ...on, SITEORIGIN_LEARNING_DIR: upper }, [SWITCH], true, join(parent, 'learning'));
      // Linux tells the two apart; macOS and Windows, by default, would make them one folder.
      if (process.platform === 'linux') expect(recorder, upper).toMatchObject({ teacher: 'siteorigin' });
      else expect(recorder, upper).toBeNull();
    }
  });
});
