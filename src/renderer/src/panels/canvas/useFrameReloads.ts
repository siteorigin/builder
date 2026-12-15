import { useEffect, useRef } from 'react';
import { getState, useStore } from '../../store';
import { reloadingFrame } from '../../lib/scroll-memory';
import { isRemoteShell, loadedRevision } from '../../lib/remote-session';
import { inlineEdit } from './inline-edit-state';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';

/** Loads the page again when what the preview serves changes under it. */
export function useFrameReloads(canvas: { site: CanvasSite; frame: FrameSession }) {
  const { workspaceKey } = canvas.site;
  const { session, reloadFrame, frameRef, scrollMemory, post } = canvas.frame;

  /**
   * The host's preview changed, in a live session this app is a guest in (#766): no hot update reaches the page
   * through the relay, so the page is loaded again in a frame of its own (a new session), and the revision that frame
   * shows is the one the host had said its preview serves as it started loading. A report from an earlier frame is
   * another session's, so no page loaded before a change can pass for one after it. An inline edit open on the page is
   * left to finish first: the reload follows it.
   */
  const remoteReloadSeq = useStore((s) => (isRemoteShell(s) ? s.remoteReload.seq : 0));
  const remoteReloadOwed = useRef(false);
  const mounted = useRef(true);
  /**
   * The revision each frame's page shows, read as the frame is made: in the render that gives it its address, before
   * the page can start loading, so nothing published after that is taken for what it shows.
   */
  const frameRevision = useRef<{ session: string; revision: number } | null>(null);
  if (frameRevision.current?.session !== session) frameRevision.current = { session, revision: loadedRevision(getState()) };
  const reloadRemoteFrame = () => {
    if (!mounted.current) return;
    if (inlineEdit.active) return void (remoteReloadOwed.current = true);
    remoteReloadOwed.current = false;
    reloadFrame();
  };
  // The shop shown another way (#6474, lib/shop-view.ts): the preview serves it so now, and the page is loaded again to
  // show it. In Preview the page reloads itself, at the visitor's own address with its Back and Forward as they were.
  const shopView = useStore((s) => s.snapshot?.shopView ?? 'samples');
  const seenShopView = useRef({ key: workspaceKey, view: shopView });
  useEffect(() => {
    const seen = seenShopView.current;
    seenShopView.current = { key: workspaceKey, view: shopView };
    if (seen.key !== workspaceKey || seen.view === shopView) return;
    const s = getState();
    if (s.mode === 'preview' && frameRef.current && s.frameReady && s.runtime.state === 'ready') {
      reloadingFrame(scrollMemory.current, session);
      post('reload');
      return;
    }
    reloadFrame();
  }, [shopView, workspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first frame already loads the current preview, including any reload sent before this view opened.
  const seenReload = useRef(remoteReloadSeq);
  useEffect(() => {
    if (seenReload.current === remoteReloadSeq) return;
    seenReload.current = remoteReloadSeq;
    if (remoteReloadSeq) reloadRemoteFrame();
  }, [remoteReloadSeq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return { remoteReloadOwed, frameRevision, reloadRemoteFrame };
}

export type FrameReloads = ReturnType<typeof useFrameReloads>;
