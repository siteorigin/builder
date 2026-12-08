import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChatContext } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { siteOriginCapabilities } from '@agent/siteorigin';
import { estimateRequestTokens } from '@agent/budget';
import { teacherFor, teacherRefusal, toolsDigest, TEACHER_RECORD_VERSION } from '@agent/teacher';
import type { ChatRecord, ChatRecorder } from '@agent/learning';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent, ToolDefinition } from '@agent/types';
import type { ProviderId } from '@shared/api';
import { ProjectSession } from '../../src/main/project/session';
import { LearningRecorder, PROJECT_MARKER, readLearningConfig, type LearningConfig } from '../../src/main/learning';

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

/** One run of `text` on a copy of `state`, sent to `provider` with `caps`, recorded by `learning` when given. */
async function runOn(
  state: ProjectState,
  provider: ProviderId,
  caps: ModelCapabilities,
  turns: Turn[],
  text: string,
  learning: ChatRecorder | null
) {
  const session = await ProjectSession.create(scratch('so-teacher-project'), structuredClone(state));
  const adapter = new FakeAdapter(turns, caps);
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: provider === 'siteorigin' ? SITEORIGIN_AI_MODEL.id : 'fake-model', provider }),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    learning: () => learning
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const r = await orch.send(text, ctx);
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  await (learning as LearningRecorder | null)?.flush();
  return adapter.requests;
}

const recorder = (dir: string, teacher: 'siteorigin' | null) =>
  new LearningRecorder({ dir, labels: {}, app: APP, warn: () => undefined, teacher });

/** The groups request_tools offered. */
const menu = (req: CanonicalModelRequest) =>
  (req.tools.find((t) => t.name === 'request_tools')?.parameters.properties as { groups: { items: { enum: string[] } } } | undefined)
    ?.groups.items.enum ?? [];

const SCRIPT = (): Turn[] => [() => call('t', 'request_tools', { groups: ['collections'] }), () => finish('Done.')];
const REQUEST = 'Add a list of our workshops to the site.';

describe('teacher mode on a frontier model (#4919)', () => {
  it('offers the hosted tier exactly what it offers, before and after request_tools, and records the student system message', async () => {
    const state = createStarterState('business', 'Test', false);
    const hostedDir = join(scratch('so-teacher-hosted'), 'learning');
    const teacherDir = join(scratch('so-teacher'), 'learning');
    // The hosted run is recorded by a teacher recorder too: only a frontier model teaches.
    const hosted = await runOn(state, 'siteorigin', siteOriginCapabilities(), SCRIPT(), REQUEST, recorder(hostedDir, 'siteorigin'));
    const taught = await runOn(state, 'openai', FRONTIER, SCRIPT(), REQUEST, recorder(teacherDir, 'siteorigin'));
    // The same frontier model at the hosted tier's window, sent the full prompt as any frontier model is: its system
    // message is the teacher's.
    const fullFocused = await runOn(
      state,
      'openai',
      { ...siteOriginCapabilities(), prompt: 'full', toolSelection: 'all' },
      SCRIPT(),
      REQUEST,
      null
    );
    expect(hosted).toHaveLength(2);
    expect(taught).toHaveLength(2);
    // request_tools opened the group between the two steps.
    expect(menu(hosted[0])).toContain('collections');
    expect(menu(hosted[1])).not.toContain('collections');
    expect(hosted[1].tools.map((t) => t.name)).toContain('define_collection');
    const records = lines(teacherDir).filter((r) => r.type === 'request');
    expect(records).toHaveLength(2);
    for (const i of [0, 1]) {
      const [h, t, record] = [hosted[i], taught[i], records[i]];
      // The same tools, in the same order and words, the same group menu, editor context, history and output cap.
      expect(t.tools, `step ${i}`).toEqual(h.tools);
      expect(t.stableTools, `step ${i}`).toEqual(h.stableTools);
      expect(menu(t), `step ${i}`).toEqual(menu(h));
      expect(t.items, `step ${i}`).toEqual(h.items);
      expect(t.maxOutputTokens, `step ${i}`).toBe(h.maxOutputTokens);
      expect(t.maxOutputTokens, `step ${i}`).toBeLessThanOrEqual(SITEORIGIN_AI_MODEL.maxOutput);
      // The teacher is sent the full focused instructions, never the hosted tier's short ones.
      expect(h.system.startsWith("You are SiteOrigin Builder's assistant.")).toBe(true);
      expect(t.system, `step ${i}`).not.toBe(h.system);
      expect(t.system, `step ${i}`).toBe(fullFocused[i].system);
      expect(t.stableSystem, `step ${i}`).toBe(fullFocused[i].stableSystem);
      // Its record keeps the request as sent, and the student's system message as the hosted tier was sent it.
      expect(record.request.system).toBe(t.system);
      expect(record.student).toEqual({ system: h.system, stableSystem: h.stableSystem });
      expect(record.teacher).toEqual({
        v: TEACHER_RECORD_VERSION,
        target: 'siteorigin',
        studentModel: SITEORIGIN_AI_MODEL.id,
        toolMode: 'site',
        focused: true,
        groups: i === 0 ? [] : ['collections'],
        toolsDigest: toolsDigest(h.tools)
      });
    }
    expect(records[0].teacher.toolsDigest).not.toBe(records[1].teacher.toolsDigest);
    // The file says which model it teaches for.
    expect(lines(teacherDir)[0]).toMatchObject({ type: 'header', teacher: 'siteorigin' });
    // The hosted run's own requests are recorded as any run's are.
    const own = lines(hostedDir).filter((r) => r.type === 'request');
    expect(own).toHaveLength(2);
    for (const r of own) {
      expect(r).not.toHaveProperty('student');
      expect(r).not.toHaveProperty('teacher');
    }
  });

  it('keeps a run recorded without teacher mode as it was', async () => {
    const state = createStarterState('business', 'Test', false);
    const dir = join(scratch('so-teacher-plain'), 'learning');
    const sent = await runOn(state, 'openai', FRONTIER, SCRIPT(), REQUEST, recorder(dir, null));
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
    // The frontier model's own contract: every tool in its full description, not the hosted tier's.
    expect(sent[0].system.startsWith("You are SiteOrigin Builder's assistant.")).toBe(false);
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
    expect(toolsDigest([a, b])).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(toolsDigest([reordered, b])).toBe(toolsDigest([a, b]));
    expect(toolsDigest([b, a])).not.toBe(toolsDigest([a, b]));
    expect(toolsDigest([{ ...a, description: 'A.' }, b])).not.toBe(toolsDigest([a, b]));
    // A brief the request did not send is not part of it.
    expect(toolsDigest([{ ...a, brief: 'short' }, b])).toBe(toolsDigest([a, b]));
  });

  it("fits a teacher's request without the provider data its earlier turns are replayed with", () => {
    const items = [
      { kind: 'user' as const, text: 'Hi' },
      {
        kind: 'assistant' as const,
        text: 'Hello',
        toolCalls: [],
        providerData: [{ type: 'reasoning', encrypted_content: 'x'.repeat(4000) }]
      }
    ];
    const replayed = estimateRequestTokens('', [], items);
    const canonical = estimateRequestTokens('', [], items, false, false, false);
    expect(replayed).toBeGreaterThan(1000);
    expect(canonical).toBe(estimateRequestTokens('', [], [items[0], { ...items[1], providerData: undefined }]));
  });
});

