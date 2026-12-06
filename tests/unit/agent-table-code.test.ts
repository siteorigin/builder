/**
 * A table component written as code by the AI (#3453): built on the site runtime's Table with its table property
 * marked published, it compiles, places like any component, and its cells are page content through the one table
 * projection (generator/table-content.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContext, ChatMessage } from '@shared/api';
import type { ComponentDefinition, TableProp } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { tableOccurrences } from '@generator/table-content';
import { ProjectSession } from '../../src/main/project/session';
import { compileProject } from '../../src/main/compile';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

/** Replays scripted turns in place of a provider. */
class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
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
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    yield* turn ? turn(req) : [{ type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] } as ModelEvent];
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
/** What the last tool call answered, as the model reads it. */
const answer = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The source a model writes from the contract it is given: the prop handed whole to the runtime Table. */
const SOURCE = `<script>
  import Table from '../runtime/Table.svelte';
  let { heading = 'Workshops', schedule } = $props();
</script>

<section class="timetable">
  <h2>{heading}</h2>
  <Table table={schedule} caption="Weekly workshops" rowHeaders />
</section>
`;

const SCHEDULE: TableProp = {
  type: 'table',
  label: 'Schedule',
  published: true,
  default: {
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_workshop', label: 'Workshop' },
      { id: 'col_price', label: 'Price', align: 'end' }
    ],
    rows: [
      {
        id: 'row_mon',
        cells: {
          col_day: [{ text: 'Monday' }],
          col_workshop: [{ text: 'Clay ' }, { text: 'basics', strong: true }],
          col_price: [{ text: '$40' }]
        }
      },
      { id: 'row_wed', cells: { col_day: [{ text: 'Wednesday' }], col_workshop: [{ text: 'Glazing' }], col_price: [{ text: '$55' }] } }
    ]
  }
};

describe('a table component written as code by the AI (#3453)', () => {
  it('is built on the runtime Table with the published mark, compiles, and its cells come back from the projection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-table-code-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const home = session.state.site.homePageId;
    let created: { ok?: boolean; error?: unknown; revision: number; results: Array<{ definitionId: string }> } = {
      revision: 0,
      results: []
    };
    let placed: { ok?: boolean; error?: unknown; results: Array<{ nodeId: string }> } = { results: [] };
    const adapter = new FakeAdapter([
      () =>
        call('c1', 'apply_operations', {
          expectedRevision: session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [
            {
              type: 'component.createCode',
              name: 'Timetable',
              source: SOURCE,
              properties: { heading: { type: 'string', label: 'Heading', default: 'Workshops' }, schedule: SCHEDULE }
            }
          ]
        }),
      (req) => {
        created = answer(req);
        return call('c2', 'apply_operations', {
          expectedRevision: created.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: created.results[0]?.definitionId }]
        });
      },
      (req) => {
        placed = answer(req);
        return finish('Made a Timetable code component and placed it on Home.');
      }
    ]);
    let busy = false;
    let result: ChatMessage['result'];
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
      emit: (e) => {
        if (e.kind === 'message' && e.message?.result) result = e.message.result;
      },
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b),
      codeEnabled: async () => true
    });
    const ctx: ChatContext = { pageId: home, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
    const sent = await orch.send('Write a code component for our workshop timetable and place it on the home page', ctx);
    expect(sent.ok).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));

    // The model was told how to write it before writing it.
    expect(adapter.requests[0].system).toContain('Set published: true on a table property by default');
    // The source passed the session's runes-mode compile and import checks, and the component was placed.
    expect(created.ok, JSON.stringify(created.error)).toBe(true);
    expect(placed.ok, JSON.stringify(placed.error)).toBe(true);
    expect(result?.status).toBe('completed');

    const def = session.state.components[created.results[0].definitionId] as ComponentDefinition;
    expect(def.kind).toBe('code');
    expect(def.source).toContain("import Table from '../runtime/Table.svelte'");
    expect(def.properties.schedule).toMatchObject({ type: 'table', published: true });

    // The generated site compiles with it on the home page.
    const errors = (await compileProject(session.state)).filter((d) => d.severity === 'error');
    expect(errors, JSON.stringify(errors)).toEqual([]);

    // Its cells are page content, by row and column ID, on the placement that edits them.
    const nodeId = placed.results[0].nodeId;
    const mine = tableOccurrences(session.state).filter((o) => o.nodeId === nodeId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ owner: { kind: 'page', id: home }, prop: 'schedule', value: SCHEDULE.default });
    expect(mine[0].rendersAt).toEqual([
      { at: { owner: { kind: 'page', id: home }, nodeId, instancePath: [] }, definitionId: def.id, prop: 'schedule' }
    ]);
  });
});
