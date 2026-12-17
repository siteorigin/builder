/** Welcome has no document, edit history or editor tool groups. Use the same open teacher, request
 * recorder and hosted profile, with the Welcome tool set and no access to the frontier adviser. */
import { recordedStream, type ChatRecorder, type LearnSink } from '@agent/learning';
import { teacherFor, teacherNote, teacherRefusal, teacherTools, withTeacherNote } from '@agent/teacher';
import { teacherServerKey, type TeacherEndpointId } from '@shared/teacher-endpoints';
import type { AgentModelAdapter, CanonicalModelRequest, ToolDefinition, ModelEvent } from '@agent/types';
import type { StartupChatError } from '@shared/startup-chat';
import type { StartupModel, StartupModelDeps } from './startup-chat-model';
import type { ListedProject } from './startup-project-tool';

export interface StartupTeaching {
  endpoint: TeacherEndpointId;
  recorder: ChatRecorder;
  /** Only a fresh, isolated driver workspace can supply these. No fallback to personal projects. */
  projects?(): Promise<readonly ListedProject[]>;
}

/** The choice in Settings and the bundled model must never handle a teaching request, even if opening fails. */
export async function openStartupTeacher(
  teaching: StartupTeaching,
  deps: StartupModelDeps,
  signal: AbortSignal
): Promise<StartupModel | { error: StartupChatError }> {
  const { endpoint, recorder } = teaching;
  const refused = (message: string): { error: StartupChatError } => ({ error: { code: 'unavailable', message } });
  if (teacherFor(recorder.teacher, { teacher: endpoint }) !== 'siteorigin' || recorder.frontierLevel)
    return refused('Welcome needs a hosted student and its open teacher without frontier access.');
  const localServer = teacherServerKey(endpoint.host);
  const opened = await deps.open({ provider: 'local', model: endpoint.model, localServer }, signal);
  if ('error' in opened) return refused(opened.error);
  if (
    opened.provider !== 'local' ||
    opened.model !== endpoint.model ||
    opened.localServer !== localServer ||
    opened.teacher?.host !== endpoint.host ||
    opened.teacher.model !== endpoint.model
  )
    return refused('Welcome could not open the selected teacher.');
  return {
    adapter: opened.adapter,
    model: { source: 'local', id: opened.model, label: opened.model, localServer, leavesComputer: true, vision: false }
  };
}

export function welcomeTeacher(
  teaching: StartupTeaching,
  runId: string
): {
  learn: LearnSink;
  turn: (
    adapter: AgentModelAdapter,
    request: CanonicalModelRequest,
    full: ToolDefinition[],
    step: number,
    signal: AbortSignal
  ) => AsyncIterable<ModelEvent>;
} {
  const { recorder, endpoint } = teaching;
  // The batch starts a fresh chat for every brief. Its unique run ID is also the recording key.
  const learn: LearnSink = (record) => recorder.record(runId, { ...record, runId });
  let requests = 0;
  return {
    learn,
    async *turn(adapter, request, full, step, signal) {
      const refusal = teacherRefusal('siteorigin', request);
      if (refusal) throw new Error(refusal.message);
      // Opening Welcome without starting a teacher run should leave the editor's run modules unloaded.
      const { LIMITS, RETRY_WAIT_CAP_MS, sleep } = await import('@agent/orchestrator-shared');
      const student = { text: request.system, stable: request.stableSystem ?? 0, tools: request.tools };
      const tools = teacherTools(request.tools, full);
      const guide = recorder.teacherRunbook ? { mode: 'welcome' as const, tools } : undefined;
      const sent = { ...request, tools, system: withTeacherNote(student, recorder.teacherNote, guide).text };
      const meta = teacherNote(
        'siteorigin',
        endpoint,
        !!recorder.teacherNote,
        student,
        { mode: 'welcome', focused: false },
        [],
        {
          wordsOpenedGroups: [],
          branchGroups: [],
          viewGroups: [],
          requestedGroups: [],
          initialMenu: [],
          initialGroupTools: {}
        },
        tools
      );
      // A dropped connection before the first event can retry this request. Never repeat a search or
      // a card selection already made, or send a second answer after anything has reached the caller.
      for (let attempt = 0; !signal.aborted; attempt++) {
        const stream = recordedStream(
          learn,
          { call: 'turn', provider: 'local', requestIndex: ++requests, step: step - 1, attempt },
          sent,
          (note) => adapter.streamTurn(sent, signal, note),
          meta
        );
        let started = false;
        let wait: number | undefined;
        for await (const event of stream) {
          if (
            !started &&
            event.type === 'error' &&
            (event.code === 'network' || event.code === 'overloaded') &&
            !event.billing &&
            attempt < (event.stalled ? 1 : LIMITS.providerRetries)
          ) {
            wait = Math.min(event.retryAfterMs ?? 1000 * 3 ** attempt, RETRY_WAIT_CAP_MS);
            break;
          }
          started = true;
          yield event;
        }
        if (wait === undefined) return;
        await sleep(wait, signal);
      }
    }
  };
}
