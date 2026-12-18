import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { CircleAlert, Cpu, KeyRound, Sparkles } from 'lucide-react';
import type { ProviderStatus } from '@shared/api';
import { SITEORIGIN_AI_DISCLOSURE } from '@shared/siteorigin-ai';
import { isImeComposing } from '../../lib/ime';

/** Opens the free tier's confirm step from a control outside the setup, which Back gives focus to again. */
export interface AiSetupHandle {
  confirmFree: (from: HTMLElement) => void;
}

/**
 * Setting AI up before any provider is connected (#6137), one way for the editor's chat and Welcome's Ask AI
 * column, so the two never drift apart. Two ways to start, then, for the free tier, a step that says what SiteOrigin
 * receives before it is turned on (#3865). Billing, examples and turning AI off live in App settings, not here.
 *
 * Choosing the free tier sends nothing and saves no setting: `onUseFree` makes it the chat's model, as a pick from the
 * model menu does, and the first message is the first request.
 */
export function AiSetup({
  ref,
  id,
  title,
  detail,
  freeTier,
  primary,
  onUseFree,
  onOwnKey,
  onOffline,
  resetKey,
  disabled,
  after
}: {
  ref?: Ref<AiSetupHandle>;
  /** Unique on the page: the confirm step's descriptions are named from it. */
  id: string;
  /** The choice's heading and its one sentence; without them, the buttons stand alone (under a conversation). */
  title?: string;
  detail?: string;
  /** The free tier, when it is offered. Without it, the one way on is Settings. */
  freeTier: ProviderStatus | undefined;
  /** Filled buttons where setting up is the surface's main action (the editor's chat); outlined beside Welcome's designs. */
  primary: boolean;
  onUseFree: () => void;
  onOwnKey: () => void;
  onOffline?: () => void;
  /** The confirm step closes when this changes (another conversation shown). */
  resetKey?: string;
  disabled?: boolean;
  /** What follows the choice, such as a way back to an unsent draft. */
  after?: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where focus goes once a step has drawn: the confirm step's heading as it opens, its opener as it closes.
  const moveFocus = useRef<'heading' | 'opener' | null>(null);
  // The control outside the setup that opened the confirm step, if one did.
  const from = useRef<HTMLElement | null>(null);
  useEffect(() => setConfirming(false), [resetKey]);
  useLayoutEffect(() => {
    const to = moveFocus.current;
    moveFocus.current = null;
    if (to === 'heading') heading.current?.focus();
    else if (to === 'opener') (from.current?.isConnected ? from.current : opener.current)?.focus();
  }, [confirming]);
  const open = (outside: HTMLElement | null) => {
    from.current = outside;
    // Open already, nothing redraws: its heading takes focus again.
    if (confirming) return heading.current?.focus();
    moveFocus.current = 'heading';
    setConfirming(true);
  };
  useImperativeHandle(ref, () => ({ confirmFree: open }));
  const back = () => {
    moveFocus.current = 'opener';
    setConfirming(false);
  };
  const filled = (on: boolean) => (on ? 'btn btn-primary' : 'btn');

  if (confirming && freeTier) {
    // What the service showed last (a used-up allowance, say) is said before the button that would meet it again, and
    // the button stays: the service may answer by now. Unfilled then, so it no longer reads as the easy way on.
    const problem = freeTier.serviceCheck?.ok === false ? freeTier.serviceCheck.message : null;
    // Chosen with the allowance used up, the chat is ready to write in but not to send: say which, so it isn't found out
    // on Send.
    const usedUp = freeTier.serviceCheck?.ok === false && freeTier.serviceCheck.cause === 'quota';
    return (
      <div
        className="ai-setup confirming"
        role="group"
        aria-labelledby={`${id}-confirm-title`}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented || isImeComposing(e)) return;
          // Back first: Welcome's column, lying over its pane, would otherwise close on the same key.
          e.preventDefault();
          e.stopPropagation();
          back();
        }}
      >
        <div className="chat-empty-head">
          <h3 id={`${id}-confirm-title`} ref={heading} tabIndex={-1}>
            Use free SiteOrigin AI?
          </h3>
          <p id={`${id}-disclosure`}>{freeTier.disclosure ?? SITEORIGIN_AI_DISCLOSURE}</p>
          {/* What choosing does, apart from what the service receives, so "this chat" can't be read as the allowance's. */}
          <p id={`${id}-scope`}>
            {usedUp
              ? 'Your choice applies to this chat only. You can write a message now and send it once your allowance is back.'
              : 'Your choice applies to this chat only. Nothing is sent until you send a message.'}
          </p>
        </div>
        {problem && (
          // The service's own words, then the way on it points to, opened from here rather than hunted for.
          <div className="scope-note danger ai-setup-problem">
            <CircleAlert aria-hidden="true" />
            <div>
              {/* The message alone describes the confirm button, not the link under it. */}
              <p id={`${id}-problem`}>{problem}</p>
              <button type="button" className="link" disabled={disabled} onClick={onOwnKey}>
                Open AI settings
              </button>
            </div>
          </div>
        )}
        <div className="ai-setup-actions">
          <button
            type="button"
            className={filled(primary && !problem)}
            disabled={disabled}
            aria-describedby={`${problem ? `${id}-problem ` : ''}${id}-disclosure ${id}-scope`}
            onClick={onUseFree}
          >
            <Sparkles aria-hidden="true" />
            <span>Use free SiteOrigin AI</span>
          </button>
          <button type="button" className="btn btn-ghost" disabled={disabled} onClick={back}>
            Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ai-setup">
      {title && (
        <div className="chat-empty-head">
          <h3>{title}</h3>
          {detail && <p>{detail}</p>}
        </div>
      )}
      <div className="ai-setup-actions stacked">
        {freeTier && (
          <button ref={opener} type="button" className={filled(primary)} disabled={disabled} onClick={() => open(null)}>
            <Sparkles aria-hidden="true" />
            <span>Set up free SiteOrigin AI</span>
          </button>
        )}
        <button type="button" className={filled(primary && !freeTier)} disabled={disabled} onClick={onOwnKey}>
          <KeyRound aria-hidden="true" />
          <span>{freeTier ? 'Use your own key or local model' : 'Connect a provider'}</span>
        </button>
        {onOffline && (
          <button type="button" className={filled(false)} disabled={disabled} onClick={onOffline}>
            <Cpu aria-hidden="true" />
            <span>Set up offline editing</span>
          </button>
        )}
      </div>
      {after}
    </div>
  );
}
