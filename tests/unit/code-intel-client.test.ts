// The main process's code intelligence client (#4627), with stand-in workers and fake timers: when it starts and ends
// its worker, the order it asks questions in, and how it answers when the worker is slow, crashes or keeps failing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodeIntelQuery, CodeIntelReply } from '@shared/code-intel';
import { createCodeIntelClient, type CodeIntelClientOptions, type CodeIntelWorkerHandle } from '../../src/main/code-intel/client';
import type { CodeIntelRequest, CodeIntelWorkerReply } from '../../src/main/code-intel/protocol';
import { mainSource } from './helpers/main-source';

// The app's own wiring (process.ts) forks through Electron: a stand-in records what it was asked to start.
const forked = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; options: { env: Record<string, string>; serviceName: string } }>,
  packaged: false
}));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return forked.packaged;
    }
  },
  utilityProcess: {
    fork: (path: string, _args: string[], options: { env: Record<string, string>; serviceName: string }) => {
      forked.calls.push({ path, options });
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }
  }
}));

class FakeWorker implements CodeIntelWorkerHandle {
  sent: CodeIntelRequest[] = [];
  killed = false;
  started = true;
  failSend = false;
  private listeners: Record<string, Array<(arg?: unknown) => void>> = { message: [], exit: [], error: [], spawn: [] };
  postMessage(m: CodeIntelRequest) {
    if (this.failSend) throw new Error('closed');
    this.sent.push(m);
  }
  on(event: string, listener: (arg: never) => void) {
    this.listeners[event].push(listener as (arg?: unknown) => void);
    return this;
  }
  kill() {
    if (!this.started) return false;
    this.killed = true;
    return true;
  }
  emit(event: string, arg?: unknown) {
    for (const l of this.listeners[event]) l(arg);
  }
  /** Answer the last question asked of it. */
  answer(id = this.sent.at(-1)!.id) {
    const reply: CodeIntelWorkerReply = { id, ok: true, answer: { kind: 'hover', hover: null } };
    this.emit('message', reply);
  }
}

const project = { dir: '/p' };
const q = (kind: CodeIntelQuery['kind'], file = 'src/lib/a.ts'): CodeIntelQuery => ({ kind, file, text: '', offset: 0 });

let workers: FakeWorker[];
let spawnFails: boolean;
const client = (opts: CodeIntelClientOptions = {}) =>
  createCodeIntelClient(
    () => {
      if (spawnFails) throw new Error('no process');
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    { coldMs: 1000, warmMs: 200, idleMs: 5000, queueMs: 3000, maxQueued: 4, failures: 3, windowMs: 10_000, ...opts }
  );

/** The replies so far, by question, without waiting for any. */
function track(p: Promise<CodeIntelReply>) {
  const t: { reply: CodeIntelReply | null } = { reply: null };
  void p.then((r) => (t.reply = r));
  return t;
}
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  workers = [];
  spawnFails = false;
});
afterEach(() => vi.useRealTimers());

