import type { DamagedProject } from '@shared/api';
import { getState, setState } from '../store';

/** The latest request to open a project: only its reply may say why it was not opened. */
let latest = 0;

/**
 * Called as a project is asked for, over `askedIn` (the workspace open then, if any): what shows why a damaged one was
 * not opened (#2151). That workspace may close meanwhile, as it does to reopen itself. A reply that a newer request has
 * overtaken, or that arrives over another opening, is late and says nothing.
 */
export function damagedReply(askedIn: string | undefined): (damaged: DamagedProject) => void {
  const request = ++latest;
  return (damaged) => {
    const now = getState().snapshot?.workspaceKey;
    if (request !== latest || (now && now !== askedIn)) return;
    setState({ damagedProject: damaged });
  };
}
