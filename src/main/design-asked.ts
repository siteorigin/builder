/**
 * The design a publish or an export was asked for (#5406): how many designs had been put on the site
 * (ProjectSession.designPuts) when the author pressed it, as the editor showed it, or as the request came in when the
 * editor didn't say. Carried through all of the request's asynchronous work, so the capture it makes once a folder is
 * chosen and the project's lock is held can see that another conversation's design landed since (a switch, its Undo or
 * Redo, or Retry finishing one) and stop rather than deliver a design the author never saw named.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface DesignHost {
  designPuts: number;
}

interface Asked {
  session: object;
  puts: number;
}

const asked = new AsyncLocalStorage<Asked>();

/**
 * The count a request says the editor showed: undefined when it says none (an unattended deploy), and -1, which no
 * design matches, when what it says is no count, so the capture stops rather than going unchecked.
 */
export function designSeen(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

/**
 * Runs `work` as a request on the design the editor showed as `seen` designs had been put on `session`'s site (as it is
 * now when absent), unless it runs inside one already, which keeps its own.
 */
export function onDesignAsked<T>(session: DesignHost | null | undefined, seen: number | undefined, work: () => Promise<T>): Promise<T> {
  if (!session || asked.getStore()) return work();
  return asked.run({ session, puts: seen ?? session.designPuts }, work);
}

/** Whether the design on `session`'s site is another than the one the request running now was asked for on. */
export function designMoved(session: DesignHost): boolean {
  const at = asked.getStore();
  return !!at && at.session === session && at.puts !== session.designPuts;
}

/** What a publish or an export says when that happened. */
export const DESIGN_MOVED = 'Another design was put on the canvas after you asked, so nothing was delivered. Check it, then try again.';
