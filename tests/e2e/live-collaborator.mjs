// A second SiteOrigin Builder joining a live session as a Collaborator (#1284), end to end: two real apps against the
// relay in Cloudflare's local simulator. The host starts a session from Share; the second app, at its Welcome screen,
// joins through the invite link the host shows and becomes a remote shell over the host's project once the host lets
// it in and makes it a Collaborator. Its selection shows as an outline on the host's canvas, and its pointer, shown at
// Phone width, lands on the same spot of the same heading on the host's Desktop canvas (#4645), with a remark it types
// beside it after `/` (#4646), which reaches the host as it is typed and is kept nowhere; a visual edit it makes in
// its Inspector is written to the host's project on disk, shows in the host's History as the collaborator's, which it
// then undoes from its toolbar and redoes from its keyboard as steps of the host's History of its own (#4648), and
// reaches a viewer in the same room (played over the relay's own socket, as a browser would join) as a reload of the
// preview alone, never the project's documents (#4324); it resolves a note
// that viewer pinned; it browses the site's components read-only, with no way to change a definition, and View on page
// takes it from About to the Split hero on Home (#3472); a code edit it sends is refused by the host, and its remote
// shell refuses an export, which never reaches the host; once the host makes it a Viewer, its next edit is refused at
// once and its editor lets the host's project go for the host's preview and notes (#4324); and made a Copy editor, the
// project opens again, with no Components tab.
//
// Both apps run headless (no window shown, no focus taken) with no AI provider keys, so no paid AI call can be made.
//
// Run with the repository's TypeScript loader, which the relay harness needs: node --import tsx tests/e2e/live-collaborator.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, openInspector, scratch, step, withTimeout } from './harness.mjs';
import { joinGuest, startRelay } from '../unit/relay-harness.ts';
import { parseInviteLink } from '../../src/shared/live/relay-url.ts';

const { WORK, SHOTS, cleanup } = scratch('live-collaborator');
const HOST_WORK = join(WORK, 'host');
const GUEST_WORK = join(WORK, 'guest');
mkdirSync(HOST_WORK, { recursive: true });
mkdirSync(GUEST_WORK, { recursive: true });
// Headless whatever the caller's shell says: a person debugging another script may have SITEORIGIN_HEADED set.
const HEADLESS = { SITEORIGIN_HEADLESS: '1', SITEORIGIN_HEADED: '' };
const loopbackRelay = (app) =>
  app.evaluate(() => {
    const dns = process.getBuiltinModule('node:dns');
    const original = dns.lookup;
    dns.lookup = (hostname, options, callback) => {
      if (!/(^|\.)localhost\.?$/i.test(hostname)) return original.call(dns, hostname, options, callback);
      const done = typeof options === 'function' ? options : callback;
      const all = typeof options === 'object' && options?.all;
      process.nextTick(() => (all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)));
    };
  });

let relay = null;
let host = null;
let guest = null;
let viewer = null;

/** Every native window of an app: none may be shown or take focus. */
const windows = (app) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), focused: w.isFocused() })));
const assertHeadless = async (app, who) => {
  const all = await windows(app);
  assert.ok(all.length > 0, `${who} has its window`);
  assert.deepEqual(
    all.filter((w) => w.visible || w.focused),
    [],
    `${who}'s windows are neither shown nor focused`
  );
};

