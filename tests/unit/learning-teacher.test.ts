import { afterEach, describe, expect, it } from 'vitest';
import type { Recipient } from '@shared/turn-model';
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
import { DEEPSEEK_FLASH_FIREWORKS, KIMI_FIREWORKS, teacherServerKey } from '@shared/teacher-endpoints';
import { wireTools } from '@agent/student-wire';
import { exportTeacher } from '@agent/learning-export';
import { repeatedProjectReads } from '@agent/read-guard';
import { repeatedStyleEdits, teacherRunbook, TEACHER_RUNBOOK } from '@agent/teacher-runbook';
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

const APP = { name: 'SiteOrigin Studio', version: '0.1.0', commit: 'a1b2c3d4e5' };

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

/** The launch's teacher (#4919), as the main process opens it: an open model on a listed host. */
const TEACHER_ID = { host: 'fireworks' as const, model: KIMI_FIREWORKS };
const TEACHER_RECIPIENT = { provider: 'local' as const, model: KIMI_FIREWORKS, localServer: teacherServerKey('fireworks') };

/**
 * One run of `text` on a copy of `state`, sent to `provider` with `caps`, recorded by `learning` when given. `teacher`
 * is the launch's teacher, as the main process opens it in a teacher launch. With `describer`, the app offers an image
 * describer as the main process does: none for a chat on the hosted tier.
 */
