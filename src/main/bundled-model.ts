import type { AgentModelAdapter } from '@agent/types';
import type { LocalStudent } from '@shared/ai-students';
import type { BundledModelState, BundledModelStatus } from '@shared/personalize';

/**
 * The model bundled with the app (#128), as the rest of the app sees it: unavailable until a runtime is attached, then
 * whatever that runtime says. Builder's loader supplies the generation callback directly. A server set up as the `local` provider, on this computer or
 * not, never stands in for it. Features that must run on this computer alone (Personalize with AI, #4996) ask here.
 */
export interface BundledModelRuntime {
  /** Its state now. */
  state(): BundledModelState;
  /** The model it runs, when it knows. */
  model(): string | undefined;
  readonly target?: LocalStudent | null;
  windowTokens?(): number | undefined;
  /** The adapter for its model while it is ready, else null. */
  open(): { adapter: AgentModelAdapter; model: string } | null;
  /** Told of every change of its state; returns the way to stop. */
  onChange(cb: () => void): () => void;
}

export interface BundledModel {
  status(): BundledModelStatus;
  /**
   * The adapter while the model is ready, with the generation it belongs to: a request whose generation is no longer
   * the current one was answered by a model that has since stopped, restarted or been replaced.
   */
  open(): { adapter: AgentModelAdapter; model: string; generation: number } | null;
  /** Counts every change of the model: its state, or the runtime behind it. */
  generation(): number;
  /** Told of each change of status; returns the way to stop. */
  subscribe(cb: (status: BundledModelStatus) => void): () => void;
  /** The runtime that runs the model from now on, or null for none. */
  attach(runtime: BundledModelRuntime | null): void;
}

const UNAVAILABLE: BundledModelStatus = { state: 'unavailable' };

export function createBundledModel(): BundledModel {
  let runtime: BundledModelRuntime | null = null;
  let detach: (() => void) | null = null;
  let gen = 0;
  const listeners = new Set<(s: BundledModelStatus) => void>();

  const status = (): BundledModelStatus => {
    if (!runtime) return UNAVAILABLE;
    const state = runtime.state();
    const model = runtime.model();
    const windowTokens = state === 'ready' ? runtime.windowTokens?.() : undefined;
    const target = state === 'ready' ? runtime.target : null;
    return { state, ...(model ? { model } : {}), ...(target ? { target } : {}), ...(windowTokens ? { windowTokens } : {}) };
  };
  const changed = () => {
    gen++;
    const now = status();
    for (const cb of [...listeners]) cb(now);
  };

  return {
    status,
    generation: () => gen,
    open() {
      if (!runtime || runtime.state() !== 'ready') return null;
      const opened = runtime.open();
      return opened ? { ...opened, generation: gen } : null;
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    attach(next) {
      if (next === runtime) return;
      detach?.();
      detach = null;
      runtime = next;
      if (next) detach = next.onChange(changed);
      changed();
    }
  };
}
