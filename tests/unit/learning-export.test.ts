import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportHostedTeacher, formatExportReport, type ExportResult, type HostedExample } from '@agent/learning-export';
import { wireMessages, wireTools } from '@agent/siteorigin';
import { toolsDigest } from '@agent/teacher';
import type { CanonicalItem, ToolDefinition } from '@agent/types';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { parseExportArgs, runLearningExport } from '../../scripts/learning/export';

const TEACHER_SYSTEM = 'FULL focused instructions for the teacher.';
const STUDENT_SYSTEM = 'Minimal instructions for the student.';

const tool = (name: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDefinition => ({
  name,
  description: `${name} does its job.`,
  parameters: { type: 'object', properties, required, additionalProperties: false }
});
const READ = tool('read_project', { pageId: { type: 'string' } });
const REQUEST_TOOLS = tool('request_tools', { groups: { type: 'array', items: { type: 'string' } } }, ['groups']);
const LIST_COLLECTIONS = tool('list_collections');
const PATCH = tool('apply_source_patch', { definitionId: { type: 'string' }, source: { type: 'string' } }, ['definitionId']);
const BASE_TOOLS = [READ, REQUEST_TOOLS, PATCH];

/**
 * One conversation's recording, built as learning mode writes it (docs/learning-mode.md): each record stamped with
 * the conversation, and a run's records with the run.
 */
class Recording {
  lines: string[] = [];
  private requestIndex = 0;
  constructor(readonly conversationId: string) {
    this.add({ type: 'header', labels: { experiment: 'teacher-v1' }, app: 'SiteOrigin Builder', teacher: 'siteorigin' });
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
    tools?: ToolDefinition[];
    groups?: string[];
    reply?: { text?: string; calls?: Array<{ id: string; name: string; args: unknown }>; stopReason?: string };
    error?: Record<string, unknown>;
    resend?: boolean;
    results?: Array<{ id: string; ok: boolean; content: unknown; error?: Record<string, unknown> }>;
    teacher?: boolean;
  }) {
    const ctx = { call: 'turn', provider: 'openai', requestIndex: this.rec.nextIndex(), step: opts.step, attempt: opts.attempt ?? 0 };
    const tools = opts.tools ?? BASE_TOOLS;
    const request = { model: 'gpt-6.2-sol', system: TEACHER_SYSTEM, items: opts.items, tools, maxOutputTokens: 4096 };
    const teacher =
      opts.teacher === false
        ? {}
        : {
            student: { system: STUDENT_SYSTEM, stableSystem: 10 },
            teacher: {
              v: 1,
              target: 'siteorigin',
              studentModel: SITEORIGIN_AI_MODEL.id,
              toolMode: 'site',
              focused: true,
              groups: opts.groups ?? [],
              toolsDigest: toolsDigest(tools)
            }
          };
    this.add({ type: 'request', ...ctx, model: 'gpt-6.2-sol', request, ...teacher });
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
  const run = rec.run('run_groups', 'List my collections.');
  const user: CanonicalItem = { kind: 'user', text: 'List my collections.' };
  const one = run.turn({
    step: 1,
    items: [user],
    reply: { text: 'Opening the collection tools.', calls: [{ id: 'c1', name: 'request_tools', args: { groups: ['collections'] } }] },
    results: [{ id: 'c1', ok: true, content: { ok: true, opened: ['collections'] } }]
  });
  const items2 = [
    user,
    assistant('Opening the collection tools.', one.calls),
    result('c1', 'request_tools', { ok: true, opened: ['collections'] })
  ];
  const two = run.turn({
    step: 2,
    items: items2,
    tools: [...BASE_TOOLS, LIST_COLLECTIONS],
    groups: ['collections'],
    reply: { calls: [{ id: 'c2', name: 'list_collections', args: {} }] },
    results: [{ id: 'c2', ok: true, content: { ok: true, collections: ['posts'] } }]
  });
  const items3 = [...items2, assistant('', two.calls), result('c2', 'list_collections', { ok: true, collections: ['posts'] })];
  run.turn({
    step: 3,
    items: items3,
    tools: [...BASE_TOOLS, LIST_COLLECTIONS],
    groups: ['collections'],
    reply: { text: 'You have one: posts.' }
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
    reply: { calls: [{ id: 'r1', name: 'read_project', args: { pageId: 'home' } }] },
    results: [{ id: 'r1', ok: true, content: { ok: true, pages: ['home'] } }]
  });
  const items2 = [user, assistant('', retried.calls), result('r1', 'read_project', { ok: true, pages: ['home'] })];
  const bad = run.turn({
    step: 2,
    items: items2,
    reply: { calls: [{ id: 'r2', name: 'read_project', args: { pageId: 5 } }] },
    results: [
      {
        id: 'r2',
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT', message: 'pageId: Expected string' } },
        error: { code: 'INVALID_ARGUMENT', message: 'pageId: Expected string' }
      }
    ]
  });
  const items3 = [...items2, assistant('', bad.calls), result('r2', 'read_project', { error: { code: 'INVALID_ARGUMENT' } }, true)];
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
  rec.add({ type: 'undo', via: 'toolbar' }, runId);
  if (redone) rec.add({ type: 'redo', via: 'toolbar' }, runId);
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
    const { examples, report } = exportHostedTeacher([{ file: 'groups.jsonl', jsonl: rec.jsonl }]);
    expect(report.totals).toMatchObject({ teacherRequests: 3, exported: 3, firstPass: 3, repaired: 0, rejected: 0 });
    const [one, two, three] = examples;
    for (const ex of examples) {
      expect(ex.messages[0]).toEqual({ role: 'system', content: STUDENT_SYSTEM });
      expect(JSON.stringify(ex)).not.toContain(TEACHER_SYSTEM);
      // The provider's own state never reaches the example.
      expect(JSON.stringify(ex.messages)).not.toContain('provider state');
    }
    expect(one.tools).toEqual(wireTools(BASE_TOOLS));
    expect(one.messages.at(-1)).toEqual({
      role: 'assistant',
      content: 'Opening the collection tools.',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'request_tools', arguments: '{"groups":["collections"]}' } }]
    });
    // The group request_tools opened is in the next step's tools, and its history is the request's own.
    expect(two.tools).toEqual(wireTools([...BASE_TOOLS, LIST_COLLECTIONS]));
    expect(two.meta.groups).toEqual(['collections']);
    expect(two.messages.slice(0, -1)).toEqual(wireMessages(STUDENT_SYSTEM, items2));
    expect(three.messages).toEqual(
      wireMessages(STUDENT_SYSTEM, [...items3, { kind: 'assistant', text: 'You have one: posts.', toolCalls: [] }])
    );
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

  it('keeps repaired and retried turns, marked apart from first-pass ones, and rejects the failed ones', () => {
    const rec = new Recording('c_repair');
    repairRun(rec);
    const r = exportHostedTeacher([{ file: 'repair.jsonl', jsonl: rec.jsonl }]);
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

  it('rejects a source patch that applied but did not build, and marks the turns that repaired it', () => {
    const rec = new Recording('c_compile');
    compileRun(rec, true);
    compileRun(rec, false);
    const r = exportHostedTeacher([{ file: 'compile.jsonl', jsonl: rec.jsonl }]);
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
    const r = exportHostedTeacher([{ file: 'clipped.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(r.report.rejectedBy).toEqual({ compile_unverified: 1 });
  });

  it('rejects an undone run, but not one redone after its undo', () => {
    const rec = new Recording('c_undo');
    undoneRun(rec, false);
    undoneRun(rec, true);
    const r = exportHostedTeacher([{ file: 'undo.jsonl', jsonl: rec.jsonl }]);
    expect(byRun(r, 'run_undone')).toEqual([]);
    expect(findings(r, 'run_undone').map((f) => [f.code, f.scope])).toEqual([['undone', 'run']]);
    expect(byRun(r, 'run_redone')).toHaveLength(1);
    expect(r.report.rejectedBy).toEqual({ undone: 1 });
  });

  it('rejects an image-dependent request, whose pictures were never recorded', () => {
    const rec = new Recording('c_image');
    imageRun(rec);
    const r = exportHostedTeacher([{ file: 'image.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples).toEqual([]);
    expect(r.report.rejectedBy).toEqual({ unsuccessful_outcome: 1, image_dependent: 1 });
    expect(findings(r, 'run_image').map((f) => f.code)).toEqual(['unsuccessful_outcome', 'image_dependent', 'image_dependent']);
  });

  it('rejects incomplete turns and runs, and reports lines it cannot read', () => {
    const rec = new Recording('c_incomplete');
    const run = rec.run('run_open', 'Do it.');
    run.turn({ step: 1, items: [{ kind: 'user', text: 'Do it.' }], reply: { calls: [{ id: 'x1', name: 'read_project', args: {} }] } });
    // Cut off part way, then a code fix and a run recorded without teacher mode: neither is a teacher turn.
    rec.lines.push('{"type":"response","conversationId":"c_inc');
    rec.add({ type: 'request', call: 'fixer', provider: 'openai', request: {} }, 'run_fix');
    const plain = rec.run('run_plain', 'Hi.');
    plain.turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' }, teacher: false });
    plain.end();
    const cut = rec.run('run_cut', 'Write a lot.');
    cut.turn({ step: 1, items: [{ kind: 'user', text: 'Write a lot.' }], reply: { text: 'Lorem', stopReason: 'max_tokens' } });
    cut.end('partial', { incomplete: true });
    const r = exportHostedTeacher([{ file: 'incomplete.jsonl', jsonl: rec.jsonl }]);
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
    const r = exportHostedTeacher([{ file: 'tools.jsonl', jsonl: lines.join('\n') }]);
    expect(findings(r, 'run_tools').map((f) => f.code)).toEqual(['tools_digest_mismatch', 'invalid_tool_call', 'tool_error']);
  });

  it('rejects the attempt a handoff rolled back, and a run whose records are split across files', () => {
    const rec = new Recording('c_handoff');
    const run = rec.run('run_handoff', 'Build a page.');
    run.turn({ step: 1, items: [{ kind: 'user', text: 'Build a page.' }], reply: { text: 'Done.' } });
    run.add({ type: 'escalate', from: 'siteorigin', to: 'openai', reason: 'malformed' });
    run.end();
    const r = exportHostedTeacher([{ file: 'handoff.jsonl', jsonl: rec.jsonl }]);
    expect(r.report.rejectedBy).toEqual({ rolled_back: 1 });

    const one = new Recording('c_split');
    one.run('run_split', 'Hi.').turn({ step: 1, items: [{ kind: 'user', text: 'Hi.' }], reply: { text: 'Hello.' } });
    const two = new Recording('c_split');
    new Run(two, 'run_split').end();
    const split = exportHostedTeacher([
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
    const r = exportHostedTeacher([{ file: 'nudge.jsonl', jsonl: rec.jsonl }]);
    expect(r.examples.map((e) => e.meta.repairReasons)).toEqual([[], ['app_nudge']]);
  });

  it('says in plain words what it kept and what it left out, and why', () => {
    const rec = new Recording('c_text');
    repairRun(rec);
    const text = formatExportReport(exportHostedTeacher([{ file: 'repair.jsonl', jsonl: rec.jsonl }]).report);
    expect(text).toContain('Exported: 2 (first-pass clean: 0, repaired: 2). Rejected: 2.');
    expect(text).toContain('[tool_error] repair.jsonl:');
    expect(text).toContain('after_tool_error: 1');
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

  it('reads the command line', () => {
    expect(parseExportArgs(['--out', 'x', 'a.jsonl', 'b'])).toEqual({ out: 'x', inputs: ['a.jsonl', 'b'] });
    expect(parseExportArgs(['--out=x', 'a'])).toEqual({ out: 'x', inputs: ['a'] });
    expect(parseExportArgs(['a'])).toHaveProperty('error');
    expect(parseExportArgs(['--out', 'x'])).toHaveProperty('error');
    expect(parseExportArgs(['--force', '--out', 'x', 'a'])).toHaveProperty('error');
  });

  it('exports a folder of recordings to a new folder and never changes the recordings', async () => {
    const { root, dir, unchanged } = recordings();
    const out = join(root, 'export-1');
    const { report } = await runLearningExport({ out, inputs: [dir] });
    unchanged();
    expect(readdirSync(dir).sort()).toHaveLength(6);
    expect(readdirSync(out).sort()).toEqual(['examples.jsonl', 'summary.json', 'summary.txt']);
    const examples = readFileSync(join(out, 'examples.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as HostedExample);
    // 3 from the request_tools run, 2 repaired from the repair run, 2 from the compile run; none undone or pictured.
    expect(examples).toHaveLength(7);
    expect(examples.every((e) => e.messages[0].content === STUDENT_SYSTEM)).toBe(true);
    expect(examples.filter((e) => e.meta.repaired)).toHaveLength(4);
    expect(JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'))).toEqual(report);
    expect(report.rejectedBy).toMatchObject({ undone: 1, image_dependent: 1, compile_error: 1, tool_error: 1, model_error: 1 });
    expect(readFileSync(join(out, 'summary.txt'), 'utf8')).toContain('Teacher requests: 12. Exported: 7');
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
    unchanged();
  });
});
