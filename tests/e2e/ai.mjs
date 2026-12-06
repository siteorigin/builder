// Real-provider smoke test for the agent, against the built app (`npm run build` first). Both providers cost money, so
// it is never part of `npm run test:e2e`. Each run takes its provider's key from the environment (development builds
// only) and uses that provider's default model:
//   OPENAI_API_KEY=... npm run test:ai                          (OpenAI)
//   PROVIDER=anthropic ANTHROPIC_API_KEY=... npm run test:ai    (Anthropic)
// With ONLY unset it runs A01 and A02; ONLY=targeted or ONLY=multi runs one of them. The table release gate (#3459) runs
// one path per launch, each only when named:
//   ONLY=table-managed OPENAI_API_KEY=... npm run test:ai       (Build with AI, Developer mode off)
//   ONLY=table-code OPENAI_API_KEY=... npm run test:ai          (Build with AI, Developer mode on, written as code)
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveProvider } from './ai-provider.mjs';
import { MOD, answerChoosers, clickPreview, createProject, eventually, launch, scratch, setDeveloperMode, step, withTimeout } from './harness.mjs';

// Checked before anything reads a key or launches, so a mistyped case never starts a paid run.
const CASES = { both: ['targeted', 'multi'], targeted: ['targeted'], multi: ['multi'], 'table-managed': ['table-managed'], 'table-code': ['table-code'] };
const ONLY = process.env.ONLY || 'both';
if (!Object.hasOwn(CASES, ONLY)) throw new Error(`ai.mjs: ONLY is one of ${Object.keys(CASES).join(', ')}, not "${ONLY}".`);
const runs = (name) => CASES[ONLY].includes(name);
const { provider, variable, key } = liveProvider(process.env);
const { WORK, SHOTS: OUT, cleanup } = scratch('ai');
const { app, win, errors } = await launch(WORK, { [variable]: key });

// A new profile already holds each provider's default model. The reload makes the editor read the provider.
await win.evaluate((id) => window.builder.app.setSettings({ ai: { provider: id } }), provider);
await win.reload();
await win.waitForSelector('.welcome');
const ai = await win.evaluate(async () => (await window.builder.app.getSettings()).ai);
const statuses = await win.evaluate(() => window.builder.ai.providers());
const chosen = statuses.find((s) => s.id === provider);
const model = chosen.models[0];
assert.equal(ai.provider, provider, 'the app uses the provider under test');
assert.equal(ai.models[provider], model.id, 'the app uses that provider\u2019s default model');
assert.equal(chosen.source, 'environment', 'the key comes from the environment');
// With no other cloud key, a completed run can only have come from this provider.
assert.deepEqual(statuses.filter((s) => s.id !== 'local' && s.configured).map((s) => s.id), [provider], 'no other cloud provider is set up');
console.log(`ai: ${chosen.label}, ${model.id}`);

const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await win.waitForTimeout(1000);

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const chipLabel = async () => ((await win.locator('.ov-chip .label').count()) ? win.locator('.ov-chip .label').first().innerText() : null);
/** Step the selection out to nothing with Escape, which the editor takes once nothing (the composer included) has focus. */
async function clearSelection() {
  for (let i = 0; i < 4 && (await chipLabel()) !== null; i++) {
    await win.evaluate(() => document.activeElement?.blur());
    await win.keyboard.press('Escape');
    await win.waitForTimeout(300);
  }
}

/** Open the chat and check it sends to the model under test. */
async function openChat() {
  if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true') await win.locator('.rail-right [data-rail="ai"]').click();
  const recipient = `${model.label}, ${chosen.label}.`;
  await eventually(async () => assert.ok((await win.locator('.composer-model').getAttribute('aria-label'))?.includes(recipient), `the composer sends to ${recipient}`));
}

/** Send a prompt; `whileRunning` runs once the reply is streaming. Resolves with the finished result card. */
async function runChat(prompt, shot, whileRunning) {
  await openChat();
  await win.fill('.composer textarea', prompt);
  return followRun(prompt, shot, () => win.keyboard.press('Enter'), whileRunning);
}

/**
 * Start a run with `send` (with the chat open), then wait for its result card. `whileRunning` runs once the run strip
 * shows it is going: the reply's own block stays empty while the run streams (#3959).
 */