describe('teacher mode at launch (#4919)', () => {
  const on = { SITEORIGIN_LEARNING: '1' };

  it('never records an automated launch that does not ask for teacher mode, whatever it inherits', () => {
    const automated = { automated: true };
    expect(readLearningConfig(on, '/data/learning', automated)).toBeNull();
    expect(readLearningConfig({ ...on, SITEORIGIN_LEARNING_DIR: '/elsewhere' }, '/data/learning', automated)).toBeNull();
    expect(readLearningConfig({ ...on, SITEORIGIN_LEARNING_TEACHER: ' ' }, '/data/learning', automated)).toBeNull();
    // The same environment records a launch by hand, as before.
    expect(readLearningConfig(on, '/data/learning')).toMatchObject({ dir: '/data/learning', teacher: null });
  });

  it('records an automated launch in teacher mode, to the folder it names', () => {
    const dir = join(scratch('so-teacher-launch'), 'records');
    const env = { ...on, SITEORIGIN_LEARNING_TEACHER: 'siteorigin', SITEORIGIN_LEARNING_DIR: dir, SITEORIGIN_LEARNING_LABELS: 'run=1' };
    for (const automated of [true, false])
      expect(readLearningConfig(env, '/data/learning', { automated })).toEqual({
        dir: resolve(dir),
        labels: { run: '1' },
        problems: [],
        teacher: 'siteorigin'
      } satisfies LearningConfig);
  });

  it('refuses teacher mode it cannot have, rather than recording chats some other way', () => {
    const project = scratch('so-teacher-in-project');
    writeFileSync(join(project, PROJECT_MARKER), '{}');
    mkdirSync(join(project, 'records'));
    const linked = join(scratch('so-teacher-link'), 'records');
    symlinkSync(join(project, 'records'), linked);
    const outside = scratch('so-teacher-outside');
    const cases: Array<[Record<string, string>, string]> = [
      [{ SITEORIGIN_LEARNING_TEACHER: 'siteorigin', SITEORIGIN_LEARNING_DIR: outside }, 'SITEORIGIN_LEARNING=1'],
      [{ ...on, SITEORIGIN_LEARNING_TEACHER: 'gpt', SITEORIGIN_LEARNING_DIR: outside }, '"gpt"'],
      [{ ...on, SITEORIGIN_LEARNING_TEACHER: 'siteorigin' }, 'SITEORIGIN_LEARNING_DIR'],
      [{ ...on, SITEORIGIN_LEARNING_TEACHER: 'siteorigin', SITEORIGIN_LEARNING_DIR: join(project, 'records') }, 'inside the project'],
      [{ ...on, SITEORIGIN_LEARNING_TEACHER: 'siteorigin', SITEORIGIN_LEARNING_DIR: linked }, 'inside the project']
    ];
    for (const [env, why] of cases)
      for (const automated of [true, false]) {
        const config = readLearningConfig(env, '/data/learning', { automated });
        expect(config, JSON.stringify(env)).toEqual({ refused: expect.stringContaining(why) });
        expect((config as { refused: string }).refused).toContain('Learning mode is off.');
      }
  });
});
