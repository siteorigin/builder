/**
 * The editor's one run of alt text written with AI for many library images (#4266, lib/alt-run.ts), bound to the
 * project open now: it reads the library as the editor has it, sends through the app's describer, and ends when the
 * project closes or another opens.
 */
import { useStore as useVanilla } from 'zustand';
import { newId } from '@shared/ids';
import { api, getState, useStore } from '../store';
import { createAltRunner, type AltRun } from './alt-run';

export const altRun = createAltRunner({
  describe: (request) => api.ai.describeImage(request),
  cancel: (requestId) => api.ai.cancelDescribeImage(requestId),
  now: () => {
    const snap = getState().snapshot;
    return { opening: snap?.workspaceKey ?? null, assets: snap?.state.assets.assets ?? {} };
  },
  newId: () => newId('alt')
});

useStore.subscribe((s) => altRun.follow(s.snapshot?.workspaceKey ?? null));

/** The run of the project open now, as a hook; null when there is none. */
export function useAltRun<T>(pick: (run: AltRun | null) => T): T {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  return useVanilla(altRun.store, (s) => pick(s.run && s.run.opening === opening ? s.run : null));
}
