import type { ProjectState } from '@shared/types';
import { isUntouchedStarterSite } from '@catalogue/starter-mark';
import {
  PERSONALIZE_ANSWER_MAX,
  personalizeLanguage,
  personalizeTarget,
  type PersonalizeRequest,
  type PersonalizeResult
} from '@shared/personalize';
import { draftPersonalization } from '@agent/personalize';
import type { BundledModel } from './bundled-model';

/**
 * Personalize with AI (#4996): drafts the home page's lead section from the author's quick brief, with the model
 * bundled with the app and no other (bundled-model.ts). It changes nothing: the editor writes the draft as one edit,
 * checked against the revision the draft was made for, so Undo takes it back in one step.
 */

/** What a draft needs of the open project. */
export interface PersonalizeSession {
  state: ProjectState;
  revision: number;
  readOnly: unknown;
}

export interface PersonalizerDeps {
  model: BundledModel;
  /** Whether AI features are on now. */
  aiOn(): boolean | Promise<boolean>;
}

const UNAVAILABLE = 'The AI model on this computer isn’t ready, so nothing was sent. Your answers are kept: try again once it is.';
const LOST = 'The AI model on this computer stopped before it finished. Your answers are kept: try again once it is ready.';
const CHANGED = 'The home page changed while the draft was written, so nothing was changed. Try again.';
const CLOSED = 'The project was closed before the draft was written.';

export type Personalizer = ReturnType<typeof createPersonalizer>;

export function createPersonalizer(deps: PersonalizerDeps) {
  /** The drafts under way, by the editor's own request ID, with whether each has opened the model yet. */
  const running = new Map<string, { ctl: AbortController; opened: boolean }>();

  /**
   * A draft that has asked the model stops when the model changes: what it would write no longer comes from the model
   * asked. One still being admitted opens whatever model is ready once it is.
   */
  deps.model.subscribe(() => {
    for (const r of running.values()) if (r.opened) r.ctl.abort();
  });

  /**
   * Draft for the open project `session`, while `current()` says it is still the one the request was made in. The
   * request is answered once, whatever happens: with the draft, or why there is none.
   */
  async function draft(session: PersonalizeSession, request: PersonalizeRequest, current: () => boolean): Promise<PersonalizeResult> {
    const doing = request.doing.trim().slice(0, PERSONALIZE_ANSWER_MAX);
    const next = request.next.trim().slice(0, PERSONALIZE_ANSWER_MAX);
    if (!doing || !next) return { ok: false, reason: 'failed', message: 'Answer both questions first.' };
    if (!request.requestId || request.requestId.length > 200)
      return { ok: false, reason: 'failed', message: 'A draft needs an ID of its own.' };
    if (running.has(request.requestId)) return { ok: false, reason: 'failed', message: 'That draft is already being written.' };
    if (session.readOnly) return { ok: false, reason: 'failed', message: 'This project is open read-only.' };
    if (session.revision !== request.revision) return { ok: false, reason: 'changed', message: CHANGED };
    // The starter's own eyebrow is rewritten too, only while the site is exactly as the starter made it.
    const target = personalizeTarget(session.state, { eyebrow: isUntouchedStarterSite(session.state) });
    if (!target)
      return { ok: false, reason: 'changed', message: 'The home page no longer opens with a section a draft can be written for.' };
    // Registered before anything is awaited, so a cancel can never miss it.
    const ctl = new AbortController();
    const entry = { ctl, opened: false };
    running.set(request.requestId, entry);
    const cancelled = (): PersonalizeResult => ({ ok: false, reason: 'cancelled', message: current() ? 'Canceled' : CLOSED });
    try {
      if (!(await deps.aiOn())) return { ok: false, reason: 'unavailable', message: 'AI features are off.' };
      if (ctl.signal.aborted || !current()) return cancelled();
      let opened: ReturnType<BundledModel['open']>;
      try {
        opened = deps.model.open();
      } catch {
        opened = null;
      }
      if (!opened) return { ok: false, reason: 'unavailable', message: UNAVAILABLE };
      entry.opened = true;
      let result: Awaited<ReturnType<typeof draftPersonalization>>;
      try {
        result = await draftPersonalization(
          opened.adapter,
          opened.model,
          {
            name: session.state.site.name,
            language: personalizeLanguage(session.state, target.pageId),
            brief: { doing, next },
            target
          },
          ctl.signal,
          current
        );
      } catch (e) {
        result = { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
      // The model stopped, restarted or was replaced meanwhile: the answer, if any, is not the bundled model's as asked.
      if (deps.model.generation() !== opened.generation || deps.model.status().state !== 'ready')
        return { ok: false, reason: 'unavailable', message: LOST };
      // Stopped (Cancel, AI features turned off) or closed after the reply's last word: still never a draft.
      if (ctl.signal.aborted || !current()) return cancelled();
      if (!result.ok) return result;
      // Read again: the editor checks it once more when it writes, against the revision named here.
      if (session.revision !== request.revision) return { ok: false, reason: 'changed', message: CHANGED };
      return { ok: true, draft: result.draft, target, revision: request.revision };
    } finally {
      if (running.get(request.requestId) === entry) running.delete(request.requestId);
    }
  }

  return {
    draft,
    /** Stop the draft with this ID; false when it is not under way. */
    cancel(requestId: string): boolean {
      const r = running.get(requestId);
      if (!r) return false;
      r.ctl.abort();
      return true;
    },
    /** Stop every draft under way (AI features turned off). */
    stopAll(): void {
      for (const r of running.values()) r.ctl.abort();
    }
  };
}