async function followRun(prompt, shot, send, whileRunning) {
  const before = await win.locator('.result-card').count();
  const t0 = Date.now();
  await send();
  if (whileRunning) {
    await win.locator('.run-strip[data-run-id]').waitFor({ timeout: 30000 });
    await whileRunning();
  }
  await eventually(async () => assert.ok((await win.locator('.result-card').count()) > before, 'the run finishes with a result card'), 300000, 500);
  await win.waitForTimeout(1500);
  const card = win.locator('.result-card').last();
  const status = (await card.getAttribute('class')).replace('result-card', '').trim();
  const text = await win.locator('.msg-ai').last().innerText();
  console.log(`--- ${prompt}\n(${Math.round((Date.now() - t0) / 1000)}s, ${status})\n${text}\n`);
  await win.screenshot({ path: join(OUT, shot) });
  return status;
}

if (runs('targeted')) {
  step('A01: a targeted edit changes only the element selected when it was sent');
  const h1 = frame.locator('h1').first();
  const oldHeading = await h1.innerText();
  // Each click goes one level deeper (section, container, heading), as in smoke.mjs.
  for (let i = 0; i < 4 && !/heading/i.test((await chipLabel()) ?? ''); i++) {
    await clickPreview(win, h1);
    await win.waitForTimeout(300);
  }
  await eventually(async () => assert.match((await chipLabel()) ?? '', /heading/i, 'the hero heading is selected'));
  const s0 = await snapshot();
  const home = s0.state.pages[s0.state.site.homePageId];
  const heroId = home.rootIds[0];
  const status = await runChat('Make this headline shorter and more confident.', '20-ai-targeted.png', async () => {
    // While the reply streams: clear the selection, then select a different section.
    await clearSelection();
    await eventually(async () => assert.equal(await chipLabel(), null, 'the selection is cleared while the run streams'));
    await frame.getByText('Everything your project needs', { exact: false }).first().click();
    await eventually(async () => assert.equal(await chipLabel(), 'Services grid', 'another section is selected while the run streams'));
    // The live model can finish quickly; if this fails, the run ended before the selection changed and the
    // A01 comparison below would prove nothing.
    assert.ok((await win.locator('.msg-ai[aria-busy="true"]').count()) > 0, 'the run is still going after the selection changed');
  });
  assert.equal(status, 'completed', 'the targeted run completes');
  const newHeading = await frame.locator('h1').first().innerText();
  console.log('h1 now:', newHeading);
  assert.notEqual(newHeading, oldHeading, 'the originally selected heading changed');
  const s1 = await snapshot();
  // The selected Heading part is bound to the hero's `heading` prop; everything else must be untouched.
  const others = (s) => {
    const state = structuredClone(s.state);
    delete state.pages[state.site.homePageId].nodes[heroId].props.heading;
    return state;
  };
  assert.notDeepEqual(s1.state.pages[s1.state.site.homePageId].nodes[heroId].props.heading, s0.state.pages[s0.state.site.homePageId].nodes[heroId].props.heading, 'the hero heading prop changed');
  assert.deepEqual(others(s1), others(s0), 'nothing but the originally selected heading changed');
  await clearSelection();
}

if (runs('multi')) {
  step('A02: a multi-step request adds a page and updates shared navigation');
  // A request starts scoped to the page; this one adds a page and edits the shared header, so it may change the whole site.
  if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true') await win.locator('.rail-right [data-rail="ai"]').click();
  await win.locator('.composer .scope-chip').click();
  await win.getByRole('menuitemradio', { name: /^Whole site/ }).click();
  await eventually(async () => assert.match(await win.locator('.composer .scope-chip').getAttribute('aria-label'), /^What the AI may change: Whole site/));
  const status = await runChat('Add a Services page with three service cards, link it from the header navigation, and add a contact call to action at the bottom.', '21-ai-multi.png');
  assert.equal(status, 'completed', 'the multi-step run completes');
  const s = await snapshot();
  const page = Object.values(s.state.pages).find((p) => /services/i.test(p.title));
  assert.ok(page, 'a Services page exists');
  const nav = frame.locator('header nav').first();
  console.log('nav:', (await nav.innerText()).replace(/\n/g, ' | '));
  const hrefs = await nav.locator('a').evaluateAll((as) => as.map((a) => new URL(a.href).pathname.replace(/\/$/, '') || '/'));
  assert.ok(hrefs.includes(page.route.replace(/\/$/, '') || '/'), `the header navigation links to ${page.route} (links: ${hrefs.join(', ')})`);
}

