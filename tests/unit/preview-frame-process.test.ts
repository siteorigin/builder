/**
 * A canvas preview frame that stopped answering has its process ended (#4510, src/main/preview-frame-process), so the
 * page loaded in its place gets one of its own: only the editor's frame of that name, on a web address, and never a
 * process the editor itself runs in.
 */
import { describe, expect, it, vi } from 'vitest';
import { endStuckFrame, stuckFrameProcess, type ProcessFrame } from '../../src/main/preview-frame-process';

function windowWith(...frames: Array<Partial<ProcessFrame>>) {
  const main = { name: '', url: 'app://editor/', osProcessId: 100, framesInSubtree: [] as ProcessFrame[] };
  main.framesInSubtree = [main, ...frames.map((f) => ({ name: 'so-1', url: 'http://127.0.0.1:5173/', osProcessId: 200, ...f }))];
  return main;
}

describe('ending a stuck preview frame’s process', () => {
  it('names the process of the frame the canvas named', () => {
    expect(stuckFrameProcess(windowWith({ name: 'other', osProcessId: 300 }, {}), 'so-1')).toBe(200);
  });

  it('never names the editor’s own process, a frame of no web address, or one not there', () => {
    expect(stuckFrameProcess(windowWith({ osProcessId: 100 }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({ osProcessId: process.pid }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({ url: 'about:blank' }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({ osProcessId: 0 }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({ osProcessId: 1.5 }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({ url: 'file:///page.html' }), 'so-1')).toBeNull();
    expect(stuckFrameProcess(windowWith({}), 'so-2')).toBeNull();
    expect(stuckFrameProcess(windowWith({}), '')).toBeNull();
    // The window itself is never taken for the frame, whatever it is named.
    const main = windowWith();
    main.name = 'so-1';
    expect(stuckFrameProcess(main, 'so-1')).toBeNull();
  });

  it('names it only while the frame is still at the address the stuck page was known at', () => {
    const at = windowWith({ url: 'http://127.0.0.1:5173/about/?q=1#top' });
    expect(stuckFrameProcess(at, 'so-1', 'http://127.0.0.1:5173/about')).toBe(200);
    expect(stuckFrameProcess(at, 'so-1', 'http://127.0.0.1:5173/contact')).toBeNull();
    expect(stuckFrameProcess(at, 'so-1', 'http://127.0.0.1:4000/about')).toBeNull();
    expect(stuckFrameProcess(at, 'so-1', 'not an address')).toBeNull();
  });

  it('answers nothing for a frame already gone', () => {
    const main = windowWith({});
    Object.defineProperty(main.framesInSubtree[1], 'osProcessId', {
      get: () => {
        throw new Error('Render frame was disposed');
      }
    });
    expect(stuckFrameProcess(main, 'so-1')).toBeNull();
  });

  it('ends the process and waits for it to be gone', async () => {
    let left = 3;
    const kill = vi.fn();
    const ended = await endStuckFrame(windowWith({}), 'so-1', null, kill, () => left-- > 0);
    expect(ended).toBe('ended');
    expect(kill).toHaveBeenCalledWith(200);
    expect(left).toBeLessThan(0);
  });

  it('ends nothing for a frame it may not end, and says so when ending it fails', async () => {
    const kill = vi.fn();
    expect(await endStuckFrame(windowWith({ osProcessId: 100 }), 'so-1', null, kill, () => false)).toBe('none');
    expect(kill).not.toHaveBeenCalled();
    const gone = () => {
      throw new Error('ESRCH');
    };
    expect(await endStuckFrame(windowWith({}), 'so-1', null, gone, () => false)).toBe('none');
  });
});
