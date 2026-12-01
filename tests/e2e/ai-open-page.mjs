// Chat opens another page (#2747): asked in a question to open a page folded away two levels down in Pages, the
// assistant's set_preview opens it on the canvas, unfolds the pages it sits under so its row shows selected, and
// leaves the site, its revision and its History as they were. A page that is not in the site changes nothing. The
// model is a local OpenAI-compatible server in this process, scripted reply by reply.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';
import { MockOpenAIServer, envelopeReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('ai-open-page');
const server = await new MockOpenAIServer().start();
let app;
let passed = false;

try {
  const launched = await launch(WORK);
  app = launched.app;
  const { win, errors } = launched;
  await win.evaluate((baseURL) => window.builder.app.setSettings({ ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'constrained-json' } } }), server.baseURL);
  await win.reload();
  await win.waitForSelector('.welcome');

  const message = () => win.getByRole('textbox', { name: 'Message' });
  const log = () => win.locator('.chat-log');
  const posts = () => server.requests.filter((r) => r.method === 'POST');
  const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
  const apply = (operations) => win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Author edit' }), operations);
  const pagesPanel = () => win.locator('.side-panel-view:not([hidden]) .pages-list');
  const pageRow = (title) => pagesPanel().locator('[data-page]', { hasText: title }).first();
  const fold = (title) => pagesPanel().locator(`button.page-fold[aria-label$=" of ${title}"]`);
  const title = () => win.locator('.toolbar .project-title').innerText();

  step('a site with Sofia two levels down, under Team and Staff, both folded away in Pages, viewed on Home');
  await createProject(win, { name: 'Kloof Light Studio', parentDir: WORK, starter: 'business', sampleImages: false });
  for (const [t, route] of [['Team', '/team/'], ['Staff', '/team/staff/'], ['Sofia Rossi', '/team/staff/sofia/']]) assert.equal((await apply([{ type: 'page.create', title: t, route }])).ok, true, `${t} is made`);
  let snap = await snapshot();
  const sofia = Object.values(snap.state.pages).find((p) => p.title === 'Sofia Rossi');
  if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true') await win.locator('.rail [aria-label="Pages"]').click();
  await pageRow('Home').click();
  await eventually(async () => assert.match(await title(), /Home/));
  await pageRow('Staff').waitFor();
  await fold('Staff').click();
  await fold('Team').click();
  await eventually(async () => assert.equal(await pageRow('Sofia Rossi').count(), 0, 'Sofia is folded away'));
  assert.equal(await fold('Team').getAttribute('aria-expanded'), 'false');

  step('a question asks to open her page; the assistant opens it with set_preview');
  await win.locator('.dock-tab', { hasText: 'AI' }).click();
  await message().waitFor();
  await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
  await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
  const before = await snapshot();
  server.script(envelopeReply('set_preview', { page: sofia.id }, 'Opening the page'), envelopeReply('finish', { message: 'Sofia Rossi’s page is open.' }));
  await message().fill('Open Sofia’s profile; do not edit.');
  await message().press('Enter');
  await log().getByText('Answered · site unchanged').waitFor({ timeout: 30000 });
  assert.ok(JSON.stringify(posts()[0].body.response_format).includes('"set_preview"'), 'the question is offered set_preview');
  assert.match(JSON.stringify(posts()[1].body.messages), /\\"ok\\":true/, 'the editor opened the page');

  step('the canvas shows Sofia, and Pages unfolds Team and Staff with her row selected');
  await eventually(async () => assert.match(await title(), /Sofia Rossi/));
  await eventually(async () => assert.match((await pageRow('Sofia Rossi').getAttribute('class')) ?? '', /\bselected\b/));
  assert.equal(await fold('Team').getAttribute('aria-expanded'), 'true');
  assert.equal(await fold('Staff').getAttribute('aria-expanded'), 'true');
  const after = await snapshot();
  assert.equal(after.revision, before.revision, 'opening a page changes nothing in the site');
  assert.deepEqual(after.history, before.history, 'and adds no History step');
  assert.deepEqual(after.state, before.state);
  await win.screenshot({ path: join(SHOTS, 'ai-open-page.png') });

  step('a page the site does not have leaves the editor where it is');
  server.script(envelopeReply('set_preview', { page: 'pg_nowhere' }, 'Opening the page'), envelopeReply('finish', { message: 'There is no such page.' }));
  await message().fill('Open the Nowhere page');
  await message().press('Enter');
  await eventually(async () => assert.equal((await log().getByText('Answered · site unchanged').count()) >= 2, true), 30000);
  assert.match(JSON.stringify(posts().at(-1).body.messages), /No page has the ID, route or title/);
  assert.match(await title(), /Sofia Rossi/, 'the page shown stays');
  assert.equal((await snapshot()).revision, before.revision);

  assert.deepEqual(errors, [], 'no page errors');
  passed = true;
  console.log('\nai-open-page: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
