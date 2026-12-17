import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportTeacher,
  streamTeacher,
  fewestGroups,
  formatExportReport,
  type ExportResult,
  type StudentExample,
  type RouterExample,
  type TrajectoryExample,
  type TrajectoryTurn
} from '@agent/learning-export';
import { wireMessages, wireTools } from '@agent/student-wire';
import { TEACHER_RECORD_VERSION, teacherTools, toolsDigest, withTeacherNote } from '@agent/teacher';
import { teacherRunbook } from '@agent/teacher-runbook';
import { KIMI_FIREWORKS } from '@shared/teacher-endpoints';

/** The open model the launch taught with. */
const TEACHER_ID = { host: 'fireworks', model: KIMI_FIREWORKS };
import { GROUP_TOOLS, offeredGroups, requestToolsTool, TOOL_GROUPS, type ToolGroup } from '@agent/tool-groups';
import { minimalTool } from '@agent/tools';
import type { CanonicalItem, ToolDefinition } from '@agent/types';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { ASK_LOCATE_NUDGE, UNAPPLIED_EDIT_NUDGE } from '@agent/orchestrator-prompts';
import { parseExportArgs, readLines, runLearningExport } from '../../scripts/learning/export';

const TEACHER_SYSTEM = 'FULL focused instructions for the teacher.';
const STUDENT_SYSTEM = 'Minimal instructions for the student.';

const tool = (name: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDefinition => ({
  name,
  description: `${name} does its job.`,
  parameters: { type: 'object', properties, required, additionalProperties: false }
});
const READ = tool('read_page', { pageId: { type: 'string' }, nodeId: { type: 'string' } }, ['pageId']);
/** request_tools as the student is offered it: the groups by name alone (the teacher's says what each is for). */
const REQUEST_TOOLS = requestToolsTool(['collection_schema', 'data_sources'], true);
/** A tool of the collection_schema group (GROUP_TOOLS), which request_tools opens. */
const DEFINE_COLLECTION = tool('define_collection');
const PATCH = tool('apply_source_patch', { definitionId: { type: 'string' }, source: { type: 'string' } }, ['definitionId']);
const BASE_TOOLS = [READ, REQUEST_TOOLS, PATCH];
/** Words of GROUP_TEXT.collections that only the teacher's request_tools carries. */
const GROUP_HINT = 'collection_schema: ';

/**
 * One conversation's recording, built as learning mode writes it (docs/learning-mode.md): each record stamped with
 * the conversation, and a run's records with the run.
 */
class Recording {
  lines: string[] = [];
  private requestIndex = 0;
  constructor(readonly conversationId: string) {
    this.add({
      type: 'header',
      labels: { experiment: 'teacher-v1' },
      app: { name: 'SiteOrigin Studio', version: '0.1.0', commit: 'abc1234' },
      teacher: 'siteorigin'
    });
  }
  add(record: Record<string, unknown>, runId?: string) {
    this.lines.push(
      JSON.stringify({ ...record, conversationId: this.conversationId, time: '2026-12-08T00:00:00.000Z', ...(runId ? { runId } : {}) })
    );
  }
  run(runId: string, text: string) {
    this.add({ type: 'user', mode: 'edit', project: '/p', message: { role: 'user', text } }, runId);
    return new Run(this, runId);
  }
  nextIndex() {
    return ++this.requestIndex;
  }
  get jsonl() {
    return this.lines.join('\n') + '\n';
  }
}

class Run {
  private initialMenu?: ToolGroup[];
  constructor(
    private rec: Recording,
    readonly runId: string
  ) {}
  add(record: Record<string, unknown>) {
    this.rec.add(record, this.runId);
    return this;
  }
  /** A teacher request, its reply (or error), and the results of the reply's calls. */
  turn(opts: {
    step: number;
    attempt?: number;
    items: CanonicalItem[];
    /** The student's tools: the teacher is sent them as teacherTools makes them. */
    tools?: ToolDefinition[];
    /** The run's own tools, whose parameters the teacher is sent (#5499): the student's, unless given. */
    full?: ToolDefinition[];
    groups?: string[];
    reply?: { text?: string; calls?: Array<{ id: string; name: string; args: unknown }>; stopReason?: string };
    error?: Record<string, unknown>;
    resend?: boolean;
    results?: Array<{ id: string; ok: boolean; content: unknown; error?: Record<string, unknown> }>;
    teacher?: boolean;
    guide?: boolean;
    note?: string;
    /** The student's system message, when the step's differs. */
    system?: string;
    /** The model that taught: the launch's open model, unless given. */
    endpoint?: { host: string; model: string };
  }) {
    const ctx = { call: 'turn', provider: 'local', requestIndex: this.rec.nextIndex(), step: opts.step, attempt: opts.attempt ?? 0 };
    const endpoint = opts.endpoint ?? TEACHER_ID;
    const tools = opts.tools ?? BASE_TOOLS;
    const sent = teacherTools(tools, opts.full ?? tools);
    const initialMenu = (this.initialMenu ??= offeredGroups(tools.find((t) => t.name === 'request_tools')));
    const system = withTeacherNote({ text: TEACHER_SYSTEM }, opts.note, opts.guide ? { mode: 'edit', tools: sent } : undefined).text;
    const request = { model: endpoint.model, system, items: opts.items, tools: sent, maxOutputTokens: 4096 };
    const teacher =
      opts.teacher === false
        ? {}
        : {
            student: { system: opts.system ?? STUDENT_SYSTEM, stableSystem: 10, tools, toolsDigest: toolsDigest(tools) },
            teacher: {
              v: TEACHER_RECORD_VERSION,
              ...(opts.note ? { noted: true } : {}),
              target: 'siteorigin',
              endpoint,
              studentModel: SITEORIGIN_AI_MODEL.id,
              toolMode: 'site',
              focused: true,
              frontierAccess: false,
              frontierLevel: null,
              groups: opts.groups ?? [],
              toolsDigest: toolsDigest(sent),
              wordsOpenedGroups: [],
              branchGroups: [],
              viewGroups: [],
              requestedGroups: opts.groups ?? [],
              initialGroupTools: Object.fromEntries(initialMenu.map((group) => [group, GROUP_TOOLS[group]])),
              initialMenu
            }
          };
    this.add({ type: 'request', ...ctx, model: endpoint.model, request, ...teacher });
    if (opts.resend) this.add({ type: 'resend', ...ctx, kind: 'resend', reason: 'server fallback' });
    const calls = (opts.reply?.calls ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args)
    }));
    if (opts.error) this.add({ type: 'response', ...ctx, error: { type: 'error', ...opts.error } });
    else if (opts.reply)
      this.add({
        type: 'response',
        ...ctx,
        reply: {
          type: 'done',
          stopReason: opts.reply.stopReason ?? (calls.length ? 'tool_use' : 'end'),
          text: opts.reply.text ?? '',
          toolCalls: calls,
          providerData: { secret: 'provider state' }
        }
      });
    for (const r of opts.results ?? []) {
      const call = calls.find((c) => c.id === r.id)!;
      this.add({
        type: 'tool_result',
        call,
        ok: r.ok,
        item: { kind: 'tool_result', callId: call.id, name: call.name, content: JSON.stringify(r.content), isError: !r.ok },
        ...(r.error ? { error: r.error } : {})
      });
    }
    return { calls, items: opts.items };
  }
  end(status = 'completed', extra: Record<string, unknown> = {}) {
    return this.add({
      type: 'outcome',
      status,
      message: { role: 'assistant', result: { status, summary: 'Done.', changes: [], validation: [], ...extra } }
    });
  }
}

const assistant = (text: string, calls: Array<{ id: string; name: string; arguments: string }>): CanonicalItem => ({
  kind: 'assistant',
  text,
  toolCalls: calls,
  providerData: { secret: 'provider state' }
});
const result = (id: string, name: string, content: unknown, isError = false): CanonicalItem => ({
  kind: 'tool_result',
  callId: id,
  name,
  content: JSON.stringify(content),
  isError
});

/** A multi-step run that opens a tool group with request_tools, then uses the tool it opened. */
function requestToolsRun(rec: Recording) {
  const run = rec.run('run_groups', 'Add a posts collection.');
  const user: CanonicalItem = { kind: 'user', text: 'Add a posts collection.' };
  const one = run.turn({
    step: 1,
    items: [user],
    reply: { text: 'Opening the collection tools.', calls: [{ id: 'c1', name: 'request_tools', args: { groups: ['collection_schema'] } }] },
    results: [{ id: 'c1', ok: true, content: { ok: true, opened: ['collection_schema'] } }]
  });
  const items2 = [
    user,
    assistant('Opening the collection tools.', one.calls),
    result('c1', 'request_tools', { ok: true, opened: ['collection_schema'] })
  ];
  const two = run.turn({
    step: 2,
    items: items2,
    tools: [...BASE_TOOLS, DEFINE_COLLECTION],
    groups: ['collection_schema'],
    reply: { calls: [{ id: 'c2', name: 'define_collection', args: {} }] },
    results: [{ id: 'c2', ok: true, content: { ok: true, collectionId: 'posts' } }]
  });
  const items3 = [...items2, assistant('', two.calls), result('c2', 'define_collection', { ok: true, collectionId: 'posts' })];
  run.turn({
    step: 3,
    items: items3,
    tools: [...BASE_TOOLS, DEFINE_COLLECTION],
    groups: ['collection_schema'],
    reply: { text: 'Added posts.' }
  });
  run.end();
  return { items2, items3 };
}

/** A run whose first attempt the provider failed, retried, whose next call was refused, and that then recovered. */
function repairRun(rec: Recording) {
  const run = rec.run('run_repair', 'Read the home page.');
  const user: CanonicalItem = { kind: 'user', text: 'Read the home page.' };
  run.turn({ step: 1, items: [user], error: { code: 'rate_limit', message: 'Slow down.' } });
  const retried = run.turn({
    step: 1,
    attempt: 1,
    resend: true,
    items: [user],
    reply: { calls: [{ id: 'r1', name: 'read_page', args: { pageId: 'home' } }] },
    results: [{ id: 'r1', ok: true, content: { ok: true, pages: ['home'] } }]
  });
  const items2 = [user, assistant('', retried.calls), result('r1', 'read_page', { ok: true, pages: ['home'] })];
  const bad = run.turn({
    step: 2,
    items: items2,
    reply: { calls: [{ id: 'r2', name: 'read_page', args: { pageId: 5 } }] },
    results: [
      {
        id: 'r2',
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT', message: 'pageId: Expected string' } },
        error: { code: 'INVALID_ARGUMENT', message: 'pageId: Expected string' }
      }
    ]
  });
  const items3 = [...items2, assistant('', bad.calls), result('r2', 'read_page', { error: { code: 'INVALID_ARGUMENT' } }, true)];
  run.turn({ step: 3, items: items3, reply: { text: 'The home page has a hero.' } });
  run.end();
}

/** A run whose first source patch built with errors (though the patch itself was applied, `ok: true`), then fixed. */
function compileRun(rec: Recording, fixed: boolean) {
  const run = rec.run(fixed ? 'run_compile' : 'run_compile_left', 'Fix the card component.');
  const user: CanonicalItem = { kind: 'user', text: 'Fix the card component.' };
  const broken = { ok: true, revision: 4, hash: 'h1', compileErrors: ['Card.svelte: x is not defined'] };
  const first = run.turn({
    step: 1,
    items: [user],
    reply: { calls: [{ id: 'p1', name: 'apply_source_patch', args: { definitionId: 'card', source: '<p>{x}</p>' } }] },
    results: [{ id: 'p1', ok: true, content: broken }]
  });
  const items2 = [user, assistant('', first.calls), result('p1', 'apply_source_patch', broken)];
  if (fixed) {
    const clean = { ok: true, revision: 5, hash: 'h2', compileErrors: [] };
    const second = run.turn({
      step: 2,
      items: items2,
      reply: { calls: [{ id: 'p2', name: 'apply_source_patch', args: { definitionId: 'card', source: '<p>ok</p>' } }] },
      results: [{ id: 'p2', ok: true, content: clean }]
    });
    run.turn({
      step: 3,
      items: [...items2, assistant('', second.calls), result('p2', 'apply_source_patch', clean)],
      reply: { text: 'Fixed.' }
    });
  } else run.turn({ step: 2, items: items2, reply: { text: 'Done.' } });
  run.end();
}

