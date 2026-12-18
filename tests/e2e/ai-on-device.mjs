// Direct native generation, with no model server. A loopback stand-in for SiteOrigin catches unexpected escalation.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';
import { headingChat } from './fixtures/heading-chat.mjs';
import { launchDevice } from './fixtures/device-app.mjs';
import { eventually, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('ai-on-device');
const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launchDevice(WORK, {
  SITEORIGIN_TEST_DEVICE: '1',
  SITEORIGIN_HOSTED_AI_URL: new URL(server.baseURL).origin
}).catch(async (error) => {
  await server.stop();
  cleanup();
  throw error;
});
try {
  const install = (target, tool, args, promptTokens) =>
    app.evaluate(
      (_electron, { target, tool, args, promptTokens }) => {
        const models = globalThis[Symbol.for('siteorigin.test.device')];
        const old = globalThis.releaseTestStudent;
        const requests = (globalThis.studentRequests = []);
        globalThis.releaseTestStudent = models.attach({
          target,
          windowTokens: target === 'local-0.8b' ? 12288 : 16384,
          ...(promptTokens ? { countInputTokens: () => promptTokens } : {}),
          async *generate(body, signal) {
            requests.push(body);
            if (!tool) {
              if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
              return;
            }
            if (requests.length === 1)
              yield {
                type: 'done',
                text: '',
                stopReason: 'tool_use',
                toolCalls: [{ id: 'edit', name: tool, arguments: JSON.stringify(args) }]
              };
            else
              yield {
                type: 'done',
                text: tool === 'read_builder_help' ? 'Open Site styles to change the shared colors.' : 'I updated the heading.',
                stopReason: 'end',
                toolCalls: []
              };
          }
        });
        old?.();
      },
      { target, tool, args, promptTokens }
    );
  const status = () => win.evaluate(() => window.builder.ai.bundledModel());
  const title = 'A home to grow into';
  await win.evaluate(() => window.builder.app.setSettings({ ai: { provider: 'siteorigin', routing: 'automatic', frontier: null } }));
  assert.equal((await status()).state, 'unavailable');
  // The runtime's template uses more space than the editor's estimate on this small request.
  await install('local-0.8b', 'set_selected_text', { field: 'heading', text: title }, 2048);
  assert.deepEqual(await status(), { state: 'ready', target: 'local-0.8b', model: 'Studio One 0.8B', windowTokens: 12288 });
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
    assert.deepEqual(next.messages.at(-2).tool_calls[0].function, {
      name: tool,
      arguments: tool === 'set_selected_text' ? { field: 'heading', text: title } : { property: 'color', value: 'red' }
    });
    assert.equal(server.requests.length, 0);
  };
  step('automatic editing follows the loaded model and never contacts the server for selected text or color');
  await checkMeter('12.3k', 'Studio One 0.8B');
  await expectTurn(`Set this heading to "${title}".`, 'siteorigin-qwen3.5-0.8b', 'set_selected_text');
  assert.equal(await app.evaluate(() => globalThis.studentRequests[0].maxOutputTokens), 12288 - 2048);
  const renamed = structuredClone(initial);
  hero(renamed).props.heading = title;
  assert.deepEqual(await snapshot(), renamed);
  await eventually(async () => assert.equal(await heading.innerText(), title));
  await install('local-2b', 'set_selected_style', { property: 'color', value: 'red' });
  assert.deepEqual(await status(), { state: 'ready', target: 'local-2b', model: 'Studio One 2B', windowTokens: 16384 });
  await checkMeter('16.4k', 'Studio One 2B');
  await expectTurn('Make the heading red.', 'siteorigin-qwen3.5-2b', 'set_selected_style');
  const colored = structuredClone(renamed);
  hero(colored).overrides = { ...hero(colored).overrides, heading: { base: { color: 'red' } } };
  assert.deepEqual(await snapshot(), colored);
  await eventually(async () => assert.equal(await heading.evaluate((el) => getComputedStyle(el).color), 'rgb(255, 0, 0)'));
  await win.screenshot({ path: join(SHOTS, 'on-device.png') });
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), renamed));
  step('a question about shared colors reads only the relevant SiteOrigin Studio guidance on the device');
  await install('local-2b', 'read_builder_help', { topic: 'themes_and_styles' });
  await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
  await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
  const help = await send('Where do I change the shared colors in this theme?');
  assert.equal(help.status, 'no-changes', help.summary);
  assert.equal(help.canUndo, false);
  assert.equal((await messages()).at(-1).model.id, 'siteorigin-qwen3.5-2b');
  const byline = await win.locator('.turn-model').last().innerText();
  assert.match(byline, /Studio One 2B on this computer/);
  assert.doesNotMatch(byline, /Local model|tier/);
  await win
    .getByText(
      'Automatic routing may send your next message and recent chat with Studio One 2B and Studio One 0.8B to a hosted model. Those messages leave this computer.',
      { exact: true }
    )
    .waitFor();
  const [question, followup] = await app.evaluate(() => globalThis.studentRequests);
  assert.ok(question.tools.some((t) => t.function.name === 'read_builder_help'));
  assert.ok(!question.tools.some((t) => /^(update_|set_|apply_|style_|upsert_)/.test(t.function.name)));
  assert.doesNotMatch(question.messages[0].content, /Create a redesigned copy/);
  const answer = followup.messages.at(-1);
  assert.equal(answer.name, 'read_builder_help');
  assert.match(answer.content, /Site styles/);
  assert.match(answer.content, /Foundation/);
  assert.equal(server.requests.length, 0);
  assert.deepEqual(await snapshot(), renamed);
  // The menu can close with the pointer on Start fresh. Its tip must leave the composer usable.
  const askMode = win.getByRole('button', { name: /^What your next message does: Ask/ });
  await win.getByRole('button', { name: 'Start fresh', exact: true }).hover();
  const freshTip = win.locator('.tip-state:visible').filter({ hasText: 'Starts a new conversation' });
  await freshTip.waitFor();
  const tipBounds = await freshTip.boundingBox();
  const modeBounds = await askMode.boundingBox();
  assert.ok(tipBounds && modeBounds && tipBounds.y + tipBounds.height <= modeBounds.y, 'Start fresh tip covers Ask');
  await win.screenshot({ path: join(SHOTS, 'on-device-ask.png') });
  await askMode.click();
  await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
  step('pin this chat to the loaded weights, then change the load without sending the draft elsewhere');
  await win.locator('.composer-model').click();
  const deviceChoice = win.getByRole('menuitemradio', { name: 'Studio One 2B on this computer only' });
  await deviceChoice.waitFor();
  await deviceChoice.getByText('Studio One', { exact: true }).waitFor();
  await win.screenshot({ path: join(SHOTS, 'on-device-menu.png'), animations: 'disabled' });
  await deviceChoice.click();
  await win.locator('.composer-model').getByText('Studio One', { exact: true }).waitFor();
  await win.getByRole('button', { name: /^This chat: Studio One 2B on this computer/ }).waitFor();
  assert.equal(await win.getByText(/Automatic routing may send/).count(), 0);
  await checkMeter('16.4k', 'Studio One 2B');
  await install('local-2b', 'set_selected_text', { field: 'heading', text: 'Find your garden' });
  const pinned = await send('Set this heading to "Find your garden".');
  assert.equal(pinned.status, 'completed', pinned.summary);
  assert.deepEqual((await messages()).at(-1).model, {
    provider: 'local',
    id: 'siteorigin-qwen3.5-2b',
    label: 'Studio One 2B',
    onDevice: 'local-2b'
  });
  await eventually(async () => assert.equal(await heading.innerText(), 'Find your garden'));
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), renamed));
  step('unload the pinned weights during generation and recover on the same model');
  await install('local-2b', null, null);
  const pending = send('Change this heading to "A different garden".');
  await eventually(async () => assert.equal(await app.evaluate(() => globalThis.studentRequests.length), 1));
  await app.evaluate(() => globalThis.releaseTestStudent());
  const interrupted = await pending;
  assert.equal(interrupted.status, 'failed', interrupted.summary);
  assert.match(interrupted.summary, /no longer loaded/);
  assert.equal(server.requests.length, 0);
  assert.deepEqual(await snapshot(), renamed);
  await install('local-2b', 'set_selected_text', { field: 'heading', text: 'Unused' });
  await win.getByRole('button', { name: /^This chat: Studio One 2B on this computer/ }).waitFor();
  const draft = 'An unsent message';
  await win.fill('.composer textarea', draft);
  await install('local-0.8b', 'set_selected_text', { field: 'heading', text: 'Unused' });
  // What it says depends on this computer's downloads: always the size by name, and never to wait for nothing.
  const paused = win
    .locator('.chat-connect [role="status"]')
    .filter({ hasText: /^Studio One 2B (needs a download, which|isn’t on this computer|isn’t available right now|can’t run)/ });
  await paused.waitFor();
  assert.equal(await win.locator('.composer textarea').count(), 0);
  assert.ok(await win.getByRole('button', { name: 'New conversation', exact: true }).isEnabled());
  const editDraft = win.getByRole('button', { name: 'Edit unsent draft' });
  await editDraft.waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.studentRequests), []);
  await win.screenshot({ path: join(SHOTS, 'on-device-paused.png') });
  await editDraft.click();
  await eventually(async () => assert.equal(await win.inputValue('.composer textarea'), draft));
  await eventually(async () => assert.ok(await win.locator('.composer textarea').evaluate((el) => el === document.activeElement)));
  assert.equal(await win.locator('.composer .send-btn').count(), 0);
  assert.deepEqual(await app.evaluate(() => globalThis.studentRequests), []);
  assert.equal(server.requests.length, 0);
  await app.evaluate(() => globalThis.releaseTestStudent());
  assert.equal((await status()).state, 'unavailable');
  await paused.waitFor();
  assert.equal(server.requests.length, 0);
  step('the same weights come back to the same chat, with the draft still unsent');
  await install('local-2b', 'set_selected_text', { field: 'heading', text: 'Unused' });
  await win.getByRole('button', { name: /^This chat: Studio One 2B on this computer/ }).waitFor();
  await win.locator('.composer .send-btn').waitFor();
  assert.equal(await win.inputValue('.composer textarea'), draft);
  assert.equal(await paused.count(), 0);
  assert.deepEqual(await app.evaluate(() => globalThis.studentRequests), []);
  await app.evaluate(() => globalThis.releaseTestStudent());
  await paused.waitFor();
  assert.equal(server.requests.length, 0);
  await win.getByRole('button', { name: 'Choose another model' }).click();
  await win.getByRole('menuitemradio', { name: /^Automatic:/ }).click();
  await eventually(async () => assert.equal(await win.inputValue('.composer textarea'), draft));
  await checkMeter('1M', 'Studio Two');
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
  console.log('Native edits, undo, local guidance, pinning, replacement and explicit routing after unloading passed.');
} finally {
  await app.close();
  await server.stop();
  cleanup();
}
