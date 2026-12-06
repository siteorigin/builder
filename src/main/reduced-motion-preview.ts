/**
 * The canvas as a visitor who asks for reduced motion sees it (#3491). The editor's frames show the site from its
 * preview's own origin, so each runs as a frame of its own (out of process), and an override of the editor's page
 * reaches only the editor. So while the author has it on, the editor window's DevTools session follows every such frame
 * (Target.setAutoAttach, again inside each one for the frames it holds) and tells each that its visitor prefers reduced
 * motion before any of its scripts run (waitForDebuggerOnStart): the site's CSS media queries and `matchMedia` checks,
 * in its own code and its components', all answer as for that visitor. Turned off, the session goes, and with it every
 * override, so the computer's own setting applies again. Nothing of it is in the project or in what is exported.
 */

type MessageListener = (event: unknown, method: string, params: unknown, sessionId?: string) => void;
type DetachListener = (event: unknown, reason: string) => void;

/** What of Electron's `webContents.debugger` this uses, so a test can stand in for it. */
export interface MotionDebugger {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  detach(): void;
  sendCommand(method: string, params?: object, sessionId?: string): Promise<unknown>;
  on(event: 'message', listener: MessageListener): unknown;
  on(event: 'detach', listener: DetachListener): unknown;
  removeListener(event: 'message', listener: MessageListener): unknown;
  removeListener(event: 'detach', listener: DetachListener): unknown;
}

const REDUCE = { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };
/**
 * How long a frame is held for its answers before it goes on regardless, and a start waits for its session to follow
 * the frames: a page that has hung never holds itself, the other frames or the next start.
 */
export const ANSWER_MS = 2000;

/** Whether `p` settled well within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const end = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    p.then(
      () => end(true),
      () => end(false)
    );
  });
const FOLLOW = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

interface Attached {
  sessionId: string;
  targetInfo: { type: string };
  waitingForDebugger: boolean;
}

const isAttached = (p: unknown): p is Attached => {
  const a = p as Partial<Attached> | null;
  return !!a && typeof a.sessionId === 'string' && !!a.targetInfo && typeof a.targetInfo.type === 'string';
};

export interface ReducedMotionPreview {
  /**
   * Show the window's frames as for a visitor who asks for reduced motion, or as this computer's setting says again.
   * Answers whether the window's session follows its frames now (each is told as it is followed): false after an on
   * that could not start.
   */
  set(on: boolean): Promise<boolean>;
  /**
   * Tell every frame again, while it is on: DevTools, closing, drops every page's media override, ours included, and
   * its own Rendering tab owns them while it is open. A session that cannot start again is lost (`onLost`).
   */
  refresh(): Promise<boolean>;
  isOn(): boolean;
}

/**
 * `onLost`: called when a session the author still wants ends without being asked to (its window's debugger went from
 * under it, or a refresh could not start again), so whoever shows it as on can say it is not.
 */
export function reducedMotionPreview(dbg: MotionDebugger, { onLost }: { onLost?: () => void } = {}): ReducedMotionPreview {
  // What the author asked for last, which every start in the queue checks before it begins.
  let wanted = false;
  // The session this started, while it lasts: a session someone else attached (none does today) is never taken over
  // or ended. Each one is its own object, so work begun for an earlier one never acts on a later one.
  let attachment: object | null = null;
  // Each start waits for the one before. An off never waits: it ends the session at once, so nothing (a project
  // closing, the next one's first frame) is ever held behind a slow start.
  let queue: Promise<void> = Promise.resolve();

  const quiet = (p: Promise<unknown>) =>
    p.then(
      () => undefined,
      () => undefined
    );

  const onMessage = (_e: unknown, method: string, params: unknown) => {
    const mine = attachment;
    if (method !== 'Target.attachedToTarget' || !mine || !isAttached(params)) return;
    const { sessionId, targetInfo, waitingForDebugger } = params;
    // A frame: told before it runs anything, and followed into the frames it holds. Anything else (a worker) only goes
    // on. Every frame the session follows is told: while it lasts, the author wants it on (an off ends it at once).
    const told =
      targetInfo.type === 'iframe'
        ? within(
            Promise.all([
              quiet(dbg.sendCommand('Emulation.setEmulatedMedia', REDUCE, sessionId)),
              quiet(dbg.sendCommand('Target.setAutoAttach', FOLLOW, sessionId))
            ]),
            ANSWER_MS
          )
        : Promise.resolve();
    // Always let it go on, told or not, answered or not: a frame left waiting would never load. A session that has
    // ended let it go itself. Nothing waits on this: each frame is its own.
    void told.then(() =>
      waitingForDebugger && attachment === mine ? quiet(dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId)) : undefined
    );
  };
  const lost = () => {
    if (!wanted) return;
    wanted = false;
    onLost?.();
  };
  // The session went from under us (the window's page went): nothing to undo, and a later on starts afresh.
  const onDetach = () => {
    if (!attachment) return;
    release(false);
    lost();
  };

  const release = (detach: boolean) => {
    attachment = null;
    dbg.removeListener('message', onMessage);
    dbg.removeListener('detach', onDetach);
    if (detach && dbg.isAttached()) {
      try {
        dbg.detach();
      } catch {
        // Already gone with its window.
      }
    }
  };

  const apply = async () => {
    if (wanted && !attachment) {
      if (dbg.isAttached()) return; // Someone else's session: left alone, and the canvas shows the computer's setting.
      try {
        dbg.attach('1.3');
      } catch {
        return;
      }
      const mine = {};
      attachment = mine;
      dbg.on('message', onMessage);
      dbg.on('detach', onDetach);
      // The frames already there arrive at once (not waiting), and every frame made from now on, waiting.
      if (!(await within(dbg.sendCommand('Target.setAutoAttach', FOLLOW), ANSWER_MS)) && attachment === mine) release(true);
    }
  };

  const set = (next: boolean): Promise<boolean> => {
    wanted = next;
    if (!next) {
      // Ending the session drops every override it made and lets any frame still waiting on it go on. A start still
      // under way finds its session gone and leaves it so.
      if (attachment) release(true);
      return Promise.resolve(false);
    }
    queue = queue.then(apply).catch(() => undefined);
    return settled();
  };
  // What the frames show once every start asked for has been tried: an earlier one that failed never answers for a
  // later one that may not.
  const settled = (): Promise<boolean> => {
    const at = queue;
    return at.then(() => (queue === at ? attachment !== null : settled()));
  };

  return {
    set,
    async refresh() {
      if (!wanted) return false;
      if (attachment) release(true);
      const shown = await set(true);
      if (!shown) lost();
      return shown;
    },
    isOn: () => attachment !== null
  };
}
