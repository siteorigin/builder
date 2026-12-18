import { useEffect, useState } from 'react';
import type { EditorModelStatus } from '@shared/editor-models';
import { api, useStore } from '../store';
import { aiFeaturesOn, aiUnconnected, editorSetupIssue } from './ai-features';
import { shellRole } from './remote-session';

/** Follow only when a surface needs the editor models. A delayed status read
 * must not replace newer progress, including a switch to a different size. */
export function useEditorModels(follow: boolean, refreshMemory = false) {
  const [state, setState] = useState<EditorModelStatus | null>(null);
  useEffect(() => {
    if (!follow || !api.app?.editorModels) {
      setState(null);
      return;
    }
    let stopped = false;
    const show = (next: EditorModelStatus) => {
      if (!stopped && Array.isArray(next?.models)) setState((old) => (old && old.sequence > next.sequence ? old : next));
    };
    const off = api.on('app:editorModels', show);
    const read = () => void Promise.resolve(api.app.editorModels()).then(show, () => {});
    read();
    // The recommendation can change while Settings is open. Other surfaces
    // only need installation and activation events.
    const refresh = () => {
      if (!document.hidden) read();
    };
    const timer = refreshMemory ? window.setInterval(refresh, 15_000) : undefined;
    if (refreshMemory) window.addEventListener('focus', refresh);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      off?.();
    };
  }, [follow, refreshMemory]);
  return follow ? state : null;
}

/** A guest uses the host's assistant. Never inspect the guest's installations
 * to give setup advice about the host. */
export function useEditorSetupIssue() {
  const own = useStore((s) => aiFeaturesOn(s) && shellRole(s) === null);
  const fixed = useStore((s) => (s.settings?.ai?.routing === 'fixed' ? (s.settings.ai.editorModel ?? null) : null));
  const unconnected = useStore((s) => aiUnconnected(s.providers, s.settings?.ai?.provider));
  const status = useEditorModels(own && (!!fixed || unconnected));
  return own ? editorSetupIssue(unconnected, fixed, status?.active) : null;
}
