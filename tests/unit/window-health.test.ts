/**
 * The editor window's health (#4570): a crashed, hung or unloadable editor is loaded again on its own, up to 3 loads in
 * 60 seconds; past that, a crash loop, the recovery screen shows and nothing is loaded on its own until the person
 * asks. Every event goes to the crash log, which stays bounded.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMainLog } from '../../src/main/main-log';
import { createWindowHealth, loggedUrl, type HealthFailure, type HealthLogEntry } from '../../src/main/window-health';
import { describeFailure, recoveryPage, recoveryReloadUrl, crashQuestion } from '../../src/main/recovery-page';

function rig(opts: { hangMs?: number; killWaitMs?: number; confirmHang?: () => Promise<boolean> } = {}) {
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
  /** Four crashes, each loaded again but the last: the recovery screen shows. */
  const loop = () => {
    for (let i = 0; i < 4; i++) {
      crash();
      if (!health.halted) health.editorLoaded();
    }
  };
  return { health, done, shown, log, state, nextTurn, advance, crash, loop, timers };
}

/** Let the hang check's answer arrive. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const EDITOR = 'app://editor/index.html';

describe('window health (#4570)', () => {
  it('loads the editor again a turn after a crash, not at once', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'crashed', exitCode: 11 });
    expect(done).toEqual([]);
    nextTurn();
    expect(done).toEqual(['reload']);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'reload', attempt: 1, of: 3, reason: 'crashed', exitCode: 11 });
  });

  it('ignores a clean exit (the window closing), by its reason and not its exit code', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'clean-exit', exitCode: 1 });
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([{ event: 'gone', outcome: 'ignored', reason: 'clean-exit', exitCode: 1 }]);
    health.gone({ reason: 'crashed', exitCode: 0 });
    nextTurn();
    expect(done).toEqual(['reload']);
  });

  it('loads a main-frame load failure again, but ignores an aborted load (-3) by its code', () => {
    const { health, done, log, nextTurn } = rig();
    health.loadFailed({ code: -3, description: '', url: EDITOR, editor: true });
    nextTurn();
    expect(done).toEqual([]);
    expect(log[0]).toMatchObject({ event: 'load-failed', outcome: 'ignored', code: -3 });
    health.loadFailed({ code: -2, description: 'ERR_ABORTED', url: 'app://editor/index.html?x=1#y', editor: true });
    nextTurn();
    expect(done).toEqual(['reload']);
    expect(log.at(-1)).toMatchObject({ event: 'load-failed', outcome: 'reload', code: -2, url: 'app://editor/index.html' });
  });

  it('reloads 3 times in 60 seconds, then halts on the 4th failure and shows the recovery screen with what went wrong', () => {
    const { health, done, shown, log, crash, advance, nextTurn } = rig();
    crash();
    advance(1000);
    health.editorLoaded();
    health.loadFailed({ code: -6, description: 'ERR_FILE_NOT_FOUND', url: EDITOR, editor: true });
    nextTurn();
    advance(1000);
    health.editorLoaded();
    crash();
    expect(done).toEqual(['reload', 'reload', 'reload']);
    advance(1000);
    health.editorLoaded();
    crash();
    expect(done).toEqual(['reload', 'reload', 'reload', 'recovery']);
    expect(health.halted).toBe(true);
    expect(health.needsEditor).toBe(true);
    expect(shown[0].failure).toEqual({ kind: 'gone', reason: 'crashed', exitCode: 11 });
    expect(shown[0].recent.map((f) => f.kind)).toEqual(['gone', 'load-failed', 'gone', 'gone']);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'halted', attempt: 4, of: 3 });
    // Halted: nothing more is loaded on its own.
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    nextTurn();
    expect(done.filter((d) => d === 'reload')).toHaveLength(3);
  });

  it('starts the allowance afresh once its loads are more than 60 seconds old, one by one', () => {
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
    // The first load is now a full minute old: it no longer counts, so the editor is loaded again; the other two still do.
    second.advance(30_000);
    second.crash();
    second.health.editorLoaded();
    expect(second.done).toEqual(['reload', 'reload', 'reload', 'reload']);
    second.crash();
    expect(second.done.at(-1)).toBe('recovery');
  });

  it("the person's Reload loads the editor at once and resets the allowance", () => {
    const { health, done, log, crash, loop } = rig();
    loop();
    expect(health.halted).toBe(true);
    done.length = 0;
    expect(health.manualReload()).toBe(true);
    expect(done).toEqual(['reload']);
    expect(log.at(-1)).toEqual({ event: 'reload', outcome: 'person' });
    // The recovery screen shows until the editor commits; a second press meanwhile does nothing.
    expect(health.halted).toBe(true);
    expect(health.manualReload()).toBe(false);
    health.editorLoaded();
    expect(health.halted).toBe(false);
    expect(health.manualReload()).toBe(false);
    done.length = 0;
    for (let i = 0; i < 3; i++) {
      crash();
      health.editorLoaded();
    }
    expect(done).toEqual(['reload', 'reload', 'reload']);
  });

  it('a Reload whose load was called off can be pressed again, the recovery screen still showing', () => {
    const { health, done, loop } = rig();
    loop();
    done.length = 0;
    expect(health.manualReload()).toBe(true);
    // A redirect refused before the editor committed: the recovery screen is still there.
    health.loadFailed({ code: -3, description: 'ERR_ABORTED', url: EDITOR, editor: true });
    expect(health.halted).toBe(true);
    expect(health.manualReload()).toBe(true);
    expect(done).toEqual(['reload', 'reload']);
  });

  it('a File command while a crash waits loads the editor at once, and the crash is not loaded again after it', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'oom', exitCode: 0 });
    expect(health.needsEditor).toBe(true);
    expect(health.manualReload()).toBe(true);
    expect(done).toEqual(['reload']);
    nextTurn();
    expect(done).toEqual(['reload']);
    // The crash is still in the log.
    expect(log.map((e) => [e.event, e.outcome])).toEqual([
      ['reload', 'person'],
      ['gone', 'superseded']
    ]);
  });

  it('counts a load failure and the crash behind it once, in either order', () => {
    const a = rig();
    a.health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    a.health.gone({ reason: 'crashed', exitCode: 11 });
    a.nextTurn();
    expect(a.done).toEqual(['reload']);
    expect(a.log.map((e) => e.outcome)).toEqual(['coalesced', 'reload']);
    const b = rig();
    b.health.gone({ reason: 'crashed', exitCode: 11 });
    b.health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    b.nextTurn();
    expect(b.done).toEqual(['reload']);
    // Reported for a crashed page, a load failure is part of the crash.
    const c = rig();
    c.health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true, crashed: true });
    c.nextTurn();
    expect(c.done).toEqual([]);
    expect(c.log).toEqual([expect.objectContaining({ event: 'load-failed', outcome: 'coalesced' })]);
  });

  it('does nothing for a failure when the window is closing, and deals with the next one if the window stays', () => {
    const { health, done, log, state, nextTurn } = rig();
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    state.stays = false;
    nextTurn();
    expect(done).toEqual([]);
    expect(log.at(-1)).toMatchObject({ outcome: 'skipped' });
    // The person kept the window after all: a File command reaches it, as does a later failure.
    state.stays = true;
    expect(health.needsEditor).toBe(true);
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    nextTurn();
    expect(done).toEqual(['reload']);
  });

  it('does nothing for a failure a new editor page took over before its turn (the dev server reloading)', () => {
    const { health, done, log, nextTurn } = rig();
    health.gone({ reason: 'crashed', exitCode: 11 });
    health.editorLoaded();
    nextTurn();
    expect(done).toEqual([]);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'superseded' });
    // A failure after it is its own.
    health.gone({ reason: 'crashed', exitCode: 11 });
    nextTurn();
    expect(done).toEqual(['reload']);
  });

  describe('a page that stops responding', () => {
    it('is ended after 30 seconds without responding, and loaded again once its end is reported', async () => {
      const { health, done, log, advance, nextTurn, timers } = rig();
      health.unresponsive();
      expect(log.at(-1)).toEqual({ event: 'unresponsive', outcome: 'watching', ms: 30_000 });
      advance(29_999);
      await settle();
      expect(done).toEqual([]);
      // Reported again while hung: the threshold runs from the first, and only one is timed.
      health.unresponsive();
      advance(1);
      await settle();
      expect(done).toEqual(['kill']);
      // The end it was asked for is the hang, counted once.
      health.gone({ reason: 'killed', exitCode: 9 });
      nextTurn();
      expect(done).toEqual(['kill', 'reload']);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'reload', attempt: 1, ms: 30_000 });
      health.editorLoaded();
      expect(timers.size).toBe(0);
      advance(60_000);
      await settle();
      expect(done).toEqual(['kill', 'reload']);
    });

    it('is left alone when it responds again before the threshold', async () => {
      const { health, done, advance } = rig();
      health.unresponsive();
      advance(20_000);
      health.responsive();
      advance(60_000);
      await settle();
      expect(done).toEqual([]);
    });

    it('can be loaded again by a File command while it is being ended, and its end then counts once', async () => {
      const { health, done, log, advance, nextTurn } = rig();
      health.unresponsive();
      advance(30_000);
      await settle();
      expect(done).toEqual(['kill']);
      expect(health.needsEditor).toBe(true);
      expect(health.manualReload()).toBe(true);
      expect(done).toEqual(['kill', 'reload']);
      // The ended page's end, reported now, is a failure of the page being loaded: it is loaded again, once.
      health.gone({ reason: 'killed', exitCode: 9 });
      nextTurn();
      expect(done).toEqual(['kill', 'reload', 'reload']);
      expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'reload', attempt: 1 });
    });

    it('is taken as ended when its end is not reported within 5 seconds, even if it responds meanwhile', async () => {
      const { health, done, log, advance, nextTurn } = rig();
      health.unresponsive();
      advance(30_000);
      await settle();
      expect(done).toEqual(['kill']);
      health.responsive();
      advance(4_999);
      nextTurn();
      expect(done).toEqual(['kill']);
      advance(1);
      nextTurn();
      expect(done).toEqual(['kill', 'reload']);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'reload', attempt: 1 });
      // Its end, reported late, is a failure of its own, within the allowance.
      health.gone({ reason: 'killed', exitCode: 9 });
      nextTurn();
      expect(done).toEqual(['kill', 'reload', 'reload']);
      expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'reload', attempt: 2 });
    });

    it('is not loaded a second time by a File command while a load of the editor is under way', async () => {
      const { health, done, loop, advance } = rig();
      loop();
      expect(health.manualReload()).toBe(true);
      // The recovery screen, still showing while the editor loads, stops responding and is ended.
      health.unresponsive();
      advance(30_000);
      await settle();
      expect(done.at(-1)).toBe('kill');
      expect(health.manualReload()).toBe(false);
    });

    it('is not ended when the page fails while the editor is being asked, nor when the window starts closing', async () => {
      let answer!: (hung: boolean) => void;
      const a = rig({ confirmHang: () => new Promise<boolean>((r) => (answer = r)) });
      a.health.unresponsive();
      a.advance(30_000);
      // The page crashes while it is being asked, and is loaded again; the old question's answer comes after.
      a.crash();
      expect(a.done).toEqual(['reload']);
      answer(true);
      await settle();
      expect(a.done).toEqual(['reload']);

      const b = rig({ confirmHang: () => new Promise<boolean>((r) => (answer = r)) });
      b.health.unresponsive();
      b.advance(30_000);
      // A close is asked for while the editor is being asked: ending it would close the window under the person.
      b.state.stays = false;
      answer(true);
      await settle();
      expect(b.done).toEqual([]);
      expect(b.log.at(-1)).toMatchObject({ event: 'hang', outcome: 'skipped' });
      // Watched again: the person waits, and the window stays.
      b.state.stays = true;
      b.advance(30_000);
      answer(true);
      await settle();
      expect(b.done).toEqual(['kill']);
    });

    it('ignores a clean exit while ending it', async () => {
      const { health, done, advance, nextTurn } = rig();
      health.unresponsive();
      advance(30_000);
      await settle();
      health.gone({ reason: 'clean-exit', exitCode: 0 });
      nextTurn();
      expect(done).toEqual(['kill']);
    });

    it('is not ended while the window may be closing, and is watched again in case it stays', async () => {
      const { health, done, state, log, advance } = rig();
      health.unresponsive();
      state.stays = false;
      advance(30_000);
      await settle();
      expect(done).toEqual([]);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'skipped' });
      // The person chose Wait: the window stays, still not responding.
      state.stays = true;
      advance(30_000);
      await settle();
      expect(done).toEqual(['kill']);
    });

    it('is not ended when the editor itself still runs (a frame of another process hung)', async () => {
      let editorHung = false;
      const { health, done, log, advance } = rig({ confirmHang: async () => editorHung });
      health.unresponsive();
      advance(30_000);
      await settle();
      expect(done).toEqual([]);
      expect(log.at(-1)).toMatchObject({ event: 'hang', outcome: 'ignored', page: 'frame' });
      // Watched again while the window says it does not respond: the editor hangs too.
      editorHung = true;
      advance(30_000);
      await settle();
      expect(done).toEqual(['kill']);
    });

    it('stops being timed when a new editor page commits or the window goes', async () => {
      const a = rig();
      a.health.unresponsive();
      a.health.editorLoaded();
      a.advance(60_000);
      await settle();
      expect(a.done).toEqual([]);
      const b = rig();
      b.health.unresponsive();
      b.advance(10_000);
      b.health.dispose();
      expect(b.timers.size).toBe(0);
      b.advance(60_000);
      await settle();
      expect(b.done).toEqual([]);
    });
  });

  it('logs another process ending and leaves the window alone', () => {
    const { health, done, log, nextTurn } = rig();
    health.childGone({ type: 'Utility', reason: 'crashed', exitCode: 5, name: 'Audio Service', serviceName: 'audio.mojom.AudioService' });
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([
      {
        event: 'child-gone',
        outcome: 'logged',
        type: 'Utility',
        reason: 'crashed',
        exitCode: 5,
        name: 'Audio Service',
        serviceName: 'audio.mojom.AudioService'
      }
    ]);
  });

  it('asks natively when the recovery screen itself fails, once', () => {
    const { health, done, log, loop, nextTurn } = rig();
    loop();
    done.length = 0;
    // The editor's page ending as the screen replaces it is not the screen failing.
    health.gone({ reason: 'crashed', exitCode: 11 });
    nextTurn();
    expect(done).toEqual([]);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'coalesced' });
    // The screen's own load failed, and the crash it failed in.
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: 'app://recovery/index.html', editor: false });
    health.recoveryShown();
    health.gone({ reason: 'launch-failed', exitCode: 1 });
    nextTurn();
    expect(done).toEqual(['fallback']);
    health.gone({ reason: 'launch-failed', exitCode: 1 });
    nextTurn();
    expect(done).toEqual(['fallback']);
    expect(log.at(-1)).toMatchObject({ event: 'gone', outcome: 'logged', page: 'recovery' });
    // Reload from the question loads the editor, the allowance afresh.
    expect(health.manualReload()).toBe(true);
    expect(done).toEqual(['fallback', 'reload']);
  });

  it('asks natively when the recovery screen, once shown, ends or stops responding', async () => {
    const a = rig();
    a.loop();
    a.done.length = 0;
    a.health.recoveryShown();
    a.health.gone({ reason: 'crashed', exitCode: 11 });
    a.nextTurn();
    expect(a.done).toEqual(['fallback']);

    const b = rig();
    b.loop();
    b.done.length = 0;
    b.health.recoveryShown();
    b.health.unresponsive();
    b.advance(29_999);
    b.nextTurn();
    expect(b.done).toEqual([]);
    b.advance(1);
    b.nextTurn();
    await settle();
    expect(b.done).toEqual(['fallback']);
    expect(b.log.at(-1)).toMatchObject({ event: 'hang', outcome: 'fallback', page: 'recovery' });
  });

  it('a second Reload does not replace an automatic load already under way while the recovery screen shows', () => {
    const { health, done, loop, nextTurn } = rig();
    loop();
    done.length = 0;
    expect(health.manualReload()).toBe(true);
    // That load fails before the editor commits, and is loaded again on its own: the screen still shows.
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    nextTurn();
    expect(done).toEqual(['reload', 'reload']);
    expect(health.halted).toBe(true);
    expect(health.manualReload()).toBe(false);
    expect(done).toEqual(['reload', 'reload']);
  });

  it('shows nothing for the recovery screen failing once the app is quitting', () => {
    const { health, done, state, loop, nextTurn } = rig();
    loop();
    done.length = 0;
    health.gone({ reason: 'crashed', exitCode: 11 });
    state.stays = false;
    nextTurn();
    expect(done).toEqual([]);
  });

  it('does nothing and logs nothing once the window has gone', () => {
    const { health, done, log, nextTurn } = rig();
    health.dispose();
    health.gone({ reason: 'crashed', exitCode: 11 });
    health.loadFailed({ code: -2, description: 'ERR_FAILED', url: EDITOR, editor: true });
    health.unresponsive();
    health.responsive();
    health.childGone({ type: 'GPU', reason: 'crashed', exitCode: 5 });
    health.editorLoaded();
    nextTurn();
    expect(done).toEqual([]);
    expect(log).toEqual([]);
    expect(health.manualReload()).toBe(false);
  });

  it('keeps going when the crash log throws', () => {
    let reloads = 0;
    let tried = 0;
    const health = createWindowHealth({
      mayRecover: () => true,
      reload: () => reloads++,
      kill: () => undefined,
      showRecovery: () => undefined,
      fallback: () => undefined,
      log: () => {
        tried++;
        throw new Error('disk full');
      },
      defer: (fn) => fn()
    });
    health.gone({ reason: 'crashed', exitCode: 11 });
    expect(tried).toBe(1);
    expect(reloads).toBe(1);
  });

  it('keeps no query or fragment of a URL in the log', () => {
    expect(loggedUrl('http://localhost:5173/index.html?project=/Users/me/site#x')).toBe('http://localhost:5173/index.html');
    expect(loggedUrl('http://localhost:5173/index.html#/Users/me/site')).toBe('http://localhost:5173/index.html');
    expect(loggedUrl('data:text/html,<p>secret</p>')).toBe('data:');
    expect(loggedUrl('not a url#frag')).toBe('not a url');
  });

  it('keeps the crash log bounded in the profile, with every kind of event in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crash-log-'));
    try {
      const file = join(dir, 'logs', 'crashes.log');
      const crashLog = createMainLog({ file, maxBytes: 4096 });
      const health = createWindowHealth({
        mayRecover: () => true,
        reload: () => undefined,
        kill: () => undefined,
        showRecovery: () => undefined,
        fallback: () => undefined,
        log: (e) => crashLog.write('health', JSON.stringify(e)),
        defer: (fn) => fn()
      });
      for (let i = 0; i < 500; i++) {
        health.gone({ reason: 'crashed', exitCode: 11 });
        // Every fourth crash halts, and the person reloads: the editor commits, and the allowance starts afresh.
        if (health.manualReload()) health.editorLoaded();
      }
      health.childGone({ type: 'GPU', reason: 'crashed', exitCode: 5 });
      expect(statSync(file).size).toBeLessThanOrEqual(4096 + 512);
      expect(statSync(`${file}.1`).size).toBeLessThanOrEqual(4096 + 512);
      expect(existsSync(`${file}.2`)).toBe(false);
      const entries = (readFileSync(`${file}.1`, 'utf8') + readFileSync(file, 'utf8'))
        .trim()
        .split('\n')
        .filter((l) => l.includes(' [health] '))
        .map((l) => JSON.parse(l.slice(l.indexOf('] ') + 2)) as HealthLogEntry);
      expect(new Set(entries.map((e) => `${e.event}:${e.outcome}`))).toEqual(
        new Set(['gone:reload', 'gone:halted', 'reload:person', 'loaded:logged', 'child-gone:logged'])
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the recovery screen (#4570)', () => {
  const failure: HealthFailure = { kind: 'gone', reason: 'oom', exitCode: 5 };

  it('says what went wrong, escaped, with Reload going to its own token', () => {
    const html = recoveryPage({
      failure,
      recent: [
        { kind: 'load-failed', code: -2, description: '<script>alert(1)</script>', url: 'app://editor/' },
        failure,
        { kind: 'hang', ms: 30_000 }
      ],
      projectOpen: true,
      reloadHref: recoveryReloadUrl('tok"en'),
      build: 'SiteOrigin Builder 1.0.0'
    });
    expect(html).toContain('<h1>The editor stopped working</h1>');
    expect(html).toContain('href="app://recovery/reload?t=tok%22en"');
    expect(html).toContain('1. The editor could not be loaded (&lt;script&gt;alert(1)&lt;/script&gt;, error -2).');
    expect(html).toContain('2. The editor&#39;s page ran out of memory (oom, exit code 5).');
    expect(html).toContain('3. The editor stopped responding for 30 seconds.');
    expect(html).toContain('Build: SiteOrigin Builder 1.0.0');
    expect(html).toContain('Your work is safe.');
    expect(html).not.toContain('<script');
    expect(html).toContain('default-src &#39;none&#39;');
  });

  it('describes each kind of failure', () => {
    expect(describeFailure({ kind: 'load-failed', code: -102, description: 'ERR_CONNECTION_REFUSED', url: '' })).toBe(
      'The editor could not be loaded (ERR_CONNECTION_REFUSED, error -102).'
    );
    expect(describeFailure({ kind: 'load-failed', code: -6, description: '', url: '' })).toBe(
      'The editor could not be loaded (no description, error -6).'
    );
    expect(describeFailure({ kind: 'gone', reason: 'something-new', exitCode: 3 })).toBe(
      "The editor's page ended (something-new, exit code 3)."
    );
  });

  it('asks natively, as the last way back, with Reload Editor as the default and Esc', () => {
    const q = crashQuestion(false, failure);
    expect(q.buttons).toEqual(['Reload Editor', 'Close Window']);
    expect(q.defaultId).toBe(0);
    expect(q.cancelId).toBe(0);
    expect(q.detail).toContain('Your projects are safe.');
    expect(q.detail).toContain('ran out of memory');
  });
});
