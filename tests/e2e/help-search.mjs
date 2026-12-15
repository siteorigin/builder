// Studio Help search in the built app (#5813): launching, listing and reading start no search thread; the first search
// starts one, which the editor and the main process keep running through; and quitting ends the app at once, with a search
// thread waiting out its three idle minutes and with a search still under way. What a search costs and leaves behind is
// measured by `npm run perf:help`. Threads are seen by the tasks sent to them, from before the app's own code runs.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp } from '../driver/session.ts';
import { launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('help-search');

/**
 * Loaded into the app's main process before its code. It counts every thread made and every one sent a task (a search
 * thread started ahead of any search is one that was made and never sent any), and follows the threads sent Help's
 * searches. `onSent` runs once, in the turn a search is sent, before its answer can come.
 */
const WATCH = `
{
  const { Worker } = require('node:worker_threads');
  const seen = (globalThis.__helpThreads = { made: 0, tasked: 0, started: 0, exited: 0, sent: 0, answered: 0 });
  require('node:diagnostics_channel').subscribe('worker_threads', () => seen.made++);
  const tasked = new WeakSet();
  const searching = new WeakSet();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    const sent = post.call(this, message, ...rest);
    if (typeof message?.task !== 'string') return sent;
    if (!tasked.has(this)) seen.tasked++;
    tasked.add(this);
    if (message.task !== 'help-search') return sent;
    seen.sent++;
    if (!searching.has(this)) {
      searching.add(this);
      seen.started++;
      this.once('exit', () => seen.exited++);
      this.on('message', () => seen.answered++);
    }
    const act = globalThis.__onSent;
    globalThis.__onSent = null;
    act?.();
    return sent;
  };
}
`;
const watch = join(WORK, 'watch.cjs');
writeFileSync(watch, WATCH);
const start = () => launch(WORK, {}, {}, (opts) => launchApp({ ...opts, preload: watch }));

const threads = (app) => app.evaluate(() => globalThis.__helpThreads);
const search = (win, requestId) =>
  win.evaluate((id) => window.builder.help.search({ requestId: id, text: 'bring across my old blog', locale: 'en' }), requestId);

/** Runs `ask`, which has the app quit, and gives how long the app then took to end: by itself, and cleanly. */
async function quitting(app, ask) {
  const child = app.process();
  const ended = new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })));
  const asked = performance.now();
  // Its answer can be lost with the app.
  void ask().catch(() => undefined);
  assert.deepEqual(await withTimeout(ended, 20_000, 'quitting'), { code: 0, signal: null }, 'the app ended by itself, cleanly');
  return performance.now() - asked;
}

let { app, win, errors } = await start();

step('launching, listing Help and reading articles start no search thread');
{
  assert.equal((await threads(app)).started, 0);
  const listed = await win.evaluate(() => window.builder.help.list('en'));
  assert.equal(listed.status, 'ok');
  assert.ok(listed.sections.length > 0);
  for (const { ref } of listed.sections) {
    const read = await win.evaluate((r) => window.builder.help.read(r, 'en'), ref);
    assert.equal(read.status, 'ok', ref);
  }
  const { made, tasked, started } = await threads(app);
  assert.equal(started, 0);
  assert.equal(made, tasked, 'every thread so far was made for a task of something else');
}

step('a first search holds up neither the editor nor the main process');
{
  // The main process's event loop, timed from before the search is asked for to its thread's answer.
  await app.evaluate(() => {
    const seen = globalThis.__helpThreads;
    const loop = (globalThis.__helpLoop = { turns: 0, longest: 0 });
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      loop.longest = Math.max(loop.longest, now - last);
      last = now;
      if (seen.sent) loop.turns++;
      if (seen.answered) clearInterval(timer);
    }, 1);
  });
  const editor = await win.evaluate(async () => {
    const channel = new MessageChannel();
    const turn = () =>
      new Promise((done) => {
        channel.port1.onmessage = done;
        channel.port2.postMessage(null);
      });
    let answer = null;
    const started = performance.now();
    void window.builder.help.search({ requestId: 'first', text: 'bring across my old blog', locale: 'en' }).then((a) => (answer = a));
    let turns = 0;
    let longest = 0;
    let last = started;
    while (!answer && last - started < 20_000) {
      await turn();
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      turns++;
    }
    channel.port1.close();
    return { answer, ms: last - started, turns, longest };
  });
  const held = await app.evaluate(() => globalThis.__helpLoop);
  assert.equal(editor.answer?.status, 'ok');
  assert.ok(
    editor.answer.hits.some((h) => h.ref.startsWith('importing.wordpress')),
    'the search finds the WordPress article by meaning'
  );
  // A hold-up someone would see. A busy machine can take a process off its core for some tens of milliseconds.
  for (const [what, { turns, longest }] of Object.entries({ 'the editor': editor, 'the main process': held })) {
    assert.ok(turns > 1, `${what} ran on while the search did: ${turns} turns`);
    assert.ok(longest < 250, `${what} was held up for ${longest.toFixed(0)} ms`);
  }
  const ms = (x) => `${x.toFixed(1)} ms`;
  console.log(`  cold search ${ms(editor.ms)}; longest turn ${ms(editor.longest)} in the editor, ${ms(held.longest)} in the main process`);
  const { made, tasked, started, exited } = await threads(app);
  assert.deepEqual({ started, exited }, { started: 1, exited: 0 });
  assert.ok(made > 0, 'threads are counted as they are made');
  assert.equal(made, tasked);
}

step('quitting ends the app while a search thread waits out its idle time');
{
  await search(win, 'again');
  const { started, exited } = await threads(app);
  assert.deepEqual({ started, exited }, { started: 1, exited: 0 });
  assert.deepEqual(errors, []);
  const ms = await quitting(app, () => app.evaluate(({ app }) => app.quit()));
  console.log(`  ended in ${ms.toFixed(0)} ms`);
}

({ app, win, errors } = await start());

step('quitting ends the app while its first search is still loading');
{
  assert.equal((await threads(app)).started, 0);
  // In the turn the search is sent to its new thread, which has everything still to load.
  await app.evaluate(({ app }) => void (globalThis.__onSent = () => app.quit()));
  await quitting(app, () => search(win, 'loading'));
}

cleanup();
console.log('\nhelp-search: all checks passed');
