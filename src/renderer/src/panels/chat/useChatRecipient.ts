import { useEffect, useId, useRef, useState } from 'react';
import { NEW_CONVERSATION, storedTitle } from '@shared/conversations';
import { api, shownRun, useStore } from '../../store';
import { chatNotice, nextRecipient, sameRecipient, turnRecipient, type NextRecipient } from '../../lib/chatRecipient';
import { localStudentName, studentModel } from '@shared/ai-students';
import { localServerKey } from '@shared/local';
import { resumableId, retryableId, undoableId as undoableTurn } from '../../lib/result';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';

/** Where the running request went and where the next message goes, as the local server answers now. */
export function useChatRecipient(chat: { state: ChatState; model: ChatModelState; run: ChatRun }) {
  const { conversation, activeRunId, draft, images, textFiles, shots, snap, askOnly, requestsUnavailable, settings, history } = chat.state;
  const { routed, pinned, chatSettings, provider, configured, msgs } = chat.model;
  const { runHere, running, asking, compactions } = chat.run;

  const working = msgs.find((m) => m.runId === activeRunId && m.role === 'assistant');
  /** The request running is capturing the client review edition it asked for (#1984): its changes are kept, so Stop stops only the capture. */
  // Only an edit captures, and one going here holds the app: a request shown here beside it never does.
  const capturing = useStore((s) => s.runCapturing && shownRun(s)?.runId === s.activeRunId);
  const workingUser = working ? msgs[msgs.indexOf(working) - 1] : null;
  // Two destinations, never confused: the model the running turn went to (fixed on the turn when it started), and
  // the one Settings choose for the next message.
  const inFlight = runHere ? turnRecipient(working) : null;
  /** A turn has started and not ended, even before its status arrives (a local server can take a while to answer). */
  const pending = running || !!(working && !working.result);
  // With no local model chosen, the server's first model takes the next message: asked whenever it may have changed
  // (another conversation, a finished run, coming back to the app), so a server that now runs another model is a switch.
  const autoLocal =
    configured && provider?.id === 'local' && !chatSettings?.models.local?.trim() ? (settings?.ai.local.baseURL ?? '') : null;
  const [serverModel, setServerModel] = useState<{ baseURL: string; id: string | null } | null>(null);
  /** Both questions about the server are asked again when Settings closes: a saved key can change what it answers. */
  const settingsOpen = useStore((s) => s.modal?.kind === 'settings');
  const probeSeq = useRef(0);
  /** The model the local server offers first now; only the newest answer is kept, whatever order they arrive in. */
  const probeServer = (baseURL: string): Promise<string | null> => {
    const seq = ++probeSeq.current;
    return api.ai
      .localModels()
      .then(
        (r) => (r.ok && r.models[0]) || null,
        () => null
      )
      .then((id) => {
        if (seq === probeSeq.current) setServerModel({ baseURL, id });
        return id;
      });
  };
  useEffect(() => {
    if (autoLocal === null) return;
    const ask = () => void probeServer(autoLocal);
    ask();
    window.addEventListener('focus', ask);
    return () => {
      // Answers to questions asked before now are for another server or another moment.
      probeSeq.current++;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLocal, conversation?.id, running, settingsOpen]);
  const next: NextRecipient | null = pinned
    ? { provider: 'local', id: studentModel(pinned), label: localStudentName(pinned), onDevice: pinned }
    : nextRecipient(
        provider,
        chatSettings?.models,
        autoLocal !== null && serverModel?.baseURL === autoLocal ? serverModel.id : null,
        settings ? localServerKey(settings.ai.local.baseURL) : null
      );
  /** The model the composer names for the next request, as main is told it. A chat that routes automatically names no one model (#3866). */
  const composerRecipient = () =>
    next
      ? routed
        ? { provider: next.provider, model: next.id, routed: true as const }
        : {
            provider: next.provider,
            model: next.id,
            ...(next.onDevice
              ? { onDevice: next.onDevice }
              : next.provider === 'local'
                ? { localServer: next.localServer ?? null, ...(next.auto ? { auto: true as const } : {}) }
                : {})
          }
      : undefined;
  // The context that model's server reports, for the length warning. Asked apart from the model, so a server slow to
  // say never holds up the recipient.
  const contextModel = (configured && provider?.id === 'local' && next?.id) || '';
  const contextKey =
    contextModel && settings ? JSON.stringify([settings.ai.local.baseURL, contextModel, settings.ai.local.allowRemote]) : null;
  const [serverContext, setServerContext] = useState<{ key: string; window: number | null } | null>(null);
  const localBaseURL = settings?.ai.local.baseURL;
  useEffect(() => {
    if (contextKey === null) return;
    /** Only the newest answer is kept, and none that arrives after what it was asked about changed. */
    let latest = 0;
    const ask = () => {
      const seq = ++latest;
      void api.ai.localContext(contextModel).then(
        (r) => {
          // The server named is the one main asked, which may have been changed while the question was on its way.
          if (seq === latest && r.server === localBaseURL) setServerContext({ key: contextKey, window: r.reportedWindow });
        },
        () => undefined
      );
    };
    ask();
    window.addEventListener('focus', ask);
    return () => {
      latest = -1;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, conversation?.id, running, settingsOpen]);
  // An answer about another server or model says nothing about this one.
  const reportedWindow = serverContext && serverContext.key === contextKey ? serverContext.window : null;
  // A message to a model that has not seen this conversation's recent messages says so before it is sent.
  // It is about the next message, so while a run is under way it waits until something is written for that message.
  // A chat that routes (#3866) sends each request where it suits, so it says only what may leave this computer.
  const notice =
    asking || (pending && !draft.trim() && !images.length && !textFiles.length && !shots.length)
      ? null
      : chatNotice(msgs, next, routed, compactions);
  const noticeId = useId();
  const headroomId = useId();
  const freshing = useRef(false);
  const answerElsewhere = !!(asking && inFlight && next && (routed || !sameRecipient(inFlight, next)));
  // Undo all is History's own Undo only while that turn is the newest step in the project's undo history: history
  // undoes in order, so any later edit (manual or AI) makes an older turn's Undo fail.
  const undoableId = undoableTurn(msgs, history);
  // Work that has been undone is not continued from (its card offers a fresh attempt instead): History says which.
  const resumable = running || snap?.readOnly ? undefined : resumableId(msgs, history);
  const retryable = running || requestsUnavailable || (askOnly && !msgs.at(-1)?.result?.ask) ? undefined : retryableId(msgs);
  // The title the conversation switcher lists it by: the author's name for it, or its first request cut at a word.
  const title = conversation && (msgs.length || conversation.named) ? storedTitle(conversation) : NEW_CONVERSATION;

  return {
    working,
    capturing,
    workingUser,
    inFlight,
    pending,
    setServerModel,
    probeSeq,
    next,
    composerRecipient,
    contextModel,
    localBaseURL,
    reportedWindow,
    notice,
    noticeId,
    headroomId,
    freshing,
    answerElsewhere,
    undoableId,
    resumable,
    retryable,
    title
  };
}

export type ChatRecipient = ReturnType<typeof useChatRecipient>;
