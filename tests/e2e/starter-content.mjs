// Starter content (#15): a new site publishes nothing its author did not write. The Business starter's sample contact
// details are reviewed in the Export dialog before the website goes out (opened where they are, replaced everywhere
// at once, or kept on purpose) without ever stopping the export. The Blank starter's Home starts empty: the canvas
// says how to begin, in the editor only, and neither the live preview nor the exported website shows any of it. The
// Component showcase (#1020), made through the New project dialog with the sample photos, places every component the
// theme ships and exports whole.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, withTimeout, openPublishChecks } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('starter-content');
const { app, win, errors } = await launch(WORK);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const exportDialog = win.getByRole('dialog', { name: 'Publish your website' });
const find = win.getByRole('dialog', { name: 'Find and replace' });
const websiteButton = exportDialog.getByRole('button', { name: /Website files, ready to upload/ });
const openExport = async () => {
  await win.locator('.export-btn').click();
  await exportDialog.waitFor();
  await exportDialog.getByRole('tab', { name: 'Export files' }).click();
};
const closeDialog = async (dialog) => {
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await dialog.waitFor({ state: 'detached' });
};
/** Export the website into a new folder of its own, and return that folder. */
const exportWebsite = async (name) => {
  const into = join(WORK, 'exports', name);
  mkdirSync(into, { recursive: true });
  await app.evaluate(({ dialog }, parent) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parent] });
  }, into);
  await websiteButton.click();
  await withTimeout(
    exportDialog
      .getByRole('status')
      .filter({ hasText: /^Exported \d+ page/ })
      .waitFor({ timeout: 300000 }),
    310000,
    `the ${name} export`
  );
  const [folder] = readdirSync(into);
  assert.ok(folder, `the ${name} export wrote the website`);
  return join(into, folder);
};
/** Replace the sample a Find dialog opened for, in every place it lists. */
const replaceAll = async (replacement, count) => {
  await find.getByTestId('find-sample-note').waitFor();
  // The sample's Replace everywhere opens ready to replace (#4113): no Replace… step first.
  await find.getByLabel('Replace with').waitFor();
  await find.getByLabel('Replace with').fill(replacement);
  await find.getByRole('button', { name: `Replace ${count} matches` }).click();
  await find
    .getByRole('status')
    .filter({ hasText: `Replaced ${count} matches` })
    .waitFor({ timeout: 10000 });
  await closeDialog(find);
};

