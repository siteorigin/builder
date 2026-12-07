/**
 * The canvas's watch on whether its page still answers (#4510, lib/preview-liveness), over the port each page hands
 * the editor with its `ready` (src/runtime/bridge/liveness.js). It asks only while the page is `active` (ready, on a
 * running preview) and the editor is in view, and at once when the window comes back to the front.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LIVENESS_INTERVAL, createLivenessSupervisor, type LivenessSupervisor } from '../../lib/preview-liveness';

/** How long the watch holds off after the canvas declined to act on a page that stopped answering (see `veto`). */
const VETO_PAUSE = LIVENESS_INTERVAL * 6;

/**
 * What the canvas is told when the page stops answering. `current` says whether the page it is about is still the one
 * shown (no other page has said it is ready since, and the canvas is still there), for a step taken after a wait;
 * `veto` says the canvas did not load it again (another page came meanwhile, Revert loads one of its own, or the
 * developer tools are open, where a page paused at a breakpoint answers nothing either): a load counted no longer
 * counts, and the watch on a page still shown starts again a while later.
 */
export type LivenessStep = (current: () => boolean, veto: () => void) => void;

export interface PreviewLiveness {
  /** The port the page that just said it was ready handed over (none from a page without one). */
  adopt: (port: MessagePort | null) => void;
}

export function usePreviewLiveness(active: boolean, reload: LivenessStep, giveUp: LivenessStep): PreviewLiveness {
  const port = useRef<MessagePort | null>(null);
  /** Counts the ports adopted: a step about one page is not taken once another has said it is ready. */
  const generation = useRef(0);
  const mounted = useRef(true);
  const activeNow = useRef(active);
  activeNow.current = active;
  const actions = useRef({ reload, giveUp });
  actions.current = { reload, giveUp };
  const resume = useRef<ReturnType<typeof setTimeout> | null>(null);
  const supervisor = useRef<LivenessSupervisor | null>(null);
  const visible = () => document.visibilityState === 'visible';
  const stopResume = () => {
    if (resume.current) clearTimeout(resume.current);
    resume.current = null;
  };
  /** The step's view of the page it is about, and its way of declining. */
  const stepFor = (refund: boolean) => {
    const gen = generation.current;
    const current = () => mounted.current && generation.current === gen;
    const veto = () => {
      // A load counted but never made no longer counts, whichever page is shown now.
      if (refund) supervisor.current!.refund();
      if (!current()) return;
      stopResume();
      resume.current = setTimeout(() => {
        resume.current = null;
        if (current() && activeNow.current && port.current && visible()) supervisor.current!.start();
      }, VETO_PAUSE);
    };
    return [current, veto] as const;
  };
  // One for the canvas's life, so its cap on loads counts across every page and frame it shows.
  supervisor.current ??= createLivenessSupervisor({
    ping: (seq) => {
      if (!port.current) return false;
      port.current.postMessage({ type: 'ping', seq });
      return true;
    },
    reload: () => actions.current.reload(...stepFor(true)),
    giveUp: () => actions.current.giveUp(...stepFor(false))
  });
  /** Changes with each port adopted, so the watch starts again on the new page. */
  const [adopted, setAdopted] = useState(0);
  const adopt = useCallback((next: MessagePort | null) => {
    if (next === port.current) return;
    generation.current++;
    stopResume();
    port.current?.close();
    port.current = next;
    supervisor.current!.stop();
    if (next)
      next.onmessage = (e: MessageEvent) => {
        const m = e.data as { type?: unknown; seq?: unknown } | null;
        if (port.current !== next || !m) return;
        if (m.type === 'pong' && typeof m.seq === 'number') supervisor.current!.answered(m.seq);
        // The page is being left for another: its silence until the next one is ready is no failure of its own, and
        // nothing is asked of it again (not when the window comes back to the front either).
        else if (m.type === 'leaving') {
          port.current = null;
          next.close();
          supervisor.current!.stop();
        }
      };
    setAdopted((n) => n + 1);
  }, []);
  useEffect(() => {
    const sup = supervisor.current!;
    const sync = () => (active && port.current && visible() ? sup.start() : sup.stop());
    sync();
    const onVisibility = () => {
      sync();
      sup.check();
    };
    const onFocus = () => sup.check();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      sup.stop();
    };
  }, [active, adopted]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopResume();
      port.current?.close();
      port.current = null;
    };
  }, []);
  return { adopt };
}
