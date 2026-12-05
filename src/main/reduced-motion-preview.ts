/**
 * The canvas as a visitor who asks for reduced motion sees it (#3491). The editor's frames show the site from its
 * preview's own origin, so each runs as a frame of its own (out of process), and an override of the editor's page
 * reaches only the editor. So while the author has it on, the editor window's DevTools session follows every such frame
 * (Target.setAutoAttach, again inside each one for the frames it holds) and tells each that its visitor prefers reduced
 * motion before any of its scripts run (waitForDebuggerOnStart): the site's CSS media queries and `matchMedia` checks,
 * in its own code and its components', all answer as for that visitor. Turned off, the session goes, and with it every
 * override, so the computer's own setting applies again. Nothing of it is in the project or in what is exported.
 */

/** What of Electron's `webContents.debugger` this uses, so a test can stand in for it. */
export interface MotionDebugger {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  detach(): void;
  sendCommand(method: string, params?: object, sessionId?: string): Promise<unknown>;
  on(event: 'message', listener: (event: unknown, method: string, params: unknown, sessionId?: string) => void): unknown;
  on(event: 'detach', listener: (event: unknown, reason: string) => void): unknown;
  removeListener(event: 'message' | 'detach', listener: (...args: never[]) => void): unknown;
}

const REDUCE = { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };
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
  /** Show the window's frames as for a visitor who asks for reduced motion, or as this computer's setting says again. */
  set(on: boolean): Promise<void>;
  isOn(): boolean;
}

export function reducedMotionPreview(dbg: MotionDebugger): ReducedMotionPreview {
  let on = false;
  // Ours: a session someone else attached (none does today) is never taken over or ended.
  let ours = false;
  // Each change waits for the one before, so an on and an off in quick succession end as the last one asked.
  let queue: Promise<void> = Promise.resolve();

  const quiet = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);

  const onMessage = (_e: unknown, method: string, params: unknown) => {
    if (method !== 'Target.attachedToTarget' || !isAttached(params)) return;
    const { sessionId, targetInfo, waitingForDebugger } = params;
    // A frame: told before it runs anything, and followed into the frames it holds. Anything else (a worker) only goes on.
    const told = targetInfo.type === 'iframe' && on ? Promise.all([quiet(dbg.sendCommand('Emulation.setEmulatedMedia', REDUCE, sessionId)), quiet(dbg.sendCommand('Target.setAutoAttach', FOLLOW, sessionId))]) : Promise.resolve();
    // Always let it go on, told or not: a frame left waiting would never load.
    void told.then(() => (waitingForDebugger && dbg.isAttached() ? quiet(dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId)) : undefined));
  };
  // The session went from under us (the window closed): nothing to undo, and a later on starts afresh.
  const onDetach = () => {
    if (!ours) return;
    release(false);
  };

  const release = (detach: boolean) => {
    ours = false;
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

  const apply = async (want: boolean) => {
    if (want && !ours) {
      if (dbg.isAttached()) return; // Someone else's session: left alone, and the canvas shows the computer's setting.
      try {
        dbg.attach('1.3');
      } catch {
        on = false;
        return;
      }
      ours = true;
      dbg.on('message', onMessage);
      dbg.on('detach', onDetach);
      // The frames already there arrive at once (not waiting), and every frame made from now on, waiting.
      try {
        await dbg.sendCommand('Target.setAutoAttach', FOLLOW);
      } catch {
        on = false;
        release(true);
      }
    } else if (!want && ours) {
      // Ending the session drops every override it made and lets any frame still waiting on it go on.
      release(true);
    }
  };

  return {
    set(next) {
      on = next;
      queue = queue.then(() => apply(on)).catch(() => undefined);
      return queue;
    },
    isOn: () => on && ours
  };
}
