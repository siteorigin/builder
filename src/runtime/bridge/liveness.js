// ---------------------------------------------------------------------------
// The page's answer to the editor asking whether it is still there (#4510, lib/preview-liveness)
// ---------------------------------------------------------------------------

/**
 * A port of its own for the editor's questions, handed over with the page's `ready`: its messages pass straight between
 * the page and the editor, where a window message waits on the main process, which a save keeps busy. Each `ping` is
 * answered on this page's main thread, so a page stuck in a loop of its own script, or whose renderer has gone, answers
 * nothing. A page being left (a link loaded in full) says so, and the editor waits for the next page's own port rather
 * than counting the silence between them against it.
 */
export function livenessPort() {
  if (typeof MessageChannel !== 'function') return null;
  const channel = new MessageChannel();
  const port = channel.port1;
  port.onmessage = (e) => {
    const m = e.data;
    if (m && m.type === 'ping' && Number.isSafeInteger(m.seq)) port.postMessage({ type: 'pong', seq: m.seq });
  };
  // After the page's own listeners: one that never returns leaves the page stuck, and it is not said to be leaving.
  addEventListener('pagehide', () => port.postMessage({ type: 'leaving' }), { once: true });
  return channel.port2;
}
