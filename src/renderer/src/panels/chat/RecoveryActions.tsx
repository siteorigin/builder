import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Settings2 } from 'lucide-react';
import { getState } from '../../store';
import type { DeviceRecovery } from '../../lib/device-recovery';
import type { ChatState } from './useChatState';

/**
 * The way back to this chat's own offline model (#6980), before the ways to another one (`children`). It opens Settings,
 * where the size is downloaded or started: nothing here changes a model or sends the draft.
 */
export function RecoveryActions({
  recovery,
  className,
  small,
  state,
  onOpen,
  children
}: {
  recovery: DeviceRecovery;
  className: string;
  small?: boolean;
  state: ChatState;
  onOpen: () => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const shown = useRef(state);
  shown.current = state;
  // Gone while the keyboard was on one of these, in the same conversation: the model is ready, and the message box is
  // back for the focus. Another conversation, or a place the author has gone to since, keeps it.
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      const { conversation, focusLost, taRef } = shown.current;
      if (!el?.contains(document.activeElement) || getState().conversation?.id !== conversation?.id) return;
      requestAnimationFrame(() => focusLost() && taRef.current?.focus());
    };
  }, []);
  return (
    <span className={className} ref={root}>
      {recovery.action && (
        <button type="button" className={`btn${small ? ' btn-sm' : ''}${recovery.busy ? '' : ' btn-primary'}`} onClick={onOpen}>
          <Settings2 aria-hidden="true" />
          {recovery.action.label}
        </button>
      )}
      {children}
    </span>
  );
}
