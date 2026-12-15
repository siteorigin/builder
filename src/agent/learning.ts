/**
 * What learning mode (#1566, src/main/learning.ts) is told about a chat: one record per step, each filed under the
 * conversation it belongs to. The orchestrator and the code fixer only describe the steps; where and how they are kept
 * is the recorder's.
 */
import type { FrontierLevel } from './frontier-consult';
import type { AdapterNote, AgentModelAdapter, CanonicalModelRequest, ModelEvent, ToolCall } from './types';
import type { TeacherNote, TeacherTarget } from './teacher';
import type { ProviderId } from '@shared/api';
import type { TeacherEndpointId } from '@shared/teacher-endpoints';

/** One step. `type` names it; the rest is the step's own data, kept whole. */
export type ChatRecord = { type: string } & Record<string, unknown>;

export interface ChatRecorder {
  /** Keep one step of a conversation. Never throws, and never makes the caller wait. */
  record(conversationId: string, record: ChatRecord): void;
  /**
   * Teacher mode (#4919, teacher.ts): the model a frontier model's runs are held to the contract of, while they are
   * recorded. Null or absent: runs are recorded as they are.
   */
  readonly teacher?: TeacherTarget | null;
  /** Teacher mode: a note for the teacher alone, added to its system message (teacher.ts withTeacherNote). */
  readonly teacherNote?: string | null;
  /** Opt in to the fixed private workflow guide on hosted batch sessions. */
  readonly teacherRunbook?: boolean;
  /**
   * Teacher mode: runs are recorded with frontier access at this level (frontier-consult.ts), with an adviser available through
   * consult_frontier. Null or absent means no access.
   */
  readonly frontierLevel?: FrontierLevel | null;
}

/** Where one conversation's steps go. */
export type LearnSink = (record: ChatRecord) => void;

/**
 * Which model call a request is. `call`: `turn` for a run's own turns, `fixer` for the code fixer's, `frontier_code`
 * for the frontier model writing a component's code a hosted run handed it (#4923, code-writer.ts), `frontier_consult`
 * for a question a hosted run asked the frontier model (frontier-consult.ts), recorded as
 * context for the teacher and student. `requestIndex`:
 * the run's requests counted from 1, one for each sent, the frontier model's among them. `step`: the run's turn it was
 * asked for (a turn asked again after the provider found it too long keeps its step); `attempt`: from 0, each retry of
 * that request after a provider error. A `frontier_code` or `frontier_consult` request names the hosted request whose tool call asked for it
 * (`parentRequestIndex`) and that call (`toolCallId`), whose `tool_result` follows it.
 */
export interface CallContext {
  call: 'turn' | 'fixer' | 'frontier_code' | 'frontier_consult';
  provider: ProviderId;
  /** A `frontier_consult` request in a teacher run: the open model that stood in for the frontier model, and its host. */
  standIn?: TeacherEndpointId;
  /** A separate adviser request or reply. It can only appear as a tool result in the student's input. */
  contextOnly?: true;
  /** The advisory prompt experiment, attached to both halves of a consultation. */
  consultRole?: 'adviser';
  requestIndex?: number;
  step?: number;
  attempt?: number;
  parentRequestIndex?: number;
  toolCallId?: string;
}

/**
 * The adapter's stream (`open` starts it), unchanged, with the request recorded as it is sent (turned into its line at
 * once, so items added afterwards are not in it), each time the adapter sends it again changed (AdapterNote), and its
 * reply or error once it arrives. A stream that ends with neither (stopped, cut off at a time limit, or broken)
 * records what had arrived before it ended. A teacher run's request (#4919) carries its `student` and `teacher` blocks.
 */
