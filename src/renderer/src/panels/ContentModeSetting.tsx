/**
 * The Content mode switch (#2403), in Site settings' Project group (#2897) and beside the editable project in Export: turned on before a
 * project is handed to a client, it shows at once the workspace the client will open. Turning it off asks first
 * (setContentMode), so the site's owner can always unlock their own site but never does it by accident.
 */
import { useState } from 'react';
import { useStore } from '../store';
import { SwitchRow } from '../components/ui';
import { canSetContentMode, contentMode, CONTENT_MODE_HINT, setContentMode } from '../lib/content-mode';
import { authorSnapshot } from '../lib/view-as-snapshot';
import { viewAsRole } from '../lib/view-as';

/** `disabled`: held by the caller, as Export holds it while an export copies the project, so what is copied is what the switch says. */
export function ContentModeSetting({
  hint = CONTENT_MODE_HINT,
  disabled = false,
  label = 'Content mode',
  id
}: {
  hint?: string;
  disabled?: boolean;
  label?: string;
  id?: string;
}) {
  // The project's own setting, whatever role the author views the editor as (#5206).
  const on = useStore((s) => contentMode(authorSnapshot(s.snapshot)));
  const shown = useStore((s) => canSetContentMode(s.snapshot));
  // A project open read-only, or held by the AI, can't be saved: the switch waits rather than failing. So does one the
  // author views as another role, which changes none of its settings.
  const held = useStore((s) => !!s.snapshot?.readOnly || !!s.snapshot?.aiBusy || !!viewAsRole(s));
  const [busy, setBusy] = useState(false);
  if (!shown) return null;
  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await setContentMode(next);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SwitchRow checked={on} onChange={(next) => void change(next)} label={label} hint={hint} id={id} disabled={busy || held || disabled} />
  );
}
