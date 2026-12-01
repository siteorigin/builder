// The AI media workflow end to end, with two client sites (issue #41). In Kloof, two different photos are both imported
// as hero.jpg; the second is attached from Assets with "Use in AI chat"; the assistant looks both up, asks which one
// the Home hero should use and the author picks the other; the edit sets the hero's photo, its description (alt text)
// and its heading, and a private note on the photo in the library. The preview and a static export show that exact
// photo with that description, and never the note. A new thread is left with an unsent draft and the other photo, and
// the second client, Lighthouse, is created: nothing of Kloof's reaches its chat, its workspace or its model. Kloof is
// opened again: its draft is back, and the first conversation shows its question, the answer and the applied change.
// The model is a local OpenAI-compatible server in this process, scripted reply by reply with native tool calls, so
// nothing is sent to a real provider.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { answerChoosers, copiesMade, createProject, eventually, launch, scratch, step, withTimeout } from './harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('ai-media-journey');
const sites = join(WORK, 'sites');
const exportsDir = join(WORK, 'exports');
mkdirSync(exportsDir, { recursive: true });
const server = await new MockOpenAIServer().start();
let app;
let passed = false;

const REQUEST = 'Compare the two hero photos for the Home hero, ask me which to use, then use it';
const QUESTION = 'Which photo should the Home hero use?';
const HEADING = 'Rooms made for slow mornings';
const ALT = 'A living room in warm terracotta light';
const NOTE = 'Kloof library note: shot for the spring campaign';
const DRAFT = 'Kloof only: try the blue photo in the footer';
const LIGHTHOUSE_REQUEST = 'Which photos named hero does this site have?';

