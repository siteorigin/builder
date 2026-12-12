// Offline contract test. The editor requests its own session and drives the hosted adapter against a loopback fixture.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';
import { headingChat } from './fixtures/heading-chat.mjs';
import { eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('ai-hosted');
const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(WORK, { SITEORIGIN_HOSTED_AI_URL: new URL(server.baseURL).origin }).catch(async (error) => {
  await server.stop();
  cleanup();
  throw error;
});
try {
  const title = 'Quiet rooms for busy lives';
  server.script(
    { body: JSON.stringify({ access_token: 'test-session-on-loopback', expires_in: 900, token_type: 'Bearer' }) },
    toolCallReply('request_tools', { groups: ['advanced_styles'] }, { id: 'more' }),
    toolCallReply('update_selected_props', { props: { heading: title } }, { id: 'edit' }),
    textReply('I updated the heading.'),
    toolCallReply('read_builder_help', { topic: 'exports' }, { id: 'instructions' }),
    textReply('Open Publish your website, choose Export files and select Published content only.')
  );
  await win.evaluate(() => window.builder.app.setSettings({ ai: { provider: 'siteorigin', routing: 'fixed' } }));
  const { heading, initial, hero, snapshot, send } = await headingChat(win, WORK);
  const requests = () => server.requests.filter((r) => r.url === '/v1/chat/completions').map((r) => r.body);
  const names = (body) => body.tools.map((tool) => tool.function.name);
  const style = (body) => JSON.stringify(body.tools.find((tool) => tool.function.name === 'style_selected_element').function.parameters);
  step('the hosted model opens more tools for a heading, edits it and answers a read-only question');
  const edit = await send(`Change this heading to "${title}".`);
  assert.equal(edit.status, 'completed', edit.summary);
  assert.equal(edit.canUndo, true);
  const [first, expanded, last] = requests();
  assert.equal(requests().length, 3);
  assert.equal(first.messages[0].role, 'system');
  assert.ok(first.messages[0].content.length < 1000);
  assert.ok(names(first).length <= 6);
  assert.ok(names(first).includes('request_tools'));
  assert.doesNotMatch(style(first), /backdropBlur/);
  assert.match(style(expanded), /backdropBlur/);
  assert.equal(expanded.messages.at(-1).tool_call_id, 'more');
  const args = expanded.messages.at(-2).tool_calls[0].function.arguments;
  assert.equal(typeof args, 'string');
  assert.deepEqual(JSON.parse(args), { groups: ['advanced_styles'] });
  assert.equal(last.messages.at(-1).tool_call_id, 'edit');
  for (const body of requests()) assert.ok(!names(body).includes('upsert_page_with_sections'));
  const expected = structuredClone(initial);
  hero(expected).props.heading = title;
  assert.deepEqual(await snapshot(), expected);
  await eventually(async () => assert.equal(await heading.innerText(), title));
  await win.screenshot({ path: join(SHOTS, 'hosted-edit.png') });
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), initial));
  await eventually(async () => assert.equal(await heading.innerText(), hero(initial).props.heading));
  await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
  await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
  const ask = await send('How can I export only the published content?');
  assert.equal(ask.status, 'no-changes', ask.summary);
  assert.equal(ask.canUndo, false);
  assert.equal(requests().length, 5);
  for (const body of requests().slice(3)) {
    assert.ok(names(body).includes('read_builder_help'));
    assert.ok(!names(body).some((name) => /^(update_|style_|apply_|set_|upsert_)/.test(name)));
  }
  const answer = requests().at(-1).messages.at(-1);
  assert.equal(answer.tool_call_id, 'instructions');
  assert.match(answer.content, /Published content only/);
  assert.deepEqual(await snapshot(), initial);

  step('a whole-site run opens the section catalogue, adds a page, checks the shared header and undoes both changes');
  await win.getByRole('button', { name: /^What your next message does: Ask/ }).click();
  await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
  await win.locator('.composer .scope-chip').click();
  await win.getByRole('menuitemradio', { name: /^Whole site/ }).click();
  server.script(
    toolCallReply('request_tools', { groups: ['section_details'] }, { id: 'catalogue' }),
    toolCallReply(
      'upsert_page_with_sections',
      {
        slug: 'services',
        title: 'Services',
        addToHeaderNav: true,
        sections: [
          { componentId: 'intro.page', props: { heading: 'What we do', lead: 'Space planning and interior design.' } },
          { componentId: 'cta.banner', props: { heading: 'Ready to talk?', primaryLabel: 'Call us', primaryLink: '/contact/' } }
        ]
      },
      { id: 'page' }
    ),
    textReply('I added Services and linked it from the header.')
  );
  const added = await send('Add a Services page with a link in the header. Check it on phone and desktop.');
  assert.equal(added.status, 'completed', added.summary);
  assert.equal(added.canUndo, true);
  assert.equal(requests().length, 8);
  const fields = (body) => body.tools.find((t) => t.function.name === 'upsert_page_with_sections').function.parameters.properties;
  // Only the compact local set needs page_options. The hosted set has menu links from the start.
  assert.ok(Object.hasOwn(fields(requests()[5]), 'addToHeaderNav'));
  assert.ok(Object.hasOwn(fields(requests()[6]), 'addToHeaderNav'));
  const catalogue = requests()[6].messages.at(-1);
  assert.equal(catalogue.tool_call_id, 'catalogue');
  assert.equal(JSON.parse(catalogue.content).ok, true, catalogue.content);
  assert.ok(JSON.stringify(fields(requests()[6]).sections).length > JSON.stringify(fields(requests()[5]).sections).length);
  const updated = await snapshot();
  assert.equal(updated.site.pageOrder.length, initial.site.pageOrder.length + 1);
  for (const id of updated.site.pageOrder)
    for (const width of ['phone', 'desktop'])
      assert.ok(
        added.checks.some((c) => c.status === 'pass' && c.text.includes(`${width} width on ${updated.pages[id].title}`)),
        JSON.stringify(added.checks)
      );
  assert.ok(!added.checks.some((c) => c.status === 'unverified'));
  await win.screenshot({ path: join(SHOTS, 'hosted-pages.png') });
  await win.locator('.msg-ai').last().getByRole('button', { name: 'Undo all', exact: true }).click();
  await eventually(async () => assert.deepEqual(await snapshot(), initial));

  assert.equal(server.requests.filter((r) => r.url === '/v1/sessions').length, 1);
  for (const body of requests()) {
    assert.equal(body.model, 'siteorigin-qwen4-35b-a3b');
    assert.equal(body.max_tokens, 131072);
  }
  assert.deepEqual(errors, []);
  console.log('Hosted edits, shared navigation checks, undo, read-only export help and session reuse passed.');
} catch (error) {
  for (const { url, body } of server.requests)
    console.log(
      url,
      body.messages?.[0]?.content?.length,
      body.tools?.map((t) => t.function.name)
    );
  throw error;
} finally {
  await app.close();
  await server.stop();
  cleanup();
}
