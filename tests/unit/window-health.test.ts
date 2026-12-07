/**
 * The editor window's health (#4570): a crashed, hung or unloadable editor is loaded again on its own, up to 3 loads in
 * 60 seconds; past that, a crash loop, the recovery screen shows and nothing is loaded on its own until the person
 * asks. Every event goes to the crash log, which stays bounded.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMainLog } from '../../src/main/main-log';
import { createWindowHealth, loggedUrl, type HealthFailure, type HealthLogEntry } from '../../src/main/window-health';
import { describeFailure, recoveryPage, recoveryReloadUrl, crashQuestion, RECOVERY_BUTTONS } from '../../src/main/recovery-page';

function rig(opts: { hangMs?: number; killWaitMs?: number } = {}) {
  let clock = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextTimer = 1;
  const turns: (() => void)[] = [];
  const done: string[] = [];
  const shown: { failure: HealthFailure; recent: readonly HealthFailure[] }[] = [];
  const log: HealthLogEntry[] = [];
  const state = { stays: true };
  const health = createWindowHealth({
    mayRecover: () => state.stays,
    reload: () => done.push('reload'),
    kill: () => done.push('kill'),
    showRecovery: (failure, recent) => {
      done.push('recovery');
      shown.push({ failure, recent });
    },
    fallback: () => done.push('fallback'),
    log: (e) => log.push(e),
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: clock + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
    defer: (fn) => turns.push(fn),
    ...opts
  });
  const nextTurn = () => {
    while (turns.length) turns.splice(0).forEach((fn) => fn());
  };
  /** Move the clock on, running every timer that comes due on the way. */
  const advance = (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = due[1].at;
      due[1].fn();
    }
    clock = end;
  };
  const crash = () => {
    health.gone({ reason: 'crashed', exitCode: 11 });
    nextTurn();
  };
  return { health, done, shown, log, state, nextTurn, advance, crash, timers };
}

