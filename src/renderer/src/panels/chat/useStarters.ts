import { useEffect, useRef } from 'react';
import type { ChatEditScope } from '@shared/api';
import { getState, setState } from '../../store';
import { retargetDrops } from '../../lib/chat-drop';
import { useSeoReport } from '../../lib/seo-report-cache';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';

/** Said when a starter widens what the AI may change, so the change of scope is heard as well as seen. */
export const WIDENED_SAY = 'What the AI may change is now the whole site, for this message.';

/**
 * Whether an empty chat offers starters, and how far what was picked reaches: the scope a starter widens for its own
 * draft, and the page or whole site the author chose since.
 */
export function useStarters(chat: { state: ChatState; model: ChatModelState }) {
  const { conversation, draft, requestsUnavailable, aiOpen, setAnnounce } = chat.state;
  const { configured, anyConnected, notReady, msgs } = chat.model;

  // A starter that needs more than this page widens the scope for its own draft only, kept per conversation: the
  // scope is Whole site while that draft is in front of the author (again after coming back to it), and the earlier
  // choice returns once the draft is cleared or sent (a sent message keeps the scope it was sent with) or another
  // conversation is shown. Picking a scope by hand ends it, so a choice the author made is never undone, and so does a
  // scope set from elsewhere since (Fix with AI opening its own conversation as Whole site, say): `widenedTo` is the
  // scope setting the widening made, and only that one is put back.
  const starterWidened = useRef(new Map<string, ChatEditScope>());
  /** Counts each conversation's narrowings to This page, so an answer sent before one never undoes it (#1412). */
  const narrowings = useRef(new Map<string, number>());
  /**
   * This page as the scope menu last chose it (#1412): the setting it made, the conversation it was chosen in, and when
   * (`order`, shared with `grantedAt`). A conversation that allowed the whole site is held to it only where it was
   * chosen, and only until a later Yes there. A page scope set any other way (Write page with AI, Edit and try again)
   * is never this one, so it always holds.
   */
  const pagePick = useRef<{ setting: object; conversationId: string; order: number } | null>(null);
  const grantedAt = useRef(new Map<string, number>());
  const order = useRef(0);
  const widenedHere = useRef<string | null>(null);
  const widenedTo = useRef<object | null>(null);
  // A starter's widening, and putting it back, are not the author choosing: they leave a set-aside selection so (#2787).
  const setScope = (to: ChatEditScope) =>
    setState({ chatContextEnabled: { ...getState().chatContextEnabled, scope: to }, chatSetAside: getState().chatSetAside });
  const widen = () => {
    setScope('site');
    widenedTo.current = getState().chatContextEnabled;
  };
  /** Put the scope back from a widening, unless something else has set it since. */
  const unwiden = (to: ChatEditScope) => {
    if (getState().chatContextEnabled === widenedTo.current && getState().chatContextEnabled.scope === 'site') setScope(to);
    widenedTo.current = null;
  };
  /** A draft moved to another conversation takes its widened scope along. */
  const moveWidened = (from: string, to: string) => {
    // Images still being added go with the draft too.
    retargetDrops(from, to);
    const scope = starterWidened.current.get(from);
    if (scope === undefined) return;
    starterWidened.current.delete(from);
    starterWidened.current.set(to, scope);
  };
  useEffect(() => {
    const id = conversation?.id ?? null;
    const left = widenedHere.current;
    if (left && left !== id) {
      widenedHere.current = null;
      const from = starterWidened.current.get(left);
      if (from !== undefined) unwiden(from);
    }
    const from = id ? starterWidened.current.get(id) : undefined;
    if (!id || from === undefined) return;
    if (!draft.trim()) {
      starterWidened.current.delete(id);
      if (widenedHere.current === id) {
        widenedHere.current = null;
        unwiden(from);
      }
      // Cleared, so the next widening is announced again.
      setAnnounce((said) => (said === WIDENED_SAY ? '' : said));
      return;
    }
    if (widenedHere.current !== id) {
      const now = getState().chatContextEnabled.scope;
      if (now !== 'site') starterWidened.current.set(id, now);
      widenedHere.current = id;
      widen();
      // Coming back to the draft widens again, so it is said again.
      setAnnounce('');
      requestAnimationFrame(() => setAnnounce(WIDENED_SAY));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, conversation?.id]);

  /** The starters last shown, which a hidden panel keeps (see `suggestions`). */
  const shownStarters = useRef<Array<{ text: string; kind: string }>>([]);
  // Starters are offered on an empty conversation, with no draft, while a model can answer it.
  const fresh = !requestsUnavailable && msgs.length === 0 && (configured || !anyConnected) && !notReady && !!conversation && !draft.trim();
  // The site's search findings for the starters (#599), from the project worker's report (#4300), asked for only while
  // the panel shows starters: none until it is ready, and none when the audit could not read the project, which
  // Project health reports.
  const seoReport = useSeoReport(aiOpen && fresh);
  const seoFindings = seoReport?.report.audit.ok ? seoReport.report.audit.findings : [];

  return { starterWidened, narrowings, pagePick, grantedAt, order, widenedHere, widen, moveWidened, shownStarters, fresh, seoFindings };
}

export type Starters = ReturnType<typeof useStarters>;
