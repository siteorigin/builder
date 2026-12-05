/**
 * The canvas as a visitor who asks for reduced motion sees it (#3491): the editor window's DevTools session follows
 * each of its frames and tells every one, before it runs, that its visitor prefers reduced motion; the editor's own
 * page is never told, a frame left waiting always goes on, and turning it off ends the session, which drops every
 * override, so the computer's own setting applies again. Electron's debugger is stood in for here; the real frames are
 * driven in tests/e2e/reduced-motion.mjs.
 */
import { describe, expect, it } from 'vitest';
import { reducedMotionPreview, type MotionDebugger } from '../../src/main/reduced-motion-preview';

type Sent = { method: string; params?: object; sessionId?: string };

function fakeDebugger(opts: { failAttach?: boolean; foreign?: boolean } = {}) {
  let attached = !!opts.foreign;
  const sent: Sent[] = [];
  const listeners = { message: new Set<(...a: never[]) => void>(), detach: new Set<(...a: never[]) => void>() };
  const dbg: MotionDebugger & { sent: Sent[]; emit(method: string, params: unknown): void; lose(): void; listenerCount(): number } = {
    sent,
    isAttached: () => attached,
    attach() {
      if (opts.failAttach) throw new Error('Debugger is already attached to the target');
      attached = true;
    },
    detach() {
      attached = false;
    },
    async sendCommand(method, params, sessionId) {
      if (!attached) throw new Error('No target available');
      sent.push({ method, params, sessionId });
      return {};
    },
    on(event: 'message' | 'detach', listener: (...a: never[]) => void) {
      listeners[event].add(listener);
      return dbg;
    },
    removeListener(event, listener) {
      listeners[event].delete(listener);
      return dbg;
    },
    emit(method, params) {
      for (const l of listeners.message) (l as (e: unknown, m: string, p: unknown) => void)({}, method, params);
    },
    lose() {
      attached = false;
      for (const l of listeners.detach) (l as (e: unknown, r: string) => void)({}, 'target closed');
    },
    listenerCount: () => listeners.message.size + listeners.detach.size
  };
  return dbg;
}

const frame = (sessionId: string, waitingForDebugger: boolean, type = 'iframe') => ({ sessionId, targetInfo: { type, url: '' }, waitingForDebugger });
const settle = () => new Promise((r) => setTimeout(r, 0));
const REDUCE = { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };

describe('reduced-motion preview', () => {
  it('follows every frame and tells each one before it runs, never the editor page', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    expect(dbg.isAttached()).toBe(true);
    expect(preview.isOn()).toBe(true);
    // The window's own session only follows its frames: nothing is emulated on the editor page itself.
    expect(dbg.sent).toEqual([{ method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId: undefined }]);

    // A frame made now waits: it is told, followed into its own frames, and only then goes on.
    dbg.emit('Target.attachedToTarget', frame('canvas', true));
    await settle();
    const forCanvas = dbg.sent.filter((s) => s.sessionId === 'canvas');
    expect(forCanvas.map((s) => s.method)).toEqual(['Emulation.setEmulatedMedia', 'Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
    expect(forCanvas[0].params).toEqual(REDUCE);

    // A frame already there when it was turned on is told too, and is not waiting.
    dbg.emit('Target.attachedToTarget', frame('existing', false));
    await settle();
    expect(dbg.sent.filter((s) => s.sessionId === 'existing').map((s) => s.method)).toEqual(['Emulation.setEmulatedMedia', 'Target.setAutoAttach']);

    // A worker is not a frame: it only goes on.
    dbg.emit('Target.attachedToTarget', frame('worker', true, 'worker'));
    await settle();
    expect(dbg.sent.filter((s) => s.sessionId === 'worker').map((s) => s.method)).toEqual(['Runtime.runIfWaitingForDebugger']);
  });

  it('turned off, ends the session so the computer’s own setting applies again', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    await preview.set(false);
    expect(dbg.isAttached()).toBe(false);
    expect(preview.isOn()).toBe(false);
    expect(dbg.listenerCount()).toBe(0);
    // Never a forced no-preference: the override is dropped, not reversed.
    expect(dbg.sent.some((s) => s.method === 'Emulation.setEmulatedMedia' && JSON.stringify(s.params).includes('no-preference'))).toBe(false);
    // On again starts afresh.
    await preview.set(true);
    expect(dbg.isAttached()).toBe(true);
    expect(dbg.sent.filter((s) => s.method === 'Target.setAutoAttach' && !s.sessionId)).toHaveLength(2);
  });

  it('ends as the last change asked, however quickly they come', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    void preview.set(true);
    void preview.set(false);
    await preview.set(true);
    expect(dbg.isAttached()).toBe(true);
    void preview.set(false);
    void preview.set(true);
    await preview.set(false);
    expect(dbg.isAttached()).toBe(false);
    expect(preview.isOn()).toBe(false);
  });

  it('lets a frame that arrives as it is turned off go on, untold', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    const off = preview.set(false);
    dbg.emit('Target.attachedToTarget', frame('late', true));
    await off;
    await settle();
    // Ending the session lets a frame still waiting on it go on; nothing is sent once it has gone.
    expect(dbg.isAttached()).toBe(false);
    expect(dbg.sent.filter((s) => s.sessionId === 'late' && s.method === 'Emulation.setEmulatedMedia')).toHaveLength(0);
  });

  it('starts afresh after the window’s session goes from under it', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    dbg.lose();
    expect(preview.isOn()).toBe(false);
    expect(dbg.listenerCount()).toBe(0);
    await preview.set(true);
    expect(dbg.isAttached()).toBe(true);
    expect(preview.isOn()).toBe(true);
  });

  it('leaves a session it did not start alone, and reports itself off', async () => {
    const dbg = fakeDebugger({ foreign: true });
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    expect(preview.isOn()).toBe(false);
    expect(dbg.sent).toEqual([]);
    await preview.set(false);
    // Still attached: it was never ours to end.
    expect(dbg.isAttached()).toBe(true);
  });

  it('reports itself off when the session cannot be started', async () => {
    const preview = reducedMotionPreview(fakeDebugger({ failAttach: true }));
    await expect(preview.set(true)).resolves.toBeUndefined();
    expect(preview.isOn()).toBe(false);
  });
});
