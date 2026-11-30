import type { DamagedProject } from '@shared/api';
import { getState, setState } from '../store';

/**
 * Show why a damaged project was not opened (#2151), for an open asked for over `askedIn` (the workspace open then, if
 * any). That workspace may have closed meanwhile, as it does to reopen itself; once another has opened, the reply is
 * late and says nothing over it.
 */
export function showDamagedProject(damaged: DamagedProject, askedIn: string | undefined): void {
  const now = getState().snapshot?.workspaceKey;
  if (now && now !== askedIn) return;
  setState({ damagedProject: damaged });
}
