import { describe, expect, it, vi } from 'vitest';
import { createReleaseGate } from '../../src/preload/release-gate';

/** A call the test settles when it likes. */
function pending<T>() {
  let settle!: { resolve: (v: T) => void; reject: (e: unknown) => void };
  const call = vi.fn((..._args: unknown[]) => new Promise<T>((resolve, reject) => (settle = { resolve, reject })));
  return { call, settle: () => settle };
}

describe('the bridge gives nothing back while a project is being opened, made or joined (#1941)', () => {
  it('gives back at once when nothing is under way', () => {
    const release = vi.fn();
    createReleaseGate(release).release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('gives nothing back while an open is under way, through the close of the project before it, and again once it has settled', async () => {
    const release = vi.fn();
    const gate = createReleaseGate(release);
    const open = pending<{ ok: boolean }>();
    const opening = gate.during(open.call)('/sites/harbour', { replaces: undefined });
    // The call goes through with what it was given.
    expect(open.call).toHaveBeenCalledWith('/sites/harbour', { replaces: undefined });
    // The project before it has closed, and Welcome has stood the whole wait: still opening.
    gate.release();
    expect(release).not.toHaveBeenCalled();
    open.settle().resolve({ ok: true });
    await expect(opening).resolves.toEqual({ ok: true });
    gate.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('gives nothing back for a close that came while an open was under way, even once the open has answered, until a close of its own', async () => {
    const release = vi.fn();
    const gate = createReleaseGate(release);
    const open = pending<{ ok: boolean }>();
    // File > Open Project… over an open project: the project before it closes while the open is under way.
    const opening = gate.during(open.call)('/sites/harbour');
    gate.closed();
    open.settle().resolve({ ok: true });
    await opening;
    // The open has answered, but its project may still be on its way to the editor, Welcome standing meanwhile.
    gate.release();
    expect(release).not.toHaveBeenCalled();
    // The project it opened is closed in its turn, with nothing under way: that close's memory goes back.
    gate.closed();
    gate.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('counts each call under way, and one that failed as ended', async () => {
    const release = vi.fn();
    const gate = createReleaseGate(release);
    const create = pending<void>();
    const join = pending<void>();
    const made = gate.during(create.call)();
    const joined = gate.during(join.call)();
    gate.release();
    expect(release).not.toHaveBeenCalled();
    create.settle().reject(new Error('The project could not be created'));
    await expect(made).rejects.toThrow('could not be created');
    gate.release();
    expect(release).not.toHaveBeenCalled();
    join.settle().resolve();
    await joined;
    gate.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('counts a call that throws before it is sent as ended', async () => {
    const release = vi.fn();
    const gate = createReleaseGate(release);
    const broken = gate.during(() => {
      throw new Error('An object could not be cloned');
    });
    await expect(broken()).rejects.toThrow('could not be cloned');
    gate.release();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
