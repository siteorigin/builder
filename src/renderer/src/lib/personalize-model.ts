import { useLayoutEffect, useRef } from 'react';
import { useStore } from '../store';
import { aiFeaturesOn, personalizeSetup } from './ai-features';
import { useBundledModel } from './bundled-model';
import { useOffline } from './connection';
import { useEditorModels } from './editor-models';

/**
 * The model Personalize with AI drafts with (#4996): the offline editor once it is started, or the model bundled with
 * the app. Main picks between them the same way (personalizeDevice).
 */

/**
 * Whether the model can draft now, the setup it needs when it can't, and the latest readiness heard, for a reply that
 * arrives after the render that asked. Following it reads statuses only: nothing is downloaded, started or chosen.
 */
export function usePersonalizeModel(follow: boolean) {
  const aiOn = useStore(aiFeaturesOn);
  const offline = useOffline();
  const [bundled, latestBundled] = useBundledModel(follow);
  const editor = useEditorModels(follow && aiOn);
  const active = !!editor?.active;
  const latestActive = useRef(active);
  useLayoutEffect(() => {
    latestActive.current = active;
  }, [active]);
  const ready = bundled.state === 'ready' || active;
  return {
    ready,
    /** The bundled model getting ready on its own: the brief can be opened meanwhile. */
    warming: bundled.state === 'warming',
    setup: ready ? null : personalizeSetup(editor, offline),
    readyNow: () => latestBundled.current.state === 'ready' || latestActive.current
  };
}
