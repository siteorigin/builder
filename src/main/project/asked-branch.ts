/**
 * The conversation an author's request was made in (#5168), for the saves the request makes. A request is admitted
 * at the IPC boundary (ipc-handle.ts) with the conversation the editor has open then, and every save it makes while
 * it is still being answered belongs to that conversation's branch, however long the request waits first (an image
 * edited, a font downloaded, a dialog answered) and whichever conversation is open by the time it saves. Work a
 * request starts that outlives it (an AI request it set going, a timer) is not the request's: once its answer is
 * settled, its saves belong to the conversation open when they are made, as any other save's do. Nor is a save made
 * after another conversation's design was put on the site (#5170): it lands on that design, and belongs to the
 * conversation whose design it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Asked {
  /** The session the request was made to: a save to any other belongs to no request. */
  session: object;
  branch: string | null;
  /** How many designs the session had put on the site as the request was made (ProjectSession.checkouts). */
  checkouts: number;
  /** Until the request's answer is settled. */
  open: boolean;
}

const asked = new AsyncLocalStorage<Asked>();

/**
 * Run `run`, the handling of a request made to `session` while conversation `branch` was open (null: none), as that
 * request: until what it answers is settled, the saves it makes are that conversation's (askedBranch). `checkouts`: the
 * session's count of designs put on the site so far.
 */
export function asRequest<T>(session: object, branch: string | null, run: () => T, checkouts = 0): T {
  const at: Asked = { session, branch, checkouts, open: true };
  return asked.run(at, () => {
    let answer: T;
    try {
      answer = run();
    } catch (e) {
      at.open = false;
      throw e;
    }
    const close = () => {
      at.open = false;
    };
    if (answer instanceof Promise) answer.then(close, close);
    else close();
    return answer;
  });
}

/**
 * The conversation the request a save to `session` is part of was made in, while that request is still being
 * answered: null when none was open; undefined when the save is no request's (or not one made to `session`), or when
 * another conversation's design was put on the site since the request was made (`checkouts`, the session's count now).
 */
export function askedBranch(session: object, checkouts = 0): string | null | undefined {
  const at = asked.getStore();
  return at?.open && at.session === session && at.checkouts === checkouts ? at.branch : undefined;
}
