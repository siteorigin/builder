import { useLayoutEffect, useRef } from 'react';
import type { EditorModelStatus } from '@shared/editor-models';
import { useStore } from '../store';
import { aiFeaturesOn } from './ai-features';
import { useBundledModel } from './bundled-model';
import { useOffline } from './connection';
import { useEditorModels } from './editor-models';

/**
 * The model Personalize with AI drafts with (#4996): the offline editor once it is started, or the model bundled with
 * the app. Main picks between them the same way (personalizeDevice).
 */

/** What is left to do in Downloads before the offline editor can draft: download it, start it, or let it finish. */
export type PersonalizeSetup = 'download' | 'start' | 'progress';

/** The setup that would make the offline editor ready here, or null when none can be offered now. */
export function personalizeSetup(status: EditorModelStatus | null, offline: boolean): PersonalizeSetup | null {
  if (!status?.platform || status.unavailable || !status.models.length) return null;
  const { models } = status;
  if (models.some((m) => m.phase === 'downloading' || m.phase === 'verifying' || m.phase === 'loading')) return 'progress';
  if (models.some((m) => m.phase === 'installed' || (m.phase === 'error' && m.canReload))) return 'start';
  // What is left is downloaded, resumed, updated or repaired, each from the network.
  return status.downloads && !offline ? 'download' : null;
}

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
