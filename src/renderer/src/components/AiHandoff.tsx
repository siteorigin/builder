import { useRef } from 'react';
import { Sparkles } from 'lucide-react';
import { useStore } from '../store';
import { openSeoChat } from '../lib/actions';
import type { SeoHandoff } from '@shared/seoHandoff';
import { aiRunning } from '../lib/blocked';
import { Tooltip } from './Tooltip';
import { aiHandoffOffered, guestAiWaits } from '../lib/remote-session';

/**
 * Fix with AI, and Write or Improve with AI (#599, #3109): opens the AI panel with a request in its message box, ready to send or
 * change (lib/seoHandoff, actions' openSeoChat). `request` is worked out when it is pressed, so what it asks about is
 * what the project holds then; it may save something first (a post's fields), and a second press meanwhile does
 * nothing. A project open read-only takes no AI edits, so it offers none, nor does a live session's guest with no AI
 * view or none the host allows (#1854); while the AI works on another request it waits, as Write with AI does.
 */
export function AiHandoffButton({
  label,
  name,
  request,
  disabled,
  describedBy,
  className,
  iconOnly,
  onOpened
}: {
  label: string;
  /** Once the AI panel has the request in its message box: the moment for a popover to put itself away, never before. */ onOpened?: () => void;
  /** Its accessible name, when `label` alone doesn't say what it acts on (one of several beside their fields). */ name?: string;
  request: () => SeoHandoff | null | Promise<SeoHandoff | null>;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
  /** Only its icon, named by `label` (a row with little room, such as a pinned note's). */ iconOnly?: boolean;
}) {
  const runStatus = useStore((s) => s.runStatus);
  // A guest's request goes to the host's AI (#1854): it waits on the collaborator's own request there, or its allowance.
  const guestWaits = useStore(guestAiWaits);
  const working = !!runStatus;
  const offered = useStore(aiHandoffOffered);
  const pending = useRef(false);
  if (!offered) return null;
  return (
    <Tooltip
      label={iconOnly ? label : undefined}
      state={
        guestWaits ??
        (working ? aiRunning(runStatus, 'use this') : 'Opens the AI panel with this request in the message box, ready to send')
      }
    >
      <button
        type="button"
        className={className ?? (iconOnly ? 'icon-btn' : 'btn btn-sm')}
        disabled={disabled}
        // Waiting on the AI is a hold, not an absence: the button keeps its place in the tab order and says why it waits.
        aria-disabled={working || guestWaits ? true : undefined}
        aria-describedby={describedBy}
        aria-label={iconOnly ? (name ?? label) : name}
        onClick={() => {
          if (pending.current || working || guestWaits) return;
          let r: ReturnType<typeof request>;
          try {
            r = request();
          } catch {
            return;
          }
          const open = (h: SeoHandoff) => openSeoChat(h).then((ok) => (ok && onOpened?.(), ok));
          if (!(r instanceof Promise)) return void (r && open(r));
          pending.current = true;
          void r
            .then((h) => (h ? open(h) : false))
            .catch(() => false)
            .finally(() => (pending.current = false));
        }}
      >
        <Sparkles aria-hidden /> {!iconOnly && label}
      </button>
    </Tooltip>
  );
}
