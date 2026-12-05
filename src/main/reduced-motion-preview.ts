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
  // What the author asked for last, which every change in the queue works towards.
  let wanted = false;
  // The session this started, while it lasts: a session someone else attached (none does today) is never taken over
  // or ended. Each one is its own object, so work begun for an earlier one never acts on a later one.
  let attachment: { frames: Set<Promise<void>> } | null = null;
  // Each change waits for the one before, so an on and an off in quick succession end as the last one asked.
  let queue: Promise<void> = Promise.resolve();

  const quiet = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);

  const onMessage = (_e: unknown, method: string, params: unknown) => {
    const mine = attachment;
    if (method !== 'Target.attachedToTarget' || !mine || !isAttached(params)) return;
    const { sessionId, targetInfo, waitingForDebugger } = params;
    // A frame: told before it runs anything, and followed into the frames it holds. Anything else (a worker) only goes
    // on. Every frame the session follows is told, whatever is asked meanwhile: an off ends the session, and with it
    // the override, and an on asked while an off waits in the queue finds this session still there to keep.
    const told = targetInfo.type === 'iframe' ? Promise.all([quiet(dbg.sendCommand('Emulation.setEmulatedMedia', REDUCE, sessionId)), quiet(dbg.sendCommand('Target.setAutoAttach', FOLLOW, sessionId))]) : Promise.resolve();
    // Always let it go on, told or not: a frame left waiting would never load. A session that has ended let it go itself.
    const done = told.then(() => (waitingForDebugger && attachment === mine ? quiet(dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId)) : undefined));
    mine.frames.add(done);
    void done.then(() => mine.frames.delete(done));
  };
  // The session went from under us (the window closed): nothing to undo, and a later on starts afresh.
  const onDetach = () => {
    if (attachment) release(false);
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
      const mine = { frames: new Set<Promise<void>>() };
      attachment = mine;
      dbg.on('message', onMessage);
      dbg.on('detach', onDetach);
      // The frames already there arrive at once (not waiting), and every frame made from now on, waiting. Done once
      // every frame already there has been told.
      try {
        await dbg.sendCommand('Target.setAutoAttach', FOLLOW);
        await Promise.all([...mine.frames]);
      } catch {
        if (attachment === mine) release(true);
      }
    } else if (!wanted && attachment) {
      // Ending the session drops every override it made and lets any frame still waiting on it go on.
      release(true);
    }
  };

  return {
    set(next) {
      wanted = next;
      queue = queue.then(apply).catch(() => undefined);
      return queue;
    },
    isOn: () => attachment !== null
  };
}
