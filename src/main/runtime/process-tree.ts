import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { join } from 'node:path';
import type { LineTail } from './line-tail';

/** How a child process is started: node's own `spawn`, or a stand-in in tests. */
export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** On Windows a failed spawn can also report ENOTCONN on either pipe, even after the child reported
 * the real failure. Keep those errors with the output instead of letting them escape the run. */
export function recordPipeErrors(child: ChildProcess, tail: LineTail) {
  const record = (e: Error) => tail.write(`\n${e.message}\n`);
  child.stdout?.on('error', record);
  child.stderr?.on('error', record);
}

/** End a run's whole tree of processes: its group on macOS and Linux, its tree through taskkill on Windows. */
export function endTree(child: ChildProcess, platform: NodeJS.Platform, signal: NodeJS.Signals, spawn: SpawnFn) {
  const pid = child.pid;
  // No pid: it never started, or it stands in for a process in a test. Asked directly, then.
  if (pid === undefined) return killOne(child, signal);
  if (platform === 'win32') {
    try {
      const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
      // taskkill that could not end the tree ends the process itself at least.
      killer.on('error', () => killOne(child));
      killer.on('exit', (code) => code !== 0 && killOne(child));
    } catch {
      killOne(child);
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone already, or the process never led one: the process itself, then.
    killOne(child, signal);
  }
}

/** The process itself signalled, never throwing: one already gone has nothing to end. */
function killOne(child: ChildProcess, signal?: NodeJS.Signals) {
  try {
    child.kill(signal);
  } catch {
    /* gone */
  }
}
