/** Welcome has no document, edit history or editor tool groups. Use the same open teacher, request
 * recorder and hosted profile, with the Welcome tool set and no access to the frontier adviser. */
import { recordedStream, type ChatRecorder, type LearnSink } from '@agent/learning';
import { teacherFor, teacherNote, teacherRefusal, teacherTools, withTeacherNote } from '@agent/teacher';
import { teacherServerKey, type TeacherEndpointId } from '@shared/teacher-endpoints';
import type { AgentModelAdapter, CanonicalModelRequest, ToolDefinition, ModelEvent } from '@agent/types';
import type { StartupChatError } from '@shared/startup-chat';
import type { StartupModel, StartupModelDeps } from './startup-chat-model';

export interface StartupTeaching {
  endpoint: TeacherEndpointId;
  recorder: ChatRecorder;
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
  return {
    learn,
    turn(adapter, request, full, step, signal) {
      const refusal = teacherRefusal('siteorigin', request);
      if (refusal) throw new Error(refusal.message);
      const student = { text: request.system, stable: request.stableSystem ?? 0, tools: request.tools };
      const tools = teacherTools(request.tools, full);
      const sent = { ...request, tools, system: withTeacherNote(student, recorder.teacherNote).text };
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
      return recordedStream(
        learn,
        { call: 'turn', provider: 'local', requestIndex: step, step: step - 1, attempt: 0 },
        sent,
        (note) => adapter.streamTurn(sent, signal, note),
        meta
      );
    }
  };
}