/** A table cell's words, its spans joined. */
const cellText = (spans) => (Array.isArray(spans) ? spans.map((sp) => sp.text ?? '').join('').trim() : '');
/** A placement's table: its own value, else the component's default. */
const tableOn = (def, node, prop) => (Object.hasOwn(node.props ?? {}, prop) ? node.props[prop] : def.properties[prop].default);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A hidden window on the exported website's preview (nothing may appear on screen), as export.mjs opens its proofs. */
async function proofTab(url) {
  const [tab] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true } });
      const origin = new URL(url).origin;
      w.webContents.on('will-navigate', (e, to) => new URL(to).origin !== origin && e.preventDefault());
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      void w.loadURL(url);
    }, url)
  ]);
  await tab.waitForLoadState('load');
  return tab;
}

/**
 * The table release gate (#3459), one path per launch: Build with AI makes a comparison table (a managed design on
 * Foundation's Table block, or with `code` a code component on the runtime's Table.svelte), the assistant changes one
 * cell of its placement and links it to Contact, and the website export shows that cell in the page, its Markdown
 * copy, the full text and site search.
 */
async function tableCase(code) {
  const tag = code ? 'table-code' : 'table-managed';
  const shot = (n, what) => `${(code ? 40 : 30) + n}-ai-${tag}-${what}.png`;
  const name = 'Comparison table';
  const MARK = 'Tidewater colour consult';
  const SEARCH_WORD = 'Tidewater';

  step(`${tag}: Build with AI makes a comparison table ${code ? 'as code, with Developer mode on' : 'as a managed design, with Developer mode off'}`);
  await setDeveloperMode(win, code);
  await openChat();
  const s0 = await snapshot();
  const homeId = s0.state.site.homePageId;
  const contact = Object.values(s0.state.pages).find((p) => p.title === 'Contact');
  assert.ok(contact, 'the starter has a Contact page to link to');
  // Create component, from the command menu, as ui-state.mjs opens it. It has no code switch: the description asks.
  await win.locator('.canvas').focus();
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk').waitFor();
  await win.keyboard.type('Create component');
  await win.locator('.cmdk [role="option"]', { hasText: 'Create component…' }).first().click();
  const dialog = win.getByRole('dialog');
  await dialog.getByLabel('Component name').fill(name);
  await dialog.getByLabel('Description').fill(`A comparison table like the Features section${code ? '. Write it as code.' : ''}`);
  await win.screenshot({ path: join(OUT, shot(0, 'request')) });
  const built = await followRun(
    `Build with AI: ${name}`,
    shot(2, 'built'),
    () => dialog.getByRole('button', { name: 'Build with AI' }).click(),
    async () => {
      await dialog.waitFor({ state: 'detached' });
      await win.screenshot({ path: join(OUT, shot(1, 'building')) });
    }
  );
  assert.equal(built, 'completed', 'the build completes');
  const s1 = await snapshot();
  const made = Object.values(s1.state.components).filter((d) => d.owner === 'project' && !s0.state.components[d.id]);
  const def = made.find((d) => d.name === name) ?? (made.length === 1 ? made[0] : null);
  assert.ok(def, `the build made the ${name} component (made: ${made.map((d) => d.name).join(', ') || 'nothing'})`);
  assert.equal(def.kind, code ? 'code' : 'managed', `it is a ${code ? 'code' : 'managed'} component`);
  let prop;
  if (code) {
    const source = def.sourcePath ? readFileSync(join(s1.dir, def.sourcePath), 'utf8') : (def.source ?? '');
    assert.match(source, /^\s*import\s+[\w$]+\s+from\s+['"]\.\.\/runtime\/Table\.svelte['"]/m, `the source imports ../runtime/Table.svelte:\n${source}`);
    const tables = Object.entries(def.properties).filter(([, p]) => p.type === 'table');
    assert.ok(tables.length > 0, `it has a table property (properties: ${Object.keys(def.properties).join(', ')})`);
    [prop] = tables.find(([, p]) => p.published === true) ?? tables[0];
    assert.equal(def.properties[prop].published, true, `its table property "${prop}" is marked published: true`);
  } else {
    const blocks = Object.values(def.tree?.nodes ?? {}).filter((n) => n.kind === 'instance' && s1.state.components[n.definitionId]?.componentId === 'block.table');
    const bound = blocks.map((n) => n.props?.table?.$prop).filter((p) => typeof p === 'string' && def.properties[p]?.type === 'table');
    assert.ok(bound.length > 0, `the design places Foundation's Table block bound to a table property (Table blocks: ${JSON.stringify(blocks.map((n) => n.props))})`);
    assert.equal(s1.state.components[blocks[0].definitionId].owner, 'theme', 'the Table block is the theme’s own');
    prop = bound[0];
  }
  console.log(`${tag}: ${def.name} (${def.id}), table property "${prop}"`);

  step(`${tag}: the component is placed on Home, its table has rows, and the placement is selected`);
  if (await win.locator('.mode-band-done').isVisible()) await win.locator('.mode-band-done').click();
  const placedOn = (s) => Object.values(s.state.pages[homeId].nodes).find((n) => n.kind === 'instance' && n.definitionId === def.id);
  if (!placedOn(s1)) {
    // Asked only to build it, the AI leaves it in Insert under Your components, so the author places it.
    console.log(`${tag}: the build left the component in Insert; placing it on Home`);
    const r = await win.evaluate(([homeId, definitionId]) => window.builder.project.apply({ operations: [{ type: 'node.insert', owner: { kind: 'page', id: homeId }, parentId: null, definitionId }] }, { label: 'Place the comparison table' }), [homeId, def.id]);
    assert.equal(r.ok, true, `the component is placed on Home: ${r.error?.message}`);
  }
  const s2 = await snapshot();
  const node = placedOn(s2);
  assert.ok(node, 'the component is placed on Home');
  const table0 = tableOn(s2.state.components[def.id], node, prop);
  assert.ok(table0?.columns?.length > 0 && table0?.rows?.length > 0, `the placement's table has columns and rows: ${JSON.stringify(table0)}`);
  if ((await win.locator('.rail [aria-label="Layers"]').getAttribute('aria-pressed')) !== 'true') await win.locator('.rail [aria-label="Layers"]').click();
  await win.locator(`[role="treeitem"][data-owner="page:${homeId}"][data-node="${node.id}"]`).click();
  await eventually(async () => assert.equal(JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null')?.nodeId, node.id, 'the placement is selected'));
  await openChat();
  await eventually(async () => assert.ok((await win.locator('.composer .scope-chip').innerText()).includes(def.name), `the request is scoped to the ${def.name} placement`));
  await win.screenshot({ path: join(OUT, shot(3, 'selected')) });

  step(`${tag}: the assistant changes one cell of the placement and links it to Contact`);
  // The row named in its first column whose name is unique in the table, the second such one when there are two.
  const [first] = table0.columns;
  const texts = table0.rows.flatMap((r) => table0.columns.map((c) => cellText(r.cells[c.id])));
  const named = table0.rows.filter((r) => {
    const t = cellText(r.cells[first.id]);
    return t && texts.filter((x) => x === t).length === 1;
  });
  const row = named[1] ?? named[0];
  assert.ok(row, `a row is named uniquely in the "${first.label}" column: ${JSON.stringify(table0.rows)}`);
  const was = cellText(row.cells[first.id]);
  console.log(`${tag}: editing row ${row.id}, column ${first.id} ("${was}")`);
  const before = await snapshot();
  const edited = await runChat(`In this table, change the "${was}" cell in the "${first.label}" column to "${MARK}" and link it to the Contact page. Change nothing else.`, shot(4, 'edited'));
  assert.equal(edited, 'completed', 'the edit completes');
  const after = await snapshot();
  const placed = after.state.pages[homeId].nodes[node.id];
  assert.ok(placed && Object.hasOwn(placed.props ?? {}, prop), 'the placement now holds a table of its own');
  const table1 = placed.props[prop];
  assert.deepEqual(table1.columns, table0.columns, 'every column and its ID hold');
  assert.deepEqual(table1.rows.map((r) => r.id), table0.rows.map((r) => r.id), 'every row ID holds, in order');
  const cell = table1.rows.find((r) => r.id === row.id).cells[first.id];
  assert.equal(cellText(cell), MARK, `the cell says "${MARK}": ${JSON.stringify(cell)}`);
  assert.ok(cell.filter((sp) => sp.text?.trim()).every((sp) => sp.link?.type === 'page' && sp.link.target === contact.id), `the cell links to the Contact page: ${JSON.stringify(cell)}`);
  const restored = structuredClone(table1);
  restored.rows[restored.rows.findIndex((r) => r.id === row.id)] = structuredClone(table0.rows.find((r) => r.id === row.id));
  assert.deepEqual(restored, table0, 'only that row changed');
  // Everything but the placement's table is as it was: the component's own default, the other sections and Contact.
  const others = (s) => {
    const state = structuredClone(s.state);
    delete state.pages[homeId].nodes[node.id].props[prop];
    return state;
  };
  assert.deepEqual(others(after), others(before), 'nothing but the placement’s table changed');
  await frame.getByText(MARK, { exact: true }).first().waitFor({ timeout: 30000 });
  await win.screenshot({ path: join(OUT, shot(5, 'preview')) });

  step(`${tag}: the exported website shows the cell and its link in the page, its Markdown copy, the full text and site search`);
  const setup = await win.evaluate(
    (homeId) =>
      window.builder.project.apply(
        { operations: [{ type: 'site.update', markdownMirrors: true, llmsFull: true }, { type: 'node.insert', owner: { kind: 'page', id: homeId }, parentId: null, componentId: 'site.search' }] },
        { label: 'Turn on the Markdown copies and full text, and add Site search' }
      ),
    homeId
  );
  assert.equal(setup.ok, true, `the Markdown copies, full text and Site search are set up: ${setup.error?.message}`);
  const ready = await snapshot();
  assert.equal(ready.state.site.markdownMirrors, true, 'the Markdown copies are on');
  assert.equal(ready.state.site.llmsFull, true, 'the full text is on');
  assert.ok(Object.values(ready.state.pages[homeId].nodes).some((n) => n.kind === 'instance' && ready.state.components[n.definitionId]?.componentId === 'site.search'), 'Home has a Site search section');
  await win.screenshot({ path: join(OUT, shot(6, 'export-ready')) });
  const exportsDir = join(WORK, 'exports');
  mkdirSync(exportsDir, { recursive: true });
  await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
  const stat = await withTimeout(win.evaluate(() => window.builder.project.exportStatic()), 300000, 'Static export');
  assert.equal(stat.ok, true, `the website export succeeds: ${stat.message} ${stat.warnings?.join(' ') ?? ''}`);
  // A link to Contact, written from the page's own address or the site's root, or to Contact's Markdown copy.
  const toContact = (href) => [contact.route, `${contact.route}index.html.md`].includes(new URL(href, 'https://site.invalid/').pathname);
  const html = readFileSync(join(stat.path, 'index.html'), 'utf8');
  const anchors = await win.evaluate(([html, mark]) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('table a[href]')].filter((a) => a.textContent.trim() === mark).map((a) => a.getAttribute('href')), [html, MARK]);
  assert.ok(anchors.length > 0 && anchors.every(toContact), `index.html links the cell to Contact in a table: ${JSON.stringify(anchors)}`);
  const mdRow = new RegExp(`^\\|.*\\[${escapeRe(MARK)}\\]\\(([^)\\s]+)(?:\\s+"[^"]*")?\\).*\\|\\s*$`, 'm');
  for (const file of ['index.html.md', 'llms-full.txt']) {
    const text = readFileSync(join(stat.path, file), 'utf8');
    const link = text.match(mdRow);
    assert.ok(link && toContact(link[1]), `${file} has the cell linked to Contact in a table row: ${link?.[0] ?? text.split('\n').filter((l) => l.includes(MARK)).join('\n')}`);
  }
  assert.ok(stat.previewUrl, 'the website export starts a preview');
  const tab = await proofTab(stat.previewUrl);
  try {
    await tab.waitForLoadState('networkidle');
    await tab.screenshot({ path: join(OUT, shot(7, 'exported')) });
    const box = tab.getByRole('searchbox', { name: 'Search for' }).first();
    // A search sent before the page's scripts start just reloads it: search again then.
    await eventually(async () => {
      await box.fill(SEARCH_WORD);
      await box.press('Enter');
      await tab.locator('.so-search__status').filter({ hasText: /match/ }).waitFor({ timeout: 3000 });
    }, 30000);
    const found = await tab.locator('.so-search__result a').evaluateAll((as) => as.map((a) => new URL(a.href).pathname));
    assert.ok(found.includes('/'), `site search finds the cell on Home (results: ${found.join(', ') || 'none'})`);
    await tab.screenshot({ path: join(OUT, shot(8, 'search')) });
  } finally {
    await tab.close();
  }
}

if (runs('table-managed')) await tableCase(false);
if (runs('table-code')) await tableCase(true);

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nai: passed');
