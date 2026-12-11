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
    await sharp({ create: { width: 900, height: 600, channels: 3, background } })
      .jpeg({ quality: 80 })
      .toFile(file);
    return file;
  };
  const photos = [await heroJpg('kloof-1', { r: 200, g: 90, b: 40 }), await heroJpg('kloof-2', { r: 40, g: 90, b: 200 })];
  const lighthousePhoto = await heroJpg('lighthouse', { r: 60, g: 160, b: 90 });

  const launched = await launch(WORK);
  app = launched.app;
  const { win, errors } = launched;
  // Native tool calls and a large window: the run has the general apply_operations a whole-site edit needs.
  await win.evaluate(
    (baseURL) =>
      window.builder.app.setSettings({
        ai: {
          provider: 'local',
          models: { local: 'test-model' },
          local: { baseURL, allowRemote: false, toolMode: 'native', contextWindow: 128000 }
        }
      }),
    server.baseURL
  );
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
  const strings = (v) =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(strings)
        : v && typeof v === 'object'
          ? Object.values(v).flatMap(strings)
          : [];
  /** The editor context the latest user message of a POST carried. */
  const editorContext = (post) => {
    const said = strings(post.body.messages)
      .filter((t) => t.includes('<editor_context>'))
      .at(-1);
    return JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(said)[1]);
  };
  /** The result of the latest call of tool `name`, as the native request carries it back to the model (the app gives each call its own ID). */
  const toolResult = (post, name) => {
    const ids = post.body.messages
      .flatMap((x) => (x.role === 'assistant' ? (x.tool_calls ?? []) : []))
      .filter((c) => c.function?.name === name)
      .map((c) => c.id);
    const m = post.body.messages.filter((x) => x.role === 'tool' && ids.includes(x.tool_call_id)).at(-1);
    return m ? JSON.parse(typeof m.content === 'string' ? m.content : strings(m.content).join('')) : undefined;
  };
  const offered = (post) => (post.body.tools ?? []).map((t) => t.function?.name ?? t.name);
  const openAiTab = async () => {
    if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
      await win.locator('.rail-right [data-rail="ai"]').click();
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
    const id = home.rootIds.find(
      (n) => home.nodes[n].kind === 'instance' && state.components[home.nodes[n].definitionId]?.componentId === 'hero.split'
    );
    assert.ok(id, 'Home starts with the split hero');
    return { pageId: home.id, nodeId: id, props: home.nodes[id].props };
  };
  /** The files the preview serves for an asset: its own and its smaller copies. */
  const servedFiles = (record) => [record.file, ...(record.variants ?? []).map((v) => v.file)].map((f) => `/${f.replace(/^static\//, '')}`);
  /** The file a loaded picture shows, or null while it is still loading. */
  const showing = (locator) =>
    locator.evaluate((img) => (img.complete && img.naturalWidth > 0 ? new URL(img.currentSrc || img.src).pathname : null), undefined, {
      timeout: 5000
    });
  /** Wait until the hero's photo in the preview is `record` (or a smaller copy of it), loaded, with `alt`. */
  const previewHeroIs = (nodeId, record, alt) =>
    eventually(async () => {
      const img = frame().locator(`[data-so-node="${nodeId}"] img.so-part--media`).first();
      const src = await showing(img);
      assert.ok(src && servedFiles(record).includes(src), `the preview shows ${record.id} or a smaller copy of it (${src})`);
      assert.equal(await img.getAttribute('alt', { timeout: 5000 }), alt, 'with its description');
    }, 60000);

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
  await eventually(async () =>
    assert.match(await win.locator('.composer .scope-chip').getAttribute('aria-label'), /^What the AI may change: Whole site/)
  );

  step('the assistant looks up both photos and asks which one to use');
  const sentAt = posts().length;
  server.script(
    toolCallReply('search_assets', { query: 'hero' }, { id: 'find-photos' }),
    toolCallReply(
      'request_clarification',
      { question: QUESTION, assetIds: [blue, warm], choices: ['Keep the current photo'] },
      { id: 'ask-photo' }
    )
  );
  await message().fill(REQUEST);
  await message().press('Enter');
  await card().waitFor({ timeout: 30000 });
  const [asked, looked] = [posts()[sentAt], posts()[sentAt + 1]];
  assert.deepEqual(
    editorContext(asked).attachedImages,
    [{ assetId: blue, name }],
    'the attached photo reaches the model by ID and name alone'
  );
  assert.doesNotMatch(
    JSON.stringify(asked.body.messages),
    /static\/assets|data:image|base64|image_url/,
    'no file path or picture data is sent'
  );
  assert.ok(offered(asked).includes('apply_operations'), `the whole-site run may apply operations (${offered(asked).join(', ')})`);
  const found = JSON.stringify(toolResult(looked, 'search_assets'));
  assert.ok(found.includes(warm) && found.includes(blue), 'the search lists both photos by ID');
  // The attached photo is offered first, so choosing the warm one is never the same as taking the first offered.
  assert.deepEqual(
    await card()
      .locator('.image-choice')
      .evaluateAll((els) => els.map((e) => e.dataset.assetId)),
    [blue, warm],
    'both photos are offered'
  );
  for (const id of [blue, warm]) {
    await eventually(async () => {
      const src = await showing(card().locator(`[data-asset-id="${id}"] img`));
      assert.ok(src && servedFiles(assets[id]).includes(src), `${id} shows its own photo (${src})`);
    }, 30000);
  }
  await win.locator('.chat').screenshot({ path: join(SHOTS, 'ai-media-journey-question.png') });

  step('the author compares them and chooses the warm photo; the edit uses exactly that one');
  let editArgs;
  server.script((req) => {
    // The answer names the exact photo, and the revision the edit builds on.
    const answer = toolResult(req, 'request_clarification');
    const chosen = /assetId: ([\w-]+)/.exec(String(answer?.answer))?.[1];
    editArgs = {
      expectedRevision: answer.revision,
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: before.pageId },
          nodeId: before.nodeId,
          prop: 'image',
          value: { assetId: chosen, alt: ALT }
        },
        { type: 'instance.setProp', owner: { kind: 'page', id: before.pageId }, nodeId: before.nodeId, prop: 'heading', value: HEADING },
        { type: 'asset.update', assetId: chosen, description: NOTE }
      ]
    };
    return toolCallReply('apply_operations', editArgs, { id: 'edit-hero' });
  }, textReply('The Home hero now uses the warm photo, with its description.'));
  // Previewed first, then closed: nothing is answered.
  const comparing = posts().length;
  await card()
    .getByRole('button', { name: `Preview ${name} (${blue})` })
    .click();
  const dialog = win.getByRole('dialog');
  await dialog.getByRole('heading', { name: `${name} (${blue})` }).waitFor();
  await eventually(async () =>
    assert.equal(await showing(dialog.locator('img')), servedFiles(assets[blue])[0], 'the preview shows the blue photo')
  );
  await dialog.locator('.btn', { hasText: 'Close' }).click();
  await dialog.waitFor({ state: 'detached' });
  await win.waitForTimeout(300);
  assert.equal(posts().length, comparing, 'comparing answers nothing');
  assert.equal(await card().count(), 1, 'the question still waits');
  await card()
    .getByRole('button', { name: `Preview ${name} (${warm})` })
    .click();
  await dialog.getByRole('heading', { name: `${name} (${warm})` }).waitFor();
  await eventually(async () =>
    assert.equal(await showing(dialog.locator('img')), servedFiles(assets[warm])[0], 'the preview shows the warm photo')
  );
  await dialog.getByRole('button', { name: 'Choose this picture' }).click();
  await log().getByText('The Home hero now uses the warm photo, with its description.').waitFor({ timeout: 90000 });
  assert.match(
    toolResult(posts()[comparing], 'request_clarification').answer,
    new RegExp(`assetId: ${warm}\\)`),
    'the model heard the chosen photo'
  );
  assert.equal(editArgs.operations[0].value.assetId, warm);
  const edited = toolResult(posts().at(-1), 'apply_operations');
  assert.equal(edited.ok, true, `the edit lands: ${JSON.stringify(edited)}`);
  await log().locator('.result-card .result-title').last().waitFor();

  step('the saved site and the preview show the warm photo with its description');
  const after = await hero();
  assert.deepEqual(after.props.image, { assetId: warm, alt: ALT });
  assert.equal(after.props.heading, HEADING);
  const library = (await snapshot()).state.assets.assets;
  assert.equal(library[warm].description, NOTE, 'the library note is on the chosen photo');
  assert.equal(library[blue].description ?? '', '', 'and not on the other');
  await previewHeroIs(after.nodeId, library[warm], ALT);
  await frame().getByRole('heading', { name: HEADING }).waitFor();

  step('the exported hero is the warm photo with its description, and the library note stays out');
  await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
  const exported = await withTimeout(
    win.evaluate(() => window.builder.project.exportStatic()),
    300000,
    'Static export'
  );
  assert.equal(exported.ok, true, `the export succeeds: ${exported.message}`);
  const html = readFileSync(join(exported.path, 'index.html'), 'utf8');
  const stem = (record) => basename(record.file).replace(/\.\w+$/, '');
  // The hero section, found by its new heading: every picture address in it is the warm photo or one of its copies.
  const heroSection = [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)].map((m) => m[0]).find((sec) => sec.includes(HEADING));
  assert.ok(heroSection, 'the exported Home page has the hero with its new heading');
  const heroImg = heroSection.match(/<img\b[^>]*>/)?.[0];
  assert.ok(heroImg, 'the exported hero has a photo');
  assert.ok(heroImg.includes(`alt="${ALT}"`), `with its description (${heroImg})`);
  /** An address on the website itself: no scheme and no other host. */
  const onSite = /^(?![a-z][\w+.-]*:|\/\/)./i;
  assert.match(/\ssrc="([^"]*)"/.exec(heroImg)?.[1] ?? '', onSite, `its own address is on the website (${heroImg})`);
  const urls = [...heroSection.matchAll(/\s(?:src|srcset)="([^"]+)"/g)]
    .flatMap((m) => m[1].split(',').map((c) => c.trim().split(/\s+/)[0]))
    .filter(Boolean);
  assert.ok(urls.length > 0, 'the hero names its picture files');
  for (const url of urls) {
    assert.match(url, onSite, `the photo is served by the website itself (${url})`);
    const path = decodeURIComponent(new URL(url, 'http://site.invalid/index.html').pathname);
    assert.ok(basename(path).startsWith(stem(library[warm])), `the hero shows only the warm photo (${url})`);
    assert.ok(existsSync(join(exported.path, path.replace(/^\//, ''))), `the exported photo is a file of the website (${url})`);
  }
  assert.ok(!html.includes(stem(library[blue])), 'the blue photo is nowhere on the page');
  assert.ok(!html.includes(NOTE), 'the private library note is not on the website');

  step('a new Kloof thread is left with an unsent draft and the blue photo');
  await win.getByRole('button', { name: 'New conversation', exact: true }).click();
  await eventually(async () => assert.equal(await chatTitle().textContent(), 'New conversation'));
  const draftThread = await log().getAttribute('data-conversation-id');
  assert.ok(draftThread && draftThread !== firstThread, 'a conversation of its own');
  await composerIs('');
  assert.equal(await composerImages().count(), 0, 'the sent photo stayed with the first request');
  await message().fill(DRAFT);
  // Assets is still open on the photo the first request attached: back to the library, and that photo again.
  await win.getByRole('button', { name: 'All images' }).click();
  await win.locator(`[data-asset="${blue}"]`).click();
  await win.getByRole('button', { name: 'Use in AI chat' }).click();
  await eventually(async () => assert.deepEqual(await composerImages().evaluateAll((els) => els.map((e) => e.dataset.assetId)), [blue]));
  await composerIs(DRAFT);
  await eventually(() => {
    const saved = JSON.parse(workspace(kloofDir) || '{}');
    assert.equal(saved.chatDrafts?.[draftThread], DRAFT, 'Kloof saved the draft');
    assert.deepEqual(saved.chatImages?.[draftThread], [blue], 'and its photo');
  }, 10000);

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
  // Untouched, it starts from the whole site as every new starter does (#3842); once edited, Kloof's choice to change
  // the whole site is not there to keep it so.
  await eventually(async () =>
    assert.match(
      await win.locator('.composer .scope-chip').getAttribute('aria-label'),
      /Whole site/,
      'a new starter’s edit starts from the whole site'
    )
  );
  const described = await win.evaluate(() =>
    window.builder.project.apply(
      { operations: [{ type: 'site.update', description: 'Bread from the lighthouse.' }] },
      { label: 'Describe the site' }
    )
  );
  assert.equal(described.ok, true, described.message);
  await eventually(async () =>
    assert.match(
      await win.locator('.composer .scope-chip').getAttribute('aria-label'),
      /^What the AI may change: Home/,
      'Kloof’s choice to change the whole site stays with Kloof'
    )
  );
  assert.equal(await log().locator('.msg-user, .question-card, .answered, .result-card').count(), 0, 'no Kloof turn in the chat');
  assert.ok(![firstThread, draftThread].includes(await log().getAttribute('data-conversation-id')), 'a conversation of its own');
  // Kloof's saved thread and its unsent draft would both be listed: Lighthouse has only its own new conversation.
  await win.getByRole('button', { name: /^Conversations and branches/ }).click();
  const switcher = win.getByRole('dialog', { name: 'Conversations and branches' });
  await switcher.locator('[role="treeitem"]').first().waitFor();
  assert.equal(await switcher.locator('[role="treeitem"]').count(), 1, 'no Kloof conversation is listed');
  assert.equal(await switcher.locator('[role="treeitem"][aria-current="true"]').count(), 1, 'only the one open now');
  assert.equal(await switcher.locator('[data-unsent-draft]').count(), 0, 'no Kloof draft is listed');
  await win.keyboard.press('Escape');
  await switcher.waitFor({ state: 'detached' });

  step('Lighthouse imports its own hero.jpg and asks about it: the model hears nothing of Kloof');
  const own = await win.evaluate((paths) => window.builder.project.importAssets(paths, 'image'), [lighthousePhoto]);
  assert.equal(own.ok, true, own.message);
  const [lighthouseHero] = own.assetIds;
  await copiesMade(win, [lighthouseHero]);
  assert.ok(![warm, blue].includes(lighthouseHero));
  server.script(
    toolCallReply('search_assets', { query: 'hero' }, { id: 'find-lighthouse' }),
    textReply('Lighthouse has one photo named hero.')
  );
  await message().fill(LIGHTHOUSE_REQUEST);
  await message().press('Enter');
  await log().getByText('Lighthouse has one photo named hero.').waitFor({ timeout: 60000 });
  const lighthousePosts = posts().slice(kloofPosts);
  assert.equal(lighthousePosts.length, 2, 'two requests for Lighthouse');
  const heard = JSON.stringify(lighthousePosts.map((p) => p.body));
  for (const word of [
    warm,
    blue,
    stem(library[warm]),
    stem(library[blue]),
    firstThread,
    draftThread,
    'Kloof',
    REQUEST,
    QUESTION,
    ALT,
    NOTE,
    DRAFT,
    HEADING
  ])
    assert.ok(!heard.includes(word), `the Lighthouse model never hears "${word}"`);
  assert.ok(JSON.stringify(toolResult(lighthousePosts[1], 'search_assets')).includes(lighthouseHero), 'its search finds its own photo');
  assert.equal(editorContext(lighthousePosts[0]).attachedImages, undefined, 'no photo is attached');
  assert.notEqual((await hero()).props.image?.assetId, warm, 'Lighthouse’s hero is its own');
  /** Nothing of Kloof's, as a key or a value, anywhere in Lighthouse's workspace. */
  const noKloofIn = (text) =>
    assert.doesNotMatch(
      text,
      new RegExp(`${warm}|${blue}|${firstThread}|${draftThread}|Kloof`),
      'no Kloof draft, photo or conversation in Lighthouse’s workspace'
    );
  await eventually(() => assert.ok(workspace(lighthouseDir).length > 0, 'Lighthouse has saved its workspace'));
  noKloofIn(workspace(lighthouseDir));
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
  // Lighthouse's workspace, written as it closed, still holds nothing of Kloof's.
  noKloofIn(workspace(lighthouseDir));
  await win.getByRole('button', { name: /^Conversations and branches/ }).click();
  const kloofRow = win.locator('.branch-switcher [role="treeitem"]', { hasText: 'Compare the two hero photos' });
  await kloofRow.first().waitFor();
  assert.equal(
    await win.locator('.branch-switcher [role="treeitem"], .branch-switcher [data-unsent-draft]', { hasText: LIGHTHOUSE_REQUEST }).count(),
    0,
    'no Lighthouse conversation is listed'
  );
  await kloofRow.first().click();
  await eventually(async () => assert.equal(await log().getAttribute('data-conversation-id'), firstThread), 15000);
  await log().getByText(REQUEST).waitFor();
  assert.deepEqual(
    await log()
      .locator('.msg-user .image-chip')
      .evaluateAll((els) => els.map((e) => e.dataset.assetId)),
    [blue],
    'the request shows the photo it was sent with'
  );
  await log().getByText(QUESTION).waitFor();
  const answered = log().locator('.answered');
  assert.match(await answered.innerText(), /You chose:/);
  assert.deepEqual(
    await answered.locator('.image-chip').evaluateAll((els) => els.map((e) => e.dataset.assetId)),
    [warm],
    'the answer is the warm photo'
  );
  await log().getByText('The Home hero now uses the warm photo, with its description.').waitFor();
  const turn = log().locator('.result-card').last();
  assert.equal((await turn.locator('.result-title').innerText()).trim(), 'Completed');
  assert.equal(await turn.getByRole('button', { name: 'Undo all' }).count(), 1, 'the applied change can still be undone from its turn');
  assert.equal(await card().count(), 0, 'nothing is waiting for an answer');
  assert.deepEqual((await hero()).props.image, { assetId: warm, alt: ALT }, 'the change is still applied');
  await previewHeroIs(after.nodeId, library[warm], ALT);
  await win.locator('.chat').screenshot({ path: join(SHOTS, 'ai-media-journey-reopened.png') });

  step('a Kloof photo question still waiting when Lighthouse opens ends with Kloof, and Lighthouse’s AI is free');
  server.script(
    toolCallReply(
      'request_clarification',
      { question: 'Which photo should the About page use?', assetIds: [blue, warm] },
      { id: 'ask-about' }
    )
  );
  await message().fill('Pick a photo for the About page');
  await message().press('Enter');
  await card().waitFor({ timeout: 30000 });
  const switchedAt = posts().length;
  const switched = await win.evaluate((d) => window.builder.projects.open(d), lighthouseDir);
  assert.equal(switched.ok, true, `Lighthouse opens: ${switched.message ?? ''}`);
  await win.waitForSelector('.editor');
  await frame().locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 90000 });
  await openAiTab();
  assert.equal(await card().count(), 0, 'Kloof’s question is not shown in Lighthouse');
  assert.equal(await composerImages().count(), 0, 'and none of its photos');
  server.script(textReply('Lighthouse is ready for its next request.'));
  await message().fill('Is the AI free for Lighthouse?');
  await message().press('Enter');
  await log().getByText('Lighthouse is ready for its next request.').waitFor({ timeout: 60000 });
  const after2 = posts().slice(switchedAt);
  assert.equal(after2.length, 1, 'Kloof’s question went no further, and Lighthouse’s request was answered');
  const heardAfter = JSON.stringify(after2[0].body);
  for (const word of [warm, blue, firstThread, 'Kloof', 'Which photo should the About page use?'])
    assert.ok(!heardAfter.includes(word), `the Lighthouse model never hears "${word}"`);

  assert.deepEqual(errors, [], 'no page errors');
  passed = true;
  console.log('\nai-media-journey: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
