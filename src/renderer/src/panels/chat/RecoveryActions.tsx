import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Settings2 } from 'lucide-react';
import type { DeviceRecovery } from '../../lib/device-recovery';

/**
 * The way back to this chat's own offline model (#6980), before the ways to another one (`children`). It opens Settings,
 * where the size is downloaded or started: nothing here changes a model or sends the draft.
 */
export function RecoveryActions({
  recovery,
  className,
  small,
  onOpen,
  onGone,
  children
}: {
  recovery: DeviceRecovery;
  className: string;
  small?: boolean;
  onOpen: () => void;
  /** These went while the keyboard was on one of them: the model is ready and the message box is back. */
  onGone: () => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const el = root.current;
    return () => {
      if (el?.contains(document.activeElement)) gone.current();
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
