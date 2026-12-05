/**
 * The canvas as a visitor who asks for reduced motion sees it (#3491): the editor window's DevTools session follows
 * each of its frames and tells every one, before it runs, that its visitor prefers reduced motion; the editor's own
 * page is never told, a frame left waiting always goes on, and turning it off ends the session, which drops every
 * override, so the computer's own setting applies again. Electron's debugger is stood in for here; the real frames are
 * driven in tests/e2e/reduced-motion.mjs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MS, reducedMotionPreview, type MotionDebugger } from '../../src/main/reduced-motion-preview';

type Sent = { method: string; params?: object; sessionId?: string };

type Gate = { method: string; sessionId?: string; wait: Promise<void>; fail?: boolean };

/** A promise and what settles it, for holding a command's answer back. */
function deferred() {
  let resolve!: () => void;
  const wait = new Promise<void>((r) => (resolve = r));
  return { wait, resolve };
}

function fakeDebugger(opts: { failAttach?: boolean; foreign?: boolean } = {}) {
  let attached = !!opts.foreign;
  const sent: Sent[] = [];
  /** Answers held back, each for the next command it matches (its session's, or the window's without one). */
  const gates: Gate[] = [];
  /** Called as each command is sent, before it is answered. */
  let onSend: ((s: Sent) => void) | null = null;
  const listeners = { message: new Set<(...a: never[]) => void>(), detach: new Set<(...a: never[]) => void>() };
  const dbg: MotionDebugger & { sent: Sent[]; gates: Gate[]; onSend(fn: (s: Sent) => void): void; emit(method: string, params: unknown): void; lose(): void; listenerCount(): number } = {
    sent,
    gates,
    onSend: (fn) => void (onSend = fn),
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
      const s = { method, params, sessionId };
      sent.push(s);
      onSend?.(s);
      const at = gates.findIndex((g) => g.method === method && g.sessionId === sessionId);
      if (at >= 0) {
        const [gate] = gates.splice(at, 1);
        await gate.wait;
        if (gate.fail) throw new Error('Target closed');
      }
      return {};
    },
    on(event: 'message' | 'detach', listener: (...a: never[]) => void) {
      listeners[event].add(listener);
      return dbg;
    },
    removeListener(event: 'message' | 'detach', listener: (...a: never[]) => void) {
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
    await expect(preview.set(true)).resolves.toBe(true);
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
    // Its own frames are held for the same telling before they run.
    expect(forCanvas[1].params).toEqual({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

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

  it('lets a frame that arrives as it is turned off go with the session', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    const off = preview.set(false);
    dbg.emit('Target.attachedToTarget', frame('late', true));
    await off;
    await settle();
    // Ending the session drops what it told the frame and lets the frame go on; nothing is sent once it has gone.
    expect(dbg.isAttached()).toBe(false);
    expect(dbg.sent.filter((s) => s.sessionId === 'late' && s.method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(0);
  });

  it('answers once every frame already there has been told', async () => {
    const dbg = fakeDebugger();
    const held = deferred();
    dbg.gates.push({ method: 'Emulation.setEmulatedMedia', sessionId: 'canvas', wait: held.wait });
    // The canvas, already there, arrives as the window's session starts following frames.
    dbg.onSend((s) => {
      if (s.method === 'Target.setAutoAttach' && !s.sessionId) dbg.emit('Target.attachedToTarget', frame('canvas', false));
    });
    const preview = reducedMotionPreview(dbg);
    let answered = false;
    const on = preview.set(true).then(() => (answered = true));
    await settle();
    expect(answered).toBe(false);
    held.resolve();
    await on;
    expect(answered).toBe(true);
  });

  it('ends at once when turned off behind a slow start, and starts afresh for the on after it', async () => {
    const dbg = fakeDebugger();
    const held = deferred();
    dbg.gates.push({ method: 'Target.setAutoAttach', wait: held.wait });
    const preview = reducedMotionPreview(dbg);
    const first = preview.set(true);
    await settle();
    // Off is never held behind the start: the session goes now, so the next project's first frame meets none.
    await preview.set(false);
    expect(dbg.isAttached()).toBe(false);
    expect(preview.isOn()).toBe(false);
    dbg.emit('Target.attachedToTarget', frame('between', true));
    const last = preview.set(true);
    held.resolve();
    await first;
    await last;
    await settle();
    expect(preview.isOn()).toBe(true);
    // A frame of the ended session is never told by it: ending it let the frame go.
    expect(dbg.sent.filter((s) => s.sessionId === 'between')).toEqual([]);
    expect(dbg.sent.filter((s) => s.method === 'Target.setAutoAttach' && !s.sessionId)).toHaveLength(2);
  });

  it('a start that finishes after an off leaves the session ended', async () => {
    const dbg = fakeDebugger();
    const held = deferred();
    dbg.gates.push({ method: 'Target.setAutoAttach', wait: held.wait });
    const preview = reducedMotionPreview(dbg);
    const first = preview.set(true);
    await settle();
    await preview.set(false);
    held.resolve();
    await first;
    expect(dbg.isAttached()).toBe(false);
    expect(preview.isOn()).toBe(false);
  });

  it('refresh tells every frame again while on, and does nothing while off', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.refresh();
    expect(dbg.isAttached()).toBe(false);
    await preview.set(true);
    const listeners = dbg.listenerCount();
    // The frames already there arrive again as the new session follows them.
    dbg.onSend((s) => {
      if (s.method === 'Target.setAutoAttach' && !s.sessionId) dbg.emit('Target.attachedToTarget', frame('canvas', false));
    });
    await preview.refresh();
    expect(preview.isOn()).toBe(true);
    expect(dbg.listenerCount()).toBe(listeners);
    expect(dbg.sent.filter((s) => s.sessionId === 'canvas' && s.method === 'Emulation.setEmulatedMedia')).toHaveLength(1);
  });

  it('keeps an on asked while a start that fails is still under way', async () => {
    const dbg = fakeDebugger();
    const held = deferred();
    dbg.gates.push({ method: 'Target.setAutoAttach', wait: held.wait, fail: true });
    const preview = reducedMotionPreview(dbg);
    const first = preview.set(true);
    await settle();
    const again = preview.set(true);
    held.resolve();
    await first;
    await again;
    // The first start failed and let its session go; the second one asked for started afresh.
    expect(preview.isOn()).toBe(true);
    expect(dbg.isAttached()).toBe(true);
  });

  it('never acts for a session that has ended on the one after it', async () => {
    const dbg = fakeDebugger();
    const preview = reducedMotionPreview(dbg);
    await preview.set(true);
    const held = deferred();
    dbg.gates.push({ method: 'Emulation.setEmulatedMedia', sessionId: 'old', wait: held.wait });
    dbg.emit('Target.attachedToTarget', frame('old', true));
    await settle();
    await preview.set(false);
    await preview.set(true);
    held.resolve();
    await settle();
    await settle();
    // The ended session let its frame go itself: the new one sends nothing for it.
    expect(dbg.sent.filter((s) => s.sessionId === 'old' && s.method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(0);
  });

  it('waits for the frames inside the frames already there before it answers', async () => {
    const dbg = fakeDebugger();
    const outer = deferred();
    const inner = deferred();
    // The canvas holds a frame of another site, found as the canvas is followed into its own frames: announced just
    // before that answer, after the start has already seen the canvas.
    dbg.gates.push({ method: 'Target.setAutoAttach', sessionId: 'canvas', wait: outer.wait.then(() => dbg.emit('Target.attachedToTarget', frame('embed', false))) });
    dbg.gates.push({ method: 'Emulation.setEmulatedMedia', sessionId: 'embed', wait: inner.wait });
    dbg.onSend((s) => {
      if (s.method === 'Target.setAutoAttach' && !s.sessionId) dbg.emit('Target.attachedToTarget', frame('canvas', false));
    });
    const preview = reducedMotionPreview(dbg);
    let answered = false;
    const on = preview.set(true).then(() => (answered = true));
    // The start is waiting on the canvas when the canvas's own frame turns up.
    await settle();
    outer.resolve();
    await settle();
    await settle();
    expect(answered).toBe(false);
    inner.resolve();
    await on;
    expect(answered).toBe(true);
  });

  describe('with a page that never answers', () => {
    afterEach(() => void vi.useRealTimers());

    it('lets its frame go on regardless, and still answers', async () => {
      vi.useFakeTimers();
      const dbg = fakeDebugger();
      const never = new Promise<void>(() => undefined);
      dbg.gates.push({ method: 'Emulation.setEmulatedMedia', sessionId: 'hung', wait: never });
      dbg.onSend((s) => {
        if (s.method === 'Target.setAutoAttach' && !s.sessionId) dbg.emit('Target.attachedToTarget', frame('hung', true));
      });
      const preview = reducedMotionPreview(dbg);
      let answered: boolean | null = null;
      void preview.set(true).then((v) => (answered = v));
      await vi.advanceTimersByTimeAsync(ANSWER_MS - 100);
      expect(dbg.sent.some((s) => s.sessionId === 'hung' && s.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
      expect(answered).toBe(null);
      await vi.advanceTimersByTimeAsync(200);
      expect(dbg.sent.some((s) => s.sessionId === 'hung' && s.method === 'Runtime.runIfWaitingForDebugger')).toBe(true);
      expect(answered).toBe(true);
    });

    it('gives up a start whose session never answers, and the next on starts afresh', async () => {
      vi.useFakeTimers();
      const dbg = fakeDebugger();
      dbg.gates.push({ method: 'Target.setAutoAttach', wait: new Promise<void>(() => undefined) });
      const preview = reducedMotionPreview(dbg);
      const first = preview.set(true);
      const second = preview.set(true);
      await vi.advanceTimersByTimeAsync(ANSWER_MS + 10);
      await expect(first).resolves.toBe(true);
      await expect(second).resolves.toBe(true);
      // The first start let its session go; the one queued behind it started a new one, which answered.
      expect(dbg.sent.filter((s) => s.method === 'Target.setAutoAttach' && !s.sessionId)).toHaveLength(2);
      expect(preview.isOn()).toBe(true);
    });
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
    await expect(preview.set(true)).resolves.toBe(false);
    expect(preview.isOn()).toBe(false);
  });
});