describe('code intelligence client', () => {
  it('starts its worker with the first question and asks one question at a time', async () => {
    const c = client();
    expect(workers).toHaveLength(0);
    const a = track(c.ask('o1', project, q('hover')));
    const b = track(c.ask('o1', project, q('completions', 'src/lib/b.ts')));
    expect(workers).toHaveLength(1);
    expect(workers[0].sent.map((m) => m.query.kind)).toEqual(['hover']);
    expect(workers[0].sent[0].project).toEqual(project);
    workers[0].answer();
    await flush();
    expect(a.reply).toEqual({ ok: true, answer: { kind: 'hover', hover: null } });
    expect(workers[0].sent.map((m) => m.query.kind)).toEqual(['hover', 'completions']);
    workers[0].answer();
    await flush();
    expect(b.reply?.ok).toBe(true);
    expect(workers).toHaveLength(1);
  });

  it('asks a person’s questions before the background check, each in the order asked', async () => {
    const c = client();
    void c.ask('o1', project, q('diagnostics', 'src/lib/first.ts'));
    void c.ask('o1', project, q('diagnostics', 'src/lib/d.ts'));
    void c.ask('o1', project, q('completions', 'src/lib/c.ts'));
    void c.ask('o1', project, q('hover', 'src/lib/h.ts'));
    void c.ask('o1', project, q('signature', 'src/lib/s.ts'));
    const w = workers[0];
    for (let i = 0; i < 4; i++) {
      w.answer();
      await flush();
    }
    expect(w.sent.map((m) => `${m.query.kind}:${m.query.file}`)).toEqual([
      'diagnostics:src/lib/first.ts',
      'completions:src/lib/c.ts',
      'hover:src/lib/h.ts',
      'signature:src/lib/s.ts',
      'diagnostics:src/lib/d.ts'
    ]);
  });

  it('asks for the details of the completion picked before the background check (#4628)', async () => {
    const c = client();
    void c.ask('o1', project, q('diagnostics', 'src/lib/first.ts'));
    void c.ask('o1', project, q('diagnostics', 'src/lib/d.ts'));
    void c.ask('o1', project, { ...q('completionDetails', 'src/lib/c.ts'), entry: { name: 'add' } });
    const w = workers[0];
    for (let i = 0; i < 2; i++) {
      w.answer();
      await flush();
    }
    expect(w.sent.map((m) => `${m.query.kind}:${m.query.file}`)).toEqual([
      'diagnostics:src/lib/first.ts',
      'completionDetails:src/lib/c.ts',
      'diagnostics:src/lib/d.ts'
    ]);
    expect(w.sent[1].query.entry).toEqual({ name: 'add' });
  });

  it('lets a newer question of the same kind about the same file take a waiting one’s place', async () => {
    const c = client();
    const inFlight = track(c.ask('o1', project, q('completions')));
    const old = track(c.ask('o1', project, q('completions')));
    const other = track(c.ask('o1', project, q('completions', 'src/lib/b.ts')));
    const hover = track(c.ask('o1', project, q('hover')));
    const newer = track(c.ask('o1', project, { ...q('completions'), offset: 3 }));
    await flush();
    expect(old.reply).toMatchObject({ ok: false, reason: 'superseded' });
    // The superseded question's wait is over: one timer for the question in flight, one for each still waiting.
    expect(vi.getTimerCount()).toBe(4);
    const w = workers[0];
    for (let i = 0; i < 4; i++) {
      w.answer();
      await flush();
    }
    // The question already asked is answered, not replaced.
    expect(inFlight.reply?.ok).toBe(true);
    expect([other, hover, newer].map((t) => t.reply?.ok)).toEqual([true, true, true]);
    expect(w.sent.map((m) => m.query.offset)).toEqual([0, 0, 0, 3]);
  });

  it('keeps the newer of two questions as the editor asked them, whichever arrives first', async () => {
    const c = client();
    void c.ask('o1', project, q('diagnostics', 'src/lib/busy.ts'), 1);
    // The newer question (asked third) is checked first and arrives first; the older (asked second) arrives after it.
    const newer = track(c.ask('o1', project, { ...q('hover'), offset: 9 }, 3));
    const older = track(c.ask('o1', project, { ...q('hover'), offset: 4 }, 2));
    await flush();
    expect(older.reply).toMatchObject({ ok: false, reason: 'superseded' });
    expect(newer.reply).toBeNull();
    // Older than one already answered is out of date too.
    workers[0].answer();
    await flush();
    workers[0].answer();
    await flush();
    expect(newer.reply?.ok).toBe(true);
    expect(await c.ask('o1', project, { ...q('hover'), offset: 1 }, 2)).toMatchObject({ reason: 'superseded' });
    expect(workers[0].sent.map((m) => m.query.offset)).toEqual([0, 9]);
    // Another opening counts afresh.
    const again = track(c.ask('o2', project, q('hover'), 1));
    expect(workers[1].sent).toHaveLength(1);
    workers[1].answer();
    await flush();
    expect(again.reply?.ok).toBe(true);
  });

  it('answers unavailable when the first question takes past the cold time, and later ones past the warm time', async () => {
    const c = client();
    const first = track(c.ask('o1', project, q('hover')));
    await vi.advanceTimersByTimeAsync(999);
    expect(first.reply).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(first.reply).toMatchObject({ ok: false, reason: 'unavailable', message: expect.stringMatching(/too long/) });
    expect(workers[0].killed).toBe(true);
    // A late answer from the ended worker belongs to nothing.
    workers[0].answer(workers[0].sent[0].id);

    const second = track(c.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(2);
    workers[1].answer();
    await flush();
    expect(second.reply?.ok).toBe(true);
    const third = track(c.ask('o1', project, q('hover')));
    await vi.advanceTimersByTimeAsync(199);
    expect(third.reply).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(third.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(workers[1].killed).toBe(true);
  });

  it('gives a question the worker builds the project’s graph for the cold time, from when it says so', async () => {
    const c = client();
    void c.ask('o1', project, q('hover'));
    workers[0].answer();
    await flush();
    // Warm now: a changed config makes the worker build the graph again for the next question.
    const rebuilt = track(c.ask('o1', project, q('hover')));
    await vi.advanceTimersByTimeAsync(150);
    workers[0].emit('message', { id: workers[0].sent[1].id, building: true });
    await vi.advanceTimersByTimeAsync(999);
    expect(rebuilt.reply).toBeNull();
    expect(workers[0].killed).toBe(false);
    workers[0].answer();
    await flush();
    expect(rebuilt.reply?.ok).toBe(true);
    // A notice for another question changes nothing.
    const next = track(c.ask('o1', project, q('hover')));
    workers[0].emit('message', { id: 999, building: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(next.reply).toMatchObject({ reason: 'unavailable' });
  });

  it('answers unavailable for a worker that crashes while answering, counting an error and its exit once', async () => {
    const c = client();
    const a = track(c.ask('o1', project, q('hover')));
    const queued = track(c.ask('o1', project, q('diagnostics')));
    workers[0].emit('error');
    // An error is ended at once, without waiting for its exit.
    expect(workers[0].killed).toBe(true);
    workers[0].emit('exit', 1);
    await flush();
    expect(a.reply).toMatchObject({ ok: false, reason: 'unavailable', message: expect.stringMatching(/stopped unexpectedly/) });
    // What was waiting is asked of a new worker.
    expect(workers).toHaveLength(2);
    expect(workers[1].sent.map((m) => m.query.kind)).toEqual(['diagnostics']);
    workers[1].answer();
    await flush();
    expect(queued.reply?.ok).toBe(true);
    // One failure so far: two more trip the breaker, not one.
    void c.ask('o1', project, q('hover'));
    workers[1].emit('exit', 1);
    await flush();
    const fine = track(c.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(3);
    workers[2].answer();
    await flush();
    expect(fine.reply?.ok).toBe(true);
  });

  it('answers a question the language service could not answer unavailable, without ending the worker', async () => {
    const c = client();
    const a = track(c.ask('o1', project, q('hover')));
    const next = track(c.ask('o1', project, q('diagnostics')));
    workers[0].emit('message', { id: workers[0].sent[0].id, ok: false, message: 'Debug Failure.' });
    await flush();
    expect(a.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(workers[0].killed).toBe(false);
    // The next question is asked of the same worker.
    expect(workers[0].sent.map((m) => m.query.kind)).toEqual(['hover', 'diagnostics']);
    workers[0].answer();
    await flush();
    expect(next.reply?.ok).toBe(true);
  });

  it('stops starting workers for the opening after three failures within the window, until another opening', async () => {
    const c = client();
    for (let i = 0; i < 2; i++) {
      void c.ask('o1', project, q('hover'));
      await vi.advanceTimersByTimeAsync(1000);
    }
    const third = track(c.ask('o1', project, q('diagnostics')));
    const waiting = track(c.ask('o1', project, q('hover')));
    // The third worker crashes answering: the third failure. What was waiting behind it is answered too.
    workers[2].emit('exit', 9);
    await flush();
    expect(third.reply).toMatchObject({ reason: 'unavailable', message: expect.stringMatching(/stopped unexpectedly/) });
    expect(waiting.reply).toMatchObject({ reason: 'unavailable', message: expect.stringMatching(/opened again/) });
    const after = track(c.ask('o1', project, q('hover')));
    await flush();
    expect(after.reply).toMatchObject({ reason: 'unavailable', message: expect.stringMatching(/opened again/) });
    expect(workers).toHaveLength(3);
    // Stopping (Developer mode turned off, say) keeps it tripped for the same opening.
    c.stop();
    expect((await c.ask('o1', project, q('hover'))).ok).toBe(false);
    expect(workers).toHaveLength(3);
    // The project opened again: a new opening starts afresh.
    const reopened = track(c.ask('o2', project, q('hover')));
    expect(workers).toHaveLength(4);
    workers[3].answer();
    await flush();
    expect(reopened.reply?.ok).toBe(true);
    // Its failures are its own: two more do not trip it.
    for (let i = 0; i < 2; i++) {
      void c.ask('o2', project, q('hover'));
      workers.at(-1)!.emit('exit', 1);
      await flush();
    }
    const fine = track(c.ask('o2', project, q('hover')));
    workers.at(-1)!.answer();
    await flush();
    expect(fine.reply?.ok).toBe(true);
  });

  it('counts the failures within the window, and forgets older ones', async () => {
    // Two cold timeouts (one second each), then a third failure: just inside the ten-second window of the first, it trips.
    const inside = client();
    for (let i = 0; i < 2; i++) {
      void inside.ask('o1', project, q('hover'));
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(7999);
    void inside.ask('o1', project, q('hover'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await inside.ask('o1', project, q('hover'))).toMatchObject({ message: expect.stringMatching(/opened again/) });
    // Just past it, the first has gone: only two are counted.
    workers = [];
    const past = client();
    for (let i = 0; i < 2; i++) {
      void past.ask('o1', project, q('hover'));
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(8000);
    void past.ask('o1', project, q('hover'));
    await vi.advanceTimersByTimeAsync(1000);
    const next = track(past.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(4);
    workers[3].answer();
    await flush();
    expect(next.reply?.ok).toBe(true);
  });

  it('counts a worker that cannot be started or asked as failing', async () => {
    const c = client();
    spawnFails = true;
    const a = track(c.ask('o1', project, q('hover')));
    await flush();
    expect(a.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    spawnFails = false;
    const b = track(c.ask('o1', project, q('hover')));
    workers[0].failSend = true;
    const d = track(c.ask('o1', project, q('hover', 'src/lib/b.ts')));
    await flush();
    expect(b.reply).toBeNull();
    workers[0].answer();
    await flush();
    expect(b.reply?.ok).toBe(true);
    // The send for the next question threw: the second failure. A third trips it.
    expect(d.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(workers[0].killed).toBe(true);
    spawnFails = true;
    await c.ask('o1', project, q('hover'));
    spawnFails = false;
    expect(await c.ask('o1', project, q('hover'))).toMatchObject({ message: expect.stringMatching(/opened again/) });
  });

  it('goes on to the questions waiting when a worker cannot be started for the one before them', async () => {
    const c = client();
    void c.ask('o1', project, q('hover'));
    const first = track(c.ask('o1', project, q('diagnostics')));
    const second = track(c.ask('o1', project, q('signature')));
    spawnFails = true;
    // The worker crashes (one failure); a new one cannot be started for either question waiting (two more).
    workers[0].emit('exit', 1);
    await flush();
    expect(first.reply).toMatchObject({ reason: 'unavailable' });
    expect(second.reply).toMatchObject({ reason: 'unavailable' });
  });

  it('ends a worker that has had nothing to do for the idle time, and starts another for the next question', async () => {
    const c = client();
    void c.ask('o1', project, q('hover'));
    workers[0].answer();
    await vi.advanceTimersByTimeAsync(4999);
    expect(workers[0].killed).toBe(false);
    // A question in the meantime keeps it.
    void c.ask('o1', project, q('hover'));
    workers[0].answer();
    await vi.advanceTimersByTimeAsync(4999);
    expect(workers[0].killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(workers[0].killed).toBe(true);
    workers[0].emit('exit', 0);
    const next = track(c.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(2);
    // A fresh worker gets the cold time again.
    await vi.advanceTimersByTimeAsync(500);
    workers[1].answer();
    await flush();
    expect(next.reply?.ok).toBe(true);
    // An idle end is no failure: two crashes after it do not trip the breaker.
    for (let i = 0; i < 2; i++) {
      void c.ask('o1', project, q('hover'));
      workers.at(-1)!.emit('exit', 1);
      await flush();
    }
    const fine = track(c.ask('o1', project, q('hover')));
    workers.at(-1)!.answer();
    await flush();
    expect(fine.reply?.ok).toBe(true);
  });

  it('starts another worker after one ends on its own between questions, without counting it as failing', async () => {
    const c = client();
    void c.ask('o1', project, q('hover'));
    workers[0].answer();
    await flush();
    // Ended by the system while idle: not by the client.
    workers[0].emit('exit', 0);
    expect(workers[0].killed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const next = track(c.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(2);
    workers[1].answer();
    await flush();
    expect(next.reply?.ok).toBe(true);
  });

  it('answers everything in flight or waiting when stopped, and ends a worker still starting once it starts', async () => {
    const c = client();
    const a = track(c.ask('o1', project, q('hover')));
    const b = track(c.ask('o1', project, q('diagnostics')));
    workers[0].started = false;
    c.stop();
    await flush();
    expect(a.reply).toMatchObject({ ok: false, reason: 'unavailable', message: 'Code intelligence stopped.' });
    expect(b.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(workers[0].killed).toBe(false);
    workers[0].started = true;
    workers[0].emit('spawn');
    expect(workers[0].killed).toBe(true);
    // Its late answer and exit belong to nothing, and are no failure.
    workers[0].answer(workers[0].sent[0].id);
    workers[0].emit('exit', 1);
    // No timer is left behind.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts afresh after a stop, whatever the stopped worker does later', async () => {
    const c = client();
    void c.ask('o1', project, q('hover'));
    c.stop();
    const next = track(c.ask('o1', project, q('hover')));
    expect(workers).toHaveLength(2);
    // The stopped worker's error and exit arrive now: the new one's question is untouched.
    workers[0].emit('error');
    workers[0].emit('exit', 1);
    await flush();
    expect(next.reply).toBeNull();
    expect(workers[1].killed).toBe(false);
    workers[1].answer();
    await flush();
    expect(next.reply?.ok).toBe(true);
  });

  it('keeps a project switch’s questions apart from the last project’s worker', async () => {
    const c = client();
    const a = track(c.ask('A', { dir: '/a' }, q('hover')));
    const wa = workers[0];
    wa.started = false;
    const b = track(c.ask('B', { dir: '/b' }, q('hover')));
    await flush();
    expect(a.reply).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(workers).toHaveLength(2);
    const wb = workers[1];
    expect(wb.sent[0].project).toEqual({ dir: '/b' });
    // A starts late, answers with B's question's id, errors and exits: none of it reaches B.
    wa.started = true;
    wa.emit('spawn');
    expect(wa.killed).toBe(true);
    wa.emit('message', { id: wb.sent[0].id, ok: true, answer: { kind: 'hover', hover: null } });
    wa.emit('error');
    wa.emit('exit', 1);
    await flush();
    expect(b.reply).toBeNull();
    // B's own worker answering another question's id is not its answer either.
    wb.emit('message', { id: wb.sent[0].id - 1, ok: true, answer: { kind: 'hover', hover: null } });
    await flush();
    expect(b.reply).toBeNull();
    wb.answer();
    await flush();
    expect(b.reply?.ok).toBe(true);
  });

  it('answers a question that waits too long, or that a full queue pushes out, as busy', async () => {
    const c = client({ coldMs: 60_000 });
    void c.ask('o1', project, q('hover'));
    const h1 = track(c.ask('o1', project, q('hover', 'src/lib/1.ts')));
    const d1 = track(c.ask('o1', project, q('diagnostics', 'src/lib/1.ts')));
    const d2 = track(c.ask('o1', project, q('diagnostics', 'src/lib/2.ts')));
    const h2 = track(c.ask('o1', project, q('hover', 'src/lib/2.ts')));
    // A fifth waiting question pushes out the oldest background one, not the oldest waiting.
    const h3 = track(c.ask('o1', project, q('hover', 'src/lib/3.ts')));
    await flush();
    expect(d1.reply).toMatchObject({ reason: 'unavailable', message: expect.stringMatching(/busy/) });
    expect([h1, d2, h2, h3].map((t) => t.reply)).toEqual([null, null, null, null]);
    await vi.advanceTimersByTimeAsync(3000);
    for (const t of [h1, d2, h2, h3])
      expect(t.reply).toMatchObject({ ok: false, reason: 'unavailable', message: expect.stringMatching(/busy/) });
  });

  it('turns a background question away rather than push out a person’s when only theirs are waiting', async () => {
    const c = client({ coldMs: 60_000 });
    void c.ask('o1', project, q('hover'));
    const people = [1, 2, 3, 4].map((n) => track(c.ask('o1', project, q('hover', `src/lib/${n}.ts`))));
    const check = track(c.ask('o1', project, q('diagnostics')));
    await flush();
    expect(check.reply).toMatchObject({ reason: 'unavailable', message: expect.stringMatching(/busy/) });
    expect(people.map((t) => t.reply)).toEqual([null, null, null, null]);
    // A person's question pushes out the oldest of theirs.
    const fifth = track(c.ask('o1', project, q('completions')));
    await flush();
    expect(people[0].reply).toMatchObject({ reason: 'unavailable' });
    expect(fifth.reply).toBeNull();
  });
});

describe('the worker the app starts', () => {
  it('is the one the main build makes, on the app’s own TypeScript, and is ended as the app quits', () => {
    expect(readFileSync('electron.vite.config.ts', 'utf8')).toMatch(/'code-intel-worker': resolve\('src\/main\/code-intel\/worker\.ts'\)/);
    const proc = readFileSync('src/main/code-intel/process.ts', 'utf8');
    expect(proc).toMatch(/'code-intel-worker\.js'/);
    // The app's TypeScript is packaged with it, and its standard library, which the archive leaves out, beside it.
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.dependencies.typescript).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies.typescript).toBeUndefined();
    expect(readFileSync('electron-builder.yml', 'utf8')).toMatch(
      /- from: node_modules\/typescript\/lib\n\s+to: typescript\/lib\n\s+filter: \["lib\*\.d\.ts"\]/
    );
    expect(proc).toMatch(/join\(process\.resourcesPath, 'typescript', 'lib'\)/);
    expect(readFileSync('src/main/code-intel/worker.ts', 'utf8')).toMatch(/from 'typescript'/);
    // The app hands it to the code workspace, which ends it with its checks (code-workspace-controller.test.ts), and ends
    // it as the app quits.
    const index = mainSource();
    expect(index).toMatch(/controller\.codeIntelClient = codeIntelClient;/);
    expect(index).toMatch(/stopCodeIntel\(\);/);
  });

  it('forks the built worker with no more of the environment than it needs, and is stopped by stopCodeIntel', async () => {
    const was = { ...process.env };
    process.env.NODE_OPTIONS = '--require /project/evil.js';
    process.env.OPENAI_API_KEY = 'secret';
    process.env.TMPDIR = '/tmp/x';
    for (const k of ['TEMP', 'TMP']) delete process.env[k];
    process.env.SystemRoot = 'C:\\Windows';
    forked.packaged = true;
    (process as { resourcesPath?: string }).resourcesPath = '/App/Resources';
    try {
      vi.resetModules();
      const { codeIntelClient, stopCodeIntel } = await import('../../src/main/code-intel/process');
      const asked = track(codeIntelClient.ask('o1', project, q('hover')));
      expect(forked.calls).toHaveLength(1);
      expect(forked.calls[0].path).toMatch(/code-intel-worker\.js$/);
      expect(forked.calls[0].options.serviceName).toBe('SiteOrigin code intelligence');
      expect(forked.calls[0].options.env).toEqual({
        SITEORIGIN_CODE_INTEL_WORKER: '1',
        SystemRoot: 'C:\\Windows',
        TMPDIR: '/tmp/x',
        SITEORIGIN_TS_LIB: join('/App/Resources', 'typescript', 'lib')
      });
      stopCodeIntel();
      await flush();
      expect(asked.reply).toMatchObject({ reason: 'unavailable', message: 'Code intelligence stopped.' });
      expect(workers.at(-1)!.killed).toBe(true);
    } finally {
      process.env = was;
      forked.packaged = false;
    }
  });
});
