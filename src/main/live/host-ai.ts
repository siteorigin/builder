import type { ChatContext, StopMode } from '@shared/api';
import type { LiveAiAnswerValue } from '@shared/live/ai';
import type { ProjectState } from '@shared/types';
import type { RunDelegation } from '@agent/orchestrator';
import type { LiveHostAi } from './host';

/** What the bridge needs of the app: the open project, its opening, and the assistant's own calls. */
export interface LiveHostAiDeps {
  /** The open project's documents, or null while none is open. */
  state(): ProjectState | null;
  /** The opening the open project is in (its snapshot's workspaceKey), or null. */
  opening(): string | null;
  /** Send a request to the assistant, with the same checks and limits as the author's own (index.ts sendAi). */
  send(text: string, context: ChatContext, delegation: RunDelegation): Promise<{ ok: boolean; runId?: string; message?: string }>;
  stop(runId: string, how?: StopMode): Promise<unknown>;
  answer(runId: string, questionId: string, answer: LiveAiAnswerValue): boolean;
}

/**
 * The host's assistant as live-session collaborators reach it (#769), for LiveHostManager.ai. A collaborator's request
 * names the page it shows, the element selected there, or the whole site from that page, and nothing else: the request
 * the assistant is given is an edit of that, or a question about the page or element, which changes nothing (#1806),
 * made in the project opening the session belongs to, sent to whichever model this computer's Settings choose. The
 * page's title is the host's, read here, never the guest's word for it.
 */
export function liveHostAi(deps: LiveHostAiDeps): LiveHostAi {
  return {
    send: async (opening, text, context, delegation) => {
      const state = deps.state();
      if (!state || deps.opening() !== opening) return { ok: false, message: 'The host’s project is not open.' };
      const page = Object.hasOwn(state.pages, context.pageId) ? state.pages[context.pageId] : undefined;
      if (!page) return { ok: false, message: 'That page is no longer in the site.' };
      // A question has no scope: it reads the page or the element and changes nothing, as the author's own do.
      const ask = context.mode === 'ask';
      const chat: ChatContext = {
        pageId: context.pageId,
        pageTitle: page.title,
        selection: context.selection,
        selectionLabel: context.selectionLabel ?? null,
        // The layers selected together with it (#2064), which the assistant checks are still beside it.
        ...(context.additionalSelections?.length ? { additionalSelections: context.additionalSelections } : {}),
        viewport: context.viewport,
        mode: ask ? 'ask' : 'edit',
        ...(ask ? {} : { scope: context.scope })
      };
      return deps.send(text, chat, delegation);
    },
    stop: (runId, how) => deps.stop(runId, how),
    answer: (runId, questionId, answer) => deps.answer(runId, questionId, answer)
  };
}
