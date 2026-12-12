import { useEffect, useRef, useState } from 'react';
import { isLocalStudent } from '@shared/ai-students';
import type { BundledModelState, BundledModelStatus } from '@shared/personalize';
import { api } from '../store';

const MODEL_STATES: readonly string[] = ['unavailable', 'warming', 'ready'] satisfies BundledModelState[];

/** A status as main sends it, else none: a bridge with no answer (a test's stand-in for main) is no model. */
export function readBundledStatus(s: unknown): BundledModelStatus {
  if (!s || typeof s !== 'object') return { state: 'unavailable' };
  const { state, model, target, windowTokens } = s as Partial<Record<keyof BundledModelStatus, unknown>>;
  if (typeof state !== 'string' || !MODEL_STATES.includes(state)) return { state: 'unavailable' };
  if (model !== undefined && typeof model !== 'string') return { state: 'unavailable' };
  const allocated = state === 'ready' && typeof windowTokens === 'number' && Number.isSafeInteger(windowTokens) && windowTokens > 0;
  return {
    state: state as BundledModelState,
    ...(model ? { model } : {}),
    ...(allocated && isLocalStudent(target) ? { target } : {}),
    ...(allocated ? { windowTokens } : {})
  };
}

/**
 * The model bundled with the app (#128): its status, followed while `follow` holds (the editor shows this computer's own
 * project, or Welcome offers its design finder), and the latest one heard, which a reply that arrives before the next
 * render reads.
 */
export function useBundledModel(follow: boolean): [BundledModelStatus, { readonly current: BundledModelStatus }] {
  const [status, setStatus] = useState<BundledModelStatus>({ state: 'unavailable' });
  const latest = useRef(status);
  useEffect(() => {
    if (!follow) return;
    let live = true;
    // Heard first, then asked: an answer to the question that comes after a change already heard is older, and dropped.
    let heard = false;
    const take = (s: unknown) => {
      if (!live) return;
      latest.current = readBundledStatus(s);
      setStatus(latest.current);
    };
    const off = api.on('ai:bundledModel', (s) => {
      heard = true;
      take(s);
    });
    void Promise.resolve(api.ai.bundledModel()).then(
      (s) => {
        if (!heard) take(s);
      },
      () => undefined
    );
    return () => {
      live = false;
      off();
    };
  }, [follow]);
  return [status, latest];
}
