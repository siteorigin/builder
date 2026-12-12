// Opt-in live local run. Start an OpenAI-compatible server, then run
// LOCAL_MODEL=... LOCAL_PORT=8080 node tests/e2e/ai-compact.mjs
// Compare the actual documents and the rendered page. A plausible summary can hide a missing or misdirected edit.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { headingChat } from './fixtures/heading-chat.mjs';
import { eventually, launch, scratch, step } from './harness.mjs';

const model = process.env.LOCAL_MODEL;
assert.ok(model, 'Set LOCAL_MODEL to the model served on this machine.');
const baseURL = new URL(`http://127.0.0.1:${Number(process.env.LOCAL_PORT ?? 8080)}/v1`).href;
const { WORK, SHOTS, cleanup } = scratch('ai-compact');
const { app, win, errors } = await launch(WORK);
try {
  await win.evaluate(
    ({ model, baseURL }) =>
      window.builder.app.setSettings({
        ai: { provider: 'local', models: { local: model }, local: { baseURL, allowRemote: false, toolMode: 'auto', contextWindow: 16384 } }
      }),
    { model, baseURL }
  );
  const { heading, initial, hero, snapshot, send: submit } = await headingChat(win, WORK);
  assert.ok((await win.locator('.composer-model').getAttribute('aria-label')).includes(model));
  const send = async (text, step) => {
    const result = await submit(text);
    console.log(step, text, result.status, result.summary, result.usage);
    await win.screenshot({ path: join(SHOTS, `compact-${step}.png`) });
    assert.equal(result.status, 'completed');
    assert.equal(result.canUndo, true);
    return snapshot();
  };
  const expectPreview = async (text, color) =>
    eventually(
      async () => {
        assert.equal(await heading.innerText(), text);
        if (color) assert.equal(await heading.evaluate((node) => getComputedStyle(node).color), color);
      },
      10000,
      200
    );
  step('a local model changes a heading and its color, follows up and undoes just the last edit');
  const renamed = await send('Change this heading to "Rooms with character".', 1);
  const expected = structuredClone(initial);
  hero(expected).props.heading = 'Rooms with character';
  assert.deepEqual(renamed, expected);
  await expectPreview('Rooms with character');

  const red = await send('Make the text red.', 2);
  const color = hero(red).overrides?.heading?.base?.color;
  assert.match(String(color), /^(?:red|#f00|#ff0000|rgb\(255,\s*0,\s*0\))$/i);
  hero(expected).overrides = { ...hero(expected).overrides, heading: { base: { color } } };
  assert.deepEqual(red, expected);
  await expectPreview('Rooms with character', 'rgb(255, 0, 0)');

  const changed = await send('Now change it to "Homes with soul".', 3);
  hero(expected).props.heading = 'Homes with soul';
  assert.deepEqual(changed, expected);
  await expectPreview('Homes with soul', 'rgb(255, 0, 0)');

  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), red));
  await expectPreview('Rooms with character', 'rgb(255, 0, 0)');
  assert.deepEqual(errors, []);
  console.log(`${model} passed three consecutive edits and Undo.`);
} finally {
  await app.close();
  cleanup();
}
