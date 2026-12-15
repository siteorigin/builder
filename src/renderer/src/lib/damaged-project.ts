import type { DamagedProject } from '@shared/api';
import { api, errorText, getState, setState, toast } from '../store';
import { endEditingHold } from './leave';

/** What an open is asked for again with: the missing entry it is for, another project agreed to for it (#6371), a link's page. */
export type OpenRetry = { replaces?: string; separately?: string; page?: string };

/** The latest request to open a project: only its reply may say why it was not opened. */
let latest = 0;

/**
 * Called as a project is asked for, over `askedIn` (the workspace open then, if any): what shows why a damaged one was
 * not opened (#2151). That workspace may close meanwhile, as it does to reopen itself. A reply that a newer request has
 * overtaken, or that arrives over another opening, is late and says nothing. `reopen` opens the project again once it
 * is restored from a saved version (#3837), as the request opens projects; without it, reopenRepaired does.
 */
export function damagedReply(
  askedIn: string | undefined,
  reopen?: (dir: string) => void,
  retry?: OpenRetry
): (damaged: DamagedProject) => void {
  const request = ++latest;
  return (damaged) => {
    const now = getState().snapshot?.workspaceKey;
    if (request !== latest || (now && now !== askedIn)) return;
    setState({ damagedProject: reopen ? { ...damaged, reopen, retry } : damaged });
  };
}

/**
 * Open a project restored from a saved version (#3837) where the request that found it damaged has no opener of its own
 * to hand (an unlock). One that still can't be opened is said as any other open says it, and the editor it was asked
 * over takes input again.
 */
export function reopenRepaired(dir: string): void {
  const sayDamaged = damagedReply(getState().snapshot?.workspaceKey, reopenRepaired);
  void api.projects.open(dir).then(
    (r) => {
      if (r.ok) return;
      endEditingHold();
      if (r.damaged) sayDamaged(r.damaged);
      else if (r.needsTrust)
        toast('The project was restored, but its setup files changed, so it needs to be trusted again. Open it again to choose.', 'info');
      else if (r.message) toast(r.message, 'error');
    },
    (e: unknown) => {
      endEditingHold();
      toast(`Could not open the project: ${errorText(e)}`, 'error');
    }
  );
}
