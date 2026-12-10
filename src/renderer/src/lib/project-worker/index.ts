import { keptReleases, listThemes, packsGeneration } from '@catalogue/index';
import { getState, useStore } from '../../store';
import { createProjectWorkerBridge } from './bridge';
import { spawnProjectWorker } from './spawn';

export { ProjectQueryError } from './bridge';

/**
 * The editor's project worker (#4277): ask it a question about the open project (one of queries/, by the contract its
 * module exports) and it is answered away from the editor's own thread, from a copy of the project's state that keeps up
 * with the editor's. See bridge.ts for when it starts and ends, and protocol.ts for what a question and its answer
 * carry.
 */
export const projectWorker = createProjectWorkerBridge({
  project: () => {
    const s = getState();
    return s.screen === 'editor' && s.snapshot?.workspaceKey ? s.snapshot : null;
  },
  subscribe: (listener) => useStore.subscribe(listener),
  packs: () => ({ generation: packsGeneration(), list: listThemes, kept: () => keptReleases() }),
  spawn: spawnProjectWorker
});
