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
  await win.evaluate(
    (baseURL) =>
      window.builder.app.setSettings({
        ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'constrained-json' } }
      }),
    server.baseURL
  );
  await win.reload();
  await win.waitForSelector('.welcome');

  const message = () => win.getByRole('textbox', { name: 'Message' });
  const log = () => win.locator('.chat-log');
  const posts = () => server.requests.filter((r) => r.method === 'POST');
  const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
  const apply = (operations) =>
    win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Author edit' }), operations);
  const pagesPanel = () => win.locator('.side-panel-view:not([hidden]) .pages-list');
  const pageRow = (title) => pagesPanel().locator('[data-page]', { hasText: title }).first();
  const fold = (title) => pagesPanel().locator(`button.page-fold[aria-label$=" of ${title}"]`);
  const title = () => win.locator('.toolbar .toolbar-page').innerText();
  /** Whether the canvas's frame has loaded the page at this address. */
  const canvasAt = (route) =>
    win.frames().some((f) => f !== win.mainFrame() && f.url().startsWith('http') && new URL(f.url()).pathname.endsWith(route));
  /** What the model was sent in a request, with the tool results' own quotes unescaped. */
  const sent = (post) => JSON.stringify(post.body.messages).replaceAll('\\"', '"');
  /** Wait for the replies scripted for one request to have been asked for. */
  const answered = (count) => eventually(async () => assert.ok(posts().length >= count), 30000);

  step('a site with Sofia two levels down, under Team and Staff, both folded away in Pages, viewed on Home');
  await createProject(win, { name: 'Kloof Light Studio', parentDir: WORK, starter: 'business', sampleImages: false });
  for (const [t, route] of [
    ['Team', '/team/'],
    ['Staff', '/team/staff/'],
    ['Sofia Rossi', '/team/staff/sofia/']
  ])
    assert.equal((await apply([{ type: 'page.create', title: t, route }])).ok, true, `${t} is made`);
  let snap = await snapshot();
  const sofia = Object.values(snap.state.pages).find((p) => p.title === 'Sofia Rossi');
  if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail [aria-label="Pages"]').click();
  await pageRow('Home').click();
  await eventually(async () => assert.match(await title(), /Home/));
  await pageRow('Staff').waitFor();
  await eventually(async () => assert.ok(canvasAt('/')));
  await fold('Staff').click();
  await eventually(async () => assert.equal(await pageRow('Sofia Rossi').count(), 0, 'Sofia is folded away under Staff'));
  assert.equal(await fold('Staff').getAttribute('aria-expanded'), 'false');
  await fold('Team').click();
  await eventually(async () => assert.equal(await pageRow('Staff').count(), 0, 'and Staff under Team'));
  assert.equal(await fold('Team').getAttribute('aria-expanded'), 'false');

  step('a question asks to open her page; the assistant asks for the preview controls (#3863) and opens it with set_preview');
  if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail-right [data-rail="ai"]').click();
  await message().waitFor();
  await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
  await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
  const before = await snapshot();
  server.script(
    envelopeReply('request_tools', { groups: ['preview'] }, 'Getting the preview controls'),
    envelopeReply('set_preview', { page: sofia.id }, 'Opening the page'),
    envelopeReply('finish', { message: 'Sofia Rossi’s page is open.' })
  );
  await message().fill('Open Sofia’s profile; do not edit.');
  await message().press('Enter');
  await log().getByText('Answered, site unchanged').waitFor({ timeout: 30000 });
  // A small model asks for the controls itself, whatever words the request uses: they come on its next step.
  assert.doesNotMatch(
    JSON.stringify(posts()[0].body.response_format),
    /"set_preview"/,
    'the question is first offered the controls to ask for'
  );
  assert.match(JSON.stringify(posts()[0].body.response_format), /"preview"/);
  assert.match(JSON.stringify(posts()[1].body.response_format), /"set_preview"[\s\S]*"page"/, 'then set_preview, with its page');
  assert.ok(sent(posts()[2]).includes('"changed":["page"]'), 'the editor says it opened the page');
  assert.ok(sent(posts()[2]).includes(`"page":{"id":"${sofia.id}","title":"Sofia Rossi","route":"/team/staff/sofia/"}`), 'and names it');

  step('the canvas shows Sofia, and Pages unfolds Team and Staff with her row selected');
  await eventually(async () => assert.match(await title(), /Sofia Rossi/));
  await eventually(async () => assert.ok(canvasAt('/team/staff/sofia/'), 'the canvas loads her page'), 20000);
  await eventually(async () => assert.match((await pageRow('Sofia Rossi').getAttribute('class')) ?? '', /\bselected\b/));
  assert.equal(await fold('Team').getAttribute('aria-expanded'), 'true');
  assert.equal(await fold('Staff').getAttribute('aria-expanded'), 'true');
  // A reply keeps the design the author can fork from (#5168). This is separate from editing the project.
  const { turnStates: beforeDesigns, ...beforeEdits } = before.history;
  assert.equal(beforeDesigns, undefined);
  const after = await eventually(async () => {
    const s = await snapshot();
    assert.match(s.history.turnStates ?? '', /^1:([^:]+):\1$/, 'History remembers this one reply’s design');
    return s;
  });
  assert.equal(after.revision, before.revision, 'opening a page changes nothing in the site');
  const { turnStates: _reply, ...edits } = after.history;
  assert.deepEqual(edits, beforeEdits, 'and adds no History step');
  assert.deepEqual(after.state, before.state);
  await win.screenshot({ path: join(SHOTS, 'ai-open-page.png') });

  step('folded away again while she is open, an edit request to show her unfolds Team once more');
  await fold('Team').click();
  await eventually(async () => assert.equal(await pageRow('Sofia Rossi').count(), 0));
  await win.getByRole('button', { name: /^What your next message does: Ask/ }).click();
  await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
  let asked = posts().length;
  server.script(
    envelopeReply('request_tools', { groups: ['preview'] }),
    envelopeReply('set_preview', { page: 'Sofia Rossi' }, 'Opening the page'),
    envelopeReply('finish', { message: 'Sofia Rossi’s page is open.' })
  );
  await message().fill('Show me Sofia Rossi');
  await message().press('Enter');
  await answered(asked + 3);
  assert.ok(sent(posts()[asked + 2]).includes('"changed":[]'), 'she was already open');
  await eventually(async () => assert.match((await pageRow('Sofia Rossi').getAttribute('class')) ?? '', /\bselected\b/));
  assert.equal(await fold('Team').getAttribute('aria-expanded'), 'true');
  assert.equal(await fold('Staff').getAttribute('aria-expanded'), 'true');

  step('a page the site does not have leaves the editor where it is');
  asked = posts().length;
  server.script(
    envelopeReply('request_tools', { groups: ['preview'] }),
    envelopeReply('set_preview', { page: 'pg_nowhere', viewport: 'phone' }, 'Opening the page'),
    envelopeReply('finish', { message: 'There is no such page.' })
  );
  await message().fill('Open the Nowhere page on a phone');
  await message().press('Enter');
  await answered(asked + 3);
  assert.ok(sent(posts()[asked + 2]).includes('"code":"INVALID_ARGUMENT"'));
  assert.match(sent(posts()[asked + 2]), /No page has the ID, route or title \W*pg_nowhere/);
  await eventually(async () => assert.equal(await win.locator('.ai-column-head .col-status').count(), 0), 30000);
  assert.match(await title(), /Sofia Rossi/, 'the page shown stays');
  assert.ok(canvasAt('/team/staff/sofia/'));
  const last = await snapshot();
  assert.equal(last.revision, before.revision, 'no request changed the site');
  const { turnStates: _afterDesigns, ...afterEdits } = last.history;
  assert.deepEqual(afterEdits, beforeEdits, 'the requests leave the project’s edit history unchanged');

  step('a question from a collection page describes its index to Chat, never the editing page underneath');
  const added = await apply([
    { type: 'collection.create', collectionId: 'people', name: 'People', kind: 'structured', route: '/people/', addToNavigation: true },
    { type: 'collection.create', collectionId: 'services', name: 'Services', route: '/services/', archiveTemplate: 'start' }
  ]);
  assert.ok(added.ok, added.error?.message);
  const created = await snapshot();
  await pagesPanel().locator('[data-collection-page="people"]').click();
  await eventually(async () => assert.ok(canvasAt('/people/')), 30000);
  const chip = win.locator('.composer .scope-chip');
  assert.match(await chip.innerText(), /Whole site[\s\S]*People index/);
  await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
  await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
  assert.match(await chip.innerText(), /People index/);
  asked = posts().length;
  server.script(envelopeReply('finish', { message: 'You are viewing the People index.' }));
  await message().fill('Which listing am I looking at?');
  await message().press('Enter');
  await answered(asked + 1);
  const about = sent(posts()[asked]);
  assert.match(about, /"currentCollectionPage"\s*:\s*\{[^}]*"collectionId"\s*:\s*"people"[^}]*"route"\s*:\s*"\/people\/"/);
  assert.doesNotMatch(about, /"currentPage"\s*:\s*\{/);
  await log().getByText('You are viewing the People index.').first().waitFor();
  await pagesPanel().locator('[data-collection-page="services"]').click();
  await eventually(async () => assert.ok(canvasAt('/services/')), 30000);
  assert.match(await chip.innerText(), /Services index layout/);
  assert.equal((await snapshot()).revision, created.revision, 'asking about the index leaves its design and entries alone');

  assert.deepEqual(errors, [], 'no page errors');
  passed = true;
  console.log('\nai-open-page: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