try {
  // Started here, so the relay and the apps are let go whatever fails, even while they start.
  const starting = startRelay();
  relay = await withTimeout(starting, 120000, 'The relay simulator').catch(async (e) => {
    const late = await withTimeout(starting, 30000, 'The late relay simulator').catch(() => null);
    await late?.dispose().catch(() => undefined);
    throw e;
  });
  // A room's preview has its own origin under the relay's host name (p-<label>.relay.localhost), which an IP address
  // cannot give: the host is pointed at the relay by name, so the invite link it shows works for the second app.
  const origin = await relay.browserOrigin();

  host = await launch(HOST_WORK, { ...HEADLESS, SITEORIGIN_LIVE_RELAY_URL: origin });
  await loopbackRelay(host.app);
  const hw = host.win;
  await createProject(hw, { name: 'Harbour Lane Studio', parentDir: join(HOST_WORK, 'sites'), starter: 'business', sampleImages: false });
  guest = await launch(GUEST_WORK, { ...HEADLESS, SITEORIGIN_LIVE_RELAY_URL: origin });
  await loopbackRelay(guest.app);
  const gw = guest.win;
  await gw.locator('.welcome').waitFor();

  const hostPid = await host.app.evaluate(() => process.pid);
  const guestPid = await guest.app.evaluate(() => process.pid);
  assert.notEqual(hostPid, guestPid, 'two app processes');
  const profiles = await Promise.all([host.app, guest.app].map((a) => a.evaluate(({ app }) => app.getPath('userData'))));
  assert.deepEqual(profiles, [join(HOST_WORK, 'userdata'), join(GUEST_WORK, 'userdata')], 'each app has its own profile');

  const hostSnap = () => hw.evaluate(() => window.builder.project.snapshot());
  const first = await hostSnap();
  const dir = first.dir;
  const workspaceKey = first.workspaceKey;
  const homeId = first.state.site.homePageId;
  const homePage = first.state.pages[homeId];
  const heroId = homePage.rootIds.find(
    (id) => homePage.nodes[id].kind === 'instance' && first.state.components[homePage.nodes[id].definitionId]?.name === 'Split hero'
  );
  assert.ok(heroId, 'the Business Home page has a Split hero');
  const savedHeading = () =>
    JSON.parse(readFileSync(join(dir, 'siteorigin', 'pages', `${homeId}.json`), 'utf8')).nodes[heroId].props.heading;
  const heroHeading = homePage.nodes[heroId].props.heading;
  assert.equal(typeof heroHeading, 'string', 'the Split hero has a heading');
  assert.equal(savedHeading(), heroHeading, 'the host’s page file holds the hero’s heading');
  const hostState = () => hw.evaluate(() => window.builder.live.state());
  const roster = async () => (await hostState()).participants ?? [];
  const remoteState = () => gw.evaluate(() => window.builder.remote.state());

  // The second app's Components tab (#3472), and the way to the Split hero's placement on Home from it.
  const aboutTitle = Object.values(first.state.pages).find((p) => p.route === '/about/')?.title;
  assert.ok(aboutTitle, 'the Business starter has an About page');
  const railTab = (label) => gw.locator(`.rail [aria-label="${label}"]`);
  const onPage = () => gw.locator('.toolbar .toolbar-page').innerText();
  const components = () => gw.locator('.side-panel-view:not([hidden]) .components-panel');
  const heroCard = () => components().locator('.cmp-card', { has: gw.locator('strong', { hasText: /^Split hero$/ }) });
  const heroPlaces = () => components().getByRole('group', { name: 'Where Split hero is used', exact: true });
  /** What makes or changes a component's definition: none of it is a guest's. */
  const DEFINITION_ACTIONS =
    /^(New component|Ask the AI to build one|Copy|Copy component|Copy .+|More for .+|Edit with AI|Edit .+ with AI…|Make an editable copy…?|Rename…?|Delete component…?|Duplicate…)$/;
  const toAbout = async () => {
    if ((await railTab('Pages').getAttribute('aria-pressed')) !== 'true') await railTab('Pages').click();
    await gw.locator('.side-panel-view:not([hidden]) .pages-list [data-page]', { hasText: aboutTitle }).first().click();
    await eventually(async () => assert.match(await onPage(), new RegExp(aboutTitle)));
  };
  // Another of Home's sections, selected there before each jump, so Home's remembered selection is never the answer.
  const otherId = homePage.rootIds.find((id) => id !== heroId && homePage.nodes[id].kind === 'instance');
  const otherName = first.state.components[homePage.nodes[otherId]?.definitionId]?.name;
  assert.ok(otherName, 'Home has another section to select');
  const selectedRef = async () => JSON.parse((await gw.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null');
  /** From About, the Split hero's card in Components, and View on page to its placement on Home, the tab left open. */
  const viewHeroOnHome = async (who) => {
    // Home left with another section selected.
    if ((await railTab('Pages').getAttribute('aria-pressed')) !== 'true') await railTab('Pages').click();
    await gw.locator('.side-panel-view:not([hidden]) .pages-list [data-page]', { hasText: homePage.title }).first().click();
    await eventually(async () => assert.match(await onPage(), new RegExp(homePage.title)));
    await railTab('Layers').click();
    await gw.locator('.side-panel-view:not([hidden]) .list-item', { hasText: otherName }).first().click();
    await eventually(async () =>
      assert.ok(
        (await selectedRef()) && (await selectedRef()).nodeId !== heroId,
        `${who}: Home has something other than the Split hero selected`
      )
    );
    await toAbout();
    await railTab('Components').click();
    await heroCard().waitFor();
    if ((await heroCard().getAttribute('aria-pressed')) !== 'true') await heroCard().click();
    const home = heroPlaces().getByRole('button', { name: homePage.title, exact: true });
    await home.waitFor();
    assert.equal(await home.getAttribute('aria-description'), 'View on page', `${who}: the Home row is a way to the placement`);
    assert.match(await onPage(), new RegExp(aboutTitle), `${who}: selecting the card leaves the page as it was`);
    await home.click();
    await eventually(async () => assert.match(await onPage(), new RegExp(homePage.title), `${who}: View on page goes to Home`));
    await eventually(async () => {
      const ref = await selectedRef();
      assert.deepEqual(
        [ref?.owner, ref?.nodeId, ref?.instancePath],
        [{ kind: 'page', id: homeId }, heroId, []],
        `${who}: the Split hero on Home is selected`
      );
    });
    // And the canvas shows Home, with the hero's heading as the host has it now.
    await gw.frameLocator('.frame-box iframe').locator('h1', { hasText: savedHeading() }).first().waitFor({ timeout: 30000 });
    assert.equal(await railTab('Components').getAttribute('aria-pressed'), 'true', `${who}: the Components tab stays open`);
    assert.equal(await heroCard().getAttribute('aria-pressed'), 'true', `${who}: with its card selected`);
    assert.equal(
      await components().getByRole('button', { name: DEFINITION_ACTIONS }).count(),
      0,
      `${who}: no definition actions in Components`
    );
  };

  const share = () => hw.locator('.toolbar .share-btn');
  const popover = () => hw.locator('.share-popover');
  const openShare = async () => {
    if ((await share().getAttribute('aria-expanded')) !== 'true') await share().click();
    await popover().waitFor();
    return popover();
  };
  const closeShare = async () => {
    if ((await share().getAttribute('aria-expanded')) !== 'true') return;
    await hw.keyboard.press('Escape');
    await popover().waitFor({ state: 'detached' });
  };

  step('the host starts a live session from Share');
  let dialog = await openShare();
  await dialog.getByRole('button', { name: 'Start live session' }).click();
  await eventually(
    async () =>
      assert.match(
        await share().innerText(),
        /Live/,
        `session state: ${JSON.stringify(await hostState())}; share: ${await dialog.innerText()}`
      ),
    60000
  );
  const invite = await dialog.getByLabel('Invite link').inputValue();
  const room = parseInviteLink(invite);
  assert.ok(room, `the invite link is a room link: ${invite}`);
  assert.equal(room.relayUrl, origin, 'the invite link points at the relay');
  await closeShare();

  step('the second app joins through the invite link and waits for the host');
  await gw.locator('.welcome .join-live-action').click();
  const join_ = gw.getByRole('dialog', { name: 'Join live session' });
  await join_.waitFor();
  await join_.getByLabel('Invite link').fill(invite);
  await join_.getByLabel('Your name').fill('Ann');
  await join_.getByRole('button', { name: 'Ask to join' }).click();
  await eventually(async () => assert.equal((await remoteState()).phase, 'waiting', 'the second app waits in the room'), 30000);
  const notice = hw.getByRole('region', { name: 'Join requests' });
  await notice.getByText('Ann wants to join').waitFor();

  step('the host admits it and makes it a Collaborator');
  await notice.getByRole('group', { name: 'Answer Ann' }).getByRole('button', { name: 'Admit as viewer' }).click();
  await eventually(async () => assert.equal((await remoteState()).phase, 'admitted'), 15000);
  assert.equal((await remoteState()).role, 'viewer', 'Admit lets the second app in to watch; editing is given in the roster');
  const ann = (await roster()).find((p) => p.displayName === 'Ann');
  assert.ok(ann, 'Ann is in the host’s roster');
  dialog = await openShare();
  await dialog.getByLabel('Role for Ann').selectOption('collaborator');
  await eventually(async () =>
    assert.equal(
      (await roster()).find((p) => p.guestId === ann.guestId)?.role,
      'collaborator',
      'the host’s roster has Ann as a collaborator'
    )
  );
  await eventually(async () => {
    const s = await remoteState();
    assert.equal(s.phase, 'admitted');
    assert.equal(s.roomId, room.roomId);
    assert.equal(s.guestId, ann.guestId, 'the second app is the guest the host admitted');
    assert.equal(s.role, 'collaborator', 'the second app hears it is a collaborator');
  }, 15000);
  const joinId = (await remoteState()).joinId;

  // The remote shell shows the host's project, its preview served from the host through the relay.
  await gw.locator('.toolbar .remote-pill').waitFor();
  const guestFrame = gw.frameLocator('.frame-box iframe');
  await guestFrame.locator('h1', { hasText: heroHeading }).first().waitFor({ timeout: 60000 });
  await guestFrame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
  assert.equal((await gw.evaluate(() => window.builder.project.snapshot())) ?? null, null, 'the second app opened no project of its own');

  step('a viewer in the same room is admitted');
  const robin = await joinGuest(relay, room.roomId, 'Robin');
  viewer = robin.guest;
  await eventually(async () =>
    assert.ok(
      (await roster()).some((p) => p.guestId === robin.guestId && p.status === 'pending'),
      'Robin is waiting'
    )
  );
  await dialog.getByRole('group', { name: 'Answer Robin' }).getByRole('button', { name: 'Admit as viewer' }).click();
  const robinIn = await viewer.next('guest:status', 10000);
  assert.equal(robinIn.status, 'admitted');
  assert.equal(robinIn.role, 'viewer');
  await closeShare();

  step('the collaborator’s selection shows as an outline on the host’s canvas');
  await gw.locator('.rail [aria-label="Layers"]').click();
  await gw.locator('.list-item', { hasText: 'Split hero' }).first().click();
  await eventually(async () => {
    const ref = JSON.parse((await gw.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null');
    assert.equal(ref?.instancePath[0] ?? ref?.nodeId, heroId, 'the collaborator selected the Split hero');
  });
  const outline = hw.locator(`.ov-peer.selection[data-peer="${ann.guestId}"]`);
  await outline.waitFor({ state: 'attached', timeout: 15000 });
  await hw.locator('.ov-peer-tag', { hasText: /^Ann$/ }).waitFor({ state: 'attached' });
  const box = await outline.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'the outline has a size on the host’s canvas');
  await hw.screenshot({ path: join(SHOTS, 'live-collaborator-outline.png') });

  step('the collaborator’s pointer lands on the same spot of the hero’s heading on the host’s canvas, at another width (#4645)');
  // The collaborator shows the page at Phone width, the host at Desktop: its pointer is anchored to the element under it.
  await gw.locator('.toolbar').getByRole('radio', { name: 'Phone', exact: true }).click();
  const previewOf = async (win) => (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
  // Where a share of the heading's box shows on the window: the canvas scales the page it shows to fit (an element's
  // own boundingBox inside a scaled frame leaves that scale out), so it is read inside the page and scaled here.
  const headingSpot = async (win, fx, fy) => {
    const frameBox = await win.locator('.frame-box iframe').boundingBox();
    const inPage = await (
      await previewOf(win)
    )
      .locator('h1', { hasText: heroHeading })
      .first()
      .evaluate((h) => {
        const r = h.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, viewport: innerWidth };
      });
    const z = frameBox.width / inPage.viewport;
    return {
      x: frameBox.x + (inPage.x + inPage.width * fx) * z,
      y: frameBox.y + (inPage.y + inPage.height * fy) * z,
      width: inPage.width
    };
  };
  await eventually(async () => {
    const [g, h] = [await headingSpot(gw, 0, 0), await headingSpot(hw, 0, 0)];
    assert.ok(Math.abs(g.width - h.width) > 40, `the two lay the heading out at different widths: ${g.width} and ${h.width}`);
  });
  const along = await headingSpot(gw, 0.2, 0.4);
  await gw.mouse.move(along.x, along.y);
  const spot = await headingSpot(gw, 0.3, 0.5);
  await gw.mouse.move(spot.x, spot.y);
  const drawn = hw.locator(`.ov-cursor[data-peer="${ann.guestId}"]`);
  const pointer = drawn.locator('.ov-cursor-arrow');
  await pointer.waitFor({ state: 'attached', timeout: 15000 });
  await hw.locator('.ov-cursor-tag', { hasText: /^Ann$/ }).waitFor({ state: 'attached' });
  assert.equal(await drawn.getAttribute('data-anchor'), 'element', 'the pointer is placed by the element under it, not the page');
  await eventually(async () => {
    const [want, tip] = [await headingSpot(hw, 0.3, 0.5), await pointer.boundingBox()];
    assert.ok(tip, 'the pointer shows on the host’s canvas');
    // The arrow's tip is a pixel in from its box's corner.
    const at = { x: tip.x + 1, y: tip.y + 1 };
    assert.ok(
      Math.abs(at.x - want.x) < 4 && Math.abs(at.y - want.y) < 4,
      `the pointer's tip (${Math.round(at.x)}, ${Math.round(at.y)}) is on the heading's same spot (${Math.round(want.x)}, ${Math.round(want.y)})`
    );
  });
  await hw.screenshot({ path: join(SHOTS, 'live-collaborator-cursor.png') });

  step('the collaborator’s `/` opens a remark beside its pointer, which reaches the host as it is typed and leaves nothing behind (#4646)');
  const historyBefore = (await hostSnap()).history.entries.length;
  const remark = `Bigger heading here ${Date.now().toString(36)}?`;
  // From the editor's own document, away from any field (the toolbar's Phone choice had the keyboard).
  await gw.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await gw.keyboard.press('/');
  const field = gw.getByTestId('own-cursor-chat').getByRole('textbox', { name: 'Say something beside your pointer' });
  await field.waitFor({ timeout: 5000 });
  await eventually(async () =>
    assert.ok(await field.evaluate((el) => el === document.activeElement), 'the remark’s field has the keyboard')
  );
  assert.equal(await field.inputValue(), '', 'the `/` that opened it is not typed in');
  const said = drawn.getByTestId('peer-cursor-chat');
  // Open with nothing typed yet: the host sees it being typed.
  await said.locator('.ov-cursor-dots').waitFor({ state: 'attached', timeout: 5000 });
  await field.pressSequentially(remark.slice(0, 10));
  await eventually(async () => assert.equal((await said.textContent()).trim(), remark.slice(0, 10), 'the host sees it as it is typed'));
  await field.pressSequentially(remark.slice(10));
  await field.press('Enter');
  await eventually(async () => {
    assert.equal((await said.textContent()).trim(), remark, 'the host sees the remark sent');
    assert.equal(await said.locator('.ov-cursor-dots').count(), 0, 'no longer shown as being typed');
  });
  await eventually(async () =>
    assert.equal(await hw.getByTestId('peer-chat-said').textContent(), `Ann says: ${remark}`, 'a screen reader hears it once sent')
  );
  await hw.screenshot({ path: join(SHOTS, 'live-collaborator-cursor-chat.png') });
  // It goes by itself a moment later, from both canvases; the pointer stays on the host's.
  await said.waitFor({ state: 'detached', timeout: 10000 });
  await gw.getByTestId('own-cursor-chat').waitFor({ state: 'detached', timeout: 5000 });
  await pointer.waitFor({ state: 'attached' });
  // Escape takes one away at once.
  await gw.keyboard.press('/');
  await field.waitFor({ timeout: 5000 });
  await field.pressSequentially('Never mind');
  await eventually(async () => assert.equal((await said.textContent()).trim(), 'Never mind'));
  await field.press('Escape');
  await said.waitFor({ state: 'detached', timeout: 5000 });
  // Nothing of either was kept: not in the host's History, nor in any file of the project.
  assert.equal((await hostSnap()).history.entries.length, historyBefore, 'the host’s History has no step for a remark');
  const holding = (folder) =>
    readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
      const path = join(folder, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : holding(path);
      return statSync(path).size < 4_000_000 && readFileSync(path, 'utf8').includes(remark) ? [path] : [];
    });
  assert.deepEqual(holding(dir), [], 'no file of the host’s project holds the remark');

  // Off the collaborator's canvas: gone from the host's at once, not after the pointer has stood still a while.
  await gw.mouse.move(4, 4);
  await drawn.waitFor({ state: 'detached', timeout: 5000 });
  await gw.locator('.toolbar').getByRole('radio', { name: 'Desktop', exact: true }).click();

  step('the collaborator’s visual edit is written to the host’s disk, shows in its History and reaches the viewer’s preview');
  const before = await hostSnap();
  const beforeIds = new Set(before.history.entries.map((e) => e.id));
  const marker = `Rooms planned with Ann ${Date.now().toString(36)}`;
  viewer.discard('rpc:event');
  viewer.discard('preview:reload');
  await openInspector(gw);
  const heading = gw.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Heading', exact: true });
  await heading.waitFor();
  await heading.fill(marker);
  await heading.press('Tab');
  await eventually(async () => assert.equal(savedHeading(), marker, 'the host’s page file has the collaborator’s heading'), 15000);
  const made = await eventually(async () => {
    const s = await hostSnap();
    const added = s.history.entries.filter((e) => !beforeIds.has(e.id));
    assert.equal(added.length, 1, `one History step for the edit: ${added.map((e) => e.label).join(' | ')}`);
    return { entry: added[0] };
  });
  assert.equal(made.entry.guestName, 'Ann', 'the History step is the collaborator’s');
  assert.equal(made.entry.source, 'user');
  assert.equal(made.entry.applied, true);
  assert.match(made.entry.label, /\(Ann\)$/, `the step's label names the collaborator: ${made.entry.label}`);
  // The viewer sees it in the preview, which is told to reload, and is never sent the project's documents (#4324).
  await viewer.next('preview:reload', 15000);
  assert.equal(
    viewer.take('rpc:event', (f) => f.event === 'project:changed'),
    undefined,
    'the viewer is sent none of the project'
  );
  // And the host's History shows whose it is.
  await hw.locator('.toolbar-project').click();
  await hw.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Version history…' }).click();
  const history = hw.getByRole('dialog', { name: 'History' });
  await history.waitFor();
  await history.getByRole('tab', { name: 'Changes' }).click();
  const row = history.locator('.history-step', { has: hw.locator(`[id="history-meta-${made.entry.id}"]`) });
  await row.waitFor();
  assert.equal(await row.locator('.history-step-label').innerText(), made.entry.label);
  await eventually(async () =>
    assert.match(await row.locator('.history-step-when').innerText(), /Ann \(guest\)/, 'the History row says the collaborator made it')
  );
  assert.match(await row.locator('.sr-only').innerText(), /^by Ann, a guest/);
  await hw.screenshot({ path: join(SHOTS, 'live-collaborator-history.png') });
  await hw.keyboard.press('Escape');
  await history.waitFor({ state: 'detached' });

  step('the collaborator undoes its own edit from the toolbar and redoes it from the keyboard, each a step of the host’s History (#4648)');
  const guestUndo = gw.locator('.toolbar').getByRole('button', { name: /^Undo/ });
  // Offered as soon as the host says so, named as the collaborator's edit.
  await eventually(
    async () => assert.equal(await guestUndo.getAttribute('aria-disabled'), null, 'the collaborator’s Undo is offered'),
    15000
  );
  assert.match(await guestUndo.getAttribute('aria-label'), /^Undo /, 'the collaborator’s Undo names its edit');
  await guestUndo.click();
  await eventually(
    async () => assert.equal(savedHeading(), heroHeading, 'the collaborator’s Undo puts the heading back on the host’s disk'),
    15000
  );
  await eventually(async () => {
    const top = (await hostSnap()).history.entries.at(-1);
    assert.match(top.label, /^Undo .*\(Ann\)$/, `the host's History names the collaborator's Undo: ${top.label}`);
    assert.equal(top.guestName, 'Ann');
    assert.equal(top.applied, true);
  });
  await gw.keyboard.press(process.platform === 'win32' ? 'Control+y' : 'ControlOrMeta+Shift+z');
  await eventually(async () => assert.equal(savedHeading(), marker, 'the collaborator’s Redo brings its heading back'), 15000);
  await eventually(async () => assert.match((await hostSnap()).history.entries.at(-1).label, /^Redo .*\(Ann\)$/));
  await eventually(async () => assert.match((await remoteState()).history?.undo?.label ?? '', /\S/, 'and its Undo is offered again'));

  step('the collaborator resolves a note pinned in the room');
  const noteText = `Can the hero say more? ${Date.now().toString(36)}`;
  viewer.discard('rpc:response');
  viewer.send('guest-to-relay', {
    type: 'rpc:request',
    requestId: 'robin-note',
    method: 'notes.add',
    args: [{ text: noteText, previewPath: '/' }]
  });
  const kept = await viewer.next('rpc:response', 10000);
  assert.equal(kept.requestId, 'robin-note');
  assert.equal(kept.ok, true, `the viewer's note is kept: ${JSON.stringify(kept.error ?? null)}`);
  const pinned = await eventually(async () => {
    const note = (await hw.evaluate((key) => window.builder.notes.list(key), workspaceKey))?.notes.find((n) => n.text === noteText);
    assert.ok(note, 'the host has the viewer’s note');
    return note;
  });
  assert.equal(pinned.authorName, 'Robin');
  assert.equal(pinned.resolved, false);
  const notesButton = gw.getByRole('button', { name: /^Notes,/ });
  await notesButton.click();
  const notesDialog = gw.getByRole('dialog', { name: 'Notes', exact: true });
  const open = notesDialog.getByRole('list', { name: 'Open notes' });
  const noteRow = open.locator('.notes-row', { hasText: noteText });
  await noteRow.waitFor({ timeout: 10000 });
  // Resolving a note in the collaborator's editor is sent to the host.
  await noteRow.getByRole('button', { name: `Resolve: ${noteText}`, exact: true }).click();
  await eventually(async () => {
    const note = (await hw.evaluate((key) => window.builder.notes.list(key), workspaceKey))?.notes.find((n) => n.id === pinned.id);
    assert.equal(note?.resolved, true, 'the host’s note is resolved');
  });
  await notesDialog
    .locator('summary')
    .filter({ hasText: /^Resolved/ })
    .click();
  await notesDialog.getByRole('list', { name: 'Resolved notes' }).locator('.notes-row', { hasText: noteText }).waitFor();
  await notesDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await eventually(async () => assert.equal(await notesButton.getAttribute('aria-expanded'), 'false'));

  step('the collaborator browses the site’s components read-only, and View on page goes to the Split hero on Home');
  // A component of the project's own, made by the host and placed nowhere, for the guest to see sketched.
  const made_ = await hw.evaluate(() =>
    window.builder.project.apply(
      {
        operations: [
          {
            type: 'component.upsert',
            name: 'Offer card',
            insertAs: 'element',
            properties: {},
            nodes: [{ kind: 'element', id: 'root', tag: 'article', children: [] }]
          }
        ]
      },
      { label: 'Offer card' }
    )
  );
  assert.equal(made_.ok, true, made_.error?.message);
  const browsedAt = (await hostSnap()).revision;
  await toAbout();
  await railTab('Components').click();
  await components().getByRole('heading', { name: 'Components', exact: true }).waitFor();
  await components().locator('.cmp-card[data-source="own"]', { hasText: 'Offer card' }).waitFor({ timeout: 15000 });
  const groups = await components().locator('.cmp-group-label').allTextContents();
  assert.ok(
    groups.includes('Theme components') && groups.includes('Header and footer'),
    `the host’s components are listed: ${groups.join(', ')}`
  );
  // A theme component's picture is this computer's own copy of the theme's preview.
  await eventually(
    async () =>
      assert.equal(
        await heroCard().locator('.component-thumb').getAttribute('data-thumb'),
        'ready',
        'the Split hero shows its pack’s preview'
      ),
    15000
  );
  // The project's own components are sketched: their thumbnails are the host's preview's.
  const ownThumbs = await components().locator('.cmp-card[data-source="own"] .component-thumb').all();
  assert.ok(ownThumbs.length > 0, 'the project has a component of its own to show');
  for (const thumb of ownThumbs) assert.equal(await thumb.getAttribute('data-thumb'), 'sketch');
  assert.equal(
    await components().getByRole('button', { name: DEFINITION_ACTIONS }).count(),
    0,
    'nothing in Components makes or changes a definition'
  );
  await viewHeroOnHome('the collaborator');
  await gw.screenshot({ path: join(SHOTS, 'live-collaborator-components.png') });
  assert.equal((await hostSnap()).revision, browsedAt, 'browsing changed nothing in the host’s project');

  step('the host refuses the collaborator’s code edit, and the remote shell blocks Export');
  const untouched = await hostSnap();
  // Sent through the second app's own route to the host, past what its editor offers: the relay passes on project.apply,
  // and the host refuses the code component in it.
  const code = await gw.evaluate(
    (id) =>
      window.builder.remote.apply(id, { operations: [{ type: 'component.createCode', name: 'Guest widget', source: '<p>guest</p>' }] }),
    joinId
  );
  assert.equal(code.ok, false, 'the code edit is refused');
  assert.equal(code.error.code, 'PERMISSION_DENIED');
  assert.equal(code.error.recoverable, false);
  assert.equal(code.error.operationIndex, 0, 'the host names the operation it refused');
  assert.match(code.error.message, /component\.createCode/);
  // Export is not a call any guest can make (the relay turns away every method roles.ts does not list), and the remote
  // shell never offers it over the host's project: the command says to leave the session first.
  await gw.evaluate(() => window.dispatchEvent(new CustomEvent('builder-command', { detail: 'export' })));
  await gw.locator('.toast', { hasText: 'Leave the live session first' }).waitFor();
  assert.equal(
    await gw.getByRole('dialog', { name: 'Publish your website' }).count(),
    0,
    'no Publish dialog opens over the host’s project'
  );
  const after = await hostSnap();
  assert.equal(after.revision, untouched.revision, 'nothing changed in the host’s project');
  assert.deepEqual(
    after.history.entries.map((e) => e.id),
    untouched.history.entries.map((e) => e.id)
  );
  assert.deepEqual(Object.keys(after.state.components).sort(), Object.keys(untouched.state.components).sort(), 'no component was made');

  step('made a Viewer, the collaborator’s next edit is refused at once');
  dialog = await openShare();
  await dialog.getByLabel('Role for Ann').selectOption('viewer');
  // Sent as soon as the host's roster has Ann as a viewer (the host narrows her access as it tells the relay, and the
  // roster follows the relay's word), whether or not the second app has heard yet: whichever hop it reaches refuses it.
  await eventually(async () =>
    assert.equal((await roster()).find((p) => p.guestId === ann.guestId)?.role, 'viewer', 'the host’s roster has Ann as a viewer')
  );
  const demoted = await gw.evaluate(
    ({ id, heroId, homeId }) =>
      window.builder.remote.apply(id, {
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: homeId }, nodeId: heroId, prop: 'heading', value: 'Not allowed any more' }
        ]
      }),
    { id: joinId, heroId, homeId }
  );
  assert.equal(demoted.ok, false, 'the edit after demotion is refused');
  assert.equal(demoted.error.code, 'PERMISSION_DENIED', demoted.error.message);
  assert.equal(demoted.error.recoverable, false);
  await eventually(async () => assert.equal((await remoteState()).role, 'viewer', 'the second app hears it is a viewer'), 15000);
  const again = await gw.evaluate(
    ({ id, heroId, homeId }) =>
      window.builder.remote.apply(id, {
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: homeId }, nodeId: heroId, prop: 'heading', value: 'Not allowed any more' }
        ]
      }),
    { id: joinId, heroId, homeId }
  );
  assert.deepEqual(again, {
    ok: false,
    error: { code: 'PERMISSION_DENIED', message: 'The host has made you a viewer: you can watch, but not edit.', recoverable: false }
  });
  assert.equal(savedHeading(), marker, 'the host’s page file keeps the collaborator’s heading');
  const last = await hostSnap();
  assert.equal(last.revision, after.revision, 'no edit landed after the demotion');
  await closeShare();

  step('made a Viewer, its editor lets the host’s project go, and the window shows the host’s preview and notes');
  // A viewer is sent none of the project (#4324): the editor closes it, and the host's preview takes its place.
  const viewerWindow = gw.locator('.remote-viewer');
  await viewerWindow.waitFor({ timeout: 15000 });
  assert.match(await viewerWindow.locator('.remote-pill').innerText(), /Viewer/, 'the second app shows it is a viewer');
  assert.equal(await gw.locator('.toolbar').count(), 0, 'no editor of the host’s project is left open');
  assert.equal(await gw.evaluate((id) => window.builder.remote.snapshot(id), joinId), null, 'the main process holds none of it');
  await viewerWindow.locator('.remote-viewer-stage iframe.shown').waitFor({ timeout: 30000 });
  await viewerWindow.getByRole('heading', { name: 'Notes' }).waitFor();
  assert.equal((await hostSnap()).revision, after.revision, 'the viewer’s window changed nothing');

  step('made a Copy editor, the project opens again, with no Components tab and the sidebar on Pages');
  dialog = await openShare();
  await dialog.getByLabel('Role for Ann').selectOption('copy-editor');
  await eventually(async () => assert.equal((await remoteState()).role, 'copy-editor', 'the second app hears it is a copy editor'), 15000);
  await eventually(async () => assert.equal(await railTab('Components').count(), 0, 'a copy editor has no Components tab'));
  await eventually(async () => assert.equal(await railTab('Pages').getAttribute('aria-pressed'), 'true', 'the sidebar is back on Pages'));
  await closeShare();

  step('both apps stayed headless, with no uncaught errors');
  await assertHeadless(host.app, 'the host');
  await assertHeadless(guest.app, 'the second app');
  assert.deepEqual(host.errors, [], 'no uncaught errors in the host’s editor');
  assert.deepEqual(guest.errors, [], 'no uncaught errors in the second app’s editor');
} finally {
  viewer?.close();
  // Each is let go in turn, and one that hangs does not keep the others running.
  await withTimeout(guest?.app.close() ?? Promise.resolve(), 30000, 'Closing the second app').catch(() =>
    guest?.app.process().kill('SIGKILL')
  );
  await withTimeout(host?.app.close() ?? Promise.resolve(), 30000, 'Closing the host').catch(() => host?.app.process().kill('SIGKILL'));
  await relay?.dispose().catch(() => undefined);
}
// Once the apps have let go of their files.
cleanup();
console.log('\nlive-collaborator: all checks passed');