function undoneRun(rec: Recording, redone: boolean) {
  const runId = redone ? 'run_redone' : 'run_undone';
  rec
    .run(runId, 'Make the title bigger.')
    .turn({ step: 1, items: [{ kind: 'user', text: 'Make the title bigger.' }], reply: { text: 'Done.' } });
  new Run(rec, runId).end();
  rec.add({ type: 'header', continued: true, labels: {} });
  rec.add({ type: 'undo', via: 'undo' }, runId);
  if (redone) rec.add({ type: 'redo', via: 'redo' }, runId);
}

function imageRun(rec: Recording) {
  const run = rec.run('run_image', 'Match this screenshot.');
  run.turn({
    step: 1,
    items: [{ kind: 'user', text: 'Match this screenshot.', images: [{ mediaType: 'image/png', data: '(1200 bytes left out)' } as never] }],
    error: { code: 'invalid_request', message: 'The SiteOrigin AI model can not see pictures.', noVision: true }
  });
  run.end('failed');
}

const byRun = (r: ExportResult, runId: string) => r.examples.filter((e) => e.meta.runId === runId);
const findings = (r: ExportResult, runId: string) => r.report.findings.filter((f) => f.runId === runId);

describe('hosted teacher export (#4922)', () => {
  it("exports each step with the student system message, that step's exact tools and its history", () => {
    const rec = new Recording('c_groups');
    const { items2, items3 } = requestToolsRun(rec);
    rec.lines.splice(
      3,
      0,
      JSON.stringify({
        type: 'teacher_reasoning',
        rawOnly: true,
        conversationId: rec.conversationId,
        runId: 'run_groups',
        requestIndex: 1,
        trace: { text: 'reasoning only in the raw log' }
      })
    );
    const exported = exportTeacher([{ file: 'groups.jsonl', jsonl: rec.jsonl }]);
    expect(JSON.stringify(exported)).not.toContain('reasoning only in the raw log');
    const { examples, report } = exported;
    expect(report.totals).toMatchObject({ teacherRequests: 3, exported: 3, firstPass: 3, repaired: 0, rejected: 0 });
    const [one, two, three] = examples;
    for (const ex of examples) {
      expect(ex.messages[0]).toEqual({ role: 'system', content: STUDENT_SYSTEM });
      expect(JSON.stringify(ex)).not.toContain(TEACHER_SYSTEM);
      // The provider's own state never reaches the example.
      expect(JSON.stringify(ex.messages)).not.toContain('provider state');
    }
    // The student's tools (#5498): its request_tools names the groups alone, where the teacher's said what each is for.
    expect(one.tools).toEqual(wireTools(BASE_TOOLS));
    expect(JSON.stringify(examples.map((e) => e.tools))).not.toContain(GROUP_HINT);
    expect(rec.jsonl).toContain(GROUP_HINT);
    expect(one.meta).toMatchObject({
      toolsDigest: toolsDigest(BASE_TOOLS),
      teacherToolsDigest: toolsDigest(teacherTools(BASE_TOOLS, BASE_TOOLS)),
      wordsOpenedGroups: [],
      branchGroups: [],
      viewGroups: [],
      requestedGroups: [],
      initialMenu: ['collection_schema', 'data_sources']
    });
    expect(one.meta.toolsDigest).not.toBe(one.meta.teacherToolsDigest);
    expect(one.messages.at(-1)).toEqual({
      role: 'assistant',
      content: 'Opening the collection tools.',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'request_tools', arguments: { groups: ['collection_schema'] } } }]
    });
    // The group request_tools opened is in the next step's tools, and its history is the request's own.
    expect(two.tools).toEqual(wireTools([...BASE_TOOLS, DEFINE_COLLECTION]));
    expect(two.meta.groups).toEqual(['collection_schema']);
    expect(two.meta.requestedGroups).toEqual(['collection_schema']);
    expect(two.messages.slice(0, -1)).toEqual(wireMessages(STUDENT_SYSTEM, items2));
    expect(two.messages.at(-3)).toEqual(one.messages.at(-1));
    expect(three.messages).toEqual(wireMessages(STUDENT_SYSTEM, [...items3, { kind: 'assistant', text: 'Added posts.', toolCalls: [] }]));
    expect(three.meta).toMatchObject({
      runId: 'run_groups',
      requestIndex: 3,
      step: 3,
      attempt: 0,
      studentModel: SITEORIGIN_AI_MODEL.id,
      outcome: 'completed',
      stopReason: 'end',
      repaired: false,
      repairReasons: [],
      source: { file: 'groups.jsonl' }
    });
  });

  it("exports the student's parameters without their descriptions, which only the teacher was sent (#5499)", () => {
    const WORDS = 'The page to read, by its ID.';
    const full = [tool('read_page', { pageId: { type: 'string', description: WORDS } }, ['pageId']), REQUEST_TOOLS, PATCH];
    const student = full.map(minimalTool);
    const rec = new Recording('c_described');
    const run = rec.run('run_described', 'Read the home page.');
    const user: CanonicalItem = { kind: 'user', text: 'Read the home page.' };
    const one = run.turn({
      step: 1,
      items: [user],
      tools: student,
      full,
      reply: { calls: [{ id: 'c1', name: 'read_page', args: { pageId: 'p_home' } }] },
      results: [{ id: 'c1', ok: true, content: { ok: true } }]
    });
    run.turn({
      step: 2,
      items: [user, assistant('', one.calls), result('c1', 'read_page', { ok: true })],
      tools: student,
      full,
      reply: { text: 'Read.' }
    });
    run.end();
    // The teacher was sent the words; the record keeps the student's tools beside them.
    expect(rec.jsonl).toContain(WORDS);
    const { examples, report } = exportTeacher([{ file: 'described.jsonl', jsonl: rec.jsonl }]);
    expect(report.totals).toMatchObject({ exported: 2, rejected: 0 });
    for (const ex of examples) {
      expect(ex.tools).toEqual(wireTools(student));
      expect(JSON.stringify(ex.tools)).not.toContain(WORDS);
      expect(ex.meta.toolsDigest).toBe(toolsDigest(student));
      expect(ex.meta.teacherToolsDigest).toBe(toolsDigest(teacherTools(student, full)));
    }
  });

  it("holds each request to the student's own tools, and rejects a record whose two tool lists disagree (#5498)", () => {
    /** The request_tools run with its first request's record changed by `change`. */
    const changed = (change: (r: Record<string, any>) => Record<string, any>) => {
      const rec = new Recording('c_split_tools');
      requestToolsRun(rec);
      let first = true;
      const lines = rec.lines.map((l) => {
        const r = JSON.parse(l);
        if (r.type !== 'request' || !first) return l;
        first = false;
        return JSON.stringify(change(r));
      });
      const r = exportTeacher([{ file: 'split.jsonl', jsonl: lines.join('\n') }]);
      return findings(r, 'run_groups').map((f) => f.code);
    };
    const studentTools = (r: Record<string, any>, tools: ToolDefinition[]) => ({
      ...r,
      student: { ...r.student, tools, toolsDigest: toolsDigest(tools) }
    });
    expect(changed((r) => r)).toEqual([]);
    // The student's digest no longer names its tools.
    expect(changed((r) => ({ ...r, student: { ...r.student, toolsDigest: 'sha256:0' } }))).toEqual(['tools_digest_mismatch']);
    // Self-consistent, but the student is offered another tool than the teacher was.
    expect(changed((r) => studentTools(r, [READ, REQUEST_TOOLS, DEFINE_COLLECTION]))).toEqual(['tools_digest_mismatch']);
    // Or request_tools offers the student other groups.
    expect(changed((r) => studentTools(r, [READ, requestToolsTool(['collection_schema'], true), PATCH]))).toEqual([
      'tools_digest_mismatch'
    ]);
    // A record of the first version, or without the student's tools or where its groups came from, is not read.
    // An enum value the app no longer knows is still a group the student was offered and the teacher was not.
    expect(
      changed((r) =>
        studentTools(r, [
          READ,
          { ...REQUEST_TOOLS, parameters: requestToolsTool(['collection_schema', 'data_sources', 'retired' as never], true).parameters },
          PATCH
        ])
      )
    ).toEqual(['tools_digest_mismatch']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, v: 1 } }))).toEqual(['unsupported_teacher_record']);
    // Nor one of the second, whose student tools kept their parameters' descriptions (#5499).
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, v: 2 } }))).toEqual(['unsupported_teacher_record']);
    // Nor one of the fourth, which never said whether the run could consult a frontier model.
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, v: 4, frontierAccess: undefined } }))).toEqual(['unsupported_teacher_record']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, frontierAccess: 'no' } }))).toEqual(['unsupported_teacher_record']);
    // A level its system message doesn't carry, and a run of two budgets.
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, frontierLevel: 'high' } }))).toEqual([
      'unapproved_teacher',
      'unsupported_teacher_record'
    ]);
    for (const k of ['wordsOpenedGroups', 'branchGroups', 'viewGroups', 'requestedGroups'])
      expect(
        changed((r) => ({ ...r, teacher: { ...r.teacher, [k]: undefined } })),
        k
      ).toEqual(['unsupported_teacher_record']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, initialMenu: [null] } }))).toEqual(['unsupported_teacher_record']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, initialGroupTools: {} } }))).toEqual(['unsupported_teacher_record']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, initialGroupTools: { brand: [42] } } }))).toEqual([
      'unsupported_teacher_record'
    ]);
    expect(changed((r) => ({ ...r, student: { system: r.student.system, stableSystem: 10 } }))).toEqual(['unsupported_teacher_record']);
    expect(changed((r) => ({ ...r, teacher: { ...r.teacher, initialMenu: undefined } }))).toEqual(['unsupported_teacher_record']);
  });

  it("rejects a call that fits the teacher's tool but not the student's (#5498)", () => {
    const rec = new Recording('c_narrow');
    const run = rec.run('run_narrow', 'Read the home page.');
    run.turn({
      step: 1,
      items: [{ kind: 'user', text: 'Read the home page.' }],
      reply: { calls: [{ id: 'r1', name: 'read_page', args: { pageId: 'home', nodeId: 'n1' } }] },
      results: [{ id: 'r1', ok: true, content: { ok: true } }]
    });
    run.turn({ step: 2, items: [{ kind: 'user', text: 'Read the home page.' }], reply: { text: 'Read.' } });
    run.end();
    const narrow = { ...READ, parameters: { ...READ.parameters, properties: { pageId: { type: 'string' } } } };
    const lines = rec.lines.map((l) => {
      const r = JSON.parse(l);
      if (r.type !== 'request' || r.requestIndex !== 1) return l;
      const tools = [narrow, REQUEST_TOOLS, PATCH];
      return JSON.stringify({ ...r, student: { ...r.student, tools, toolsDigest: toolsDigest(tools) } });
    });
    const r = exportTeacher([{ file: 'narrow.jsonl', jsonl: lines.join('\n') }]);
    expect(
      findings(r, 'run_narrow')
        .filter((f) => f.requestIndex === 1)
        .map((f) => f.code)
    ).toEqual(['invalid_tool_call']);
  });

  it('excludes only the example with unrenderable previous arguments and identifies the bad call', () => {
    const rec = new Recording('c_history');
    requestToolsRun(rec);
    const lines = rec.lines.map((line) => {
      const r = JSON.parse(line);
      if (r.type !== 'request' || r.requestIndex !== 2) return line;
      r.request.items[1].toolCalls[0].arguments = '["collection_schema"]';
      return JSON.stringify(r);
    });
    const r = exportTeacher([{ file: 'history.jsonl', jsonl: lines.join('\n') }]);
    expect(r.examples.map((e) => e.meta.requestIndex)).toEqual([1, 3]);
    expect(findings(r, 'run_groups')).toMatchObject([{ code: 'invalid_tool_call', requestIndex: 2, callId: 'c1' }]);
    expect(r.trajectories).toHaveLength(0);
  });

  it('keeps repaired and retried turns, marked apart from first-pass ones, and rejects the failed ones', () => {
    const rec = new Recording('c_repair');
    repairRun(rec);
    const r = exportTeacher([{ file: 'repair.jsonl', jsonl: rec.jsonl }]);
    const out = byRun(r, 'run_repair');
    expect(out.map((e) => [e.meta.requestIndex, e.meta.repairReasons])).toEqual([
      [2, ['retry', 'resend', 'step_repeated']],
      [4, ['after_tool_error']]
    ]);
    expect(out.every((e) => e.meta.repaired)).toBe(true);
    expect(r.report.totals).toMatchObject({ teacherRequests: 4, exported: 2, firstPass: 0, repaired: 2, rejected: 2 });
    expect(r.report.rejectedBy).toEqual({ model_error: 1, invalid_tool_call: 1, tool_error: 1 });
    const codes = findings(r, 'run_repair').map((f) => [f.code, f.requestIndex, f.callId]);
    expect(codes).toEqual([
      ['model_error', 1, undefined],
      ['invalid_tool_call', 3, 'r2'],
      ['tool_error', 3, 'r2']
    ]);
    // The repaired turn's history keeps the failure it answers.
    expect(out[1].messages.some((m) => m.role === 'tool' && m.content.includes('INVALID_ARGUMENT'))).toBe(true);
  });

  it('keeps a run that recovered from a failed call as a trajectory, the failed step trained with no weight', () => {
    const rec = new Recording('c_recover');
    const run = rec.run('run_recover', 'Read the home page.');
    const ask: CanonicalItem = { kind: 'user', text: 'Read the home page.' };
    const first = run.turn({
      step: 1,
      items: [ask],
      reply: { calls: [{ id: 'r1', name: 'read_page', args: { pageId: 'nope' } }] },
      results: [
        {
          id: 'r1',
          ok: false,
          content: { ok: false, error: { code: 'INVALID_ARGUMENT' } },
          error: { code: 'INVALID_ARGUMENT', message: 'No page.' }
        }
      ]
    });
    const failed = [ask, assistant('', first.calls), result('r1', 'read_page', { ok: false, error: { code: 'INVALID_ARGUMENT' } }, true)];
    const second = run.turn({
      step: 2,
      items: failed,
      reply: { calls: [{ id: 'r2', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'r2', ok: true, content: { ok: true } }]
    });
    run.turn({
      step: 3,
      items: [...failed, assistant('', second.calls), result('r2', 'read_page', { ok: true })],
      reply: { text: 'Read.' }
    });
    run.end();
    const r = exportTeacher([{ file: 'recover.jsonl', jsonl: rec.jsonl }]);
    // The failed step is no example of its own; the steps after it are.
    expect(byRun(r, 'run_recover').map((e) => e.meta.requestIndex)).toEqual([2, 3]);
    expect(r.trajectories).toHaveLength(1);
    expect(r.trajectories[0].turns.map((t) => t.lossWeight)).toEqual([0, 1, 1]);
    expect(r.trajectories[0].meta.masked).toBe(1);
    // Which open model taught it, and in which mode.
    expect(r.trajectories[0].meta).toMatchObject({ teacher: TEACHER_ID, teacherMode: 'strong' });
    // A router example labels every tool the run used: not one with a step it does not train.
    expect(r.routerExamples).toHaveLength(0);
    expect(r.report.routerSkippedBy).toEqual({ masked_turns: 1 });
  });

  it('keeps private guidance out of replies, JSON arguments, earlier history and the student system', () => {
    const note = 'Check the saved "About" title on the page before reporting that it has changed.';
    const guide = teacherRunbook({ mode: 'edit', tools: BASE_TOOLS }).split('\n')[2];
    const user: CanonicalItem = { kind: 'user', text: 'Check the title.' };
    for (const source of ['clean', 'private transport', 'reply', 'history', 'call', 'system', 'tag', 'note', 'tool data']) {
      const rec = new Recording('c_private');
      const run = rec.run('r_private', 'Check the title.');
      const first = run.turn({
        step: 1,
        items: [user],
        note,
        guide: true,
        reply: { calls: [{ id: 'my_call', name: 'read_page', args: { pageId: source === 'call' ? note : 'pg_about' } }] },
        results: [
          { id: 'my_call', ok: true, content: source === 'tool data' ? { ok: true, providerData: { reasoning: note } } : { ok: true } }
        ]
      });
      const previous = assistant(source === 'history' ? guide : '', first.calls);
      if (previous.kind === 'assistant' && source !== 'clean')
        previous.providerData = { reasoning: note + '\n' + guide + '<teacher_note>' };
      run.turn({
        step: 2,
        guide: true,
        note,
        items: [user, previous, result('my_call', 'read_page', { ok: true })],
        system: source === 'system' ? STUDENT_SYSTEM + '\n' + guide : STUDENT_SYSTEM,
        reply: {
          text:
            source === 'reply'
              ? guide
              : source === 'tag'
                ? '<teacher_note>Keep this in mind</teacher_note>'
                : source === 'note'
                  ? note
                  : 'The title is About.'
        }
      });
      run.end();
      const r = exportTeacher([{ file: 'private.jsonl', jsonl: rec.jsonl }]);
      if (source === 'clean' || source === 'private transport') {
        const training = JSON.stringify([r.examples, r.trajectories, r.routerExamples]);
        expect(training).not.toContain('providerData');
        expect(training).not.toContain('<teacher_note>');
        expect(training).not.toContain(guide);
        expect(training).not.toContain(JSON.stringify(note).slice(1, -1));
        expect(r.examples).toHaveLength(2);
        expect(r.trajectories).toHaveLength(1);
        continue;
      }
      expect(findings(r, 'r_private')).toContainEqual(expect.objectContaining({ code: 'private_guidance', scope: 'run' }));
      expect(r.examples).toEqual([]);
      expect(r.trajectories).toEqual([]);
      expect(r.routerExamples).toEqual([]);
      expect(JSON.stringify(r.report)).not.toContain(note);
    }
  });

  it('keeps no run that any model but one open teacher answered', () => {
    const rec = new Recording('c_frontier');
    const run = rec.run('run_frontier', 'Say hello.');
    run.turn({
      step: 1,
      items: [{ kind: 'user', text: 'Say hello.' }],
      reply: { text: 'Hello.' },
      endpoint: { host: 'openai', model: 'gpt-6.2-sol' }
    });
    run.end();
    const mixed = rec.run('run_mixed', 'Say hello.');
    const ask: CanonicalItem = { kind: 'user', text: 'Say hello.' };
    const first = mixed.turn({
      step: 1,
      items: [ask],
      reply: { calls: [{ id: 'm1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'm1', ok: true, content: { ok: true } }]
    });
    mixed.turn({
      step: 2,
      items: [ask, assistant('', first.calls), result('m1', 'read_page', { ok: true })],
      reply: { text: 'Hello.' },
      endpoint: { host: 'deepseek', model: 'deepseek-flash' }
    });
    mixed.end();
    const r = exportTeacher([{ file: 'frontier.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(r.trajectories).toEqual([]);
    expect(r.report.rejectedBy).toMatchObject({ unapproved_teacher: 3 });
  });

  it('keeps no run whose teacher stamp names an open model the request was not sent to', () => {
    const rec = new Recording('c_stamp');
    const run = rec.run('run_stamp', 'Say hello.');
    run.turn({ step: 1, items: [{ kind: 'user', text: 'Say hello.' }], reply: { text: 'Hello.' } });
    run.end();
    expect(exportTeacher([{ file: 'stamp.jsonl', jsonl: rec.jsonl }]).examples).toHaveLength(1);
    for (const sent of [{ provider: 'openai' }, { model: 'gpt-6.2-sol' }, { requestModel: 'gpt-6.2-sol' }]) {
      const lines = rec.lines.map((l) => {
        const r = JSON.parse(l);
        if (r.type !== 'request') return l;
        if (sent.provider) r.provider = sent.provider;
        if (sent.model) r.model = sent.model;
        if (sent.requestModel) r.request.model = sent.requestModel;
        return JSON.stringify(r);
      });
      const r = exportTeacher([{ file: 'stamp.jsonl', jsonl: lines.join('\n') }]);
      expect(r.examples, JSON.stringify(sent)).toEqual([]);
      expect(r.report.rejectedBy).toMatchObject({ unapproved_teacher: 1 });
    }
  });

  it('rejects a source patch that applied but did not build, and marks the turns that repaired it', () => {
    const rec = new Recording('c_compile');
    compileRun(rec, true);
    compileRun(rec, false);
    const r = exportTeacher([{ file: 'compile.jsonl', jsonl: rec.jsonl }]);
    expect(byRun(r, 'run_compile').map((e) => [e.meta.step, e.meta.repairReasons])).toEqual([
      [2, ['after_compile_error']],
      [3, ['after_compile_error']]
    ]);
    expect(findings(r, 'run_compile').map((f) => [f.code, f.scope, f.callId])).toEqual([['compile_error', 'request', 'p1']]);
    // Left unfixed, the whole run goes.
    expect(byRun(r, 'run_compile_left')).toEqual([]);
    expect(findings(r, 'run_compile_left').map((f) => f.code)).toEqual(['unresolved_compile_error', 'compile_error']);
    expect(r.report.totals.rejectedRuns).toBe(1);
  });

  it('a source patch result cut short is unverified, not clean', () => {
    const rec = new Recording('c_clipped');
    const run = rec.run('run_clipped', 'Patch it.');
    run.turn({
      step: 1,
      items: [{ kind: 'user', text: 'Patch it.' }],
      reply: { calls: [{ id: 'p1', name: 'apply_source_patch', args: { definitionId: 'card' } }] },
      results: [{ id: 'p1', ok: true, content: { ok: true, revision: 2, leftOut: ['compileErrors'], partial: '{"compileErrors":["' } }]
    });
    run.end();
    const r = exportTeacher([{ file: 'clipped.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(r.report.rejectedBy).toEqual({ compile_unverified: 1 });
  });

  it('rejects an undone run, but not one redone after its undo', () => {
    const rec = new Recording('c_undo');
    undoneRun(rec, false);
    undoneRun(rec, true);
    const r = exportTeacher([{ file: 'undo.jsonl', jsonl: rec.jsonl }]);
    expect(byRun(r, 'run_undone')).toEqual([]);
    expect(findings(r, 'run_undone').map((f) => [f.code, f.scope])).toEqual([['undone', 'run']]);
    expect(byRun(r, 'run_redone')).toHaveLength(1);
    expect(r.report.rejectedBy).toEqual({ undone: 1 });
  });

  it('rejects an image-dependent request, whose pictures were never recorded', () => {
    const rec = new Recording('c_image');
    imageRun(rec);
    const r = exportTeacher([{ file: 'image.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(r.report.rejectedBy).toEqual({ unsuccessful_outcome: 1, image_dependent: 1 });
    expect(findings(r, 'run_image').map((f) => f.code)).toEqual(['unsuccessful_outcome', 'image_dependent', 'image_dependent']);
  });

  it('rejects incomplete turns and runs, and reports lines it cannot read', () => {
    const rec = new Recording('c_incomplete');
    const run = rec.run('run_open', 'Do it.');
    run.turn({
      step: 1,
      items: [{ kind: 'user', text: 'Do it.' }],
      reply: { calls: [{ id: 'x1', name: 'read_page', args: { pageId: 'home' } }] }
    });
    // Cut off part way, then a code fix and a run recorded without teacher mode: neither is a teacher turn.
    rec.lines.push('{"type":"response","conversationId":"c_inc');
    // A code fix's lines carry no run.
    rec.add({ type: 'request', call: 'fixer', provider: 'openai', request: {} });
    const plain = rec.run('run_plain', 'Hi.');
    plain.turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' }, teacher: false });
    plain.end();
    const cut = rec.run('run_cut', 'Write a lot.');
    cut.turn({ step: 1, items: [{ kind: 'user', text: 'Write a lot.' }], reply: { text: 'Lorem', stopReason: 'max_tokens' } });
    cut.end('partial', { incomplete: true });
    const r = exportTeacher([{ file: 'incomplete.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(findings(r, 'run_open').map((f) => f.code)).toEqual(['missing_outcome', 'missing_tool_result']);
    expect(findings(r, 'run_cut').map((f) => f.code)).toEqual(['unsuccessful_outcome', 'incomplete_run', 'truncated_reply']);
    expect(r.report.totals).toMatchObject({ unreadableLines: 1, skippedFixer: 1, skippedNotTeacher: 1, teacherRequests: 2, rejected: 2 });
    expect(r.report.findings.find((f) => f.code === 'unreadable_line')).toMatchObject({ scope: 'line', line: 5 });
  });

  it("rejects calls to tools the request did not offer, and a reply whose tools are not the digest's", () => {
    const rec = new Recording('c_tools');
    const run = rec.run('run_tools', 'Go.');
    run.turn({
      step: 1,
      items: [{ kind: 'user', text: 'Go.' }],
      reply: { calls: [{ id: 'u1', name: 'list_collections', args: {} }] },
      results: [{ id: 'u1', ok: false, content: {}, error: { code: 'INVALID_ARGUMENT', message: 'Unknown tool "list_collections".' } }]
    });
    run.end();
    const lines = rec.lines.map((l) => {
      const r = JSON.parse(l);
      return r.type === 'request' ? JSON.stringify({ ...r, teacher: { ...r.teacher, toolsDigest: 'sha256:0' } }) : l;
    });
    const r = exportTeacher([{ file: 'tools.jsonl', jsonl: lines.join('\n') }]);
    expect(findings(r, 'run_tools').map((f) => f.code)).toEqual(['tools_digest_mismatch', 'invalid_tool_call', 'tool_error']);
  });

  it('rejects the attempt a handoff rolled back, and a run whose records are split across files', () => {
    const rec = new Recording('c_handoff');
    const run = rec.run('run_handoff', 'Build a page.');
    run.turn({ step: 1, items: [{ kind: 'user', text: 'Build a page.' }], reply: { text: 'Done.' } });
    run.add({ type: 'escalate', from: 'siteorigin', to: 'openai', reason: 'malformed' });
    run.end();
    const r = exportTeacher([{ file: 'handoff.jsonl', jsonl: rec.jsonl }]);
    expect(r.report.rejectedBy).toEqual({ rolled_back: 1 });

    const one = new Recording('c_split');
    one.run('run_split', 'Hi.').turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' } });
    const two = new Recording('c_split');
    new Run(two, 'run_split').end();
    const split = exportTeacher([
      { file: 'a.jsonl', jsonl: one.jsonl },
      { file: 'b.jsonl', jsonl: two.jsonl }
    ]);
    expect(split.examples).toEqual([]);
    expect(split.report.rejectedBy.ambiguous_run).toBe(1);
  });

  it('marks a message the app added to steer the model back as a repair, but not one the author steered with', () => {
    const rec = new Recording('c_nudge');
    const run = rec.run('run_nudge', 'Add a page.');
    run.add({ type: 'steer', steerId: 's1', text: 'Make it blue.' });
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'Add a page.' },
      assistant('Working on it.', []),
      { kind: 'user', text: 'While you worked on that request, I added: Make it blue.' }
    ];
    run.turn({ step: 2, items, reply: { text: 'Blue it is.' } });
    run.turn({
      step: 3,
      items: [...items, assistant('Blue it is.', []), { kind: 'user', text: 'Check: the page has no title.' }],
      reply: { text: 'Titled.' }
    });
    run.end();
    const r = exportTeacher([{ file: 'nudge.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples.map((e) => [e.meta.step, e.meta.repairReasons])).toEqual([[3, ['app_nudge']]]);
    // The reply the app sent back is no training target.
    expect(findings(r, 'run_nudge').map((f) => [f.code, f.requestIndex])).toEqual([['nudged_reply', 1]]);
  });

  it('says in plain words what it kept and what it left out, and why', () => {
    const rec = new Recording('c_text');
    repairRun(rec);
    const text = formatExportReport(exportTeacher([{ file: 'repair.jsonl', jsonl: rec.jsonl }]).report);
    expect(text).toContain('Exported: 2 (first-pass clean: 0, repaired: 2). Rejected: 2.');
    expect(text).toContain('[tool_error] repair.jsonl:');
    expect(text).toContain('after_tool_error: 1');
    expect(text).toContain('Router examples: 0. Trajectories: 0.');
    expect(text).toContain('Runs with no router example, by reason:\n  unclean_run: 1');
  });
});

describe('hosted teacher export: what the recording shows of a run', () => {
  const user = (text: string): CanonicalItem => ({ kind: 'user', text });
  const exported = (rec: Recording) => exportTeacher([{ file: 'run.jsonl', jsonl: rec.jsonl }]);

  it('rejects edits the run took back itself, though it ended no-changes', () => {
    // The author kept a file whose uses the request had removed (#2838): everything it changed goes back.
    const rec = new Recording('c_kept');
    const run = rec.run('run_kept', 'Remove the old logo.');
    const edit = run.turn({
      step: 1,
      items: [user('Remove the old logo.')],
      reply: { calls: [{ id: 'e1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'e1', ok: true, content: { ok: true } }]
    });
    // The result landed an edit.
    rec.lines[rec.lines.length - 1] = JSON.stringify({ ...JSON.parse(rec.lines.at(-1)!), mutated: true, ops: [{ type: 'node.remove' }] });
    run.turn({
      step: 2,
      items: [user('Remove the old logo.'), assistant('', edit.calls), result('e1', 'read_page', { ok: true })],
      reply: { text: 'Kept it.' }
    });
    run.end('no-changes');
    const r = exported(rec);
    expect(r.examples).toEqual([]);
    expect(findings(r, 'run_kept').map((f) => [f.code, f.scope])).toEqual([['rolled_back', 'run']]);

    // A reverted source draft says the same.
    const drafts = new Recording('c_drafts');
    drafts.run('run_drafts', 'Hi.').turn({ step: 1, items: [user('Hi.')], reply: { text: 'Hello.' } });
    new Run(drafts, 'run_drafts').end('completed', { sourceDrafts: [{ definitionId: 'card', reason: 'reverted' }] });
    expect(exported(drafts).report.rejectedBy).toEqual({ rolled_back: 1 });

    // An ordinary no-changes answer that never edited is kept.
    const plain = new Recording('c_answer');
    plain.run('run_answer', 'What fonts?').turn({ step: 1, items: [user('What fonts?')], reply: { text: 'Inter.' } });
    new Run(plain, 'run_answer').end('no-changes');
    expect(exported(plain).examples).toHaveLength(1);
  });

  it('rejects a reply that claimed an edit it never made, and the run that ended on it', () => {
    const rec = new Recording('c_claim');
    const run = rec.run('run_claim', 'Split the opening paragraph.');
    run.turn({ step: 1, items: [user('Split the opening paragraph.')], reply: { text: 'I split the opening paragraph.' } });
    run.turn({
      step: 2,
      items: [user('Split the opening paragraph.'), assistant('I split the opening paragraph.', []), user(UNAPPLIED_EDIT_NUDGE)],
      reply: { text: 'Done.' }
    });
    run.end('no-changes', { checks: [{ status: 'issue', text: 'The AI said it changed the site, but no change was made.' }] });
    const r = exported(rec);
    expect(r.examples).toEqual([]);
    expect(findings(r, 'run_claim').map((f) => [f.code, f.requestIndex ?? null])).toEqual([
      ['unapplied_edit', null],
      ['nudged_reply', 1]
    ]);
  });

  it("never takes an app message that quotes the author for the author's own", () => {
    // The author asked to "make the change"; the app's nudge says the same words.
    const rec = new Recording('c_quote');
    const run = rec.run('run_quote', 'Make the change');
    run.turn({ step: 1, items: [user('Make the change')], reply: { text: 'I made the change.' } });
    const items = [user('Make the change'), assistant('I made the change.', []), user(UNAPPLIED_EDIT_NUDGE)];
    const edit = run.turn({
      step: 2,
      items,
      reply: { calls: [{ id: 'm1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'm1', ok: true, content: { ok: true } }]
    });
    run.turn({ step: 3, items: [...items, assistant('', edit.calls), result('m1', 'read_page', { ok: true })], reply: { text: 'Done.' } });
    run.end();
    const r = exported(rec);
    expect(findings(r, 'run_quote').map((f) => [f.code, f.requestIndex])).toEqual([['nudged_reply', 1]]);
    expect(r.examples.map((e) => e.meta.repairReasons)).toEqual([['app_nudge'], ['app_nudge']]);
  });

  it('excludes an acknowledged duplicate write from the training targets', () => {
    const rec = new Recording('c_duplicate');
    const run = rec.run('run_duplicate', 'Update the heading.');
    run.turn({
      step: 2,
      items: [user('Update the heading.')],
      tools: [tool('update_selected_props', { props: { type: 'object' } }, ['props'])],
      reply: { calls: [{ id: 'd1', name: 'update_selected_props', args: { props: {} } }] },
      results: [{ id: 'd1', ok: true, content: { ok: true, alreadyApplied: true } }]
    });
    run.end();
    const r = exported(rec);
    expect(r.examples).toEqual([]);
    expect(findings(r, 'run_duplicate').map((f) => f.code)).toEqual(['nudged_reply']);
  });

  it('rejects an Ask answer the app sent back to link the places it names', () => {
    // The app keeps the answer that came back, which may correct the first one's directions.
    const rec = new Recording('c_locate');
    const run = rec.run('run_locate', 'Where do I change the logo?');
    run.turn({ step: 1, items: [user('Where do I change the logo?')], reply: { text: 'Open Site settings, then Logo.' } });
    run.turn({
      step: 2,
      items: [user('Where do I change the logo?'), assistant('Open Site settings, then Logo.', []), user(ASK_LOCATE_NUDGE)],
      reply: { text: 'Open Site, then Identity, then Logo.' }
    });
    run.end('no-changes');
    const r = exported(rec);
    expect(r.examples.map((e) => [e.meta.step, e.meta.repairReasons])).toEqual([[2, ['app_nudge']]]);
    expect(findings(r, 'run_locate').map((f) => f.code)).toEqual(['nudged_reply']);

    // When the follow-up found nothing to link, the run keeps the first answer: the follow-up goes too.
    const fallback = new Recording('c_fallback');
    const fb = fallback.run('run_fallback', 'Where do I change the logo?');
    fb.turn({ step: 1, items: [user('Where do I change the logo?')], reply: { text: 'Open Site settings → Logo.' } });
    fb.turn({
      step: 2,
      items: [user('Where do I change the logo?'), assistant('Open Site settings → Logo.', []), user(ASK_LOCATE_NUDGE)],
      reply: { text: 'Open Site → Identity → Logo.' }
    });
    fb.add({
      type: 'outcome',
      status: 'no-changes',
      message: {
        role: 'assistant',
        text: 'Open Site settings → Logo.',
        result: { status: 'no-changes', summary: '', changes: [], validation: [] }
      }
    });
    const f = exported(fallback);
    expect(f.examples).toEqual([]);
    expect(findings(f, 'run_fallback').map((x) => x.code)).toEqual(['nudged_reply', 'replaced_reply']);
  });

  it('keeps a run whose only landed write was a to-do list batch that changed nothing', () => {
    const rec = new Recording('c_tasks');
    const run = rec.run('run_tasks', 'Tidy my tasks.');
    run.turn({
      step: 1,
      items: [user('Tidy my tasks.')],
      reply: { calls: [{ id: 't1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 't1', ok: true, content: { ok: true } }]
    });
    rec.lines[rec.lines.length - 1] = JSON.stringify({ ...JSON.parse(rec.lines.at(-1)!), mutated: true, ops: [{ type: 'task.update' }] });
    run.end('no-changes');
    expect(exported(rec).report.rejectedBy).toEqual({});
    expect(exported(rec).trajectories[0].turns[0].changedSite).toBeFalsy();

    // An edit recorded with no ops of its own (an external source synced) did land: taken back, the run goes.
    const sync = new Recording('c_sync');
    const synced = sync.run('run_sync', 'Sync the posts.');
    synced.turn({
      step: 1,
      items: [user('Sync the posts.')],
      reply: { calls: [{ id: 's1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 's1', ok: true, content: { ok: true } }]
    });
    sync.lines[sync.lines.length - 1] = JSON.stringify({ ...JSON.parse(sync.lines.at(-1)!), mutated: true, ops: [] });
    synced.end('no-changes');
    expect(exported(sync).report.rejectedBy).toEqual({ rolled_back: 1 });

    // A batch that edits the site as well as the to-do list landed an edit.
    const mixed = new Recording('c_mixed');
    const m = mixed.run('run_mixed', 'Tidy up.');
    m.turn({
      step: 1,
      items: [user('Tidy up.')],
      reply: { calls: [{ id: 'x1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'x1', ok: true, content: { ok: true } }]
    });
    mixed.lines[mixed.lines.length - 1] = JSON.stringify({
      ...JSON.parse(mixed.lines.at(-1)!),
      mutated: true,
      ops: [{ type: 'task.update' }, { type: 'node.update' }]
    });
    m.end('no-changes');
    expect(exported(mixed).report.rejectedBy).toEqual({ rolled_back: 1 });

    // A run that ended completed kept its edits, whatever its change list says (a sync lists none).
    const kept = new Recording('c_synced');
    const k = kept.run('run_synced', 'Sync.');
    k.turn({
      step: 1,
      items: [user('Sync.')],
      reply: { calls: [{ id: 'k1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'k1', ok: true, content: { ok: true } }]
    });
    kept.lines[kept.lines.length - 1] = JSON.stringify({ ...JSON.parse(kept.lines.at(-1)!), mutated: true, ops: [] });
    k.end('completed');
    const keptSync = exported(kept);
    expect(keptSync.report.rejectedBy).toEqual({});
    expect(keptSync.examples).toHaveLength(1);
    expect(keptSync.trajectories[0].turns[0].changedSite).toBe(true);

    // Ended completed, an edit of the site's own that left no change was put back: the run goes.
    const back = new Recording('c_back');
    const b = back.run('run_back', 'Retitle, then put it back.');
    b.turn({
      step: 1,
      items: [user('Retitle, then put it back.')],
      reply: { calls: [{ id: 'b1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'b1', ok: true, content: { ok: true } }]
    });
    back.lines[back.lines.length - 1] = JSON.stringify({
      ...JSON.parse(back.lines.at(-1)!),
      mutated: true,
      ops: [{ type: 'page.update' }]
    });
    b.end('completed');
    expect(exported(back).report.rejectedBy).toEqual({ rolled_back: 1 });
  });

  it('reports a run it cannot read and goes on with the rest', () => {
    const rec = new Recording('c_damaged');
    const run = rec.run('run_damaged', 'Patch.');
    run.turn({
      step: 1,
      items: [user('Patch.')],
      reply: { calls: [{ id: 'p1', name: 'apply_source_patch', args: { definitionId: 'card' } }] },
      results: [{ id: 'p1', ok: true, content: { ok: true, compileErrors: [{ toString: null }] } }]
    });
    run.end();
    const ok = new Recording('c_fine');
    ok.run('run_fine', 'Hi.').turn({ step: 1, items: [user('Hi.')], reply: { text: 'Hello.' } });
    new Run(ok, 'run_fine').end();
    const r = exportTeacher([
      { file: 'damaged.jsonl', jsonl: rec.jsonl },
      { file: 'fine.jsonl', jsonl: ok.jsonl }
    ]);
    expect(r.examples.map((e) => e.meta.runId)).toEqual(['run_fine']);
    expect(r.report.rejectedBy).toEqual({ compile_unverified: 1 });
  });

  it('reads earlier conversation as history, not as messages the app added', () => {
    const rec = new Recording('c_third');
    const run = rec.run('run_third', 'Now the footer.');
    const items: CanonicalItem[] = [
      user('Make the header blue.'),
      assistant('Done.', []),
      user('And the links.'),
      assistant('Done.', []),
      user('Now the footer.\n\n<editor_context>\n{}\n</editor_context>')
    ];
    run.turn({ step: 1, items, reply: { text: 'The footer is blue.' } });
    run.end();
    expect(exported(rec).examples.map((e) => e.meta.repairReasons)).toEqual([[]]);
  });

  it('counts a steer only from when it was sent', () => {
    const rec = new Recording('c_late');
    const run = rec.run('run_late', 'Add a page.');
    const items = [user('Add a page.'), assistant('', []), user('Make it blue.')];
    run.turn({ step: 1, items: [user('Add a page.')], reply: { text: 'Working.' } });
    run.turn({ step: 2, items, reply: { text: 'Blue.' } });
    run.add({ type: 'steer', steerId: 's1', text: 'Make it blue.' });
    run.end();
    expect(exported(rec).examples.map((e) => [e.meta.step, e.meta.repairReasons])).toEqual([
      [1, []],
      [2, ['app_nudge']]
    ]);
  });

  it("rejects any patch that reported build errors, though the run's end says the run added none", () => {
    // The recording cannot tell an error from before the run from one the patch made: the patch is left out, the run kept.
    const rec = new Recording('c_baseline');
    const run = rec.run('run_baseline', 'Patch the card.');
    const before = { ok: true, revision: 3, hash: 'h', compileErrors: ['Broken.svelte: y is not defined'] };
    const patch = run.turn({
      step: 1,
      items: [user('Patch the card.')],
      reply: { calls: [{ id: 'p1', name: 'apply_source_patch', args: { definitionId: 'card', source: '<p>ok</p>' } }] },
      results: [{ id: 'p1', ok: true, content: before }]
    });
    run.turn({
      step: 2,
      items: [user('Patch the card.'), assistant('', patch.calls), result('p1', 'apply_source_patch', before)],
      reply: { text: 'Done.' }
    });
    run.end('completed', { checks: [{ status: 'pass', text: 'No new build errors.' }] });
    const r = exported(rec);
    expect(findings(r, 'run_baseline').map((f) => [f.code, f.scope, f.callId])).toEqual([['compile_error', 'request', 'p1']]);
    expect(r.examples.map((e) => [e.meta.step, e.meta.repairReasons])).toEqual([[2, ['after_compile_error']]]);

    // Without a passing build at its end, the same patch is the run's error.
    const left = new Recording('c_unchecked');
    const unchecked = left.run('run_unchecked', 'Patch the card.');
    unchecked.turn({
      step: 1,
      items: [user('Patch the card.')],
      reply: { calls: [{ id: 'p1', name: 'apply_source_patch', args: { definitionId: 'card' } }] },
      results: [{ id: 'p1', ok: true, content: before }]
    });
    unchecked.end();
    expect(findings(exported(left), 'run_unchecked').map((f) => f.code)).toEqual(['unresolved_compile_error', 'compile_error']);
  });

  it('checks arguments as the app reads them, and binds each call to its own result', () => {
    const rec = new Recording('c_args');
    const run = rec.run('run_args', 'Open collections.');
    // A list sent as JSON text, which the app decodes (decodeToolArgs).
    run.turn({
      step: 1,
      items: [user('Open collections.')],
      reply: { calls: [{ id: 'g1', name: 'request_tools', args: { groups: '["collection_schema"]' } }] },
      results: [{ id: 'g1', ok: true, content: { ok: true } }]
    });
    // A result for the same ID but other arguments is not this call's.
    const other = run.turn({
      step: 2,
      items: [user('Open collections.')],
      reply: { calls: [{ id: 'g2', name: 'read_page', args: { pageId: 'about' } }] }
    });
    run.add({
      type: 'tool_result',
      call: { ...other.calls[0], arguments: '{"pageId":"home"}' },
      ok: true,
      item: { kind: 'tool_result', callId: 'g2', name: 'read_page', content: '{"ok":true}' }
    });
    run.end();
    const r = exported(rec);
    expect(r.examples.map((e) => e.meta.step)).toEqual([1]);
    expect(findings(r, 'run_args').map((f) => [f.code, f.callId])).toEqual([['missing_tool_result', 'g2']]);
  });

  it('rejects a run the author stopped, one undone again after a redo, and a picture in a run that succeeded', () => {
    const stopped = new Recording('c_stop');
    const s1 = stopped.run('run_stop', 'Go.');
    s1.turn({ step: 1, items: [user('Go.')], reply: { text: 'Going.' } });
    s1.add({ type: 'stop' });
    s1.end('completed');
    expect(exported(stopped).report.rejectedBy).toEqual({ stopped: 1 });

    const again = new Recording('c_again');
    undoneRun(again, true);
    again.add({ type: 'undo', via: 'undo' }, 'run_redone');
    expect(exported(again).report.rejectedBy).toEqual({ undone: 1 });

    const pictured = new Recording('c_pic');
    const p = pictured.run('run_pic', 'Like this.');
    p.turn({
      step: 1,
      items: [
        {
          kind: 'tool_result',
          callId: 'i1',
          name: 'read_image',
          content: '{}',
          image: { mediaType: 'image/png', data: '(9 bytes left out)' }
        } as never,
        user('Like this.')
      ],
      reply: { text: 'Done.' }
    });
    p.end();
    expect(exported(pictured).report.rejectedBy).toEqual({ image_dependent: 1 });
  });

  it('rejects a request recorded with an empty student system message', () => {
    const rec = new Recording('c_odd');
    const run = rec.run('run_odd', 'Hi.');
    run.turn({ step: 1, items: [user('Hi.')], reply: { text: 'Hello.' } });
    // A student system message left empty: nothing the student could be trained to answer to.
    rec.lines = rec.lines.map((l) => {
      const r = JSON.parse(l);
      return r.type === 'request' ? JSON.stringify({ ...r, student: { ...r.student, system: '' } }) : l;
    });
    run.end();
    const r = exported(rec);
    expect(r.examples).toEqual([]);
    expect(r.report.rejectedBy).toEqual({ unsupported_teacher_record: 1 });
  });
});

describe('learning:export files', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'learning-export-'));
    dirs.push(d);
    return d;
  };

  /** A folder of recordings covering every case, each file's bytes and times noted. */
  function recordings() {
    const root = tmp();
    const dir = join(root, 'teacher');
    mkdirSync(dir);
    const files: Record<string, string> = {};
    const write = (name: string, rec: Recording) => {
      const path = join(dir, name);
      writeFileSync(path, rec.jsonl);
      utimesSync(path, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
      files[path] = rec.jsonl;
    };
    const groups = new Recording('c_groups');
    requestToolsRun(groups);
    write('20261208T000000000Z-c_groups.jsonl', groups);
    const repair = new Recording('c_repair');
    repairRun(repair);
    write('20261208T000001000Z-c_repair.jsonl', repair);
    const compile = new Recording('c_compile');
    compileRun(compile, true);
    write('20261208T000002000Z-c_compile.jsonl', compile);
    const undo = new Recording('c_undo');
    undoneRun(undo, false);
    write('20261208T000003000Z-c_undo.jsonl', undo);
    const image = new Recording('c_image');
    imageRun(image);
    write('20261208T000004000Z-c_image.jsonl', image);
    writeFileSync(join(dir, 'notes.txt'), 'not a recording');
    const unchanged = () => {
      for (const [path, text] of Object.entries(files)) {
        expect(readFileSync(path, 'utf8')).toBe(text);
        expect(statSync(path).mtimeMs).toBe(new Date('2026-01-01T00:00:00Z').getTime());
      }
    };
    return { root, dir, unchanged };
  }

  it('reads a recording line by line, keeping a line cut off at its end', async () => {
    const dir = tmp();
    const read = (text: string) => {
      const path = join(dir, `${Math.random()}.jsonl`);
      writeFileSync(path, text);
      return readLines(path);
    };
    expect(await read('{"a":1}\n{"b":"é"}\n')).toEqual(['{"a":1}', '{"b":"é"}']);
    expect(await read('{"a":1}\n{"b":')).toEqual(['{"a":1}', '{"b":']);
    expect(await read('')).toEqual([]);
  });

  it('reads the command line', () => {
    expect(parseExportArgs(['--out', 'x', 'a.jsonl', 'b'])).toEqual({ out: 'x', inputs: ['a.jsonl', 'b'] });
    expect(parseExportArgs(['--out=x', 'a'])).toEqual({ out: 'x', inputs: ['a'] });
    expect(parseExportArgs(['--target=local-2b', '--out=x', 'a'])).toEqual({ target: 'local-2b', out: 'x', inputs: ['a'] });
    expect(parseExportArgs(['--target', 'local-0.8b', '--out=x', 'a'])).toEqual({ target: 'local-0.8b', out: 'x', inputs: ['a'] });
    expect(parseExportArgs(['--target=other', '--out=x', 'a'])).toHaveProperty('error');
    expect(parseExportArgs(['--target=siteorigin', '--target=local-2b', '--out=x', 'a'])).toHaveProperty('error');
    expect(parseExportArgs(['a'])).toHaveProperty('error');
    expect(parseExportArgs(['--out', 'x'])).toHaveProperty('error');
    expect(parseExportArgs(['--force', '--out', 'x', 'a'])).toHaveProperty('error');
    // A missing folder never takes the next option as its name.
    expect(parseExportArgs(['--out', '--force', 'a'])).toHaveProperty('error');
  });

  it('streams files without losing cross-file vetoes, finding order, or valid examples elsewhere', async () => {
    const one = new Recording('c_across');
    one.run('run_across', 'Hi.').turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' } });
    const two = new Recording('c_across');
    new Run(two, 'run_across').end();
    const middle = new Recording('c_middle');
    requestToolsRun(middle);
    const inputs = [
      { file: 'one', jsonl: one.jsonl },
      { file: 'two', jsonl: middle.jsonl },
      { file: 'three', jsonl: two.jsonl + '\n{' }
    ];
    const expected = exportTeacher(inputs);
    expect(expected.report.rejectedBy.ambiguous_run).toBe(1);
    const groups: Omit<ExportResult, 'report'>[] = [];
    const order: string[] = [];
    const report = await streamTeacher(
      inputs.map((f) => f.file),
      'siteorigin',
      async (file) => {
        order.push(file);
        const jsonl = inputs.find((f) => f.file === file)!.jsonl;
        return { jsonl, digest: file };
      },
      async (rows) => {
        order.push('write');
        groups.push(rows);
      }
    );
    expect(order).toEqual(['one', 'two', 'three', 'one', 'write', 'two', 'write', 'three', 'write']);
    expect(report).toEqual(expected.report);
    for (const key of ['examples', 'trajectories', 'routerExamples'] as const)
      expect(groups.map((g) => g[key]).flat()).toEqual(expected[key]);
  });

  it('does not export an input changed since the check for runs split across files', async () => {
    let n = 0;
    const emitted: unknown[] = [];
    await expect(
      streamTeacher(
        ['a'],
        'siteorigin',
        async () => ({ jsonl: '', digest: String(++n) }),
        async (part) => {
          emitted.push(part);
        }
      )
    ).rejects.toThrow(/changed during export/);
    expect(emitted).toEqual([]);
  });

  it('exports a folder of recordings to a new folder and never changes the recordings', async () => {
    const { root, dir, unchanged } = recordings();
    const out = join(root, 'export-1');
    const { report } = await runLearningExport({ out, inputs: [dir] });
    unchanged();
    expect(readdirSync(dir).sort()).toHaveLength(6);
    expect(readdirSync(out).sort()).toEqual([
      'examples.jsonl',
      'router-examples.jsonl',
      'summary.json',
      'summary.txt',
      'trajectories.jsonl'
    ]);
    // As private as the recordings: the examples hold whole chats.
    if (process.platform !== 'win32') {
      expect(statSync(out).mode & 0o777).toBe(0o700);
      for (const name of readdirSync(out)) expect(statSync(join(out, name)).mode & 0o777).toBe(0o600);
    }
    const examples = readFileSync(join(out, 'examples.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as StudentExample);
    // 3 from the request_tools run, 2 repaired from the repair run, 2 from the compile run; none undone or pictured.
    expect(examples).toHaveLength(7);
    expect(examples.every((e) => e.messages[0].content === STUDENT_SYSTEM)).toBe(true);
    expect(examples.filter((e) => e.meta.repaired)).toHaveLength(4);
    expect(JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'))).toEqual(report);
    expect(report.rejectedBy).toMatchObject({ undone: 1, image_dependent: 1, compile_error: 1, tool_error: 1, model_error: 1 });
    expect(readFileSync(join(out, 'summary.txt'), 'utf8')).toContain('Teacher requests: 12. Exported: 7');
    // One clean run (the request_tools one) of five: a router example and a trajectory each, one record a line.
    const records = (name: string) =>
      readFileSync(join(out, name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    const routed = records('router-examples.jsonl') as RouterExample[];
    const trajectories = records('trajectories.jsonl') as TrajectoryExample[];
    expect(routed.map((r) => r.meta.runId)).toEqual(['run_groups']);
    expect(trajectories.map((t) => t.meta.runId)).toEqual(['run_groups']);
    expect(report.totals).toMatchObject({ routerExamples: 1, trajectories: 1 });
    expect(report.routerSkippedBy).toEqual({ unclean_run: 4 });
    expect(readFileSync(join(out, 'summary.txt'), 'utf8')).toContain('Router examples: 1. Trajectories: 1.');
  });

  it('writes the run datasets empty when no run is clean', async () => {
    const root = tmp();
    const rec = new Recording('c_image');
    imageRun(rec);
    mkdirSync(join(root, 'teacher'));
    writeFileSync(join(root, 'teacher', 'image.jsonl'), rec.jsonl);
    const out = join(root, 'export');
    const { report } = await runLearningExport({ out, inputs: [join(root, 'teacher', 'image.jsonl')] });
    expect(report.totals).toMatchObject({ routerExamples: 0, trajectories: 0 });
    expect(readFileSync(join(out, 'router-examples.jsonl'), 'utf8')).toBe('');
    expect(readFileSync(join(out, 'trajectories.jsonl'), 'utf8')).toBe('');
  });

  it('writes one router example and one trajectory a line', async () => {
    const root = tmp();
    mkdirSync(join(root, 'teacher'));
    const rec = new Recording('c_two');
    for (const runId of ['run_a', 'run_b']) {
      const run = rec.run(runId, 'Hi.');
      run.turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' } });
      run.end();
    }
    writeFileSync(join(root, 'teacher', 'two.jsonl'), rec.jsonl);
    const out = join(root, 'export');
    const result = await runLearningExport({ out, inputs: [join(root, 'teacher')] });
    expect(result.report.totals).toMatchObject({ exported: 2, routerExamples: 2, trajectories: 2 });
    const lines = (name: string) => readFileSync(join(out, name), 'utf8').split('\n');
    const direct = exportTeacher([{ file: join(root, 'teacher', 'two.jsonl'), jsonl: rec.jsonl }]);
    for (const [name, records] of [
      ['examples.jsonl', direct.examples],
      ['router-examples.jsonl', direct.routerExamples],
      ['trajectories.jsonl', direct.trajectories]
    ] as const) {
      expect(lines(name), name).toHaveLength(3);
      expect(
        lines(name)
          .slice(0, 2)
          .map((l) => JSON.parse(l))
          .map((r) => ({ ...r, meta: { ...r.meta, source: undefined } }))
      ).toEqual(records.map((r) => JSON.parse(JSON.stringify({ ...r, meta: { ...r.meta, source: undefined } }))));
    }
  });

  it('refuses to write beside, inside or over the recordings, or over an earlier export', async () => {
    const { root, dir, unchanged } = recordings();
    const file = join(dir, '20261208T000000000Z-c_groups.jsonl');
    await expect(runLearningExport({ out: dir, inputs: [dir] })).rejects.toThrow(/recordings' folder/);
    await expect(runLearningExport({ out: join(dir, 'out'), inputs: [dir] })).rejects.toThrow(/recordings' folder/);
    await expect(runLearningExport({ out: join(dir, 'out'), inputs: [file] })).rejects.toThrow(/recordings' folder/);
    await expect(runLearningExport({ out: root, inputs: [file] })).rejects.toThrow(/holds the recording/);
    const earlier = join(root, 'earlier');
    mkdirSync(earlier);
    writeFileSync(join(earlier, 'examples.jsonl'), 'old');
    await expect(runLearningExport({ out: earlier, inputs: [dir] })).rejects.toThrow(/not an empty folder/);
    expect(readFileSync(join(earlier, 'examples.jsonl'), 'utf8')).toBe('old');
    await expect(runLearningExport({ out: join(root, 'x'), inputs: [join(root, 'missing')] })).rejects.toThrow(/does not exist/);
    // A recording named by a link keeps the folder it was named in, as well as the one the link leads to.
    const linked = join(root, 'linked');
    mkdirSync(linked);
    symlinkSync(file, join(linked, 'rec.jsonl'));
    await expect(runLearningExport({ out: join(linked, 'out'), inputs: [join(linked, 'rec.jsonl')] })).rejects.toThrow(
      /recordings' folder/
    );
    unchanged();
  });
});

/** A trajectory step's prompt, rebuilt from the trajectory alone: its messages up to its reply, and its tools. */
function rebuilt(t: TrajectoryExample, turn: TrajectoryTurn) {
  const messages = t.messages.slice(0, turn.messageIndex + 1).map((m, i) => turn.overrides.find((o) => o.index === i)?.message ?? m);
  messages[0] = { role: 'system', content: t.systems[turn.system] };
  return { messages, tools: t.toolSets[turn.tools] };
}

/** Every trajectory step rebuilds exactly as its per-step example: the same messages, system message and tools. */
function roundTrips(r: ExportResult) {
  for (const t of r.trajectories)
    for (const turn of t.turns) {
      const ex = r.examples.find((e) => e.meta.runId === t.meta.runId && e.meta.requestIndex === turn.requestIndex)!;
      expect(rebuilt(t, turn)).toEqual({ messages: ex.messages, tools: ex.tools });
      expect([turn.repaired, turn.repairReasons, turn.toolsDigest]).toEqual([ex.meta.repaired, ex.meta.repairReasons, ex.meta.toolsDigest]);
    }
}

describe('router examples and trajectories (#5500)', () => {
  const user = (text: string): CanonicalItem => ({ kind: 'user', text });
  const wrap = (text: string, context: unknown) => `${text}\n\n<editor_context>\n${JSON.stringify(context)}\n</editor_context>`;
  const MENU: ToolGroup[] = ['collection_schema', 'seo', 'import_posts', 'editor_views', 'advanced_styles'];
  const STYLE = tool('style_selected_element', { color: { type: 'string' } });
  /** The style tool as advanced_styles widens it. */
  const STYLE_WIDE = tool('style_selected_element', { color: { type: 'string' }, gridTemplate: { type: 'string' } });
  const OPEN = tool('open_in_editor', { view: { type: 'string' } }, ['view']);
  const SEO = tool('update_site_seo');
  const FIRST = [READ, requestToolsTool(MENU, true), STYLE];
  const OPENED = ['advanced_styles', 'collection_schema', 'import_posts', 'seo'];
  const SECOND = [READ, STYLE_WIDE, DEFINE_COLLECTION, OPEN, SEO];
  const TEXT = 'Add a posts collection, import my posts and give the title a grid.';
  const SHORT_SYSTEM = 'Minimal instructions, without the brief.';

  /**
   * A run that opens four groups up front, then uses three of them: seo stays unused; the import opens the editor
   * views with it; one style call needs the wider style tool and one does not. Its editor context is rewritten and
   * its first result shortened in the later requests, and it can follow an earlier run of the conversation.
   */
  function routerRun(rec: Recording, opts: { earlier?: CanonicalItem[]; changeReply?: boolean } = {}) {
    const run = rec.run('run_router', TEXT);
    const earlier = opts.earlier ?? [];
    const own = user(wrap(TEXT, { page: { id: 'home' } }));
    const opened = {
      ok: true,
      opened: OPENED,
      tools: ['define_collection', 'open_in_editor', 'style_selected_element', 'update_site_seo']
    };
    const one = run.turn({
      step: 1,
      items: [...earlier, own],
      tools: FIRST,
      reply: { text: 'Opening tools.', calls: [{ id: 'g1', name: 'request_tools', args: { groups: OPENED } }] },
      results: [{ id: 'g1', ok: true, content: opened }]
    });
    const groups = ['advanced_styles', 'collection_schema', 'editor_views', 'import_posts', 'seo'];
    const items2 = [
      ...earlier,
      user(wrap(TEXT, { page: { id: 'home' }, history: 'undo available' })),
      assistant('Opening tools.', one.calls),
      result('g1', 'request_tools', opened)
    ];
    const calls = [
      { id: 'd1', name: 'define_collection', args: {} },
      { id: 'o1', name: 'open_in_editor', args: { view: 'import' } },
      { id: 's1', name: 'style_selected_element', args: { color: 'red' } },
      { id: 's2', name: 'style_selected_element', args: { gridTemplate: '1fr 1fr' } },
      { id: 'r1', name: 'read_page', args: { pageId: 'home' } },
      // A second call to a tool already used counts once.
      { id: 'r2', name: 'read_page', args: { pageId: 'about' } }
    ];
    const two = run.turn({
      step: 2,
      items: items2,
      tools: SECOND,
      groups,
      reply: { calls },
      results: calls.map((c) => ({ id: c.id, ok: true, content: { ok: true } }))
    });
    const items3: CanonicalItem[] = [
      ...items2.slice(0, -2),
      assistant(opts.changeReply ? 'Opening the tools.' : 'Opening tools.', one.calls),
      result('g1', 'request_tools', { ok: true, opened: OPENED, tools: '(shortened)' }),
      assistant('', two.calls),
      ...calls.map((c) => result(c.id, c.name, { ok: true }))
    ];
    // The last step's system message lost a part to fit its window.
    run.turn({ step: 3, items: items3, tools: SECOND, groups, system: SHORT_SYSTEM, reply: { text: 'All done.' } });
    run.end();
  }

  it('labels the tools a run used, and the fewest first-menu groups that provide them, apart from those it opened', () => {
    const rec = new Recording('c_router');
    routerRun(rec);
    const r = exportTeacher([{ file: 'router.jsonl', jsonl: rec.jsonl }]);
    expect(r.report.totals).toMatchObject({ exported: 3, rejected: 0, routerExamples: 1, trajectories: 1 });
    const [ex] = r.routerExamples;
    expect(ex.input).toEqual({
      message: TEXT,
      // The first request's context, not the one a later request rewrote.
      editorContext: { page: { id: 'home' } },
      toolMode: 'site',
      focused: true,
      openGroups: [],
      tools: ['read_page', 'request_tools', 'style_selected_element'],
      groups: MENU.map((g) => ({ name: g, tools: [...GROUP_TOOLS[g]] }))
    });
    expect(ex.labels).toEqual({
      toolsUsed: ['define_collection', 'open_in_editor', 'read_page', 'style_selected_element'],
      // seo was opened and never used; the import needed import_posts, which opens editor_views with it; the grid
      // needed the wider style tool, while the colour fitted the first request's.
      groupsNeeded: ['collection_schema', 'import_posts', 'advanced_styles'],
      groupsNeededMinimal: true,
      groupsOpened: OPENED
    });
    expect(ex.meta).toMatchObject({
      runId: 'run_router',
      source: { file: 'router.jsonl', requestLine: r.examples[0].meta.source.requestLine },
      toolsDigest: toolsDigest(FIRST),
      outcome: 'completed',
      steps: 3,
      repaired: false
    });
  });

  it('needs no group for calls the first tools already take', () => {
    const rec = new Recording('c_base');
    const run = rec.run('run_base', 'Read the home page.');
    const one = run.turn({
      step: 1,
      items: [user('Read the home page.')],
      tools: FIRST,
      reply: { calls: [{ id: 'r1', name: 'read_page', args: { pageId: 'home' } }] },
      results: [{ id: 'r1', ok: true, content: { ok: true } }]
    });
    run.turn({
      step: 2,
      items: [user('Read the home page.'), assistant('', one.calls), result('r1', 'read_page', { ok: true })],
      tools: FIRST,
      reply: { text: 'It has a hero.' }
    });
    run.end();
    const [ex] = exportTeacher([{ file: 'base.jsonl', jsonl: rec.jsonl }]).routerExamples;
    // A message sent without editor context is the author's words alone.
    expect(ex.input).toMatchObject({ message: 'Read the home page.', editorContext: null });
    expect(ex.labels).toEqual({ toolsUsed: ['read_page'], groupsNeeded: [], groupsNeededMinimal: true, groupsOpened: [] });
  });

  it('assembles each clean run once, with each step rebuilding exactly as its per-step example', () => {
    const rec = new Recording('c_router');
    const earlier = [user('Make the header blue.'), assistant('Done.', [])];
    routerRun(rec, { earlier });
    const r = exportTeacher([{ file: 'router.jsonl', jsonl: rec.jsonl }]);
    const [t] = r.trajectories;
    roundTrips(r);
    // Every message once: the system message, the earlier run, the run's message, three replies and six results.
    expect(t.messages).toHaveLength(1 + 2 + 1 + 1 + 1 + 1 + 6 + 1);
    expect(t.messages[0]).toEqual({ role: 'system', content: STUDENT_SYSTEM });
    // Only the run's own replies are its turns: the earlier run's is context.
    expect(t.turns.map((turn) => [turn.messageIndex, t.messages[turn.messageIndex].role])).toEqual([
      [4, 'assistant'],
      [6, 'assistant'],
      [13, 'assistant']
    ]);
    expect(t.messages[2]).toEqual({ role: 'assistant', content: 'Done.' });
    // The words each step was sent in place of the first's: the rewritten context and the shortened result.
    expect(t.turns.map((turn) => turn.overrides.map((o) => o.index))).toEqual([[], [3], [3, 5]]);
    expect(t.messages[3]).toEqual({ role: 'user', content: wrap(TEXT, { page: { id: 'home' } }) });
    // Each distinct prompt once.
    expect(t.systems).toEqual([STUDENT_SYSTEM, SHORT_SYSTEM]);
    expect(t.turns.map((turn) => turn.system)).toEqual([0, 0, 1]);
    expect(t.toolSets).toEqual([wireTools(FIRST), wireTools(SECOND)]);
    expect(t.turns.map((turn) => turn.tools)).toEqual([0, 1, 1]);
    expect(t.tools.map((w) => w.function.name)).toEqual([
      'read_page',
      'request_tools',
      'style_selected_element',
      'define_collection',
      'open_in_editor',
      'update_site_seo'
    ]);
    // As last offered: the wider style tool.
    expect(t.tools[2]).toEqual(wireTools([STYLE_WIDE])[0]);
    expect(JSON.stringify(t)).not.toContain(TEACHER_SYSTEM);
    expect(JSON.stringify(t)).not.toContain('provider state');
    expect(JSON.stringify(t)).not.toContain(GROUP_HINT);
    expect(t.meta).toMatchObject({ runId: 'run_router', toolMode: 'site', focused: true, outcome: 'completed', repaired: false });
  });

  it('leaves out a trajectory whose later request changed an earlier reply, but keeps its router example', () => {
    const rec = new Recording('c_router');
    routerRun(rec, { changeReply: true });
    const r = exportTeacher([{ file: 'router.jsonl', jsonl: rec.jsonl }]);
    expect(r.trajectories).toEqual([]);
    expect(r.routerExamples).toHaveLength(1);
    expect(r.examples).toHaveLength(3);
    expect(r.report.trajectorySkippedBy).toEqual({ history_changed: 1 });
    expect(findings(r, 'run_router').map((f) => [f.code, f.scope])).toEqual([['history_changed', 'run']]);
  });

  it('gives no router example for a run the author steered, or one that used a tool no first-menu group brings', () => {
    const rec = new Recording('c_steer');
    const run = rec.run('run_steer', 'Add a page.');
    run.turn({ step: 1, items: [user('Add a page.')], reply: { text: 'Working.' } });
    run.add({ type: 'steer', steerId: 's1', text: 'Make it blue.' });
    run.turn({ step: 2, items: [user('Add a page.'), assistant('Working.', []), user('Make it blue.')], reply: { text: 'Blue.' } });
    run.end();
    const steered = exportTeacher([{ file: 'steer.jsonl', jsonl: rec.jsonl }]);
    expect(steered.routerExamples).toEqual([]);
    expect(steered.report.routerSkippedBy).toEqual({ steered: 1 });
    // The steer is part of the conversation the trajectory trains.
    expect(steered.trajectories[0].messages.map((m) => m.content)).toEqual([
      STUDENT_SYSTEM,
      'Add a page.',
      'Working.',
      'Make it blue.',
      'Blue.'
    ]);
    roundTrips(steered);

    const other = new Recording('c_unlabelled');
    const run2 = other.run('run_unlabelled', 'List them.');
    const one = run2.turn({
      step: 1,
      items: [user('List them.')],
      tools: [...BASE_TOOLS, tool('list_everything')],
      reply: { calls: [{ id: 'l1', name: 'list_everything', args: {} }] },
      results: [{ id: 'l1', ok: true, content: { ok: true } }]
    });
    // Offered from the second step on by no group of the first menu (an approved scope, say).
    const LATE = tool('inspect_variation');
    const two = run2.turn({
      step: 2,
      items: [user('List them.'), assistant('', one.calls), result('l1', 'list_everything', { ok: true })],
      tools: [...BASE_TOOLS, LATE],
      reply: { calls: [{ id: 'v1', name: 'inspect_variation', args: {} }] },
      results: [{ id: 'v1', ok: true, content: { ok: true } }]
    });
    run2.turn({
      step: 3,
      items: [
        user('List them.'),
        assistant('', one.calls),
        result('l1', 'list_everything', { ok: true }),
        assistant('', two.calls),
        result('v1', 'inspect_variation', { ok: true })
      ],
      tools: [...BASE_TOOLS, LATE],
      reply: { text: 'Listed.' }
    });
    run2.end();
    const r = exportTeacher([{ file: 'unlabelled.jsonl', jsonl: other.jsonl }]);
    expect(r.routerExamples).toEqual([]);
    expect(r.report.routerSkippedBy).toEqual({ unlabelled_call: 1 });
    expect(findings(r, 'run_unlabelled').map((f) => f.code)).toEqual(['unlabelled_call']);
    expect(r.trajectories).toHaveLength(1);
  });

  it('needs a group only where a step had it so, and every group a call only ever had together, as not minimal', () => {
    const LEAN = tool('open_in_editor', { view: { type: 'string', enum: ['outline'] } }, ['view']);
    const WIDE = tool('open_in_editor', { view: { type: 'string', enum: ['outline', 'import'] } }, ['view']);
    const menu: ToolGroup[] = ['editor_views', 'import_posts', 'data_sources'];
    const first = [READ, requestToolsTool(menu, true)];
    /** A run that opens groups a step at a time, each giving the editor tool as `tool`, then opens `view` with it. */
    const exportOf = (id: string, opens: Array<{ groups: string[]; tool: ToolDefinition }>, view: string) => {
      const rec = new Recording(`c_${id}`);
      const r = rec.run(id, 'Open the editor.');
      const items: CanonicalItem[] = [user('Open the editor.')];
      let tools = first;
      let groups: string[] = [];
      opens.forEach((o, i) => {
        const callId = `g${i}`;
        const done = r.turn({
          step: i + 1,
          items: [...items],
          tools,
          groups,
          reply: { calls: [{ id: callId, name: 'request_tools', args: { groups: o.groups } }] },
          results: [{ id: callId, ok: true, content: { ok: true, opened: o.groups } }]
        });
        items.push(assistant('', done.calls), result(callId, 'request_tools', { ok: true, opened: o.groups }));
        groups = [...new Set([...groups, ...o.groups, ...(o.groups.includes('import_posts') ? ['editor_views'] : [])])].sort();
        tools = [READ, requestToolsTool(menu, true), o.tool];
      });
      const done = r.turn({
        step: opens.length + 1,
        items: [...items],
        tools,
        groups,
        reply: { calls: [{ id: 'o1', name: 'open_in_editor', args: { view } }] },
        results: [{ id: 'o1', ok: true, content: { ok: true } }]
      });
      r.turn({
        step: opens.length + 2,
        items: [...items, assistant('', done.calls), result('o1', 'open_in_editor', { ok: true })],
        tools,
        groups,
        reply: { text: 'Open.' }
      });
      r.end();
      const out = exportTeacher([{ file: `${id}.jsonl`, jsonl: rec.jsonl }]);
      expect(out.report.totals.rejected, id).toBe(0);
      expect(out.trajectories, id).toHaveLength(1);
      return out;
    };
    const run = (...args: Parameters<typeof exportOf>) => exportOf(...args).routerExamples[0].labels;
    // Editor views then data sources: the import view was only ever had with both open, and either may be the one that
    // brought it (or both were needed), so both are, marked not minimal, though editor_views comes first on the menu.
    expect(
      run(
        'both',
        [
          { groups: ['editor_views'], tool: LEAN },
          { groups: ['data_sources'], tool: WIDE }
        ],
        'import'
      )
    ).toMatchObject({ groupsNeeded: ['editor_views', 'data_sources'], groupsNeededMinimal: false });
    // Both opened at once, the outline only ever had with both: both again, rather than a guess at one.
    expect(run('together', [{ groups: ['editor_views', 'data_sources'], tool: WIDE }], 'outline')).toEqual({
      toolsUsed: ['open_in_editor'],
      groupsNeeded: ['editor_views', 'data_sources'],
      groupsNeededMinimal: false,
      groupsOpened: ['data_sources', 'editor_views']
    });
    // The outline fitted the tool editor_views gave alone: the later import group is opened, not needed.
    expect(
      run(
        'outline',
        [
          { groups: ['editor_views'], tool: LEAN },
          { groups: ['import_posts'], tool: WIDE }
        ],
        'outline'
      )
    ).toEqual({
      toolsUsed: ['open_in_editor'],
      groupsNeeded: ['editor_views'],
      groupsNeededMinimal: true,
      groupsOpened: ['editor_views', 'import_posts']
    });
    // The import with import_posts, which opens editor_views with it: import_posts alone.
    expect(run('import', [{ groups: ['import_posts'], tool: WIDE }], 'import')).toMatchObject({
      groupsNeeded: ['import_posts'],
      groupsNeededMinimal: true
    });
  });

  it('finds the fewest groups exactly over a small menu, and a sufficient cover, not claimed fewest, over a wide one', () => {
    const wide = [...TOOL_GROUPS];
    // Small: one need met by either of two groups, another by one of them: that one alone.
    expect(fewestGroups([[['seo'], ['brand']], [['brand']]], wide)).toEqual({ groups: ['brand'], exact: true });
    // An import opens the editor views, so one group meets both.
    expect(fewestGroups([[['editor_views']], [['import_posts']]], wide)).toEqual({ groups: ['import_posts'], exact: true });
    // A need only two groups together meet.
    expect(fewestGroups([[['shop', 'section_blocks']]], wide)).toEqual({ groups: ['shop', 'section_blocks'], exact: true });
    // Every group but four on the menu, each needed by a call, and one call needing two together: no search of every
    // set, and a cover that meets every need.
    const many = wide.filter((g) => !['restore_version', 'capture_review_edition', 'import_posts', 'remove_source'].includes(g));
    const needs: ToolGroup[][][] = [
      ...many.filter((g) => g !== 'shop' && g !== 'section_blocks').map((g) => [[g]]),
      [['shop', 'section_blocks']]
    ];
    const started = Date.now();
    const cover = fewestGroups(needs, many);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(cover.exact).toBe(false);
    expect(cover.groups).toEqual(many);
  });

  it('reads no group the app does not know as one, whatever its name', () => {
    const rec = new Recording('c_proto');
    const r = rec.run('run_proto', 'Open the editor.');
    const items: CanonicalItem[] = [user('Open the editor.')];
    r.turn({ step: 1, items, reply: { text: 'Opening.' } });
    const items2 = [...items, assistant('Opening.', [])];
    // The tool arrives with a "group" that is no group of the app's, named as an object's own property.
    const two = r.turn({
      step: 2,
      items: items2,
      tools: [...BASE_TOOLS, OPEN],
      groups: ['constructor'],
      reply: { calls: [{ id: 'o1', name: 'open_in_editor', args: { view: 'outline' } }] },
      results: [{ id: 'o1', ok: true, content: { ok: true } }]
    });
    r.turn({
      step: 3,
      items: [...items2, assistant('', two.calls), result('o1', 'open_in_editor', { ok: true })],
      tools: [...BASE_TOOLS, OPEN],
      groups: ['constructor'],
      reply: { text: 'Open.' }
    });
    r.end();
    const out = exportTeacher([{ file: 'proto.jsonl', jsonl: rec.jsonl }]);
    // Every step is still kept, and the run is no router example: no group of its menu gave it the tool.
    expect(out.examples).toHaveLength(3);
    expect(out.report.totals).toMatchObject({ rejectedRuns: 0, trajectories: 1 });
    expect(out.report.routerSkippedBy).toEqual({ unlabelled_call: 1 });
  });

  it('keeps only clean runs, as the per-step checks judge them, with a retried provider error the one rejection allowed', () => {
    const rec = new Recording('c_parity');
    requestToolsRun(rec);
    repairRun(rec);
    compileRun(rec, true);
    compileRun(rec, false);
    undoneRun(rec, false);
    undoneRun(rec, true);
    imageRun(rec);
    // A provider error, retried, and nothing else wrong.
    const retry = rec.run('run_retry', 'Say hi.');
    retry.turn({ step: 1, items: [user('Say hi.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    retry.turn({ step: 1, attempt: 1, items: [user('Say hi.')], reply: { text: 'Hi.' } });
    retry.end();
    // A step asked again from its first attempt (its request was too long), after a provider error.
    const again = rec.run('run_again', 'Say again.');
    again.turn({ step: 1, items: [user('Say again.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    again.turn({ step: 1, items: [user('Say again.')], reply: { text: 'Again.' } });
    again.end();
    // A request with no response at all, though the step was then answered: not a provider error.
    const lost = rec.run('run_lost', 'Say bye.');
    lost.turn({ step: 1, items: [user('Say bye.')] });
    lost.turn({ step: 1, attempt: 1, items: [user('Say bye.')], reply: { text: 'Bye.' } });
    lost.end();
    // A provider error on one step, with only a later step answered: no retry of it.
    const moved = rec.run('run_moved', 'Say no.');
    moved.turn({ step: 1, items: [user('Say no.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    moved.turn({ step: 2, items: [user('Say no.')], reply: { text: 'No.' } });
    moved.end();
    // An error response that also carries a reply: the reply may be in the conversation, so no retry left it out.
    const replied = rec.run('run_replied', 'Say so.');
    replied.turn({ step: 1, items: [user('Say so.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    const errorLine = rec.lines.length - 1;
    const withReply = JSON.parse(rec.lines[errorLine]);
    rec.lines[errorLine] = JSON.stringify({ ...withReply, reply: { type: 'done', stopReason: 'end', text: 'So.', toolCalls: [] } });
    replied.turn({ step: 1, attempt: 1, items: [user('Say so.')], reply: { text: 'So.' } });
    replied.end();
    // A step answered, then an error on that same step after it, never retried: the answer came first.
    const late = rec.run('run_late_error', 'Say when.');
    late.turn({ step: 1, items: [user('Say when.')], reply: { text: 'Now.' } });
    late.turn({ step: 1, attempt: 1, items: [user('Say when.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    late.end();
    // Steps not recorded: nothing shows the answer retried the error.
    const unnumbered = rec.run('run_unnumbered', 'Say maybe.');
    unnumbered.turn({ step: undefined as never, items: [user('Say maybe.')], error: { code: 'rate_limit', message: 'Slow down.' } });
    unnumbered.turn({ step: undefined as never, attempt: 1, items: [user('Say maybe.')], reply: { text: 'Maybe.' } });
    unnumbered.end();
    // A provider error never retried, in a run that still ended well.
    const dropped = rec.run('run_dropped', 'Say yes.');
    dropped.turn({ step: 1, items: [user('Say yes.')], reply: { text: 'Yes.' } });
    dropped.turn({ step: 2, items: [user('Say yes.'), assistant('Yes.', [])], error: { code: 'rate_limit', message: 'Slow down.' } });
    dropped.end();

    const r = exportTeacher([{ file: 'parity.jsonl', jsonl: rec.jsonl }]);
    const runIds = [...new Set(rec.lines.map((l) => JSON.parse(l).runId).filter(Boolean))] as string[];
    const clean = ['run_groups', 'run_redone', 'run_retry', 'run_again'];
    expect(r.trajectories.map((t) => t.meta.runId)).toEqual(clean);
    expect(r.routerExamples.map((e) => e.meta.runId)).toEqual(clean);
    expect(r.report.trajectorySkippedBy).toEqual({ unclean_run: runIds.length - clean.length });
    expect(r.report.routerSkippedBy).toEqual(r.report.trajectorySkippedBy);
    expect(r.report.totals).toMatchObject({ routerExamples: 4, trajectories: 4 });
    // Every other run left out for what the per-step checks found in it, and its kept steps still exported one by one.
    for (const id of runIds.filter((id) => !clean.includes(id))) expect(findings(r, id).length, id).toBeGreaterThan(0);
    expect(findings(r, 'run_retry').map((f) => f.code)).toEqual(['model_error']);
    expect(byRun(r, 'run_repair')).toHaveLength(2);
    expect(byRun(r, 'run_lost')).toHaveLength(1);
    expect(byRun(r, 'run_dropped')).toHaveLength(1);
    expect(byRun(r, 'run_moved')).toHaveLength(1);
    expect(byRun(r, 'run_unnumbered')).toHaveLength(1);
    expect(byRun(r, 'run_replied')).toHaveLength(1);
    expect(byRun(r, 'run_late_error')).toHaveLength(1);
    expect(findings(r, 'run_replied').map((f) => f.code)).toEqual(['model_error']);
    // The retried step is the trajectory's one turn, its repair kept.
    const retried = r.trajectories.find((t) => t.meta.runId === 'run_retry')!;
    expect(retried.turns.map((t) => [t.attempt, t.repairReasons])).toEqual([[1, ['retry', 'step_repeated']]]);
    expect(retried.meta.repaired).toBe(true);
    expect(r.routerExamples.find((e) => e.meta.runId === 'run_retry')!.meta.source.requestLine).toBe(
      rec.lines.findIndex((l) => l.includes('"runId":"run_retry"') && l.includes('"type":"request"')) + 1
    );
    roundTrips(r);
  });
});