try {
  /** A photo of one flat colour, saved as hero.jpg in its own folder. */
  const heroJpg = async (folder, background) => {
    const dir = join(WORK, folder);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'hero.jpg');
    await sharp({ create: { width: 900, height: 600, channels: 3, background } }).jpeg({ quality: 80 }).toFile(file);
    return file;
  };
  const photos = [await heroJpg('kloof-1', { r: 200, g: 90, b: 40 }), await heroJpg('kloof-2', { r: 40, g: 90, b: 200 })];
  const lighthousePhoto = await heroJpg('lighthouse', { r: 60, g: 160, b: 90 });

  const launched = await launch(WORK);
  app = launched.app;
  const { win, errors } = launched;
  // Native tool calls and a large window: the run has the general apply_operations a whole-site edit needs.
  await win.evaluate((baseURL) => window.builder.app.setSettings({ ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native', contextWindow: 128000 } } }), server.baseURL);
  await win.reload();
  await win.waitForSelector('.welcome');

  const message = () => win.getByRole('textbox', { name: 'Message' });
  const card = () => win.locator('.question-card');
  const log = () => win.locator('.chat-log');
  const composerImages = () => win.locator('.composer .image-chip');
  const chatTitle = () => win.locator('.chat-title');
  const frame = () => win.frameLocator('.frame-box iframe');
  const posts = () => server.requests.filter((r) => r.method === 'POST');
  const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
  /** Every string a request sent the model, wherever it sits in the message format. */
  const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
  /** The editor context the latest user message of a POST carried. */
  const editorContext = (post) => {
    const said = strings(post.body.messages).filter((t) => t.includes('<editor_context>')).at(-1);
    return JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(said)[1]);
  };
  /** The result of the latest call of tool `name`, as the native request carries it back to the model (the app gives each call its own ID). */
  const toolResult = (post, name) => {
    const ids = post.body.messages.flatMap((x) => (x.role === 'assistant' ? (x.tool_calls ?? []) : [])).filter((c) => c.function?.name === name).map((c) => c.id);
    const m = post.body.messages.filter((x) => x.role === 'tool' && ids.includes(x.tool_call_id)).at(-1);
    return m ? JSON.parse(typeof m.content === 'string' ? m.content : strings(m.content).join('')) : undefined;
  };
  const offered = (post) => (post.body.tools ?? []).map((t) => t.function?.name ?? t.name);
  const loaded = (locator) => locator.evaluate((img) => img.complete && img.naturalWidth > 0);
  const openAiTab = async () => {
    if ((await win.locator('.toolbar .ai-toggle').getAttribute('aria-pressed')) !== 'true') await win.locator('.toolbar .ai-toggle').click();
    await message().waitFor();
  };
  const composerIs = (text) => eventually(async () => assert.equal(await message().inputValue(), text));
  const workspace = (dir) => {
    const f = join(dir, '.siteorigin', 'workspace.json');
    return existsSync(f) ? readFileSync(f, 'utf8') : '';
  };
  /** Home's hero: its node and image as saved. */
  const hero = async () => {
    const { state } = await snapshot();
    const home = state.pages[state.site.homePageId];
    const id = home.rootIds.find((n) => home.nodes[n].kind === 'instance' && state.components[home.nodes[n].definitionId]?.componentId === 'hero.split');
    assert.ok(id, 'Home starts with the split hero');
    return { pageId: home.id, nodeId: id, props: home.nodes[id].props };
  };
  /** The hero's photo in the preview, once loaded: the file it shows and its alt text. */
  const previewHero = async (nodeId) =>
    eventually(async () => {
      const img = frame().locator(`[data-so-node="${nodeId}"] img.so-part--media`).first();
      assert.equal(await loaded(img), true, 'the hero photo shows in the preview');
      return img.evaluate((e) => ({ src: new URL(e.currentSrc || e.src).pathname, alt: e.alt }));
    }, 60000);
  /** The files the preview serves for an asset: its own and its smaller copies. */
  const servedFiles = (record) => [record.file, ...(record.variants ?? []).map((v) => v.file)].map((f) => `/${f.replace(/^static\//, '')}`);

  step('Kloof: a business site with two different photos, both imported as hero.jpg');
  await createProject(win, { name: 'Kloof Light Studio', parentDir: sites, starter: 'business', sampleImages: true });
  const kloofDir = (await snapshot()).dir;
  const imported = await win.evaluate((paths) => window.builder.project.importAssets(paths, 'image'), photos);
  assert.equal(imported.ok, true, imported.message);
  const [warm, blue] = imported.assetIds;
  assert.ok(warm && blue && warm !== blue, 'two assets');
  const snap = await copiesMade(win, [warm, blue]);
  const assets = snap.state.assets.assets;
  const name = assets[warm].name;
  assert.equal(assets[blue].name, name, 'both are named the same');
  assert.notEqual(assets[warm].file, assets[blue].file, 'two different files');
  const before = await hero();
  assert.ok(before.props.image?.assetId && ![warm, blue].includes(before.props.image.assetId), 'the hero starts with the sample photo');

  step('the blue photo goes to the AI chat from Assets, and the request may change the whole site');
  await openAiTab();
  const firstThread = await eventually(async () => {
    const id = await log().getAttribute('data-conversation-id');
    assert.ok(id, 'the chat names its conversation');
    return id;
  }, 15000);
  await win.getByRole('button', { name: 'Assets', exact: true }).click();
  await win.locator(`[data-asset="${blue}"]`).click();
  await win.getByTestId('asset-same-name').waitFor();
  await win.getByRole('button', { name: 'Use in AI chat' }).click();
  await message().waitFor();
  await eventually(async () => assert.deepEqual(await composerImages().evaluateAll((els) => els.map((e) => e.dataset.assetId)), [blue]));
  await win.locator('.composer .scope-chip').click();
  await win.getByRole('menuitemradio', { name: /^Whole site/ }).click();
  await eventually(async () => assert.match(await win.locator('.composer .scope-chip').getAttribute('aria-label'), /^What the AI may change: Whole site/));

  step('the assistant looks up both photos and asks which one to use');
  const sentAt = posts().length;
  server.script(toolCallReply('search_assets', { query: 'hero' }, { id: 'find-photos' }), toolCallReply('request_clarification', { question: QUESTION, assetIds: [warm, blue], choices: ['Keep the current photo'] }, { id: 'ask-photo' }));
  await message().fill(REQUEST);
  await message().press('Enter');
  await card().waitFor({ timeout: 30000 });
  const [asked, looked] = [posts()[sentAt], posts()[sentAt + 1]];
  assert.deepEqual(editorContext(asked).attachedImages, [{ assetId: blue, name }], 'the attached photo reaches the model by ID and name alone');
  assert.doesNotMatch(JSON.stringify(asked.body.messages), /static\/assets|data:image|base64|image_url/, 'no file path or picture data is sent');
  assert.ok(offered(asked).includes('apply_operations'), `the whole-site run may apply operations (${offered(asked).join(', ')})`);
  const found = JSON.stringify(toolResult(looked, 'search_assets'));
  assert.ok(found.includes(warm) && found.includes(blue), 'the search lists both photos by ID');
  assert.deepEqual(await card().locator('.image-choice').evaluateAll((els) => els.map((e) => e.dataset.assetId)), [warm, blue], 'both photos are offered');
  for (const id of [warm, blue]) await eventually(async () => assert.equal(await loaded(card().locator(`[data-asset-id="${id}"] img`)), true, `${id} shows`), 30000);
  await win.locator('.chat').screenshot({ path: join(SHOTS, 'ai-media-journey-question.png') });

  step('the author compares them and chooses the warm photo; the edit uses exactly that one');
  let editArgs;
  server.script(
    (req) => {
      // The answer names the exact photo, and the revision the edit builds on.
      const answer = toolResult(req, 'request_clarification');
      const chosen = /assetId: ([\w-]+)/.exec(String(answer?.answer))?.[1];
      editArgs = {
        expectedRevision: answer.revision,
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: before.pageId }, nodeId: before.nodeId, prop: 'image', value: { assetId: chosen, alt: ALT } },
          { type: 'instance.setProp', owner: { kind: 'page', id: before.pageId }, nodeId: before.nodeId, prop: 'heading', value: HEADING },
          { type: 'asset.update', assetId: chosen, description: NOTE }
        ]
      };
      return toolCallReply('apply_operations', editArgs, { id: 'edit-hero' });
    },
    textReply('The Home hero now uses the warm photo, with its description.')
  );
  // Previewed first, then closed: nothing is answered.
  const comparing = posts().length;
  await card().getByRole('button', { name: `Preview ${name} (${blue})` }).click();
  const dialog = win.getByRole('dialog');
  await dialog.getByRole('heading', { name: `${name} (${blue})` }).waitFor();
  await dialog.locator('.btn', { hasText: 'Close' }).click();
  await dialog.waitFor({ state: 'detached' });
  await win.waitForTimeout(300);
  assert.equal(posts().length, comparing, 'comparing answers nothing');
  await card().getByRole('button', { name: `Preview ${name} (${warm})` }).click();
  await dialog.getByRole('heading', { name: `${name} (${warm})` }).waitFor();
  await dialog.getByRole('button', { name: 'Choose this picture' }).click();
  await log().getByText('The Home hero now uses the warm photo, with its description.').waitFor({ timeout: 90000 });
  assert.match(toolResult(posts()[comparing], 'request_clarification').answer, new RegExp(`assetId: ${warm}\\)`), 'the model heard the chosen photo');
  assert.equal(editArgs.operations[0].value.assetId, warm);
  const edited = toolResult(posts().at(-1), 'apply_operations');
  assert.equal(edited.ok, true, `the edit lands: ${JSON.stringify(edited)}`);
  await win.locator('.result-card .result-title').last().waitFor();

  step('the saved site and the preview show the warm photo with its description');
  const after = await hero();
  assert.deepEqual(after.props.image, { assetId: warm, alt: ALT });
  assert.equal(after.props.heading, HEADING);
  const library = (await snapshot()).state.assets.assets;
  assert.equal(library[warm].description, NOTE, 'the library note is on the chosen photo');
  assert.equal(library[blue].description ?? '', '', 'and not on the other');
  const shown = await previewHero(after.nodeId);
  assert.ok(servedFiles(library[warm]).includes(shown.src), `the preview shows the warm photo or a smaller copy of it (${shown.src})`);
  assert.equal(shown.alt, ALT, 'with its description');
  await frame().getByRole('heading', { name: HEADING }).waitFor();

  step('the exported hero is the warm photo with its description, and the library note stays out');
  await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
  const exported = await withTimeout(win.evaluate(() => window.builder.project.exportStatic()), 300000, 'Static export');
  assert.equal(exported.ok, true, `the export succeeds: ${exported.message}`);
  const html = readFileSync(join(exported.path, 'index.html'), 'utf8');
  const stem = (record) => basename(record.file).replace(/\.\w+$/, '');
  const heroImg = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(stem(library[warm])));
  assert.ok(heroImg, 'the exported Home page shows the warm photo');
  assert.ok(heroImg.includes(`alt="${ALT}"`), `with its description (${heroImg})`);
  assert.ok(!html.includes(stem(library[blue])), 'and never the blue one');
  assert.ok(html.includes(HEADING), 'the new heading is exported');
  assert.ok(!html.includes(NOTE), 'the private library note is not on the website');
  const src = /\ssrc="([^"]+)"/.exec(heroImg)[1];
  assert.ok(existsSync(join(exported.path, decodeURI(src.replace(/^\//, '')))), `the exported photo is a file of the website (${src})`);

  step('a new Kloof thread is left with an unsent draft and the blue photo');
  await win.getByRole('button', { name: 'New conversation', exact: true }).click();
  await eventually(async () => assert.equal(await chatTitle().textContent(), 'New conversation'));
  const draftThread = await log().getAttribute('data-conversation-id');
  assert.notEqual(draftThread, firstThread);
  await message().fill(DRAFT);
  // Assets is still open on the photo the first request attached: back to the library, and that photo again.
  await win.getByRole('button', { name: 'All images' }).click();
  await win.locator(`[data-asset="${blue}"]`).click();
  await win.getByRole('button', { name: 'Use in AI chat' }).click();
  await eventually(async () => assert.deepEqual(await composerImages().evaluateAll((els) => els.map((e) => e.dataset.assetId)), [blue]));
  await composerIs(DRAFT);
  await eventually(() => assert.match(workspace(kloofDir), new RegExp(blue)), 10000);

  step('Lighthouse: the second client starts with an empty chat that knows nothing of Kloof');
  const kloofPosts = posts().length;
  await createProject(win, { name: 'Lighthouse Bakery', parentDir: sites, starter: 'business', sampleImages: true });
  const lighthouseDir = (await snapshot()).dir;
  assert.notEqual(lighthouseDir, kloofDir);
  await openAiTab();
  await eventually(async () => assert.equal(await chatTitle().textContent(), 'New conversation'));
  await composerIs('');
  assert.equal(await composerImages().count(), 0, 'no Kloof photo in the composer');
  assert.equal(await win.locator('.send-btn').isDisabled(), true, 'nothing to send');
  assert.doesNotMatch(await win.locator('.composer .scope-chip').getAttribute('aria-label'), /Whole site/, 'Kloof’s choice to change the whole site stays with Kloof');
  assert.equal(await log().locator('.msg-user, .question-card, .answered, .result-card').count(), 0, 'no Kloof turn in the chat');
  assert.ok(![firstThread, draftThread].includes(await log().getAttribute('data-conversation-id')), 'a conversation of its own');
  await win.getByRole('button', { name: 'Earlier conversations' }).click();
  await win.waitForTimeout(300);
  assert.equal(await win.locator('.menu [role^="menuitem"]', { hasText: /Compare the two hero photos|Kloof only/ }).count(), 0, 'no Kloof conversation or draft is listed');
  await win.keyboard.press('Escape');

  step('Lighthouse imports its own hero.jpg and asks about it: the model hears nothing of Kloof');
  const own = await win.evaluate((paths) => window.builder.project.importAssets(paths, 'image'), [lighthousePhoto]);
  assert.equal(own.ok, true, own.message);
  const [lighthouseHero] = own.assetIds;
  await copiesMade(win, [lighthouseHero]);
  assert.ok(![warm, blue].includes(lighthouseHero));
  server.script(toolCallReply('search_assets', { query: 'hero' }, { id: 'find-lighthouse' }), textReply('Lighthouse has one photo named hero.'));
  await message().fill(LIGHTHOUSE_REQUEST);
  await message().press('Enter');
  await log().getByText('Lighthouse has one photo named hero.').waitFor({ timeout: 60000 });
  const lighthousePosts = posts().slice(kloofPosts);
  assert.equal(lighthousePosts.length, 2, 'two requests for Lighthouse');
  const heard = JSON.stringify(lighthousePosts.map((p) => p.body));
  for (const word of [warm, blue, 'Kloof', REQUEST, QUESTION, ALT, NOTE, DRAFT, HEADING]) assert.ok(!heard.includes(word), `the Lighthouse model never hears "${word}"`);
  assert.ok(JSON.stringify(toolResult(lighthousePosts[1], 'search_assets')).includes(lighthouseHero), 'its search finds its own photo');
  assert.equal(editorContext(lighthousePosts[0]).attachedImages, undefined, 'no photo is attached');
  assert.notEqual((await hero()).props.image?.assetId, warm, 'Lighthouse’s hero is its own');
  await eventually(() => assert.ok(workspace(lighthouseDir).length > 0, 'Lighthouse has saved its workspace'));
  assert.doesNotMatch(workspace(lighthouseDir), new RegExp(`${warm}|${blue}|Kloof`), 'no Kloof draft or photo in Lighthouse’s workspace');
  assert.doesNotMatch(workspace(kloofDir), new RegExp(`${lighthouseHero}|Lighthouse`), 'and nothing of Lighthouse’s in Kloof’s');

  step('Kloof again: its draft and photo are back, and the first conversation shows the question, the answer and the edit');
  const reopened = await win.evaluate((d) => window.builder.projects.open(d), kloofDir);
  assert.equal(reopened.ok, true, `Kloof opens: ${reopened.message ?? ''}`);
  await win.waitForSelector('.editor');
  await frame().locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 90000 });
  await openAiTab();
  // The unsent thread left open comes back as a new conversation holding its draft (an unsaved thread has no file).
  await eventually(async () => assert.equal(await chatTitle().textContent(), 'New conversation'), 15000);
  assert.notEqual(await log().getAttribute('data-conversation-id'), firstThread);
  await composerIs(DRAFT);
  await eventually(async () => assert.deepEqual(await composerImages().evaluateAll((els) => els.map((e) => e.dataset.assetId)), [blue]));
  await win.getByRole('button', { name: 'Earlier conversations' }).click();
  assert.equal(await win.locator('.menu [role^="menuitem"]', { hasText: LIGHTHOUSE_REQUEST }).count(), 0, 'no Lighthouse conversation is listed');
  await win.locator('.menu [role^="menuitem"]', { hasText: 'Compare the two hero photos' }).first().click();
  await eventually(async () => assert.equal(await log().getAttribute('data-conversation-id'), firstThread), 15000);
  await log().getByText(REQUEST).waitFor();
  assert.deepEqual(await log().locator('.msg-user .image-chip').evaluateAll((els) => els.map((e) => e.dataset.assetId)), [blue], 'the request shows the photo it was sent with');
  await log().getByText(QUESTION).waitFor();
  const answered = log().locator('.answered');
  assert.match(await answered.innerText(), /You chose:/);
  assert.deepEqual(await answered.locator('.image-chip').evaluateAll((els) => els.map((e) => e.dataset.assetId)), [warm], 'the answer is the warm photo');
  await log().getByText('The Home hero now uses the warm photo, with its description.').waitFor();
  assert.equal((await win.locator('.result-card .result-title').last().innerText()).trim(), 'Completed');
  assert.ok((await win.locator('.result-card').last().getByRole('button', { name: 'Undo turn' }).count()) > 0, 'the applied change can still be undone from its turn');
  assert.equal(await card().count(), 0, 'nothing is waiting for an answer');
  assert.deepEqual((await hero()).props.image, { assetId: warm, alt: ALT }, 'the change is still applied');
  const again = await previewHero(after.nodeId);
  assert.equal(again.alt, ALT);
  await win.locator('.chat').screenshot({ path: join(SHOTS, 'ai-media-journey-reopened.png') });

  assert.deepEqual(errors, [], 'no page errors');
  passed = true;
  console.log('\nai-media-journey: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
