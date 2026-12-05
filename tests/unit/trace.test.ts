import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pauseStallWatch, resumeStallWatch, startTrace, stopTrace, trace, traced, tracing } from '../../src/main/trace';

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  stopTrace();
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean);
const said = (file: string) => lines(file).map((l) => l.replace(/^.*?ms /, ''));
const on = (time: string) => () => new Date(`2026-11-28T${time}Z`);

describe('the app trace (logs/trace-<launch>.log)', () => {
  it('writes nothing before it is started', () => {
    const dir = scratch();
    trace('open', 'asked');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('writes each step under its area, timed from the launch, into a file named for it', () => {
    vi.useFakeTimers({ now: new Date('2026-11-28T15:44:08.007Z') });
    const dir = join(scratch(), 'logs');
    const file = startTrace(dir);
    expect(file).toBe(join(dir, 'trace-2026-11-28T15-44-08-007Z.log'));
    vi.setSystemTime(new Date('2026-11-28T15:44:09.241Z'));
    trace('open', 'asked to open', '/projects/site');
    vi.setSystemTime(new Date('2026-11-28T15:44:10.007Z'));
    trace('open', 'read');
    expect(lines(file)).toEqual([
      '2026-11-28T15:44:08.007Z [trace] +0ms trace: started',
      '2026-11-28T15:44:09.241Z [trace] +1234ms open: asked to open /projects/site',
      '2026-11-28T15:44:10.007Z [trace] +2000ms open: read'
    ]);
  });

  it('carries on in this launch’s file, on the same clock, when tracing is turned on again', () => {
    vi.useFakeTimers({ now: new Date('2026-11-28T15:44:08.007Z') });
    const dir = scratch();
    const file = startTrace(dir);
    trace('open', 'before');
    stopTrace();
    vi.setSystemTime(new Date('2026-11-28T15:44:13.007Z'));
    expect(startTrace(dir, { resumed: true })).toBe(file);
    trace('open', 'after');
    expect(lines(file).map((l) => l.slice(25))).toEqual(['[trace] +0ms trace: started', '[trace] +0ms open: before', '[trace] +5000ms trace: resumed', '[trace] +5000ms open: after']);
  });

  it('never throws on what it is given to say', () => {
    const odd = Object.create(null) as object;
    expect(traced(odd)).toBe('an error that cannot be shown');
    expect(traced(new Error('boom'))).toBe('boom');
  });

  it('keeps the traces of the last three launches, the parts moved aside with them', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'main.log'), 'kept\n');
    const first = startTrace(dir, { maxBytes: 300, now: on('10:00:00.000') });
    for (let i = 0; i < 10; i++) trace('open', `first launch ${i}`, 'x'.repeat(40));
    expect(existsSync(`${first}.1`)).toBe(true);
    const second = startTrace(dir, { maxBytes: 300, now: on('11:00:00.000') });
    for (let i = 0; i < 10; i++) trace('open', `second launch ${i}`, 'x'.repeat(40));
    const third = startTrace(dir, { now: on('12:00:00.000') });
    trace('open', 'third launch');
    expect(said(`${first}.1`).at(-1)).toContain('first launch');
    expect(said(first).at(-1)).toContain('first launch 9');
    const fourth = startTrace(dir, { now: on('13:00:00.000') });
    expect(readdirSync(dir).sort()).toEqual(['main.log', ...[second, `${second}.1`, third, fourth].map((f) => f.slice(dir.length + 1))].sort());
    expect(said(second).at(-1)).toContain('second launch 9');
    expect(said(third)).toEqual(['trace: started', 'open: third launch']);
  });

  it('removes no earlier launch when tracing is turned on again', () => {
    const dir = scratch();
    for (const hour of ['10', '11', '12']) startTrace(dir, { now: on(`${hour}:00:00.000`) });
    stopTrace();
    writeFileSync(join(dir, 'trace-2026-11-27T09-00-00-000Z.log'), 'older\n');
    startTrace(dir, { resumed: true });
    expect(readdirSync(dir)).toHaveLength(4);
  });

  it('removes no earlier launch when this one’s trace cannot be written', () => {
    const dir = scratch();
    for (const hour of ['10', '11', '12']) startTrace(dir, { now: on(`${hour}:00:00.000`) });
    mkdirSync(join(dir, 'trace-2026-11-28T13-00-00-000Z.log'));
    startTrace(dir, { now: on('13:00:00.000') });
    expect(readdirSync(dir)).toHaveLength(4);
  });

  it('does not count the time the computer slept as a stall', () => {
    vi.useFakeTimers();
    let now = 0;
    const file = startTrace(scratch(), { clock: () => now });
    pauseStallWatch();
    expect(vi.getTimerCount()).toBe(0);
    now += 60_000;
    resumeStallWatch();
    now += 50;
    vi.advanceTimersByTime(50);
    expect(said(file)).toEqual(['trace: started']);
    stopTrace();
    resumeStallWatch();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says how late the main process ran its timers, past the threshold only', () => {
    vi.useFakeTimers();
    let now = 0;
    const file = startTrace(scratch(), { clock: () => now });
    const tick = (after: number) => {
      now += after;
      vi.advanceTimersByTime(50);
    };
    tick(50);
    tick(299);
    expect(said(file)).toEqual(['trace: started']);
    tick(300);
    expect(said(file).at(-1)).toBe('stall: the main process\'s event loop ran 250ms late');
    tick(1050);
    tick(50);
    expect(said(file).slice(2)).toEqual(['stall: the main process\'s event loop ran 1000ms late']);
  });

  it('notices a real block of the event loop', async () => {
    const file = startTrace(scratch());
    const until = performance.now() + 400;
    while (performance.now() < until);
    await vi.waitFor(() => expect(said(file).join('\n')).toMatch(/stall: the main process's event loop ran \d{3,}ms late/));
  });

  it('watches for stalls only while tracing, on one timer', () => {
    vi.useFakeTimers();
    const dir = scratch();
    trace('open', 'not traced');
    expect(vi.getTimerCount()).toBe(0);
    startTrace(dir);
    startTrace(dir, { resumed: true });
    expect(vi.getTimerCount()).toBe(1);
    stopTrace();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops writing once stopped', () => {
    const file = startTrace(scratch());
    expect(tracing()).toBe(true);
    stopTrace();
    trace('open', 'after the stop');
    expect(tracing()).toBe(false);
    expect(lines(file)).toHaveLength(1);
  });

  it('moves the file aside past its size cap', () => {
    const file = startTrace(scratch(), { maxBytes: 400 });
    for (let i = 0; i < 20; i++) trace('ipc', `step ${i}`, 'x'.repeat(40));
    expect(readFileSync(file, 'utf8').length).toBeLessThanOrEqual(400);
    expect(lines(file).at(-1)).toContain('step 19');
    expect(existsSync(`${file}.1`)).toBe(true);
  });
});