export async function* recordedStream(
  learn: LearnSink,
  ctx: CallContext,
  request: CanonicalModelRequest,
  open: (note: (n: AdapterNote) => void) => AsyncIterable<ModelEvent>,
  teacher?: TeacherNote | null
): AsyncIterable<ModelEvent> {
  learn({ type: 'request', ...ctx, model: request.model, request, ...(teacher ?? {}) });
  let generation = 0;
  const stream = open((n) => {
    if (n.kind === 'reasoning') {
      if (teacher && ctx.call === 'turn' && ctx.provider === 'local') {
        learn({
          type: 'teacher_reasoning',
          ...ctx,
          model: request.model,
          generation: ++generation,
          rawOnly: true,
          trace: n.trace,
          finish: n.finish
        });
      }
      return;
    }
    learn({ type: 'resend', ...ctx, ...n });
  });
  let answered = false;
  let text = '';
  const toolCalls: ToolCall[] = [];
  try {
    for await (const ev of stream) {
      if (ev.type === 'text') text += ev.delta;
      else if (ev.type === 'tool_call') toolCalls.push(ev.call);
      else {
        answered = true;
        // An error keeps whatever the model had sent before it.
        const partial = ev.type === 'error' && (text || toolCalls.length) ? { partial: { text, toolCalls } } : {};
        learn({ type: 'response', ...ctx, ...(ev.type === 'done' ? { reply: ev } : { error: ev }), ...partial });
      }
      yield ev;
    }
  } finally {
    if (!answered) learn({ type: 'response', ...ctx, ended: 'without an answer', partial: { text, toolCalls } });
  }
}

/** The adapter with every request it is asked for recorded as `recordedStream` records it. */
export function recordedAdapter(adapter: AgentModelAdapter, learn: LearnSink, ctx: CallContext): AgentModelAdapter {
  let attempt = 0;
  return {
    capabilities: () => adapter.capabilities(),
    streamTurn: (request, signal) =>
      recordedStream(learn, { ...ctx, attempt: attempt++ }, request, (note) => adapter.streamTurn(request, signal, note)),
    ...(adapter.contextHelp ? { contextHelp: (tokens: number) => adapter.contextHelp!(tokens) } : {})
  };
}

/**
 * A record as learning mode keeps it (#3273): each picture a request or a tool result carries named by its type, size
 * and bytes, never its data, which would fill the recording and could show another website's page.
 */
export function withoutPictures(record: ChatRecord): ChatRecord {
  return withoutPictureData(withoutPictureFields(record));
}

/** A picture's data wherever a record quotes it as text: a provider's error or a resend note can echo the request's. */
const PICTURE_DATA = /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]*/g;

function withoutPictureData(record: ChatRecord): ChatRecord {
  const json = JSON.stringify(record);
  if (!json.includes(';base64,')) return record;
  return JSON.parse(
    json.replace(PICTURE_DATA, (m) => `${m.slice(0, m.indexOf(',') + 1)}(${m.length - m.indexOf(',') - 1} characters left out)`)
  );
}

function withoutPictureFields(record: ChatRecord): ChatRecord {
  type Picture = { mediaType: string; width?: number; height?: number; bytes?: number; data?: string };
  // A message's pictures (#4538) carry no byte count: it is read from their base64.
  const blank = (p: Picture): Picture => {
    const { data, ...rest } = p;
    const bytes = rest.bytes ?? (typeof data === 'string' ? Math.floor((data.length * 3) / 4) : 0);
    return { ...rest, data: `(${bytes} bytes left out)` };
  };
  const bare = (it: unknown): unknown => {
    const item = it as { kind?: unknown; image?: Picture; images?: unknown } | null;
    if (!item || typeof item !== 'object' || (!item.image && !Array.isArray(item.images))) return it;
    return {
      ...item,
      ...(item.image ? { image: blank(item.image) } : {}),
      ...(Array.isArray(item.images) ? { images: (item.images as Picture[]).map(blank) } : {})
    };
  };
  const pictured = (i: unknown) => {
    const it = i as { image?: unknown; images?: unknown } | null | undefined;
    return !!it?.image || (Array.isArray(it?.images) && it.images.length > 0);
  };
  const request = record.request as { items?: unknown[] } | undefined;
  const hasPictures = (request?.items ?? []).some(pictured) || pictured(record.item);
  if (!hasPictures) return record;
  return {
    ...record,
    ...(request?.items ? { request: { ...request, items: request.items.map(bare) } } : {}),
    ...(record.item ? { item: bare(record.item) } : {})
  };
}