describe('window health (#4570)', () => {
  it('loads the editor again a turn after a crash, not at once', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'crashed', exitCode: 11 });
    expect(done).toEqual([]);
    nextTurn();
    expect(done).toEqual(['reload']);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'reload', attempt: 1, of: 3, reason: 'crashed', exitCode: 11 });
  });

  it('ignores a clean exit (the window closing)', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'clean-exit', exitCode: 0 });
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([{ event: 'gone', outcome: 'ignored', reason: 'clean-exit', exitCode: 0 }]);
  });

  it('loads a main-frame load failure again, but ignores an aborted load (-3)', () => {
    const { health, done, log, nextTurn } = rig();
    health.loadFailed({ code: -3, description: 'ERR_ABORTED', url: 'app://editor/index.html', editor: true });
    nextTurn();
    expect(done).toEqual([]);
    expect(log[0]).toMatchObject({ event: 'load-failed', outcome: 'ignored', code: -3 });
    health.loadFailed({ code: -6, description: 'ERR_FILE_NOT_FOUND', url: 'app://editor/index.html?x=1#y', editor: true });
    nextTurn();
    expect(done).toEqual(['reload']);
    expect(log.at(-1)).toMatchObject({ event: 'load-failed', outcome: 'reload', code: -6, url: 'app://editor/index.html' });
  });

  it('reloads 3 times in 60 seconds, then halts on the 4th failure and shows the recovery screen with what went wrong', () => {
    const { health, done, shown, log, crash, advance } = rig();
    crash();
    advance(1000);
    health.editorLoaded();
    crash();
    advance(1000);
    health.editorLoaded();
    crash();
    expect(done).toEqual(['reload', 'reload', 'reload']);
    advance(1000);
    health.editorLoaded();
    crash();
    expect(done).toEqual(['reload', 'reload', 'reload', 'recovery']);
    expect(health.halted).toBe(true);
    expect(shown[0].failure).toEqual({ kind: 'gone', reason: 'crashed', exitCode: 11 });
    expect(shown[0].recent).toHaveLength(4);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'halted', attempt: 4, of: 3 });
    // Halted: nothing more is loaded on its own.
    health.gone({ reason: 'crashed', exitCode: 11 });
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: 'app://editor/index.html', editor: true });
    expect(done.filter((d) => d === 'reload')).toHaveLength(3);
  });

  it('starts the allowance afresh once its loads are more than 60 seconds old', () => {
    const { health, done, crash, advance } = rig();
    for (let i = 0; i < 3; i++) {
      crash();
      health.editorLoaded();
      advance(10_000);
    }
    // The first load was 30 s ago: a fourth inside the minute halts.
    advance(29_999);
    crash();
    expect(done.at(-1)).toBe('recovery');

    const second = rig();
    for (let i = 0; i < 3; i++) {
      second.crash();
      second.health.editorLoaded();
      second.advance(10_000);
    }
    // The first load is now a full minute old: it no longer counts, so the editor is loaded again.
    second.advance(30_000);
    second.crash();
    expect(second.done).toEqual(['reload', 'reload', 'reload', 'reload']);
  });

  it("the person's Reload resets the allowance", () => {
    const { health, done, log, crash } = rig();
    for (let i = 0; i < 4; i++) {
      crash();
      if (!health.halted) health.editorLoaded();
    }
    expect(health.halted).toBe(true);
    expect(health.manualReload()).toBe(true);
    expect(log.at(-1)).toEqual({ event: 'reload', outcome: 'person' });
    expect(health.halted).toBe(false);
    // Loading: a second press does nothing.
    expect(health.manualReload()).toBe(false);
    health.editorLoaded();
    done.length = 0;
    for (let i = 0; i < 3; i++) {
      crash();
      health.editorLoaded();
    }
    expect(done).toEqual(['reload', 'reload', 'reload']);
  });

  it('a File command while a crash waits loads the editor at once, and the crash is not loaded again after it', () => {
    const { health, done, nextTurn } = rig();
    health.gone({ reason: 'oom', exitCode: 0 });
    expect(health.manualReload()).toBe(true);
    nextTurn();
    expect(done).toEqual(['reload']);
  });

  it('counts a load failure and the crash behind it once', () => {
    const { health, done, log, nextTurn } = rig();
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: 'app://editor/index.html', editor: true });
    health.gone({ reason: 'crashed', exitCode: 11 });
    nextTurn();
    expect(done).toEqual(['reload']);
    expect(log.map((e) => e.outcome)).toEqual(['coalesced', 'reload']);
  });

  it('does nothing for a failure when the window is closing or the app quitting, and the window can still be recovered', () => {
    const { health, done, log, state, nextTurn } = rig();
    health.gone({ reason: 'crashed', exitCode: 11 });
    state.stays = false;
    nextTurn();
    expect(done).toEqual([]);
    expect(log.at(-1)).toMatchObject({ outcome: 'skipped' });
    // The person kept the window after all, and chose a File command.
    state.stays = true;
    expect(health.manualReload()).toBe(true);
    expect(done).toEqual(['reload']);
  });

  it('does nothing for a failure a new editor page took over before its turn (the dev server reloading)', () => {
    const { health, done, nextTurn } = rig();
    health.gone({ reason: 'crashed', exitCode: 11 });
    health.editorLoaded();
    nextTurn();
    expect(done).toEqual([]);
  });

  describe('a page that stops responding', () => {
    it('is ended after 30 seconds without responding, and loaded again once its end is reported', () => {
      const { health, done, log, advance, nextTurn } = rig();
      health.unresponsive();
      expect(log.at(-1)).toEqual({ event: 'unresponsive', outcome: 'watching', ms: 30_000 });
      advance(29_999);
      expect(done).toEqual([]);
      // Reported again while hung: the threshold runs from the first.
      health.unresponsive();
      advance(1);
      expect(done).toEqual(['kill']);
      // The end it was asked for is the hang, counted once.
      health.gone({ reason: 'killed', exitCode: 9 });
      nextTurn();
      expect(done).toEqual(['kill', 'reload']);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'reload', attempt: 1, ms: 30_000 });
    });

    it('is left alone when it responds again before the threshold', () => {
      const { health, done, advance } = rig();
      health.unresponsive();
      advance(20_000);
      health.responsive();
      advance(60_000);
      expect(done).toEqual([]);
    });

    it('is taken as ended when its end is never reported', () => {
      const { health, done, advance, nextTurn } = rig();
      health.unresponsive();
      advance(30_000);
      advance(5_000);
      nextTurn();
      expect(done).toEqual(['kill', 'reload']);
    });

    it('is not ended while the window is closing', () => {
      const { health, done, state, log, advance } = rig();
      health.unresponsive();
      state.stays = false;
      advance(30_000);
      expect(done).toEqual([]);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'skipped' });
    });

    it('stops being timed when a new editor page commits or the window goes', () => {
      const a = rig();
      a.health.unresponsive();
      a.health.editorLoaded();
      a.advance(60_000);
      expect(a.done).toEqual([]);
      const b = rig();
      b.health.unresponsive();
      b.health.dispose();
      expect(b.timers.size).toBe(0);
      b.advance(60_000);
      expect(b.done).toEqual([]);
    });
  });

  it('logs another process ending and leaves the window alone', () => {
    const { health, done, log, nextTurn } = rig();
    health.childGone({ type: 'GPU', reason: 'crashed', exitCode: 5 });
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([{ event: 'child-gone', outcome: 'logged', type: 'GPU', reason: 'crashed', exitCode: 5 }]);
  });

  it('shows the recovery screen once more when its own page fails, then asks natively, then stops', () => {
    const { health, done, crash, nextTurn } = rig();
    for (let i = 0; i < 4; i++) {
      crash();
      if (!health.halted) health.editorLoaded();
    }
    done.length = 0;
    health.gone({ reason: 'launch-failed', exitCode: 1 });
    nextTurn();
    expect(done).toEqual(['recovery']);
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: 'app://recovery/index.html', editor: false });
    nextTurn();
    expect(done).toEqual(['recovery', 'fallback']);
    health.gone({ reason: 'launch-failed', exitCode: 1 });
    nextTurn();
    expect(done).toEqual(['recovery', 'fallback']);
  });

  it('does nothing and logs nothing once the window has gone', () => {
    const { health, done, log, nextTurn } = rig();
    health.dispose();
    health.gone({ reason: 'crashed', exitCode: 11 });
    health.unresponsive();
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([]);
    expect(health.manualReload()).toBe(false);
  });

  it('keeps going when the crash log throws', () => {
    let reloads = 0;
    const health = createWindowHealth({
      mayRecover: () => true,
      reload: () => reloads++,
      kill: () => undefined,
      showRecovery: () => undefined,
      fallback: () => undefined,
      log: () => {
        throw new Error('disk full');
      },
      defer: (fn) => fn()
    });
    health.gone({ reason: 'crashed', exitCode: 11 });
    expect(reloads).toBe(1);
  });

  it('keeps no query or fragment of a URL in the log', () => {
    expect(loggedUrl('http://localhost:5173/index.html?project=/Users/me/site#x')).toBe('http://localhost:5173/index.html');
    expect(loggedUrl('data:text/html,<p>secret</p>')).toBe('data:');
    expect(loggedUrl('not a url?q=1')).toBe('not a url');
  });

  it('keeps the crash log bounded in the profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crash-log-'));
    try {
      const file = join(dir, 'logs', 'crashes.log');
      const crashLog = createMainLog({ file, maxBytes: 4096 });
      const { health, crash } = (() => {
        const h = createWindowHealth({
          mayRecover: () => true,
          reload: () => undefined,
          kill: () => undefined,
          showRecovery: () => undefined,
          fallback: () => undefined,
          log: (e) => crashLog.write('health', JSON.stringify(e)),
          defer: (fn) => fn()
        });
        return { health: h, crash: () => h.gone({ reason: 'crashed', exitCode: 11 }) };
      })();
      for (let i = 0; i < 500; i++) {
        crash();
        health.manualReload();
      }
      expect(statSync(file).size).toBeLessThanOrEqual(4096 + 512);
      expect(statSync(`${file}.1`).size).toBeLessThanOrEqual(4096 + 512);
      const last = readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '';
      expect(JSON.parse(last.slice(last.indexOf('] ') + 2))).toEqual({ event: 'reload', outcome: 'person' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the recovery screen (#4570)', () => {
  const failure: HealthFailure = { kind: 'gone', reason: 'oom', exitCode: 5 };

  it('says what went wrong, escaped, with Reload going to its own token', () => {
    const html = recoveryPage({
      failure: { kind: 'load-failed', code: -2, description: '<script>alert(1)</script>', url: 'app://editor/' },
      recent: [failure, { kind: 'hang', ms: 30_000 }],
      projectOpen: true,
      reloadHref: recoveryReloadUrl('tok"en'),
      build: 'SiteOrigin Builder 1.0.0'
    });
    expect(html).toContain('<h1>The editor stopped working</h1>');
    expect(html).toContain('href="app://recovery/reload?t=tok%22en"');
    expect(html).toContain('1. The editor&#39;s page ran out of memory (oom, exit code 5).');
    expect(html).toContain('2. The editor stopped responding for 30 seconds.');
    expect(html).toContain('Build: SiteOrigin Builder 1.0.0');
    expect(html).toContain('Your work is safe.');
    expect(html).not.toContain('<script>');
    expect(html).toContain('default-src &#39;none&#39;');
  });

  it('describes each kind of failure', () => {
    expect(describeFailure({ kind: 'load-failed', code: -102, description: 'ERR_CONNECTION_REFUSED', url: '' })).toBe(
      'The editor could not be loaded (ERR_CONNECTION_REFUSED, error -102).'
    );
    expect(describeFailure({ kind: 'gone', reason: 'something-new', exitCode: 3 })).toBe(
      "The editor's page ended (something-new, exit code 3)."
    );
  });

  it('asks natively, as the last way back, with Reload Editor as the default and Esc', () => {
    const q = crashQuestion(false, failure);
    expect(q.buttons).toEqual([...RECOVERY_BUTTONS]);
    expect(q.defaultId).toBe(0);
    expect(q.cancelId).toBe(0);
    expect(q.detail).toContain('Your projects are safe.');
    expect(q.detail).toContain('ran out of memory');
  });
});