async function runOn(
  state: ProjectState,
  provider: ProviderId | 'teacher',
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
    adapter: async () =>
      provider === 'teacher'
        ? { adapter, ...TEACHER_RECIPIENT, teacher: TEACHER_ID }
        : { adapter, model: provider === 'siteorigin' ? SITEORIGIN_AI_MODEL.id : 'fake-model', provider },
    ...(provider === 'teacher' ? { teacher: () => TEACHER_RECIPIENT } : {}),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    learning: () => opts.learning ?? null,
    ...(opts.describer
      ? {
          describer: async (chat: { provider: ProviderId }) => (chat.provider === 'siteorigin' ? null : 'another model'),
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
const MINIMAL_START = "You are SiteOrigin Studio's assistant. <editor_context> shows";

describe('teacher mode on an open model (#4919)', () => {
  const localTargets = ['local-0.8b', 'local-2b', 'local-4b'] as const;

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
      const { requests } = await runOn(state, 'teacher', FRONTIER, [() => finish('Ready.')], 'What can I do here?', {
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

  it.each(localTargets)(
    'exports the exact transcript and tools available to %s for a selected heading edit and its follow-up',
    async (target) => {
      const dir = join(scratch('so-local-student'), 'learning');
      const state = createStarterState('business', 'Test', false);
      // A brief: the export keeps it as the teacher was sent it, for the judge (learning-judge.ts).
      state.brief = { schemaVersion: 1, description: 'Interior design in Millbrook', notes: 'We model every room in card.' };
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
      expect(model).toBe('siteorigin-qwen3.5-' + target.slice('local-'.length));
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
      const taught = await runOn(state, 'teacher', FRONTIER, script(), text, { context, learning: recorder(dir, target) });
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
      expect(trajectories[0].meta.brief).toBe('Description: Interior design in Millbrook\nNotes:\nWe model every room in card.');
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
      'teacher',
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

  it.each(localTargets)('labels a %s follow-up with the group needed for its selection fields', async (target) => {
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
      'teacher',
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
    const taught = (await runOn(state, 'teacher', FRONTIER, SCRIPT(), REQUEST, { learning: recorder(teacherDir, 'siteorigin') })).requests;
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
        v: 6,
        target: 'siteorigin',
        endpoint: TEACHER_ID,
        studentModel: 'siteorigin-qwen4-35b-a3b',
        toolMode: 'site',
        focused: false,
        frontierAccess: false,
        frontierLevel: null,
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
      await runOn(state, 'teacher', FRONTIER, [() => finish('Here.')], QUESTION, { ...ask, learning: recorder(dir, 'siteorigin') })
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
    // The teacher is told where its own request goes, which is not the hosted tier.
    expect(taught.system).not.toContain('SiteOrigin AI');
    expect(record.student.tools).toEqual(hosted.tools);
    expect(record.student.toolsDigest).toBe(toolsDigest(hosted.tools));
    expect(record.teacher).toMatchObject({ toolMode: 'ask', groups: [] });
  });

  it('records the group the SEO view opens as the view’s, not the words’ or the run’s (#5496)', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-view'), 'learning');
    const taught = (
      await runOn(state, 'teacher', FRONTIER, [() => finish('Done.')], 'Fix the findings.', {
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
        'teacher',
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

  it.each([false, true])(
    'records an output cutoff once in a guided batch without executing an incomplete reply, tools %s',
    async (hasTool) => {
      const dir = join(scratch('so-guided-cutoff'), 'learning');
      const learning = new LearningRecorder({
        dir,
        automated: true,
        labels: { runbook: TEACHER_RUNBOOK },
        app: APP,
        warn: () => undefined,
        teacher: 'siteorigin'
      });
      const cut: Turn = () => [
        {
          type: 'done',
          stopReason: 'max_tokens',
          text: '',
          toolCalls: hasTool ? [{ id: 'incomplete', name: 'read_project', arguments: '{}' }] : [],
          usage: { inputTokens: 7200, outputTokens: 32000 }
        }
      ];
      const { requests, outcome } = await runOn(
        createStarterState('business', 'Test', false),
        'teacher',
        FRONTIER,
        [cut, () => finish('Done.')],
        REQUEST,
        { learning }
      );
      expect(requests).toHaveLength(1);
      expect(outcome).toMatchObject({ status: 'failed', error: 'truncated' });
      const rows = lines(dir);
      expect(rows.filter((r) => r.type === 'response')).toMatchObject([
        { reply: { stopReason: 'max_tokens', usage: { outputTokens: 32000 } } }
      ]);
      expect(rows.some((r) => r.type === 'tool_result')).toBe(false);
      const data = exportTeacher([{ file: 'cutoff.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') }]);
      expect(data.examples).toEqual([]);
      expect(data.trajectories).toEqual([]);
    }
  );

  it('bounds paid output cutoffs even if the teacher interleaves normal reads', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-cutoffs'), 'learning');
    const cut: Turn = () => [{ type: 'done', stopReason: 'max_tokens', text: '', toolCalls: [] }];
    const turns: Turn[] = [
      cut,
      () => call('a', 'read_project', {}),
      cut,
      () => call('b', 'read_page', { pageId: state.site.homePageId }),
      cut,
      () => finish('Unreachable.')
    ];
    const { requests, outcome } = await runOn(state, 'teacher', FRONTIER, turns, 'Check this page', {
      learning: recorder(dir, 'siteorigin')
    });
    expect(outcome).toMatchObject({ status: 'failed', error: 'truncated' });
    expect(requests).toHaveLength(5);
    expect(lines(dir).filter((r) => r.type === 'response' && r.reply?.stopReason === 'max_tokens')).toHaveLength(3);
  });

  it('retries a stalled teaching request once, then leaves both errors in the recording', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-timeout'), 'learning');
    const stall: Turn = () => [{ type: 'error', code: 'network', stalled: true, message: 'The teacher host stopped responding.' }];
    const { requests, outcome } = await runOn(state, 'teacher', FRONTIER, [stall, stall, () => finish('Done.')], 'Read the title', {
      learning: recorder(dir, 'siteorigin')
    });
    expect(requests).toHaveLength(2);
    expect(outcome?.status).toBe('failed');
    expect(lines(dir).filter((r) => r.type === 'response' && r.error?.stalled)).toHaveLength(2);
  });

  it('refuses a message that shows pictures before the frontier model is sent anything, and records the refusal', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-pictures'), 'learning');
    const { requests, outcome } = await runOn(state, 'teacher', FRONTIER, [() => finish('I see it.')], 'Make this part tighter', {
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

  it("teaches only on the launch's open model, never OpenAI, Anthropic or a model Settings name", () => {
    expect(teacherFor('siteorigin', { teacher: TEACHER_ID })).toBe('siteorigin');
    expect(teacherFor('siteorigin', { teacher: { host: 'deepseek', model: 'deepseek-flash' } })).toBe('siteorigin');
    expect(teacherFor('siteorigin', {})).toBeNull();
    expect(teacherFor('siteorigin', { teacher: { host: 'fireworks', model: 'gpt-6.2-sol' } })).toBeNull();
    expect(teacherFor('siteorigin', { teacher: { host: 'openai' as never, model: KIMI_FIREWORKS } })).toBeNull();
    expect(teacherFor(null, { teacher: TEACHER_ID })).toBeNull();
  });

  it('records a frontier model in a teacher launch as an ordinary chat, never as teaching', async () => {
    const dir = join(scratch('so-frontier-not-taught'), 'learning');
    await runOn(createStarterState('business', 'Test', false), 'openai', FRONTIER, SCRIPT(), REQUEST, {
      learning: recorder(dir, 'siteorigin')
    });
    const requests = lines(dir).filter((l) => l.type === 'request');
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) expect(r).not.toHaveProperty('teacher');
  });

  it('selects only the built-in guide for automated hosted teaching', () => {
    const enabled = (teacher: TeacherTarget | null, automated: boolean, runbook: string) =>
      new LearningRecorder({ dir: scratch('so-guide'), labels: { runbook }, app: APP, warn: () => undefined, teacher, automated })
        .teacherRunbook;
    expect(enabled('siteorigin', true, TEACHER_RUNBOOK)).toBe(true);
    expect(enabled('siteorigin', false, TEACHER_RUNBOOK)).toBe(false);
    expect(enabled(null, true, TEACHER_RUNBOOK)).toBe(false);
    expect(enabled('local-2b', true, TEACHER_RUNBOOK)).toBe(false);
    expect(enabled('siteorigin', true, 'Operator text')).toBe(false);
    expect(enabled('siteorigin', true, 'constructor')).toBe(false);
  });

  it('only describes applicable workflows while tools open and close', () => {
    const menu = (...tools: string[]) => tools.map((name) => ({ name }));
    const base = menu('read_project', 'read_component');
    expect(teacherRunbook({ mode: 'ask', tools: base })).not.toMatch(/placement|referenceFiles|edit_collection_layout/);
    expect(teacherRunbook({ mode: 'ask', tools: base })).toContain('indexLayout is custom');
    expect(teacherRunbook({ mode: 'ask', tools: [] })).not.toContain('read_project');
    const initial = teacherRunbook({ mode: 'edit', tools: base });
    expect(initial).toContain('definitionId and placement');
    expect(initial).toContain('Check nested overrides');
    expect(initial).toContain('before and after');
    expect(initial).not.toContain('repeatsPerItemOf');
    const styling = teacherRunbook({ mode: 'edit', tools: menu('inspect_element', 'read_component', 'apply_operations') });
    expect(styling).toContain('repeatsPerItemOf');
    expect(styling).toContain('prop, itemId and field');
    expect(styling).toContain('A page cannot bind a style to $prop');
    expect(styling).toContain('textStyle takes an existing text token');
    expect(styling).toContain('lineHeight');
    expect(styling).toContain('instance.setProp');
    expect(styling).toContain('node.setContent with field text');
    expect(styling).toContain('declarations only');
    const reading = teacherRunbook({ mode: 'edit', tools: menu('inspect_element') });
    expect(reading).not.toMatch(/instance\.setProp|node\.setContent|declarations only/);
    expect(styling).toContain('var:<id>');
    const building = teacherRunbook({ mode: 'edit', tools: menu('upsert_managed_component') });
    expect(building).toContain('leave it unplaced');
    expect(building).toContain('optional notes empty');
    expect(building).toContain('on the site itself');
    expect(building).toContain('SAMPLE_STARTER_COPY');
    expect(building).toContain('placeOnPage');
    expect(building).toContain('author plans to place it');
    expect(building).toContain('navigation');
    expect(building).toContain('section and item heading levels');
    expect(building).toContain('at the placement');
    const pageOnly = teacherRunbook({ mode: 'edit', tools: menu('upsert_page_with_sections', 'read_component') });
    const attachments = menu('read_attached_file', 'upsert_page_with_sections');
    expect(pageOnly).not.toContain('Page pictures.json');
    expect(teacherRunbook({ mode: 'ask', tools: attachments })).not.toContain('Page pictures.json');
    const folder = teacherRunbook({ mode: 'edit', tools: attachments });
    expect(folder).toContain('Page pictures.json');
    expect(folder).toContain('widths you checked on that revision');
    expect(folder).toContain('read_attached_file from nextOffset');
    expect(folder).toContain('one route');
    expect(folder).toContain('after metadata edits');
    expect(folder).toContain('form delivery');
    const brand = menu('read_attached_file', 'upsert_page_with_sections', 'request_tools');
    const site = teacherRunbook({ mode: 'edit', tools: brand });
    expect(site).toContain('starter branding');
    expect(site).toContain('if the supplied name is unambiguous');
    expect(site).toContain('header, footer and copyright');
    expect(site).toContain('actual button styles');
    expect(teacherRunbook({ mode: 'ask', tools: brand })).not.toContain('starter branding');
    expect(pageOnly).not.toContain('starter branding');
    expect(teacherRunbook({ mode: 'ask', tools: attachments })).not.toContain('form delivery');
    expect(pageOnly).not.toContain('read_attached_file from nextOffset');
    expect(pageOnly).toContain('leave it unplaced');
    expect(pageOnly).not.toContain('placeOnPage');
    expect(pageOnly).not.toContain('request_tools');
    expect(pageOnly).toContain('alreadyApplied');
    const blocks = teacherRunbook({ mode: 'edit', tools: menu('request_tools', 'upsert_page_with_sections') });
    expect(blocks).toContain('section_blocks');
    expect(blocks).toContain('content slot');
    expect(blocks).toContain('block.signup');
    expect(teacherRunbook({ mode: 'edit', tools: menu('request_tools') })).not.toContain('section_blocks');
    const advice = teacherRunbook({ mode: 'edit', tools: menu('consult_frontier') });
    expect(advice).toContain('one representative page');
    expect(advice).toContain('the page where that reference is used');
    expect(advice).toContain('add the destination page');
    expect(advice).toContain('Keep supplied headings');
    expect(blocks).not.toContain('add the destination page');
    expect(advice).toContain('Never construct a path from a catalog ID');
    expect(advice).toContain('only if it affects the decision');
    expect(blocks).not.toContain('one representative page');
    const inserts = teacherRunbook({ mode: 'edit', tools: menu('request_tools', 'apply_operations') });
    expect(inserts).toContain('request_tools for structure');
    expect(inserts).toContain('rich text sibling');
    expect(styling).not.toContain('request_tools for structure');
    expect(teacherRunbook({ mode: 'edit', tools: menu('validate_project') })).toContain('warningCountsByCode');
    expect(styling).not.toContain('warningCountsByCode');
    const collections = teacherRunbook({ mode: 'edit', tools: menu('define_collection') });
    expect(collections).toContain('define_collection');
    expect(collections).toContain('scanning the theme catalog');
    expect(initial).not.toContain('scanning the theme catalog');
    expect(building).toContain('literal colors');
    expect(building).toContain('componentWarnings');
    expect(building).not.toContain('inspect_component');
    expect(teacherRunbook({ mode: 'edit', tools: menu('inspect_component', 'inspect_layout') })).toContain(
      'placements with inspect_layout'
    );
    expect(initial).toContain('unless the author requests a link');
    expect(initial).toContain('Avoid adding link syntax');
    expect(initial).not.toContain('node.duplicate');
    expect(teacherRunbook({ mode: 'edit', tools: menu('apply_operations') })).toContain('node.duplicate copies the subtree');
    expect(initial).not.toMatch(/referenceFiles|edit_collection_layout|\$item|Shopify/);
    expect(teacherRunbook({ mode: 'edit', tools: menu('edit_collection_layout') })).not.toContain('read_layout');
    const layout = teacherRunbook({ mode: 'edit', tools: menu('read_layout', 'edit_collection_layout') });
    expect(layout).toContain('expand childIds');
    expect(layout).toContain('H1 above an index layout');
    expect(layout).toContain('Label inside a badge');
    expect(initial).not.toContain('propertyDefaults');
    expect(teacherRunbook({ mode: 'edit', tools: menu('read_component', 'upsert_managed_component') })).toContain(
      'structure.propertyDefaults'
    );
    expect(teacherRunbook({ mode: 'edit', tools: menu('upsert_managed_component') })).not.toContain('propertyDefaults');
    expect(initial).not.toContain('measuredGridColumns');
    expect(teacherRunbook({ mode: 'edit', tools: menu('inspect_component') })).toContain('measuredGridColumns');
    const full = teacherRunbook({
      mode: 'edit',
      tools: menu('consult_frontier', 'upsert_managed_component', 'edit_collection_layout', 'inspect_layout', 'validate_project')
    });
    for (const name of [
      'referenceFiles',
      'collection planning alone needs high access',
      'consult before designing a new reusable component',
      'expectedRevision is project-wide',
      '$item',
      'edit_collection_layout',
      'revision-bound write',
      'Only componentId can take packId',
      'A JSON string cannot set a list',
      'pageIds',
      '390px',
      'inspect_layout separately for desktop',
      'base gridTemplate applies from tablet up',
      'input and its wrapper can have separate margins'
    ])
      expect(full).toContain(name);
    const closing = teacherRunbook({ mode: 'edit', tools: menu('define_collection'), nearLimit: true });
    expect(closing).toContain('archivePreset');
    expect(closing).toContain('cardFields accepts up to three');
    expect(closing).toContain('step or tool limit');
    expect(initial).not.toMatch(/archivePreset|step or tool limit/);
    const last = teacherRunbook({ mode: 'welcome', tools: [] });
    expect(last).toContain('without requesting any more tools');
    for (const guide of [last, initial, teacherRunbook({ mode: 'ask', tools: base })])
      expect(guide).toContain('Preserve identifiers and supplied wording exactly');
    const lookup = teacherRunbook({ mode: 'welcome', tools: menu('find_projects') });
    expect(lookup).toContain('{"open":false}');
    expect(lookup).toContain('Omit query');
    expect(lookup).toContain('pinned flag');
    expect(lookup).toContain('zero-match');
    expect(lookup).toContain('verify opening');
    expect(last).not.toContain('{"open":false}');
    expect(teacherRunbook({ mode: 'edit', tools: menu('read_project') })).not.toContain('{"open":false}');
    const choosing = teacherRunbook({ mode: 'welcome', tools: menu('search_designs', 'read_design') });
    expect(choosing).toContain('Use nextOffset');
    expect(choosing).toContain('otherKits is only a lead');
    const cards = teacherRunbook({ mode: 'welcome', tools: menu('recommend_designs') });
    expect(cards).toContain('Omit suggestedSiteName');
    expect(cards).toContain('Wait for the card result');
    expect(cards).toContain('Missing kit metadata');
    expect(cards).toContain('import photos');
    expect(cards).toContain('top-level fewer');
    expect(choosing).not.toContain('top-level fewer');
    expect(choosing).toContain('parallel');
    expect(choosing).toContain('absence');

    expect(choosing).not.toContain('suggestedSiteName');
    expect(choosing).toContain('selected style');
    for (const guide of [choosing, last]) {
      expect(guide).toContain('kit.style');
      expect(guide).toContain('theme.defaultStyle');
      expect(guide).toContain('theme.styles');
      expect(guide).toContain('BUSY');
    }
    expect(choosing).toContain('topLevelComponents');
    expect(choosing).toContain('unconfirmed');
    expect(choosing).toContain('unlabeled');
    expect(choosing).toContain('kit-specific fact');
    expect(choosing).toContain('cannot prove a feature is missing');
    expect(choosing).toContain('comparison or upkeep');
    for (const guide of [choosing, last]) {
      expect(guide).toContain('a description of the business');
      expect(guide).toContain('the author clicks Create');
      expect(guide).toContain('prices written as ordinary text');
      expect(guide).toContain('Google Sheets');
      expect(guide).toContain('Contact form');
    }
    expect(choosing).toContain('variation shown on each returned card');
    expect(choosing).not.toContain('{"open":false}');
    for (const guide of [choosing, last]) {
      expect(guide).toContain('same measure');
      expect(guide).toContain('page title');
      expect(guide).toContain('Tags');
    }
    const ask = teacherRunbook({ mode: 'ask', tools: menu('search_builder_help', 'read_builder_help') });
    expect(ask).toContain('undo');
    expect(ask).toContain('short topic');
    expect(ask).toContain('connection status');
    expect(ask).toContain('permissions');
    expect(ask).toContain('Insert');
    expect(ask).toContain('placement');
    expect(ask).not.toContain('one checkable change per reply');
    expect(choosing).not.toContain('one checkable change per reply');
    expect(initial).not.toContain('ten operations');
    expect(initial).toContain('explicit permission');
    for (const book of [initial, ask]) expect(book).toContain('Ordinary website work');
    for (const book of [initial, ask]) expect(book).toContain('Reserve output for one concrete next action');
    expect(choosing).not.toContain('reconstructing the whole site');
    expect(initial).toContain('ask which destination');
    expect(choosing).toContain('cannot establish a collection');
    for (const book of [initial, ask, choosing]) {
      expect(book).toContain('unrelated political question');
      expect(book).toContain('one or two short sentences');
      expect(book).toContain('web search');
      expect(book).toContain('website work');
    }
    expect(choosing).toContain('when choosing a website design');
    expect(teacherRunbook({ mode: 'edit', tools: menu('consult_frontier') })).toContain('placement constraints');
    expect(initial).toContain('locked');
    expect(teacherRunbook({ mode: 'edit', tools: menu('upsert_page_with_sections') })).toContain('header link');
    const creating = teacherRunbook({ mode: 'edit', tools: menu('upsert_page_with_sections') });
    expect(creating).toContain('supplied body copy');
    expect(creating).toContain('Respect a request for a single section');
    expect(ask).not.toContain('supplied body copy');
    expect(teacherRunbook({ mode: 'edit', tools: menu('manage_pages') })).toContain('header link');
    expect(initial).toContain('failed call');
    expect(initial).toContain('ask');
    expect(teacherRunbook({ mode: 'edit', tools: menu('search_assets') })).toContain('asset ID');
    expect(initial).not.toContain('search_assets');
    expect(teacherRunbook({ mode: 'edit', tools: menu('apply_operations') })).toContain('ten operations');
    expect(full).toContain('one complete definition');
    const maintenance = teacherRunbook({
      mode: 'edit',
      tools: menu('search_site_content', 'replace_site_text', 'save_version', 'audit_seo', 'update_page_seo', 'read_collection_entry')
    });
    for (const term of ['replacement', 'after_changes', 'audit_seo', 'publication status']) expect(maintenance).toContain(term);
    expect(teacherRunbook({ mode: 'edit', tools: [] })).not.toMatch(/after_changes|audit_seo|publication status/);
    expect(ask).not.toContain('pageIndex');
    const fields = teacherRunbook({ mode: 'ask', tools: menu('read_project', 'locate_field') });
    expect(fields).toContain('all pages');
    expect(fields).toContain('pageIndex alone');
    expect(fields).toContain('shopifyConfiguration');
    expect(ask).not.toContain('shopifyConfiguration');
    expect(fields).toContain('unfiltered index');
    expect(fields).toContain('items.length equals total');
    expect(fields).toContain('guessed routes');
    expect(fields).toContain('itemId and field');
    expect(fields).not.toContain('search_builder_help');
    expect(teacherRunbook({ mode: 'ask', tools: [] })).not.toContain('search_builder_help');
    expect(choosing).not.toContain('search_builder_help');
    expect(teacherRunbook({ mode: 'welcome', tools: menu('search_builder_help', 'read_builder_help') })).toContain('search_builder_help');
    expect(choosing).toContain('cannot establish live inventory');
    expect(choosing).not.toContain('budget is spent');
    expect(last).not.toMatch(/read_design|search_designs|recommend_designs|referenceFiles/);
    const pick = teacherRunbook({ mode: 'welcome', tools: menu('recommend_designs') });
    expect(pick).toContain('one recommend_designs');
    expect(pick).toContain('Only cards are available now');
    expect(pick).toContain('never a placeholder');
    expect(teacherRunbook({ mode: 'welcome', tools: menu('read_design', 'recommend_designs') })).toContain('read its details');
    for (const closed of [pick, last]) expect(closed).not.toMatch(/read its details|Inspect the finalists/);
    expect(pick).not.toMatch(/search_designs|Read promising kits|Read each shortlisted kit|nextOffset|referenceFiles/);
  });

  it('breaks a guided teacher loop after two chances to act on a private reminder', async () => {
    const dir = join(scratch('so-read-loop'), 'learning');
    const learning = new LearningRecorder({
      dir,
      automated: true,
      labels: { runbook: TEACHER_RUNBOOK },
      app: APP,
      warn: () => undefined,
      teacher: 'siteorigin'
    });
    const reads = Array.from({ length: 5 }, (_, i) => () => call('r' + i, 'read_project', {}));
    const { requests, outcome } = await runOn(
      createStarterState('business', 'Test', false),
      'teacher',
      FRONTIER,
      [...reads, () => finish('Done.')],
      REQUEST,
      { learning }
    );
    expect(requests).toHaveLength(4);
    expect(outcome?.status).toBe('failed');
    const warning = 'The same read just returned identical information twice.';
    expect(requests.map((q) => q.system.includes(warning))).toEqual([false, false, true, true]);
    for (const row of lines(dir).filter((l) => l.type === 'request')) {
      expect(row.student.system).not.toContain(warning);
      expect(JSON.stringify(row.request.items)).not.toContain(warning);
    }
    const data = exportTeacher([{ file: 'loop.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') }]);
    expect(data.examples).toEqual([]);
    expect(data.trajectories).toEqual([]);
  });

  it('halts a guided teacher repeating a rejected field inspection, keeping its reminder private', async () => {
    const dir = join(scratch('so-rejected-inspection'), 'learning');
    const learning = new LearningRecorder({
      dir,
      automated: true,
      labels: { runbook: TEACHER_RUNBOOK },
      app: APP,
      warn: () => undefined,
      teacher: 'siteorigin'
    });
    const state = createStarterState('business', 'Test', false);
    const page = state.pages[state.site.homePageId];
    const args = { owner: { kind: 'page', id: page.id }, nodeId: page.rootIds[0], prop: 'styles' };
    const reads = Array.from({ length: 5 }, (_, i) => () => call('r' + i, 'inspect_element', args));
    const { requests, outcome } = await runOn(state, 'teacher', FRONTIER, [...reads, () => finish('Done.')], REQUEST, { learning });
    const records = lines(dir);
    const failures = records.filter((r) => r.type === 'tool_result');
    expect(failures.map((r) => JSON.parse(r.item.content).error?.code)).toEqual(Array(4).fill('INVALID_ARGUMENT'));
    expect(outcome?.status).toBe('failed');
    const warning = 'If the arguments were rejected, correct them or stop.';
    expect(requests.map((q) => q.system.includes(warning))).toEqual([false, false, true, true]);
    for (const row of records.filter((l) => l.type === 'request')) {
      expect(row.student.system).not.toContain(warning);
      expect(JSON.stringify(row.request.items)).not.toContain(warning);
    }
  });

  it('distinguishes repeated invalid reads from a correction, a different result and transient errors', () => {
    const pair = (n: number, code = 'INVALID_ARGUMENT', args = '{}', revision = 1, name = 'inspect_element') => {
      const call = { id: String(n), name, arguments: args };
      const content = JSON.stringify({ ok: false, revision, error: { code } });
      return [
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', callId: call.id, name, content, isError: true }
      ] satisfies [CanonicalItem, CanonicalItem];
    };
    expect(repeatedProjectReads([...pair(1), ...pair(2)])).toBe(2);
    expect(repeatedProjectReads([...pair(1), ...pair(2, undefined, '{"prop":"title"}')])).toBe(1);
    expect(repeatedProjectReads([...pair(1), ...pair(2, undefined, undefined, 2)])).toBe(1);
    expect(repeatedProjectReads([...pair(1, 'BUSY'), ...pair(2, 'BUSY')])).toBe(0);
    expect(repeatedProjectReads([...pair(1), ...pair(2, undefined, undefined, 1, 'apply_operations')])).toBe(0);
    const [turn, outcome] = pair(1);
    expect(repeatedProjectReads([turn, { ...outcome, content: 'bad json' }])).toBe(0);
  });

  it('warns the teacher about successful style edits that cycle despite increasing revisions', () => {
    const writes = (n: number, double = false, id = 'n_example', name = 'edit_collection_layout', operation = 'node.setStyle') => {
      const style = { type: operation, nodeId: id, scope: 'phone', property: 'customCss', value: 'min-height:44px' };
      const operations = double ? [style, { ...style, property: 'layout', value: 'row' }] : [style];
      const call = {
        id: String(n),
        name,
        arguments: JSON.stringify({ expectedRevision: n, owner: { kind: 'archive', id: 'journal' }, action: 'edit', operations })
      };
      return [
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', callId: call.id, name: call.name, content: JSON.stringify({ ok: true, revision: n + 1 }) }
      ] satisfies [CanonicalItem, CanonicalItem];
    };
    const before = [...writes(10, true), ...writes(11), ...writes(12, true)];
    const [turn, result] = writes(13);
    expect(repeatedStyleEdits([...before, turn, result])).toBe(true);
    expect(repeatedStyleEdits([...writes(10), ...writes(11)])).toBe(true);
    expect(repeatedStyleEdits(before)).toBe(false);
    expect(repeatedStyleEdits([...before, ...writes(13, false, 'other')])).toBe(false);
    expect(repeatedStyleEdits([...before, ...writes(14)])).toBe(false);
    expect(repeatedStyleEdits([...before, { kind: 'user', text: 'Continue' }, turn, result])).toBe(false);
    expect(repeatedStyleEdits([...before, turn, { ...result, isError: true }])).toBe(false);
    expect(repeatedStyleEdits([...before, turn, { ...result, content: 'not json' }])).toBe(false);
    expect(repeatedStyleEdits([...before, turn, { ...result, callId: 'different' }])).toBe(false);
    const insertion = (n: number) => writes(n, false, 'a', 'apply_operations', 'node.insert');
    expect(repeatedStyleEdits([...insertion(1), ...insertion(2)])).toBe(false);
    const reminder = 'The same style edits just succeeded more than once.';
    for (const mode of ['edit', 'ask', 'welcome'] as const) {
      const tools = [{ name: 'edit_collection_layout' }];
      expect(teacherRunbook({ mode, tools, repeatedStyle: true }).includes(reminder)).toBe(mode === 'edit');
      expect(teacherRunbook({ mode, tools })).not.toContain(reminder);
    }
  });

  it('counts only consecutive, identical, successful single reads', () => {
    const pair = (n: number, args = '{}', content = '{"ok":true}', isError = false) => {
      const call = { id: String(n), name: 'read_component', arguments: args };
      return [
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', callId: call.id, name: call.name, content, isError }
      ] satisfies [CanonicalItem, CanonicalItem];
    };
    const one = pair(1);
    const two = pair(2);
    expect(repeatedProjectReads([...one, ...two])).toBe(2);
    expect(repeatedProjectReads([...one, ...pair(2, '{"offset":1}')])).toBe(1);
    expect(repeatedProjectReads([...one, ...pair(2, '{}', '{"ok":true,"revision":2}')])).toBe(1);
    expect(repeatedProjectReads([...one, ...pair(2, '{}', '{"ok":true}', true)])).toBe(0);
    expect(repeatedProjectReads([...one, { kind: 'user', text: 'Continue' }, ...two])).toBe(1);
    expect(repeatedProjectReads([...one, { ...two[0], toolCalls: [...one[0].toolCalls, ...two[0].toolCalls] }, two[1]])).toBe(0);
    expect(
      repeatedProjectReads([
        ...one,
        { ...two[0], toolCalls: [{ ...two[0].toolCalls[0], name: 'apply_operations' }] },
        { ...two[1], name: 'apply_operations' }
      ])
    ).toBe(0);
  });

  it.each(['site', 'page', 'ask'] as const)('preserves the %s refusal label only as review metadata', async (mode) => {
    const dir = join(scratch('so-teacher-scope'), 'learning');
    const situation = mode === 'ask' ? 'base-off-topic-ask' : 'base-off-topic';
    const learning = new LearningRecorder({
      dir,
      automated: true,
      teacher: 'siteorigin',
      labels: { fixture: 'business', situation },
      app: APP,
      warn: () => {}
    });
    const state = createStarterState('business', 'Test', false);
    const { requests } = await runOn(state, 'teacher', FRONTIER, [() => finish('Test answer.')], 'Test fixture', {
      learning,
      context: mode === 'ask' ? { mode } : { scope: mode }
    });
    await learning.flush();
    const data = exportTeacher([{ file: 'scope.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') }]);
    expect(data.trajectories).toHaveLength(1);
    for (const row of [...data.trajectories, ...data.examples]) {
      expect(row.meta).toMatchObject({ trainingTask: situation, toolMode: mode });
      expect(JSON.stringify(row.messages)).not.toContain(situation);
    }
    expect(data.examples).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain(situation);
    expect(JSON.stringify(lines(dir).filter((r) => r.type === 'request'))).not.toContain(situation);
  });

  it.each([false, true])('keeps the workflow guide out of student requests and exports, with retry %s', async (retry) => {
    const dir = join(scratch('so-teacher-guide'), 'learning');
    const learning = new LearningRecorder({
      dir,
      automated: true,
      labels: { runbook: TEACHER_RUNBOOK, situation: 'do-not-prompt-with-labels' },
      app: APP,
      warn: () => undefined,
      teacher: 'siteorigin',
      ...(retry ? { teacherNote: 'Private correction.' } : {})
    });
    const state = createStarterState('business', 'Test', false);
    const ordinary = (await runOn(state, 'siteorigin', siteOriginCapabilities(), SCRIPT(), REQUEST)).requests;
    const { requests } = await runOn(state, 'teacher', FRONTIER, SCRIPT(), REQUEST, { learning });
    expect(requests).toHaveLength(2);
    const logged = lines(dir).filter((r) => r.type === 'request');
    expect(logged).toHaveLength(2);
    for (const [i, req] of requests.entries()) {
      const book = teacherRunbook({ mode: 'edit', tools: req.tools });
      expect(req.system.split(book)).toHaveLength(2);
      expect(book).toContain('one checkable change per reply');
      expect(book).toContain('Keep dependent operations together');
      expect(logged[i].student.system).toContain('Check each result before the next change');
      expect(logged[i].student.system).not.toContain('one checkable change per reply');
      expect(req.system).not.toContain('do-not-prompt-with-labels');
      expect(req.system.includes('Private correction.')).toBe(retry);
      expect(req.items).toEqual(ordinary[i].items);
      expect(logged[i].request.system).toBe(req.system);
      expect(logged[i].teacher.noted).toBe(retry ? true : undefined);
      expect(logged[i].student).toEqual({
        system: ordinary[i].system,
        stableSystem: ordinary[i].stableSystem,
        tools: ordinary[i].tools,
        toolsDigest: toolsDigest(ordinary[i].tools)
      });
    }
    const data = exportTeacher([{ file: 'guided.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') }]);
    expect(data.examples).toHaveLength(2);
    expect(data.trajectories).toHaveLength(1);
    expect(JSON.stringify(data)).not.toMatch(/<teacher_runbook>|Private correction|Use this guide privately/);
  });

  it("puts a note for the teacher in the teacher's system message alone", async () => {
    const dir = join(scratch('so-teacher-note'), 'learning');
    const noted = new LearningRecorder({
      dir,
      labels: {},
      app: APP,
      warn: () => undefined,
      teacher: 'siteorigin',
      teacherNote: 'Ask before inventing prices.'
    });
    const { requests } = await runOn(createStarterState('business', 'Test', false), 'teacher', FRONTIER, SCRIPT(), REQUEST, {
      learning: noted
    });
    expect(requests[0].system).toContain('Ask before inventing prices.');
    const recorded = lines(dir).find((l) => l.type === 'request')!;
    expect(recorded.teacher.noted).toBe(true);
    expect(recorded.student.system).not.toContain('Ask before inventing prices.');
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
  const on = { SITEORIGIN_LEARNING: '1', FIREWORKS_API_KEY: 'fw-test-key' };
  const SWITCH = '--learning-teacher=siteorigin';

  function launch(
    env: Record<string, string>,
    argv: string[],
    automated: boolean,
    defaultDir = '/data/learning',
    ordinary?: () => string[]
  ) {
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

  it('needs the ordinary profile only for teacher recordings, even if Windows cannot locate AppData', () => {
    const dir = join(scratch('so-teacher-appdata'), 'records');
    const env = { ...on, SITEORIGIN_LEARNING_DIR: dir };
    let reads = 0;
    const missing = () => {
      reads++;
      throw new Error("Failed to get 'appData' path");
    };
    expect(launch({}, [], false, undefined, missing)).toEqual({ recorder: null, said: [] });
    expect(launch(env, [], true, undefined, missing)).toEqual({ recorder: null, said: [] });
    expect(launch(env, [], false, undefined, missing).recorder).toMatchObject({ dir, teacher: null });
    expect(reads).toBe(0);
    const { recorder, said } = launch(env, [SWITCH], true, undefined, missing);
    expect(recorder).toBeNull();
    expect(said).toEqual([['warn', expect.stringContaining('ordinary recordings')]]);
    expect(reads).toBe(1);
    expect(existsSync(dir)).toBe(false);
  });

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
        teacher: 'siteorigin',
        endpoint: {
          host: 'fireworks',
          model: DEEPSEEK_FLASH_FIREWORKS,
          baseURL: 'https://api.fireworks.ai/inference/v1',
          key: 'fw-test-key'
        }
      } satisfies LearningConfig);
      const { recorder, said } = launch(env, [SWITCH], automated);
      expect(recorder).toMatchObject({ dir: resolve(dir), teacher: 'siteorigin' });
      expect(said).toEqual([['start', expect.stringContaining('in teacher mode')]]);
    }
    // Its chats with its teacher are recorded as a teacher's.
    const { recorder } = launch(env, [SWITCH], true);
    // A message that repeats the key, as a pasted error might: the key is taken out of it, whatever its shape.
    await runOn(createStarterState('business', 'Test', false), 'teacher', FRONTIER, [() => finish('Hello.')], 'Say hello to fw-test-key', {
      learning: recorder
    });
    const records = lines(dir);
    expect(records[0]).toMatchObject({
      type: 'header',
      teacher: 'siteorigin',
      teacherEndpoint: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS },
      labels: { run: '1' }
    });
    expect(records.find((r) => r.type === 'request')).toMatchObject({ teacher: { target: 'siteorigin', endpoint: TEACHER_ID } });
    expect(records.find((r) => r.type === 'user')?.message?.text).toBe('Say hello to [REDACTED]');
    // The key is the main process's alone: it is in no record.
    expect(
      readdirSync(dir)
        .map((f) => readFileSync(join(dir, f), 'utf8'))
        .join('')
    ).not.toContain('fw-test-key');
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
      [{ ...on, SITEORIGIN_LEARNING_DIR: ordinaryLink }, [SWITCH], 'ordinary recordings'],
      // Only an open model on a listed host teaches, and only with a key for it.
      [{ SITEORIGIN_LEARNING: '1', SITEORIGIN_LEARNING_DIR: outside }, [SWITCH], 'no key for Fireworks'],
      [
        { ...on, SITEORIGIN_LEARNING_DIR: outside, SITEORIGIN_TEACHER_BASE_URL: 'https://api.openai.com/v1' },
        [SWITCH],
        'SITEORIGIN_TEACHER_BASE_URL'
      ],
      [{ ...on, SITEORIGIN_LEARNING_DIR: outside, SITEORIGIN_TEACHER_MODEL: 'gpt-6.2-sol' }, [SWITCH], 'SITEORIGIN_TEACHER_MODEL']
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
        const { recorder, said } = launch({ ...on, SITEORIGIN_LEARNING_DIR: dir }, [SWITCH], automated, test, () => [own]);
        expect(recorder).toBeNull();
        expect(said).toEqual([['warn', expect.stringContaining(`ordinary recordings go to, ${own}`)]]);
      }
    expect(
      launch({ ...on, SITEORIGIN_LEARNING_DIR: join(scratch('so-teacher-elsewhere'), 'records') }, [SWITCH], true, test, () => [own])
        .recorder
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

describe("teacher mode's destination (#4919)", () => {
  /** An orchestrator whose `teacher` dependency is `teaching()`, with each recipient its adapter was opened for. */
  async function setup(
    teaching: () => ReturnType<NonNullable<ConstructorParameters<typeof Orchestrator>[0]['teacher']>>,
    opts: { automated?: boolean } = {}
  ) {
    const session = await ProjectSession.create(scratch('so-teacher-destination'), createStarterState('business', 'Test', false));
    const wanted: unknown[] = [];
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async (_signal, want) => {
        wanted.push(want ?? null);
        const adapter = new FakeAdapter([() => finish('Done.')], FRONTIER);
        return want?.localServer === TEACHER_RECIPIENT.localServer
          ? { adapter, ...TEACHER_RECIPIENT, teacher: TEACHER_ID }
          : { adapter, model: want?.model ?? 'fake-model', provider: 'openai' as const };
      },
      defaultRecipient: async () => ({ provider: 'openai', model: 'gpt-6.2-sol' }),
      teacher: teaching,
      ...(opts.automated ? { automated: true } : {}),
      emit: () => undefined,
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b)
    });
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    const send = async (text: string, intended?: Recipient) => {
      const r = await orch.send(text, ctx, orch.conversation?.id, intended);
      while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
      return r;
    };
    return { orch, wanted, send };
  }

  it('sends every author request to the teacher, whatever model the composer names', async () => {
    const { wanted, send } = await setup(() => TEACHER_RECIPIENT);
    expect((await send('Say hello', { provider: 'openai', model: 'gpt-6.2-sol' })).ok).toBe(true);
    expect((await send('And again')).ok).toBe(true);
    expect(wanted).toEqual([TEACHER_RECIPIENT, TEACHER_RECIPIENT]);
  });

  it('tries no variations, which would save and fork the request before anything is sent', async () => {
    const { orch, wanted } = await setup(() => TEACHER_RECIPIENT);
    const ctx = { pageId: null, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 } as unknown as ChatContext;
    for (const count of [2, 3])
      expect(await orch.tryVariations('Make the hero bolder', ctx, count)).toMatchObject({
        ok: false,
        message: expect.stringContaining('does not try variations')
      });
    // Nor design directions, nor a message added to a run: neither says which model it is for.
    expect(await orch.branchDirections('c', 'm', ['d1', 'd2'])).toMatchObject({
      ok: false,
      message: expect.stringContaining('does not compare directions')
    });
    expect(orch.steer('run_any', 'And make it blue')).toMatchObject({ ok: false, message: expect.stringContaining('nothing is added') });
    expect(orch.conversation?.messages ?? []).toEqual([]);
    expect(wanted).toEqual([]);
  });

  it('sends nothing the composer said would stay on this computer, as the teacher is a hosted model', async () => {
    const { wanted, send } = await setup(() => TEACHER_RECIPIENT);
    for (const [device, model] of [
      ['local-4b', 'siteorigin-qwen3.5-4b'],
      ['local-2b', 'siteorigin-qwen3.5-2b'],
      ['local-0.8b', 'siteorigin-qwen3.5-0.8b']
    ] as const) {
      const r = await send('Say hello', { provider: 'local', model, onDevice: device });
      expect(r.ok).toBe(false);
      expect(r).toHaveProperty('message', expect.stringContaining('never to a model on this computer'));
    }
    // Nor one for a local server the author named.
    const server = await send('Say hello', { provider: 'local', model: 'qwen', localServer: 'http://127.0.0.1:8080/v1' });
    expect(server).toHaveProperty('message', expect.stringContaining('or a local server'));
    expect(wanted).toEqual([]);
  });

  it('takes a driven launch’s local server as its driver’s stand-in, and sends the request to the teacher', async () => {
    const { wanted, send } = await setup(() => TEACHER_RECIPIENT, { automated: true });
    expect((await send('Say hello', { provider: 'local', model: 'test-model', localServer: 'http://127.0.0.1:8080/v1' })).ok).toBe(true);
    expect(wanted).toEqual([TEACHER_RECIPIENT]);
    // The bundled model's promise is refused even so.
    expect((await send('Again', { provider: 'local', model: 'siteorigin-qwen3.5-2b', onDevice: 'local-2b' })).ok).toBe(false);
  });

  it('sends nothing when teacher mode could not start', async () => {
    const { wanted, send } = await setup(() => ({ error: 'Teacher mode could not start, so nothing is sent: no key.' }));
    expect(await send('Say hello')).toEqual({ ok: false, message: 'Teacher mode could not start, so nothing is sent: no key.' });
    expect(wanted).toEqual([]);
  });

  it('teaches only in a conversation no other model has answered', async () => {
    let teaching = false;
    const { wanted, send } = await setup(() => (teaching ? TEACHER_RECIPIENT : null));
    expect((await send('Say hello')).ok).toBe(true);
    teaching = true;
    const refused = await send('Now add a page');
    expect(refused.ok).toBe(false);
    expect(refused).toHaveProperty('message', expect.stringContaining('Start a new conversation'));
    expect(wanted).toEqual([{ provider: 'openai', model: 'gpt-6.2-sol' }]);
  });

  it('counts a turn another model left unanswered, or one with no model named, as that model’s', async () => {
    for (const mark of [
      (m: { model?: { unanswered?: boolean } }) => void (m.model && (m.model.unanswered = true)),
      (m: { model?: unknown }) => void delete m.model
    ]) {
      let teaching = false;
      const { orch, wanted, send } = await setup(() => (teaching ? TEACHER_RECIPIENT : null));
      expect((await send('Private text for another model')).ok).toBe(true);
      expect((await send('And a second message')).ok).toBe(true);
      // The latest turn reads as the teacher's, and only the first is marked: any earlier turn, not only the latest,
      // keeps the conversation another model's.
      const answers = (orch.conversation?.messages ?? []).filter((m) => m.role === 'assistant');
      expect(answers).toHaveLength(2);
      mark(answers[0] as never);
      Object.assign(answers[1], {
        model: { provider: 'local', id: TEACHER_RECIPIENT.model, label: 'Kimi', localServer: TEACHER_RECIPIENT.localServer }
      });
      teaching = true;
      expect((await send('Now add a page')).ok).toBe(false);
      expect(wanted).toEqual([
        { provider: 'openai', model: 'gpt-6.2-sol' },
        { provider: 'openai', model: 'gpt-6.2-sol' }
      ]);
    }
  });
});
