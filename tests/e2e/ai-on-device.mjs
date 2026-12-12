// Direct native generation, with no model server. A loopback stand-in for SiteOrigin catches unexpected escalation.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';
import { headingChat } from './fixtures/heading-chat.mjs';
import { eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('ai-on-device');
const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(WORK, {
  SITEORIGIN_TEST_DEVICE: '1',
  SITEORIGIN_HOSTED_AI_URL: new URL(server.baseURL).origin
}).catch(async (error) => {
  await server.stop();
  cleanup();
  throw error;
});
try {
  const install = (target, tool, args) =>
    app.evaluate(
      (_electron, { target, tool, args }) => {
        const models = globalThis[Symbol.for('siteorigin.test.device')];
        const old = globalThis.releaseTestStudent;
        const requests = (globalThis.studentRequests = []);
        globalThis.releaseTestStudent = models.attach({
          target,
          windowTokens: target === 'local-0.8b' ? 12288 : 16384,
          async *generate(body) {
            requests.push(body);
            if (requests.length === 1)
              yield {
                type: 'done',
                text: '',
                stopReason: 'tool_use',
                toolCalls: [{ id: 'edit', name: tool, arguments: JSON.stringify(args) }]
              };
            else yield { type: 'done', text: 'I updated the heading.', stopReason: 'end', toolCalls: [] };
          }
        });
        old?.();
      },
      { target, tool, args }
    );
  const status = () => win.evaluate(() => window.builder.ai.bundledModel());
  const title = 'A home to grow into';
  await win.evaluate(() => window.builder.app.setSettings({ ai: { provider: 'siteorigin', routing: 'automatic', frontier: null } }));
  assert.equal((await status()).state, 'unavailable');
  await install('local-0.8b', 'set_selected_text', { field: 'heading', text: title });
  assert.deepEqual(await status(), { state: 'ready', model: 'Qwen3.5 0.8B', windowTokens: 12288 });
  const { heading, initial, hero, snapshot, send, messages } = await headingChat(win, WORK);
  const checkMeter = async (size, model) => {
    await win.locator('.composer .context-meter').click();
    await eventually(async () => {
      assert.ok((await win.locator('.context-popover-count').innerText()).endsWith(`of ${size} tokens`));
      assert.ok((await win.locator('.context-popover-note').first().innerText()).includes(model));
    });
    await win.keyboard.press('Escape');
    await win.locator('.context-popover-count').waitFor({ state: 'hidden' });
  };
  const expectTurn = async (request, model, tool) => {
    const result = await send(request);
    assert.equal(result.status, 'completed', result.summary);
    assert.equal(result.canUndo, true);
    const last = (await messages()).at(-1);
    assert.equal(last.model.provider, 'local');
    assert.equal(last.model.id, model);
    assert.equal(last.model.tier, 'local');
    const bodies = await app.evaluate(() => globalThis.studentRequests);
    assert.equal(bodies.length, 2);
    const [first, next] = bodies;
    assert.ok(first.tools.length <= 4);
    assert.ok(first.tools.some((t) => t.function.name === tool));
    assert.equal(first.messages[0].role, 'system');
    assert.ok(first.messages[0].content.length < 1000);
    assert.ok(first.maxOutputTokens > 4096);
    assert.equal(next.messages.at(-1).name, tool);
    assert.equal(next.messages.at(-1).tool_call_id, 'edit');
    assert.equal(server.requests.length, 0);
  };
  step('automatic editing follows the loaded model and never contacts the server for selected text or color');
  await checkMeter('12.3k', 'Qwen3.5 0.8B');
  await expectTurn(`Set this heading to "${title}".`, 'siteorigin-qwen3.5-0.8b', 'set_selected_text');
  const renamed = structuredClone(initial);
  hero(renamed).props.heading = title;
  assert.deepEqual(await snapshot(), renamed);
  await eventually(async () => assert.equal(await heading.innerText(), title));
  await install('local-2b', 'set_selected_style', { property: 'color', value: 'red' });
  assert.deepEqual(await status(), { state: 'ready', model: 'Qwen3.5 2B', windowTokens: 16384 });
  await checkMeter('16.4k', 'Qwen3.5 2B');
  await expectTurn('Make the heading red.', 'siteorigin-qwen3.5-2b', 'set_selected_style');
  const colored = structuredClone(renamed);
  hero(colored).overrides = { ...hero(colored).overrides, heading: { base: { color: 'red' } } };
  assert.deepEqual(await snapshot(), colored);
  await eventually(async () => assert.equal(await heading.evaluate((el) => getComputedStyle(el).color), 'rgb(255, 0, 0)'));
  await win.screenshot({ path: join(SHOTS, 'on-device.png') });
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), renamed));
  await app.evaluate(() => globalThis.releaseTestStudent());
  assert.equal((await status()).state, 'unavailable');
  await checkMeter('1M', 'Qwen 4 35B-A3B');
  server.script(
    { body: JSON.stringify({ access_token: 'test-session-on-loopback', expires_in: 900, token_type: 'Bearer' }) },
    toolCallReply('update_selected_props', { props: { heading: 'Open doors' } }, { id: 'hosted' }),
    textReply('I changed the heading.')
  );
  const result = await send('Change this heading to "Open doors".');
  assert.equal(result.status, 'completed', result.summary);
  assert.equal((await messages()).at(-1).model.id, 'siteorigin-qwen4-35b-a3b');
  assert.deepEqual(
    server.requests.map((r) => r.url),
    ['/v1/sessions', '/v1/chat/completions', '/v1/chat/completions']
  );
  await eventually(async () => assert.equal(await heading.innerText(), 'Open doors'));
  assert.deepEqual(errors, []);
  console.log('Direct native edits, runtime replacement, undo and routing after unloading passed.');
} finally {
  await app.close();
  await server.stop();
  cleanup();
}
