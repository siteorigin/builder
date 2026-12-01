import { useStore, type State } from '../store';
import { runPhase } from './savestate';
import { isRemoteShell, remoteRunStatus } from './remote-session';

export type AiRunMark = { phase: NonNullable<ReturnType<typeof runPhase>>; label: string };

/**
 * What the AI's mark says while a run goes on (#2895): its phase and its words. In the remote shell, this
 * collaborator's own request to the host's AI (#769). Null while nothing runs.
 */
export function aiRunMark(s: Pick<State, 'remote' | 'snapshot' | 'remoteAi' | 'runStatus' | 'runMode'>): AiRunMark | null {
  const phase = runPhase(isRemoteShell(s) ? remoteRunStatus(s) : s.runStatus);
  if (!phase) return null;
  const label = phase === 'asking' ? 'Waiting for your answer' : phase === 'checking' ? 'Checking' : phase === 'stopping' ? 'Stopping' : s.runMode === 'ask' ? 'Reading the site' : 'Working';
  return { phase, label };
}

/** aiRunMark, followed as it changes. */
export function useAiRunMark(): AiRunMark | null {
  const phase = useStore((s) => aiRunMark(s)?.phase ?? null);
  const label = useStore((s) => aiRunMark(s)?.label ?? null);
  return phase && label ? { phase, label } : null;
}
