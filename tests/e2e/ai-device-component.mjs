import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MockOpenAIServer } from '../unit/mock-openai-server.ts';
import { headingChat } from './fixtures/heading-chat.mjs';
import { eventually, launch, scratch, step } from './harness.mjs';

// Keep Build with AI on the loaded model through a request for the full component contract.
const { WORK, SHOTS, cleanup } = scratch('ai-device-component');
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
  const title = 'Studio notice';
  const sentence = 'Visit our studio on Saturday';
  const design = {
    name: title,
    properties: [{ name: 'title', label: 'Heading', type: 'string', default: sentence }],
    nodes: [
      {
        kind: 'element',
        id: 'box',
        tag: 'section',
        children: ['heading', 'notes'],
        styles: [
          { property: 'paddingBlock', value: { token: 'space.xl' } },
          { property: 'paddingInline', value: { token: 'space.xl' } },
          { property: 'background', value: { token: 'color.surface-alt' } }
        ]
      },
      {
        kind: 'text',
        id: 'heading',
        tag: 'h2',
        text: { $prop: 'title' },
        styles: [
          { property: 'textStyle', value: { token: 'text.h2' } },
          { property: 'color', value: { token: 'color.brand' } }
        ]
      },
      { kind: 'slot', id: 'notes', slot: 'notes' }
    ],
    slots: [{ name: 'notes', label: 'Notes', primitives: ['text', 'link'], max: 2 }],
    placeOnPage: { pageId: '/' }
  };
  await win.evaluate(() => window.builder.app.setSettings({ ai: { provider: 'siteorigin', routing: 'automatic', frontier: null } }));
  await app.evaluate((_electron, design) => {
    const models = globalThis[Symbol.for('siteorigin.test.device')];
    const requests = (globalThis.designRequests = []);
    models.attach({
      target: 'local-0.8b',
      windowTokens: 12_288,
      // Simulate the counts measured with the Qwen3.5 template, with thinking off.
      countInputTokens: () => [7209, 10538, 10878][requests.length],
      async *generate(input) {
        requests.push(input);
        const i = requests.length;
        if (i <= 2)
          yield {
            type: 'done',
            stopReason: 'tool_use',
            text: '',
            toolCalls: [
              i === 1
                ? { id: 'more', name: 'request_tools', arguments: JSON.stringify({ groups: ['component_details'] }) }
                : { id: 'make', name: 'upsert_managed_component', arguments: JSON.stringify(design) }
            ]
          };
        else yield { type: 'done', stopReason: 'end', text: 'I added the studio notice to Home.', toolCalls: [] };
      }
    });
  }, design);
  const { heading, initial, snapshot, messages } = await headingChat(win, WORK);
  step('choose the loaded model for this chat and request a component from the command menu');
  await win.locator('.composer-model').click();
  const offlineChoice = win.getByRole('menuitemradio', { name: 'Studio One 0.8B on this computer only' });
  await offlineChoice.getByText('Studio One', { exact: true }).waitFor();
  await offlineChoice.click();
  await win.locator('.composer-model').getByText('Studio One', { exact: true }).waitFor();
  await win.getByRole('button', { name: /^This chat: Studio One 0\.8B on this computer/ }).waitFor();
  await win.locator('.canvas').focus();
  await win.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+K');
  await win.locator('.cmdk').waitFor();
  await win.keyboard.type('Create component');
  await win.locator('.cmdk [role="option"]', { hasText: 'Create component…' }).first().click();
  const dialog = win.getByRole('dialog');
  await dialog.getByLabel('Component name').fill(title);
  await dialog.getByLabel('Description').fill('Put this on Home with an editable heading "' + sentence + '" and a slot for notes.');
  step('build with AI, add a slot, then verify the new component and undo');
  await dialog.getByRole('button', { name: 'Build with AI' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 12000 });
  await eventually(async () => assert((await messages()).at(-1)?.result), 35000, 200);
  const message = (await messages()).at(-1);
  const inputs = await app.evaluate(() => globalThis.designRequests);
  assert.equal(message.result.status, 'completed', message.result.summary);
  assert.equal(message.model.id, 'siteorigin-qwen3.5-0.8b');
  assert.equal(message.model.onDevice, 'local-0.8b');
  assert.equal(message.result.canUndo, true);
  assert.equal(inputs.length, 3);
  assert.deepEqual(
    inputs.map((r) => r.maxOutputTokens),
    [5079, 1750, 1410]
  );
  assert(JSON.stringify(inputs[0].tools).length < 21000);
  assert(JSON.stringify(inputs[1].tools).length < 29000);
  const schema = (d) => d.tools.find((t) => t.function.name === 'upsert_managed_component').function.parameters.properties;
  assert(!schema(inputs[0]).slots);
  assert(schema(inputs[1]).slots);
  assert(
    inputs[0].tools.some(
      (t) => t.function.name === 'request_tools' && t.function.parameters.properties.groups.items.enum.includes('component_details')
    )
  );
  assert.equal(inputs[2].messages.at(-1).tool_call_id, 'make');
  const changed = await snapshot();
  const made = Object.values(changed.components).find((c) => c.name === title);
  assert(made && made.kind === 'managed');
  assert.equal(made.properties.title.label, 'Heading');
  assert(Object.hasOwn(made.slots, 'notes'));
  assert.equal(Object.values(changed.pages[initial.site.homePageId].nodes).filter((n) => n.definitionId === made.id).length, 1);
  assert.equal(server.requests.length, 0);
  await eventually(async () => assert((await heading.evaluate((el) => el.ownerDocument.body.innerText)).includes(sentence)));
  await eventually(async () => {
    const styled = await heading.evaluate((el, text) => {
      const doc = el.ownerDocument;
      const notice = [...doc.querySelectorAll('h2')].find((h) => h.textContent === text);
      if (!notice) return false;
      const title = doc.defaultView.getComputedStyle(notice);
      const body = doc.defaultView.getComputedStyle(doc.body);
      notice.scrollIntoView({ block: 'center', behavior: 'instant' });
      return parseFloat(title.fontSize) > parseFloat(body.fontSize) && title.color !== body.color;
    }, sentence);
    assert(styled, 'The new heading should use the theme’s heading size and brand color');
  });
  await win.screenshot({ path: join(SHOTS, 'device-component.png'), animations: 'disabled' });
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), initial));
  assert.deepEqual(errors, []);
  console.log('Component, placement, rendered text, local routing and one-step undo passed.');
} finally {
  await app.close();
  await server.stop();
  cleanup();
}
