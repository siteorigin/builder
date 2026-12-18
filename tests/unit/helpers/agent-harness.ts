/**
 * The scripted harness the agent tests (tests/unit/agent*.test.ts) drive the orchestrator with: a fake model adapter
 * that replays turns, and `setup`, a starter project opened in a session of its own with an orchestrator around it.
 */
import type { TeacherEndpointId } from '@shared/teacher-endpoints';
import { afterAll, afterEach, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type AgentFontLibrary, type AgentImages, type AgentLibrary } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { PerformanceStatus } from '@shared/performance';
import { ProjectSession } from '../../../src/main/project/session';
import type { compileProject } from '../../../src/main/compile';
import { managedStarter } from '../fixtures/agent-designs';

export type Turn = (req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>;

/** Deterministic adapter that replays scripted turns, used to test the harness without a provider. */
export class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      // Room for a run beside the full tool list. #5445's style preset operations grew apply_operations until the last
      // request of the test of who made a component (#3461) left under the 1,024 tokens a reply needs (budget.ts), and
      // the run stopped at "the model's context limit". This is headroom for the tools to grow in: a test of the
      // limit sets its own window.
      contextWindowTokens: 128_000,
      maxOutputTokens: 32000,
      ...this.caps
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    // The request as it was sent: the conversation is copied, since the run goes on adding to it. The tool list is made
    // afresh for each turn and never changed once sent, so its definitions (most of a request's size) are kept as they are.
    const { tools, ...rest } = req;
    this.requests.push({ ...structuredClone(rest), tools: [...tools] });
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    for (const ev of await turn(req)) {
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
  }
}

export const call = (id: string, name: string, args: unknown): ModelEvent => {
  const c = { id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) };
  return { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [c] };
};
export const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

/** Several calls in one model turn, as a provider with parallel tool calls returns them. */
export const calls = (...list: Array<[string, string, unknown]>): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
});

/** Folders a test made, removed after it (useTempDirs). */
export const dirs: string[] = [];
const removing = new Set<Promise<void>>();

/**
 * Remove the folders each test made once it ends, without holding up the next: removing a project's few hundred files
 * one by one took a twentieth of these tests' time on the main thread. The file waits for the last of them at its end.
 */
export function useTempDirs() {
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      const gone = rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      removing.add(gone);
      void gone.then(() => removing.delete(gone));
    }
  });
  afterAll(async () => {
    await Promise.all(removing);
  });
}

export interface SetupOptions {
  compileAll?: (session: ProjectSession) => ReturnType<typeof compileProject>;
  inspectLayout?: (pageId: string, width: number) => Promise<unknown>;
  codeEnabled?: boolean;
  capabilities?: Partial<ReturnType<AgentModelAdapter['capabilities']>>;
  /** Sections whose managed Foundation design the project holds in place of the release's code (fixtures/agent-designs). */
  managed?: string[];
  /** A change to the project before the session opens it. */
  prepare?: (s: ProjectState) => void;
  /** What the last website export measured, as the main process keeps it (#1488). */
  performance?: () => PerformanceStatus | null;
  /** The main process's client review editions (#1984): those listed, and the capture a run asks for once its changes are kept. */
  review?: Pick<ConstructorParameters<typeof Orchestrator>[0], 'reviewEditions' | 'captureReviewEdition'>;
  /** The personal component library, as the main process lets a request reach it (#1970). */
  library?: AgentLibrary;
  /** The asset library, as the main process lets a request add an image from the web to it (#3272). */
  images?: (session: ProjectSession) => AgentImages;
  /** The font library, as the main process lets a request add a family from it (#2284, #5569). */
  fontLibrary?: (session: ProjectSession) => AgentFontLibrary;
  /** The preview check of a changed code component's motion, as the main process runs it in a hidden window (#3512). */
  checkMotion?: ConstructorParameters<typeof Orchestrator>[0]['checkMotion'];
  /** A component shown on its own in the isolated preview, as the main process measures it (#3478). */
  inspectComponent?: ConstructorParameters<typeof Orchestrator>[0]['inspectComponent'];
  /** The startup brief the project keeps for its first request (#5341), as the main process takes it. */
  takeStartupBrief?: ConstructorParameters<typeof Orchestrator>[0]['takeStartupBrief'];
  /** The pre-turn tool router (#5501), asked before a focused run's first step. */
  routeToolGroups?: ConstructorParameters<typeof Orchestrator>[0]['routeToolGroups'];
  /** Learning mode's recorder (#1566). */
  learning?: ConstructorParameters<typeof Orchestrator>[0]['learning'];
  /** The installed Studio Help (#5810), as the main process binds it. */
  help?: ConstructorParameters<typeof Orchestrator>[0]['help'];
  /** The open model that teaches, as a teacher launch opens it (#4919): the fake model then answers as the teacher. */
  teacher?: TeacherEndpointId;
}

export async function setup(turns: Turn[], opts: SetupOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-agent-'));
  dirs.push(dir);
  const initial = opts.managed ? managedStarter(opts.managed) : createStarterState('business', 'Test', false);
  opts.prepare?.(initial);
  const session = await ProjectSession.create(dir, initial);
  const adapter = new FakeAdapter(turns, opts.capabilities);
  const events: AiEvent[] = [];
  let busy = false;
  /** Those waiting for the orchestrator to be idle, woken as it says it is. */
  const waiting: Array<() => void> = [];
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai', ...(opts.teacher ? { teacher: opts.teacher } : {}) }),
    emit: (e) => events.push(e),
    compileAll: opts.compileAll ? () => opts.compileAll!(session) : async () => [],
    inspectLayout: opts.inspectLayout ?? (async () => ({ issues: [] })),
    onBusyChange: (b) => {
      busy = b;
      if (!b) waiting.splice(0).forEach((wake) => wake());
    },
    ...(opts.codeEnabled !== undefined ? { codeEnabled: async () => opts.codeEnabled! } : {}),
    ...(opts.performance ? { performance: opts.performance } : {}),
    ...opts.review,
    ...(opts.library ? { library: () => opts.library! } : {}),
    ...(opts.images ? { images: () => opts.images!(session) } : {}),
    ...(opts.fontLibrary ? { fontLibrary: () => opts.fontLibrary!(session) } : {}),
    ...(opts.checkMotion ? { checkMotion: opts.checkMotion } : {}),
    ...(opts.inspectComponent ? { inspectComponent: opts.inspectComponent } : {}),
    ...(opts.takeStartupBrief ? { takeStartupBrief: opts.takeStartupBrief } : {}),
    ...(opts.routeToolGroups ? { routeToolGroups: opts.routeToolGroups } : {}),
    ...(opts.learning ? { learning: opts.learning } : {}),
    ...(opts.help ? { help: opts.help } : {})
  });
  /** Until no request is running: woken when the orchestrator says it is idle, rather than polled for. */
  const idle = async () => {
    while (orch.busy || busy) await new Promise<void>((wake) => waiting.push(wake));
  };
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}) => {
    const r = await orch.send(text, { ...ctx, ...extra });
    expect(r.ok).toBe(true);
    await idle();
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    return { runId: r.runId!, result: msg?.result };
  };
  return { session, adapter, orch, run, events, idle };
}

/** The name a placed section shows (its own, else its component's), as the editor and open_in_editor call it. */
export function lastName(state: ProjectState, pageId: string, nodeId: string): string {
  const n = state.pages[pageId].nodes[nodeId];
  return n.name ?? state.components[(n as InstanceNode).definitionId].name;
}

export const pageAtRoute = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route);