try {
  step('Business: the Export dialog reviews the sample contact details, and the export stays available');
  await createProject(win, { name: 'Kloof Interiors', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await openExport();
  // Their own section under Before you publish (#1288, #5946): what they share said once, then each detail's choices.
  const review = exportDialog.getByTestId('export-sample-contacts');
  const openSamples = async () => {
    await openPublishChecks(exportDialog);
    const toggle = review.getByRole('button', { name: 'Review', exact: true });
    if (await toggle.isVisible()) await toggle.click();
  };
  await openPublishChecks(exportDialog);
  await review.waitFor();
  assert.match(await review.locator('.export-review-head').innerText(), /^Sample contact details/);
  assert.match(
    await review.locator('.export-review-lede').innerText(),
    /^They came with the starter, so visitors who use them reach no one\./
  );
  await openSamples();
  const email = review.getByTestId('export-sample-email');
  const phone = review.getByTestId('export-sample-phone');
  const address = review.getByTestId('export-sample-address');
  assert.match(await email.innerText(), /^Email\s+hello@example\.com[\s\S]*5 places on Contact and the shared footer/);
  assert.match(await phone.innerText(), /^Phone\s+\+1 555 0134[\s\S]*4 places on Contact and the shared footer/);
  assert.match(await address.innerText(), /^Address\s+12 Harbor Lane, Millbrook[\s\S]*2 places on Contact and the shared footer/);
  assert.equal(await review.evaluate((el) => !!el.closest('[role="alert"]')), false, 'a review, not an error');
  assert.equal(await websiteButton.getAttribute('aria-disabled'), null, 'the review never stops the website export');
  assert.equal(await websiteButton.isDisabled(), false, 'the website export can be started while details are under review');
  // Exported as it is, the Contact page sends enquiries to the sample address, as reported.
  const asStarted = await exportWebsite('business-as-started');
  assert.equal(
    (readFileSync(join(asStarted, 'contact', 'index.html'), 'utf8').match(/mailto:hello@example\.com/g) ?? []).length,
    3,
    'the export went ahead with the details under review'
  );
  assert.match(
    await exportDialog.locator('.export-done').innerText(),
    /Your website still includes sample contact details\. hello@example\.com, \+1 555 0134 and 12 Harbor Lane, Millbrook came with the starter\. Visitors who use the sample email or phone details may not reach you\./,
    'the result repeats the details the dialog listed'
  );
  await closeDialog(exportDialog);

  step('Keep it sets aside one detail, listed beside the ones still under review');
  await openExport();
  await openSamples();
  await address.getByRole('button', { name: 'Keep it' }).click();
  await address.waitFor({ state: 'detached' });
  const kept = exportDialog.getByTestId('export-samples-kept');
  assert.match(await kept.innerText(), /12 Harbor Lane, Millbrook is kept as you chose\./);
  assert.equal((await email.count()) + (await phone.count()), 2, 'the email and number are still under review');

  step('Its places list each page and part, then the fields there, and Open goes to that field in the inspector');
  await email.getByRole('button', { name: /^5 places on Contact and the shared footer/ }).click();
  assert.deepEqual(await email.locator('.export-place-chip .export-place-name').allInnerTexts(), ['Contact', 'Shared footer']);
  const places = email.locator('.export-samples-places li span.grow');
  assert.deepEqual(await places.allInnerTexts(), [
    'Contact details › Contact methods › Email › Value',
    'Contact details › Contact methods › Email › Link',
    'Contact details › Action link'
  ]);
  await email.getByRole('button', { name: 'Shared footer, 2 places' }).click();
  assert.deepEqual(await places.allInnerTexts(), [
    'Contact details › hello@example.com › Text shown',
    'Contact details › hello@example.com › Destination'
  ]);
  await email.getByRole('button', { name: 'Contact, 3 places' }).click();
  await email.getByRole('button', { name: 'Open, Contact › Contact details › Action link' }).click();
  await exportDialog.waitFor({ state: 'detached' });
  await eventually(async () => {
    const focused = await win.evaluate(() => {
      const el = document.activeElement;
      return el?.closest('#dock-panel-inspect') ? { value: el.value, field: el.closest('[data-field]')?.getAttribute('data-field') } : null;
    });
    assert.deepEqual(focused, { value: 'hello@example.com', field: 'actionLink' }, 'the action link’s address is focused in the inspector');
  });
  await eventually(async () =>
    assert.match(await win.locator('.toolbar .toolbar-page').innerText(), /Contact/, 'the Contact page is open')
  );

  step('Replace everywhere changes the email in all five places, and the number as written and as dialled');
  await openExport();
  await openSamples();
  await email.getByRole('button', { name: 'Replace everywhere…' }).click();
  await replaceAll('studio@kloof.example', 5);
  await openExport();
  assert.equal(await email.count(), 0, 'the email is no longer reviewed');
  await closeDialog(exportDialog);

  step('Get started leads to the detail still left, and ticks its step once that is replaced (#6855)');
  await win.evaluate(() => document.querySelector('.rail [aria-label="Pages"][aria-pressed="false"]')?.click());
  const started = win.locator('.get-started-toggle');
  // Exported, with the number still the starter's: the list stays open for it.
  await eventually(async () => assert.match(await started.innerText(), /1 of\s*\/?5/));
  assert.equal(await started.getAttribute('aria-expanded'), 'true', 'the list is open while a detail is left');
  await win.getByRole('button', { name: 'Add your contact details' }).click();
  const health = win.getByRole('dialog', { name: 'Project health' });
  const remaining = health.locator('[data-item^="contact:"]');
  await remaining.waitFor();
  assert.match(await remaining.innerText(), /\+1 555 0134/);
  assert.equal(await remaining.evaluate((el) => el.contains(document.activeElement)), true, 'focus is on the detail');
  await remaining.getByRole('button', { name: 'Replace everywhere…' }).click();
  await replaceAll('+27 21 555 0199', 4);
  await eventually(async () => assert.match(await started.innerText(), /2 of\s*\/?5/, 'the step is ticked'));

  step('a kept detail can be put back under review, and kept again');
  await openExport();
  await openPublishChecks(exportDialog);
  await kept.waitFor();
  assert.equal(await review.count(), 0, 'nothing else is under review');
  await kept.getByRole('button', { name: 'Stop keeping it' }).click();
  await address.waitFor();
  await address.getByRole('button', { name: 'Keep it' }).click();
  await review.waitFor({ state: 'detached' });
  await eventually(async () =>
    assert.equal(
      await win.evaluate(() => document.activeElement?.textContent?.trim()),
      'Stop keeping it',
      'focus moves to what took the kept detail’s place'
    )
  );
  await closeDialog(exportDialog);
  await openExport();
  await openPublishChecks(exportDialog);
  await kept.waitFor();
  assert.equal(await review.count(), 0, 'a kept detail stays kept when the dialog opens again');
  await closeDialog(exportDialog);
  // The project remembers it: closed and opened again, the detail is still kept.
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  const reopened = await win.evaluate((d) => window.builder.projects.open(d), join(WORK, 'sites', 'kloof-interiors'));
  assert.ok(reopened.ok, `the project reopens: ${JSON.stringify(reopened)}`);
  await win.waitForSelector('.editor');
  await openExport();
  await openPublishChecks(exportDialog);
  await kept.waitFor();
  assert.equal(await review.count(), 0, 'a kept detail stays kept when the project opens again');

  step('the exported Contact page sends enquiries to the new details');
  // With the address back under review, it is the one sample detail left (#6858).
  await kept.getByRole('button', { name: 'Stop keeping it' }).click();
  await address.waitFor();
  const business = await exportWebsite('business');
  const result = exportDialog.locator('.export-done');
  assert.deepEqual(
    await result.locator('.export-note-line.warn strong').allInnerTexts(),
    ['Your website still includes a sample street address.'],
    'the result warns about the address alone'
  );
  assert.match(
    await result.innerText(),
    /12 Harbor Lane, Millbrook came with the starter\. Replace it with your own, or remove it if customers don’t visit you\./
  );
  await result.getByRole('button', { name: 'Review contact details' }).click();
  await address.waitFor();
  assert.equal((await email.count()) + (await phone.count()), 0, 'only the address is back under review');
  const contact = readFileSync(join(business, 'contact', 'index.html'), 'utf8');
  assert.ok(
    !contact.includes('hello@example.com') && !contact.includes('15550134') && !contact.includes('555 0134'),
    'no sample email or number is left'
  );
  assert.equal(
    (contact.match(/mailto:studio@kloof\.example/g) ?? []).length,
    3,
    'the details, the action and the footer all send to the new address'
  );
  assert.equal((contact.match(/tel:\+27215550199/g) ?? []).length, 2, 'the details and the footer dial the new number');
  await closeDialog(exportDialog);

  step('Go to Site details focuses the publisher’s empty field, and entering the detail there clears its row (#4114)');
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  await createProject(win, { name: 'Kloof Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await openExport();
  await openSamples();
  await phone.waitFor();
  await win.screenshot({ path: join(SHOTS, 'publish-sample-rows.png') });
  await phone.getByRole('button', { name: 'Go to Site details' }).click();
  await exportDialog.waitFor({ state: 'detached' });
  await eventually(async () =>
    assert.equal(await win.evaluate(() => document.activeElement?.id), 'site-identity-telephone', 'the Telephone field is focused')
  );
  await win.locator('#site-identity-telephone').fill('+27 21 555 0199');
  await win.keyboard.press('Tab');
  await eventually(async () => assert.equal((await snapshot()).state.site.identity?.telephone, '+27 21 555 0199'));
  await openExport();
  await openSamples();
  await email.waitFor();
  assert.equal(await phone.count(), 0, 'the number is no longer reviewed');

  step('Removing the sample street address takes its contact details whole, and one Undo puts them back (#6832)');
  /** Contact's methods and the footer's contact details, as the project stores them. */
  const contactDetails = async () => {
    const { site, pages, components } = (await snapshot()).state;
    const listOf = (nodes, componentId, prop) => {
      const node = Object.values(nodes).find((n) => components[n.definitionId]?.componentId === componentId);
      return node.props[prop] ?? components[node.definitionId].properties[prop].default;
    };
    const page = Object.values(pages).find((p) => p.route === '/contact/');
    return [listOf(page.nodes, 'contact.details', 'items'), listOf(site.shell.footer.nodes, 'shell.footer', 'contact')];
  };
  const before = await contactDetails();
  assert.deepEqual(
    before[0].map((i) => i.label),
    ['Email', 'Phone', 'Studio', 'Hours']
  );
  await address.getByRole('button', { name: 'Replace everywhere…' }).click();
  await find.getByRole('button', { name: 'remove this street address' }).click();
  await find.getByText('Removes the whole contact detail, with its label “Studio” and icon.').waitFor();
  await win.screenshot({ path: join(SHOTS, 'remove-sample-address.png') });
  const removeDetails = find.getByRole('button', { name: 'Remove 2 contact details' });
  await removeDetails.click();
  const removed = find.getByRole('status').filter({ hasText: 'Removed 2 contact details on the Contact page and the shared footer' });
  await removed.waitFor({ timeout: 10000 });
  const without = [before[0].filter((i) => i.label !== 'Studio'), before[1].slice(0, 2)];
  assert.deepEqual(await contactDetails(), without);
  await find.getByRole('button', { name: 'Undo' }).click();
  await find.getByRole('status').filter({ hasText: 'Undone' }).waitFor({ timeout: 10000 });
  assert.deepEqual(await contactDetails(), before);
  await removeDetails.click();
  await removed.waitFor({ timeout: 10000 });
  await closeDialog(find);
  await openExport();
  await openSamples();
  await email.waitFor();
  assert.equal(await address.count(), 0, 'the address is no longer reviewed');
  const withoutAddress = readFileSync(join(await exportWebsite('business-no-address'), 'contact', 'index.html'), 'utf8');
  assert.ok(!withoutAddress.includes('Harbor Lane'), 'the exported Contact page has no sample address');
  assert.equal((withoutAddress.match(/class="[^"]*contact__method/g) ?? []).length, 3, 'nor an empty card in its place');
  await closeDialog(exportDialog);

  step('details cleared and entered again are said to be left on the pages, and one button each gives them the new one (#6841)');
  const OLD = { telephone: '+27 21 555 0199', email: 'me@home.test', address: '9 Home Road, Cape Town' };
  const NEW = { telephone: '+27 21 555 0166', email: 'shop@kloof.example', address: '4 Bree Street, Cape Town' };
  const names = { telephone: 'telephone number', email: 'email address', address: 'address' };
  const left = win.locator('.ssv-card .field-warning');
  const given = (key) => win.locator(`#site-identity-${key}`);
  const enter = async (key, value) => {
    await given(key).fill(value);
    await win.keyboard.press('Tab');
    await eventually(async () => assert.equal((await snapshot()).state.site.identity?.[key], value || undefined));
  };
  // The address rows removed above, put back for the new address to show in.
  assert.equal((await win.evaluate(() => window.builder.project.undo())).ok, true);
  await eventually(async () => assert.deepEqual(await contactDetails(), before));
  await enter('email', OLD.email);
  await enter('address', OLD.address);
  await given('telephone').fill('');
  await eventually(async () =>
    assert.match(await left.innerText(), /^The footer and “Contact” will go on using “\+27 21 555 0199”/, 'said before the field is left')
  );
  for (const key of Object.keys(OLD)) await enter(key, '');
  const still = (key) => left.filter({ hasText: `“${OLD[key]}” is still in the footer and “Contact”.` });
  for (const key of Object.keys(OLD)) await still(key).waitFor();
  // Remembered with the project: still said once it is opened again.
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  const again = await win.evaluate((d) => window.builder.projects.open(d), join(WORK, 'sites', 'kloof-studio'));
  assert.ok(again.ok, `the project reopens: ${JSON.stringify(again)}`);
  await win.waitForSelector('.editor');
  // The project opens where it was left, in Site details.
  await eventually(async () => {
    if (!(await win.locator('.site-settings-view').isVisible())) await win.locator('.rail [data-rail="site"]').click();
    assert.ok(await given('telephone').isVisible(), 'Site details shows the Telephone field');
  });
  for (const key of Object.keys(OLD)) {
    await still(key).waitFor();
    await enter(key, NEW[key]);
  }
  await given('telephone').scrollIntoViewIfNeeded();
  await win.locator('.site-settings-view').screenshot({ path: join(SHOTS, 'site-details-number-left.png') });
  for (const key of Object.keys(OLD)) {
    await left.getByRole('button', { name: `Use the new ${names[key]} there`, exact: true }).click();
    await still(key).waitFor({ state: 'detached' });
  }
  // A step of its own: Undo puts the old address back on the pages, with the note, and leaves the site's new one alone.
  assert.equal((await win.evaluate(() => window.builder.project.undo())).ok, true);
  await still('address').waitFor();
  const undone = (await snapshot()).state;
  assert.equal(undone.site.identity.address, NEW.address, 'Site details keeps the new address');
  assert.ok(JSON.stringify(undone.pages).includes(OLD.address), 'the page has the old address again');
  assert.equal((await win.evaluate(() => window.builder.project.redo())).ok, true);
  await still('address').waitFor({ state: 'detached' });

  /** What each exported page shows and opens of the contact details: these, and none of the ones before. */
  const shows = (folder, now, before) => {
    for (const [file, rows] of [
      ['index.html', 1],
      ['about/index.html', 1],
      ['contact/index.html', 2]
    ]) {
      const html = readFileSync(join(folder, file), 'utf8');
      const opened = (scheme) =>
        [...html.matchAll(new RegExp(`<a\\b[^>]*href="${scheme}:([^"]*)"[^>]*>([\\s\\S]*?)</a>`, 'g'))].map((m) => [
          m[1],
          m[2].replace(/<[^>]*>/g, '').trim()
        ]);
      const dial = (number) => number.replace(/ /g, '');
      assert.deepEqual(opened('tel'), Array(rows).fill([dial(now.telephone), now.telephone]), `${file} shows and dials the number`);
      const mail = opened('mailto');
      assert.equal(mail.length, rows === 2 ? 3 : 1, `${file} has its email links, the Contact page’s button with them`);
      assert.ok(
        mail.every(([to]) => to === now.email),
        `${file} sends mail to ${now.email}`
      );
      assert.equal(mail.filter(([, words]) => words === now.email).length, rows, `${file} shows the email address`);
      assert.equal(html.split(`>${now.address}<`).length - 1, rows, `${file} shows the address`);
      for (const old of [before.telephone, dial(before.telephone), before.email, before.address])
        assert.ok(!html.includes(old), `${file} has nothing of ${old}`);
    }
  };
  await openExport();
  shows(await exportWebsite('renumbered'), NEW, OLD);
  await closeDialog(exportDialog);

  step('details typed over the ones before, with no blank between, change everywhere they show (#6841)');
  for (const key of Object.keys(OLD)) await enter(key, OLD[key]);
  assert.equal(await left.count(), 0, 'nothing is left behind');
  await openExport();
  shows(await exportWebsite('typed-over'), OLD, NEW);
  await closeDialog(exportDialog);

  step('Blank: Home starts empty, and only the editor says how to begin');
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  const frame = await createProject(win, { name: 'Second Shelf', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
  const card = win.getByTestId('canvas-empty-page');
  await card.waitFor({ timeout: 30000 });
  assert.match(await card.innerText(), /Your first section/);
  // The card sits where the page's sections will go: under the shared header, and above the shared footer.
  await eventually(async () => {
    // Read inside the page, then placed through the zoomed frame: boundingBox() leaves the zoom out.
    const shown = await win
      .locator('iframe[title="Website preview"]')
      .evaluate((el) => ({ y: el.getBoundingClientRect().y, zoom: el.getBoundingClientRect().width / el.offsetWidth }));
    const onScreen = (y) => shown.y + y * shown.zoom;
    const headerEnd = onScreen(
      await frame
        .locator('header')
        .first()
        .evaluate((el) => el.getBoundingClientRect().bottom)
    );
    const footerStart = onScreen(
      await frame
        .locator('footer')
        .last()
        .evaluate((el) => el.getBoundingClientRect().top)
    );
    const note = await card.boundingBox();
    assert.ok(
      headerEnd <= note.y && note.y + note.height <= footerStart,
      `the card is between the header and footer: ${JSON.stringify({ shown, headerEnd, note, footerStart })}`
    );
  });
  await win.screenshot({ path: join(SHOTS, 'blank-empty-page.png') });
  const leftovers = [
    'Select this text',
    'Insert panel',
    'A short sentence',
    'example.com',
    '555 0134',
    '15550134',
    'Harbor Lane',
    'Your first section',
    'Nothing is added until you choose'
  ];
  const live = await frame.locator('body').innerText();
  for (const t of leftovers) assert.ok(!live.includes(t), `the live preview does not show “${t}”: ${live}`);
  assert.match(live, /Second Shelf/, 'the header and footer show the site’s name');

  step('Preview shows the page as visitors get it, without the note');
  await win.getByRole('radio', { name: 'Preview', exact: true }).click();
  await win.getByRole('group', { name: 'Preview', exact: true }).waitFor();
  assert.equal(await card.count(), 0, 'the note is for editing only');
  await win.getByRole('group', { name: 'Preview', exact: true }).getByRole('button', { name: 'Back to editing' }).click();
  await card.waitFor();

  step('a starting point goes in with one click, as the page’s first section, and takes the note’s place (#6759)');
  const starts = card.getByRole('list', { name: 'Layouts to start from' }).getByRole('button');
  assert.ok((await starts.count()) > 0, 'the card offers the theme’s opening sections');
  await starts.first().click();
  await card.waitFor({ state: 'detached' });
  await eventually(async () => {
    const s = (await snapshot()).state;
    assert.equal(s.pages[s.site.homePageId].rootIds.length, 1, 'the starting point is Home’s one section');
  });
  await win.evaluate(() => window.builder.project.undo());
  await card.waitFor();

  step('Browse all sections opens Insert, and the first section placed takes the note’s place');
  await card.getByRole('button', { name: 'Browse all sections' }).click();
  const search = win.locator('.side-panel-view:not([hidden])').getByRole('combobox', { name: 'Search items to add' });
  const searching = () =>
    eventually(async () => assert.equal(await search.evaluate((el) => el === document.activeElement), true, 'focus is in Insert’s search'));
  await searching();
  // With Insert already open, the card's button still returns to search.
  await card.getByRole('button', { name: 'Browse all sections' }).click();
  await searching();
  await win.locator('.side-panel-view:not([hidden]) .insert-tile.section').first().click();
  await card.waitFor({ state: 'detached' });
  const homeId = (await snapshot()).state.site.homePageId;
  assert.equal((await snapshot()).state.pages[homeId].rootIds.length, 1, 'the section is on Home');
  await win.evaluate(() => window.builder.project.undo());
  await card.waitFor();

  step('the exported Blank website has no editing directions or sample details');
  await openExport();
  assert.equal(await exportDialog.getByTestId('export-sample-contacts').count(), 0, 'Blank has no sample contact details to review');
  const blank = await exportWebsite('blank');
  const index = readFileSync(join(blank, 'index.html'), 'utf8');
  for (const t of leftovers) assert.ok(!index.includes(t), `the exported Home does not include “${t}”`);
  assert.ok(index.includes('Second Shelf'), 'the exported Home has the site’s header and footer');
  await closeDialog(exportDialog);

  step('Component showcase: New project makes a page for each kind of component, with the sample photos');
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  await win.getByRole('button', { name: /^New project…/ }).click();
  const form = win.getByRole('dialog', { name: 'New project' });
  await form.waitFor();
  // Development runs offer the showcase apart from the gallery's designs (#4988).
  await form.getByRole('button', { name: 'Component showcase' }).click();
  await form.getByRole('button', { name: 'Use this design' }).click();
  await form.getByRole('button', { name: 'Project options' }).click();
  await eventually(async () =>
    assert.match((await form.locator('#new-project-path .path-text').textContent()) ?? '', /[/\\]/, 'the form shows its default folder')
  );
  await form.getByLabel('Site name').fill('Every Part');
  assert.equal(
    await form.getByRole('switch', { name: 'Include sample images' }).getAttribute('aria-checked'),
    'true',
    'the showcase takes the sample photos'
  );
  await win.screenshot({ path: join(SHOTS, 'showcase-new-project.png') });
  await form.getByRole('button', { name: 'Create project' }).click();
  await win.waitForSelector('.editor', { timeout: 180000 });
  await win.frameLocator('.frame-box iframe').locator('h1').first().waitFor({ timeout: 90000 });
  const made = (await snapshot()).state;
  const titles = made.site.pageOrder.map((id) => made.pages[id].title);
  assert.deepEqual(titles.slice(0, 10), [
    'Home',
    'Heroes',
    'Features',
    'Content',
    'Media',
    'Proof',
    'Pricing',
    'Contact',
    'Blog',
    'Blocks'
  ]);
  const placedIds = new Set(
    [...Object.values(made.pages), made.site.shell.header, made.site.shell.footer]
      .flatMap((t) => Object.values(t.nodes))
      .filter((n) => n.kind === 'instance')
      .map((n) => made.components[n.definitionId].componentId)
  );
  assert.ok(placedIds.size >= 39, `every component is placed: ${[...placedIds].join(', ')}`);
  assert.ok(Object.keys(made.assets.assets).length >= 9, 'the sample photos are in the library');
  await win.screenshot({ path: join(SHOTS, 'showcase-editor.png') });

  step('the exported showcase has every kind page, its posts and its photos');
  await openExport();
  const showcase = await exportWebsite('showcase');
  for (const route of ['heroes', 'features', 'content', 'media', 'proof', 'pricing', 'contact', 'blog', 'blocks'])
    assert.ok(existsSync(join(showcase, route, 'index.html')), `the export has /${route}/`);
  const blog = readFileSync(join(showcase, 'blog', 'index.html'), 'utf8');
  assert.match(blog, /Notes from the studio/, 'the Blog page lists the sample posts');
  const media = readFileSync(join(showcase, 'media', 'index.html'), 'utf8');
  const photo = media.match(/src="(?:\.\.\/)*(assets\/[^"?]+\.(?:jpg|webp|avif))"/)?.[1];
  assert.ok(photo && existsSync(join(showcase, photo)), `the Media page shows a sample photo the export holds: ${photo}`);
  await closeDialog(exportDialog);

  assert.deepEqual(errors, [], 'no uncaught errors in the editor');
} finally {
  await app.close();
}

cleanup();
console.log('\nstarter-content: passed');
