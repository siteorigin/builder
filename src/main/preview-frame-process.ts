/**
 * Ends the renderer process of a canvas preview frame that stopped answering (#4510, renderer lib/preview-liveness).
 * A page stuck in a loop of its own script keeps its process busy for good, and Chromium hands a new frame of the same
 * site that same process: loaded again, the page would never arrive. Ended, its frame shows as crashed and the one
 * loaded in its place starts a process of its own. Only a frame of the editor's window, named as the canvas named it, on
 * a web address, and never one sharing the editor's own process.
 */

/** What is read of a frame (Electron's WebFrameMain). */
export interface ProcessFrame {
  name: string;
  url: string;
  osProcessId: number;
}

/** The process to end for the editor's frame named `name`, or null when there is none it may end. */
export function stuckFrameProcess(main: ProcessFrame & { framesInSubtree: ProcessFrame[] }, name: string): number | null {
  if (!name) return null;
  try {
    const frame = main.framesInSubtree.find((f) => f !== main && f.name === name);
    if (!frame || !/^https?:\/\//.test(frame.url)) return null;
    const pid = frame.osProcessId;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === main.osProcessId || pid === process.pid) return null;
    return pid;
  } catch {
    // A frame already gone.
    return null;
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Ends the process of the frame named `name` and waits, up to a second, for it to be gone, so a frame loaded right
 * after is never handed the process on its way out (best effort: one still there after that is not waited for).
 */
export async function endStuckFrame(
  main: ProcessFrame & { framesInSubtree: ProcessFrame[] },
  name: string,
  kill: (pid: number) => void = (pid) => process.kill(pid),
  isAlive: (pid: number) => boolean = alive
): Promise<'ended' | 'none'> {
  const pid = stuckFrameProcess(main, name);
  if (pid === null) return 'none';
  try {
    kill(pid);
  } catch {
    return 'none';
  }
  for (let waited = 0; waited < 1000 && isAlive(pid); waited += 50) await new Promise((r) => setTimeout(r, 50));
  return 'ended';
}
