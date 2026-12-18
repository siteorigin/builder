// Opt-in native test. Use a verified copy of a real installation, or download the
// pinned files from R2. The project's normal E2E pass never downloads weights.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readdirSync, renameSync, openSync, readSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { MockOpenAIServer } from '../unit/mock-openai-server.ts';
import { launchDevice } from './fixtures/device-app.mjs';
import { headingChat } from './fixtures/heading-chat.mjs';
import { eventually, scratch, step } from './harness.mjs';

const live = process.env.SITEORIGIN_TEST_MODEL_DOWNLOADS === '1';
const source = process.env.SITEORIGIN_TEST_MODEL_ROOT;
const checkAlternatives = Boolean(source) && !live && process.env.SITEORIGIN_TEST_MODEL_PRECISIONS === '1';
const recovery = live && process.env.SITEORIGIN_TEST_MODEL_RECOVERY === '1';
if (!live && !source) {
  console.log(
    'Skipping the native editor test. Set SITEORIGIN_TEST_MODEL_ROOT to an editor-models folder or SITEORIGIN_TEST_MODEL_DOWNLOADS=1 to fetch the preview.'
  );
} else {
  const { WORK, SHOTS, cleanup } = scratch('editor-models');
  const folder = join(WORK, 'userdata', 'editor-models');
  const server = await new MockOpenAIServer().start();
  const sizes = ['local-0.8b', 'local-2b', 'local-4b'];
  const largest = sizes.at(-1);
  let session;
  const pin = (target) => {
    const paths = readdirSync(join(folder, target));
    assert.equal(paths.length, 1);
    assert.match(paths[0], /^[a-f0-9]{24}$/u);
    return join(folder, target, paths[0]);
  };
  // Hidden Electron windows on Windows can report a visible DOM before the
  // compositor has produced its first frame. Still require a real capture.
  const screenshot = async (name) =>
    eventually(async () => {
      const png = await session.win.screenshot({ path: join(SHOTS, 'editor-' + name + '.png'), timeout: 5000 });
      assert.ok(png.length > 0);
    });
  const open = async (download) => {
    session = await launchDevice(WORK, {
      SITEORIGIN_HOSTED_AI_URL: new URL(server.baseURL).origin,
      SITEORIGIN_HEADLESS: '1',
      SITEORIGIN_TEST_MODEL_DOWNLOADS: download ? '1' : '0',
      ...(!download ? { SITEORIGIN_MODEL_DOWNLOAD_KEY: 'disabled' } : {})
    });
    const { app, win } = session;
    if (!download) {
      // Deny external connections, including a new download. Allow the local
      // Svelte preview. The loopback server counts unwanted provider calls.
      await app.evaluate(({ session }) => {
        globalThis.externalRequests = [];
        session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, ({ url }, next) => {
          const host = new URL(url).hostname;
          if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return next({});
          globalThis.externalRequests.push(host);
          next({ cancel: true });
        });
      });
    }
    await win.waitForSelector('.welcome');
    await win.getByRole('button', { name: /^Offline editor/ }).waitFor({ timeout: 15000 });
  };
  const finish = async () => {
    const { app, errors } = session;
    assert.deepEqual(errors, []);
    assert.equal(server.requests.length, 0);
    await app.close();
    session = null;
  };
  const status = async () => session.win.evaluate(() => window.builder.app.editorModels());
  const row = (target) => session.win.locator('[data-editor-model="' + target + '"]');
  const advanced = async () => {
    const panel = session.win.locator('.editor-model-options');
    if (!(await panel.evaluate((el) => el.open))) await panel.locator('summary').click();
  };
  const choose = async (target, precision) => {
    if ((await row(target).getAttribute('data-precision')) === precision) return;
    await advanced();
    const title = await row(target).locator('.editor-model-title strong').innerText();
    await session.win.getByLabel('Precision for ' + title, { exact: true }).selectOption(precision);
    await eventually(async () => assert.equal(await row(target).getAttribute('data-precision'), precision));
  };
  const profile = (target, precision = 'q6') => row(target).locator('[data-editor-precision="' + precision + '"]');
  const find = (s, target, precision = 'q6') => s.models.find((m) => m.target === target && m.precision === precision);
  const action = async (target, verb, precision = 'q6') => {
    if (!(await profile(target, precision).count())) await choose(target, precision);
    await profile(target, precision)
      .getByRole('button', { name: new RegExp('^' + verb) })
      .click({ timeout: 15000 });
  };
  const ready = async (target, phase, timeout = 120000, precision = 'q6') => {
    const then = Date.now();
    let last = 0;
    while (Date.now() - then < timeout) {
      const s = await status();
      const info = find(s, target, precision);
      assert.ok(info, s.unavailable);
      assert.notEqual(info.phase, 'error', info.error);
      if (Date.now() - last >= 30000 || info.phase === phase) {
        console.log(target, info.phase, info.received, info.backend ?? '', Date.now() - then, 'ms');
        last = Date.now();
      }
      if (info.phase === phase) {
        if (phase === 'ready') {
          assert.equal(s.active, target);
          assert.equal(s.activePrecision, precision);
        }
        return;
      }
      await session.win.waitForTimeout(250);
    }
    assert.fail(target + ' never became ' + phase);
  };
  const settings = async () => {
    const { win } = session;
    await win.getByRole('button', { name: /^Offline editor/ }).click();
    await row(sizes[0]).waitFor();
    assert.equal(await win.locator('[data-editor-model]').count(), sizes.length);
    assert.equal(await win.locator('.editor-model-intro > strong').innerText(), 'SiteOrigin Studio One');
    const { memory } = await status();
    assert.ok(memory.total > 0 && memory.available >= 0 && memory.available <= memory.total);
    assert.match(await win.locator('.editor-model-memory').innerText(), /GB of memory.*available/u);
    for (const [target, size] of [
      ['local-0.8b', '0.8B'],
      ['local-2b', '2B'],
      ['local-4b', '4B']
    ]) {
      assert.equal(await row(target).locator('.editor-model-title strong').innerText(), 'Studio One ' + size);
      assert.ok((await row(target).innerText()).includes('Qwen3.5 ' + size));
      await row(target).scrollIntoViewIfNeeded();
      const layout = await row(target).evaluate((card) => {
        const box = card.getBoundingClientRect();
        const fits = [...card.querySelectorAll('button, .editor-model-title, .editor-model-size')].every((el) => {
          const rect = el.getBoundingClientRect();
          return rect.left >= box.left - 1 && rect.right <= box.right + 1;
        });
        return fits && card.scrollWidth <= card.clientWidth + 1 && box.height > 0 && box.top < innerHeight && box.bottom > 0;
      });
      assert.ok(layout, 'The controls must fit inside the ' + size + ' model row');
    }
    assert.match(await win.locator('.editor-models').innerText(), /Apache 2\.0/u);
  };
  const edit = async (target, restarted, label, precision = 'q6') => {
    const { win } = session;
    const stamp = target + '-' + (label ?? (restarted ? 'restart' : 'first'));
    const { initial, hero, heading, snapshot, send, messages } = await headingChat(win, join(WORK, stamp));
    const thinking = win.getByRole('switch', { name: 'Thinking', exact: true });
    await thinking.waitFor();
    if (target === sizes[0] && !restarted && !label) {
      assert.equal(await thinking.getAttribute('aria-checked'), 'true');
      assert.equal(await win.evaluate(async () => (await window.builder.app.getSettings()).ai.editorThinking), true);
      await thinking.click();
    }
    await eventually(async () => assert.equal(await thinking.getAttribute('aria-checked'), 'false'));
    assert.equal(await win.evaluate(async () => (await window.builder.app.getSettings()).ai.editorThinking), false);
    const text = 'Homes with room to breathe';
    const start = Date.now();
    const answer = await send('Use “Homes with room to breathe” as the new text for this heading.');
    assert.equal(answer.status, 'completed', answer.summary);
    const last = (await messages()).at(-1);
    assert.equal(last.model.provider, 'local');
    assert.equal(last.model.id, 'siteorigin-qwen3.5-' + target.slice(6));
    assert.equal(last.model.label, 'Studio One ' + target.slice(6).toUpperCase());
    assert.equal(answer.canUndo, true);
    assert.equal(find(await status(), target, precision).inMemory, true);
    assert.equal((await status()).activePrecision, precision);
    assert.equal(answer.usage?.reasoningTokens, undefined);
    const expected = structuredClone(initial);
    hero(expected).props.heading = text;
    assert.deepEqual(await snapshot(), expected);
    await eventually(async () => assert.equal(await heading.innerText(), text));
    console.log(stamp, 'changed just the selected heading in', Date.now() - start, 'ms');
    await screenshot(stamp);
    await win.getByRole('button', { name: 'Undo all', exact: true }).click();
    await eventually(async () => assert.deepEqual(await snapshot(), initial));
    if (restarted) {
      const before = (await messages()).length;
      await win.fill('.composer textarea', 'Make this heading red.');
      await win.locator('.composer textarea').press('Enter');
      await win.locator('button.run-stop').click({ timeout: 15000 });
      await eventually(async () => {
        const list = await messages();
        assert.ok(list.length > before && list.at(-1)?.result);
        assert.notEqual(list.at(-1).result.status, 'completed');
      }, 30000);
      assert.deepEqual(await snapshot(), initial);
      assert.deepEqual(await session.app.evaluate(() => globalThis.externalRequests.filter((host) => host.includes('studio-models'))), []);
    }
    assert.equal(server.requests.length, 0);
    await win.evaluate(() => window.builder.projects.close());
    await win.waitForSelector('.welcome');
  };

  const checkOfflineTools = async (target) => {
    const { win } = session;
    const checkLocal = (last) => {
      assert.equal(last.model.provider, 'local');
      assert.equal(last.model.id, 'siteorigin-qwen3.5-' + target.slice(6));
      assert.equal(server.requests.length, 0);
    };
    const close = async () => {
      await win.evaluate(() => window.builder.projects.close());
      await win.waitForSelector('.welcome');
    };
    step('edit the selected heading in French offline with ' + target);
    {
      const { initial, hero, heading, snapshot, send, messages } = await headingChat(win, join(WORK, target + '-french'));
      const expected = structuredClone(initial);
      hero(expected).props.heading = 'Des pièces à vivre';
      const answer = await send('Remplace le titre sélectionné par « Des pièces à vivre ».');
      assert.equal(answer.status, 'completed', answer.summary);
      checkLocal((await messages()).at(-1));
      assert.deepEqual(await snapshot(), expected);
      await eventually(async () => assert.equal(await heading.innerText(), hero(expected).props.heading));
      await screenshot(target + '-french');
      await win.getByRole('button', { name: 'Undo all', exact: true }).click();
      await eventually(async () => assert.deepEqual(await snapshot(), initial));
      await close();
    }
    step(`change the color, check the computed CSS and undo with ${target}`);
    {
      const { initial, hero, heading, snapshot, send, messages } = await headingChat(win, join(WORK, target + '-colour'));
      const colour = () => heading.evaluate((el) => getComputedStyle(el).color);
      const original = await colour();
      const answer = await send('For this title use #254A70 for the lettering. The words are staying.');
      assert.equal(answer.status, 'completed', answer.summary);
      checkLocal((await messages()).at(-1));
      const after = await snapshot();
      const expected = structuredClone(initial);
      const stored = hero(after).overrides?.heading?.base?.color;
      assert.equal(stored?.toLowerCase(), '#254a70');
      const part = ((hero(expected).overrides ??= {}).heading ??= {});
      (part.base ??= {}).color = stored;
      assert.deepEqual(after, expected);
      await eventually(async () => assert.equal(await colour(), 'rgb(37, 74, 112)'));
      await screenshot(target + '-colour');
      await win.getByRole('button', { name: 'Undo all', exact: true }).click();
      await eventually(async () => assert.deepEqual(await snapshot(), initial));
      await eventually(async () => assert.equal(await colour(), original));
      await close();
    }
    step('answer a question about Home without editing anything with ' + target);
    {
      const { initial, snapshot, send, messages } = await headingChat(win, join(WORK, target + '-ask'));
      await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
      await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
      await win.getByRole('button', { name: /^What your next message does: Ask/ }).waitFor();
      const answer = await send('What exactly does the second button in the opening section of Home say? Give me only its label.');
      assert.equal(answer.status, 'no-changes', answer.summary);
      const last = (await messages()).at(-1);
      checkLocal(last);
      assert.equal(last.text.trim(), 'About the studio');
      assert.deepEqual(await snapshot(), initial);
      assert.equal(answer.usage?.reasoningTokens, undefined);
      await screenshot(target + '-ask');
      const thinking = win.getByRole('switch', { name: 'Thinking', exact: true });
      await thinking.waitFor();
      assert.equal(await thinking.getAttribute('aria-checked'), 'false');
      await thinking.click();
      await eventually(async () => assert.equal(await thinking.getAttribute('aria-checked'), 'true'));
      assert.equal(await win.evaluate(async () => (await window.builder.app.getSettings()).ai.editorThinking), true);
      await close();
    }
    step(`remember Thinking for a new offline chat, edit and undo with ${target}`);
    {
      const { initial, hero, snapshot, send, messages } = await headingChat(win, join(WORK, target + '-thinking'));
      const thinking = win.getByRole('switch', { name: 'Thinking', exact: true });
      await thinking.waitFor();
      assert.equal(await thinking.getAttribute('aria-checked'), 'true');
      const answer = await send('Use “Homes with room to breathe” as the new text for this heading.');
      assert.equal(answer.status, 'completed', answer.summary);
      const last = (await messages()).at(-1);
      checkLocal(last);
      assert.ok(answer.usage?.reasoningTokens > 0 && answer.usage.reasoningTokens <= answer.usage.outputTokens);
      assert.equal(
        answer.usage.reasoningTokens,
        answer.usage.turns.reduce((total, t) => total + (t?.reasoningTokens ?? 0), 0)
      );
      assert.doesNotMatch(JSON.stringify(last), /<\/?think>|reasoning_content/);
      const expected = structuredClone(initial);
      hero(expected).props.heading = 'Homes with room to breathe';
      assert.deepEqual(await snapshot(), expected);
      await screenshot(target + '-thinking');
      await win.getByRole('button', { name: 'Undo all', exact: true }).click();
      await eventually(async () => assert.deepEqual(await snapshot(), initial));
      await thinking.click();
      await eventually(async () => assert.equal(await thinking.getAttribute('aria-checked'), 'false'));
      await close();
    }
  };

  const checkPrecisions = async () => {
    // Selecting a download preview must never change what runs in Chat.
    step('choose memory preferences without changing models');
    const change = async (name, value, key) => {
      await advanced();
      const select = session.win.getByLabel(name, { exact: true });
      await select.selectOption(String(value), { timeout: 120000 });
      await eventually(async () => {
        const s = await status();
        assert.equal(s[key], value);
        assert.equal(await select.inputValue(), String(value));
        assert.equal(await select.isEnabled(), true);
      }, 120000);
    };
    await settings();
    await change('Memory target', 2, 'memoryTarget');
    await ready(largest, 'ready');
    assert.equal((await status()).resolvedPerformance, 'compact');
    await change('Working memory', 'compact', 'performance');
    await screenshot('options');
    await session.win.keyboard.press('Escape');
    await finish();
    await open(false);
    await ready(largest, 'ready');
    const restored = await status();
    assert.equal(restored.memoryTarget, 2);
    assert.equal(restored.performance, 'compact');
    assert.equal(restored.activePrecision, 'q6');
    assert.ok(!find(restored, largest).inMemory);
    await settings();
    const small = process.platform === 'darwin' ? 'q4' : 'q5';
    for (const precision of [small, 'q8']) {
      const perf = precision === small ? 'compact' : 'fast';
      if (precision === 'q8') {
        await change('Memory target', 0, 'memoryTarget');
        await change('Working memory', perf, 'performance');
      }
      for (const target of sizes) {
        const initial = await status();
        const alternative = find(initial, target, precision);
        if (!alternative) continue;
        step('preview, activate and test ' + target + ' ' + precision);
        assert.equal(alternative.phase, 'installed');
        await choose(target, precision);
        const shown = await status();
        assert.equal(shown.active, initial.active);
        assert.equal(shown.activePrecision, initial.activePrecision);
        await action(target, 'Use', precision);
        await ready(target, 'ready', 120000, precision);
        assert.equal((await status()).resolvedPerformance, perf);
        assert.equal(find(await status(), target).phase, 'installed');
        await screenshot(target + '-' + precision + '-preferences');
        await session.win.keyboard.press('Escape');
        if (target === sizes[0]) {
          await finish();
          await open(false);
          await ready(target, 'ready', 120000, precision);
          assert.equal((await status()).resolvedPerformance, perf);
          assert.ok(!find(await status(), target, precision).inMemory);
        }
        await edit(target, false, precision, precision);
        await settings();
        await action(target, 'Use');
        await ready(target, 'ready');
        await action(target, 'Remove', precision);
        await session.win.getByRole('button', { name: 'Remove model', exact: true }).click();
        await ready(target, 'available', 120000, precision);
        const after = await status();
        assert.equal(after.active, target);
        assert.equal(after.activePrecision, 'q6');
        assert.equal(find(after, target).phase, 'ready');
        assert.ok(pin(target));
      }
    }
    await change('Working memory', 'balanced', 'performance');
    await change('Working memory', 'auto', 'performance');
    if ((await status()).active !== largest) await action(largest, 'Use');
    await ready(largest, 'ready');
    await session.win.keyboard.press('Escape');
  };

  try {
    // Development builds need the starter packages separately. An isolated,
    // prefilled cache lets this test start offline even in a new profile.
    const cache = process.env.SITEORIGIN_TEST_EDITOR_NPM_CACHE;
    if (cache) cpSync(join(cache, '_cacache'), join(WORK, 'userdata', 'npm-cache', '_cacache'), { recursive: true });
    if (source) {
      mkdirSync(folder, { recursive: true });
      const extras = checkAlternatives ? readdirSync(source).filter((k) => /^local-(?:0\.8b|2b|4b)-q[458]$/u.test(k)) : [];
      if (checkAlternatives) assert.ok(extras.length > 0, 'Supply an installation with alternate precisions.');
      for (const target of [...sizes, ...extras]) cpSync(join(source, target), join(folder, target), { recursive: true });
    }
    await open(live);
    await screenshot('welcome');
    await settings();
    await screenshot('settings');
    for (const target of sizes) {
      const phase = find(await status(), target).phase;
      if (live && phase !== 'installed') {
        step('download, pause and resume ' + target);
        await action(target, phase === 'update' ? 'Update' : phase === 'paused' ? 'Resume' : 'Download');
        await eventually(async () => assert.ok(find(await status(), target).received > 0), 120000);
        await action(target, 'Pause');
        await ready(target, 'paused');
        await screenshot('paused-' + target);
        await action(target, 'Resume');
        await ready(target, 'installed', 7200000);
      }
      step('select ' + target + ' in Settings');
      await action(target, 'Use');
      await ready(target, 'ready');
      await screenshot('ready-' + target);
      step('free memory without changing the selected size ' + target);
      await action(target, 'Free memory');
      await eventually(async () => {
        const s = await status();
        assert.equal(s.active, target);
        const model = find(s, target);
        assert.equal(model.phase, 'ready');
        assert.equal(model.inMemory, false);
        assert.match(await row(target).innerText(), /Loads on your next request/u);
      });
      await session.win.keyboard.press('Escape');
      await edit(target, false);
      await finish();
      step('cold start offline with ' + target);
      await open(false);
      await ready(target, 'ready');
      assert.ok(!find(await status(), target).inMemory);
      await edit(target, true);
      if (process.env.SITEORIGIN_TEST_MODEL_TASKS === '1') await checkOfflineTools(target);
      if (target !== sizes.at(-1)) {
        if (live) {
          await finish();
          await open(true);
        }
        await settings();
      }
    }
    if (checkAlternatives) await checkPrecisions();
    if (recovery) {
      step('repair same-size damage and update a previous revision inside the scratch profile');
      await finish();
      const large = pin(largest);
      const weights = join(large, process.platform === 'darwin' ? 'model.safetensors' : 'model.gguf');
      const index = 64 * 1024 ** 2 + 1;
      const byte = Buffer.alloc(1);
      const file = openSync(weights, 'r+');
      try {
        assert.equal(readSync(file, byte, 0, 1, index), 1);
        byte[0] ^= 1;
        assert.equal(writeSync(file, byte, 0, 1, index), 1);
      } finally {
        closeSync(file);
      }
      const small = pin(sizes[0]);
      const previous = join(folder, sizes[0], '0'.repeat(24));
      renameSync(small, previous);
      await open(true);
      await eventually(async () => {
        const s = await status();
        const broken = find(s, largest);
        assert.equal(broken.phase, 'error');
        assert.match(broken.error, /repair/);
        assert.equal(s.active, null);
        assert.equal(find(s, sizes[0]).phase, 'update');
      }, 30000);
      await settings();
      await screenshot('repair');
      await action(largest, 'Repair');
      await profile(largest)
        .getByRole('button', { name: /^Repair/ })
        .waitFor({ state: 'hidden' });
      await ready(largest, 'ready', 7200000);
      await action(sizes[0], 'Update');
      await ready(sizes[0], 'installed', 7200000);
      assert.deepEqual(
        readdirSync(join(folder, sizes[0]))
          .map((dir) => join(folder, sizes[0], dir))
          .sort(),
        [previous, small].sort()
      );
      assert.equal((await status()).active, largest);
      step('retire the previous revision only after the updated model starts');
      await action(sizes[0], 'Use');
      await ready(sizes[0], 'ready');
      assert.equal((await status()).active, sizes[0]);
      await eventually(() => assert.equal(pin(sizes[0]), small));
      await action(largest, 'Use');
      await ready(largest, 'ready');
      assert.equal((await status()).active, largest);
    } else await settings();
    if (!live && source) {
      step('recover the working model when the other size disappears mid-switch');
      const small = pin(sizes[0]);
      const moved = join(WORK, 'missing-model');
      renameSync(small, moved);
      try {
        await action(sizes[0], 'Use');
        await eventually(async () => {
          const s = await status();
          assert.equal(find(s, sizes[0]).phase, 'error');
          assert.equal(s.active, largest);
          assert.equal(await session.win.evaluate(async () => (await window.builder.app.getSettings()).ai.editorModel), largest);
        }, 120000);
      } finally {
        renameSync(moved, small);
      }
      await finish();
      await open(false);
      await ready(largest, 'ready');
      await ready(sizes[0], 'installed');
      await settings();
    }
    await action(sizes[0], 'Remove');
    await session.win.getByRole('button', { name: 'Remove model', exact: true }).click();
    await ready(sizes[0], 'available');
    assert.equal((await status()).active, largest);
    if (recovery) {
      step('reinstall the smaller model while the larger model stays selected');
      await action(sizes[0], 'Download');
      await ready(sizes[0], 'installed', 7200000);
      assert.equal((await status()).active, largest);
      await screenshot('reinstalled');
      await finish();
      await open(false);
      await ready(largest, 'ready');
      await settings();
      await action(sizes[0], 'Use');
      await ready(sizes[0], 'ready');
      const stamp = 'reinstalled';
      await session.win.keyboard.press('Escape');
      await edit(sizes[0], false, stamp);
    }
    await finish();
    cleanup();
    console.log('Offline model selection, real edits, undo, cancellation, restart and removal passed.');
  } finally {
    if (session) {
      await screenshot('failed').catch(() => {});
      await session.app.close().catch(() => {});
    }
    await server.stop();
  }
}
