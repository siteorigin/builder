import { useEffect, useState } from 'react';
import type { EditorModelStatus } from '@shared/editor-models';
import { api, useStore } from '../store';
import { aiFeaturesOn, aiUnconnected, editorSetupIssue } from './ai-features';
import { shellRole } from './remote-session';

/** Follow only when a surface needs the editor models. A delayed status read
 * must not replace newer progress, including a switch to a different size. */
export function useEditorModels(follow: boolean) {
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
    void Promise.resolve(api.app.editorModels()).then(show, () => {});
    return () => {
      stopped = true;
      off?.();
    };
  }, [follow]);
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
